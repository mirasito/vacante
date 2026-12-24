// Подключение к WhatsApp Мираса как ещё одно связанное устройство (Baileys, как WhatsApp Web).
//
// Что делает:
// - привязка: по запросу сервера (/pair) показывает QR-код; сервер присылает его картинкой в Telegram;
// - после привязки держит соединение и переподключается сам; отвязали на телефоне — стирает ключи;
// - пропускает дальше сообщения всех личных чатов (Мирас 09.12: «читай все чаты и отвечай везде где пишут,
//   все это официально твой аккаунт теперь»). Группы, статусы и каналы не читаются дальше этого файла;
// - не загружает историю чатов, не показывается «в сети» (чтобы телефон получал уведомления как раньше)
//   и не ставит отметку «прочитано»;
// - знает, ограничил ли WhatsApp номер (reachoutTimeLock) и сколько новых чатов ещё можно начать (квота).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  isLidUser,
  isPnUser,
  makeWASocket,
  normalizeMessageContent,
  useMultiFileAuthState,
  type ConnectionState,
  type WAMessage,
  type WASocket,
} from "baileys";
import QRCode from "qrcode";

import { parse, phoneOfJid, quotaSpent, typingMs, voiceMedia, voiceSeconds, type WaContent } from "./messages.ts";

export type WaState = "idle" | "pairing" | "connecting" | "open" | "stopped";

export interface Restriction {
  active: boolean;
  /** Когда WhatsApp обещает снять ограничение (ISO). */
  ends?: string;
  kind?: string;
}

export interface Quota {
  /** Сколько новых чатов WhatsApp разрешает начать за цикл и сколько уже начато. */
  total?: number;
  used?: number;
  ends?: string;
  /** capping_status: NONE — ограничения нет, FIRST_WARNING / SECOND_WARNING — предупреждения, CAPPED — квота кончилась */
  status?: string;
  at: string;
}

export type WaEvent =
  | { type: "state"; state: WaState; reason?: string; me?: string }
  | { type: "qr"; png: string; n: number }
  | { type: "limits"; restricted: Restriction; quota: Quota | null }
  | { type: "message"; phone: string; id: string; from_me: boolean; kind: string; text: string; at: string; name?: string; seconds?: number }
  | { type: "edit"; phone: string; id: string; kind: string; text: string; at: string }
  | { type: "delete"; phone: string; id: string; at: string }
  // Запись голосового, аудио или кружка к сообщению id (base64): сервер её расшифрует и сотрёт
  | { type: "audio"; phone: string; id: string; seconds?: number; data: string };

export class WaError extends Error {
  code: "not_connected" | "restricted" | "quota" | "not_on_whatsapp" | "failed";
  constructor(code: WaError["code"], message: string = code) {
    super(message);
    this.code = code;
  }
}

/** Больше не качаем: столько же принимает сервер (server/src/voice.ts, MAX_BYTES). */
const AUDIO_MAX_BYTES = 16 * 1024 * 1024;

/** Паузы перед переподключением: после обрыва сразу не долбим WhatsApp. */
const BACKOFF = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000];
/** Сколько QR-кодов показать за одну привязку (первый живёт минуту, следующие по 20 секунд). */
const MAX_QR = 6;

const iso = (ms: number) => new Date(ms).toISOString();
const seconds = (v: string | number | undefined | null) => {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return iso(n < 1e12 ? n * 1000 : n);
};
const tsOf = (t: WAMessage["messageTimestamp"]) => {
  const n = typeof t === "number" ? t : t ? Number(t.toString()) : 0;
  return n > 0 ? iso(n * 1000) : iso(Date.now());
};

/** Журнал Baileys: только ошибки и только их текст, без объектов (там бывают номера и сообщения). */
const quiet = {
  level: "error",
  child() {
    return quiet;
  },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error(obj: unknown, msg?: string) {
    console.error(`baileys: ${msg ?? (obj instanceof Error ? obj.message : typeof obj === "string" ? obj : "ошибка")}`);
  },
};

export interface WaOptions {
  /** Папка с ключами устройства: /var/lib/vacante-wa. */
  dir: string;
  emit: (e: WaEvent) => void;
  /** Ждать «печатает…» перед отправкой: в тестах 0. */
  typing?: (text: string) => number;
}

export class WaClient {
  state: WaState = "idle";
  reason = "";
  /** Последние 4 цифры привязанного номера: для статуса, весь номер не нужен. */
  me = "";
  restricted: Restriction = { active: false };
  quota: Quota | null = null;
  /** Номера работодателей, чьи чаты мы читаем (только цифры). Остальные чаты пропускаем. */
  since = iso(Date.now());

  private sock: WASocket | null = null;
  private pairing = false;
  private qrCount = 0;
  private retry = 0;
  private timer: NodeJS.Timeout | null = null;
  private opts: WaOptions;

  constructor(opts: WaOptions) {
    this.opts = opts;
  }

  private get authDir() {
    return join(this.opts.dir, "auth");
  }

  /** Есть ли привязанное устройство (ключи после удачной привязки). */
  linked(): boolean {
    try {
      const creds = JSON.parse(readFileSync(join(this.authDir, "creds.json"), "utf8")) as { me?: unknown };
      return !!creds.me;
    } catch {
      return false;
    }
  }

  private setState(state: WaState, reason = "") {
    if (state === this.state && reason === this.reason) return;
    this.state = state;
    this.reason = reason;
    this.since = iso(Date.now());
    console.log(`whatsapp: ${state}${reason ? ` (${reason})` : ""}`);
    this.opts.emit({ type: "state", state, ...(reason ? { reason } : {}), ...(this.me ? { me: this.me } : {}) });
  }

  /** Запуск службы: подключаемся, только если устройство уже привязано. */
  async start(): Promise<void> {
    if (this.linked()) await this.connect();
    else this.setState("idle", "номер не привязан");
  }

  /** Начать привязку: QR-коды уходят событиями qr. */
  async pair(): Promise<void> {
    if (this.state === "open") return;
    this.pairing = true;
    this.qrCount = 0;
    await this.connect();
  }

  private stopSocket() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const old = this.sock;
    this.sock = null;
    if (old) {
      old.ev.removeAllListeners("connection.update");
      old.ev.removeAllListeners("messages.upsert");
      old.ev.removeAllListeners("creds.update");
      void old.end(undefined).catch(() => undefined);
    }
  }

  private wipe() {
    rmSync(this.authDir, { recursive: true, force: true });
    this.me = "";
  }

  private async connect(): Promise<void> {
    this.stopSocket();
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
    if (!state.creds.me && !this.pairing) {
      this.setState("idle", "номер не привязан");
      return;
    }
    this.setState(state.creds.me ? "connecting" : "pairing");
    const sock = makeWASocket({
      auth: state,
      logger: quiet,
      browser: Browsers.ubuntu("vacante.kz"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      shouldIgnoreJid: (jid: string) => jid.endsWith("@broadcast") || jid.endsWith("@newsletter"),
      generateHighQualityLinkPreview: false,
    });
    this.sock = sock;
    sock.ev.on("creds.update", saveCreds);
    sock.ev.on("connection.update", (u) => void this.onConnection(sock, u).catch((err) => console.error(`whatsapp: ${(err as Error).message}`)));
    sock.ev.on("messages.upsert", ({ messages }) => {
      for (const m of messages) void this.onMessage(sock, m).catch((err) => console.error(`whatsapp: сообщение: ${(err as Error).message}`));
    });
  }

  private async onConnection(sock: WASocket, u: Partial<ConnectionState>) {
    if (sock !== this.sock) return;
    if (u.qr) {
      if (!this.pairing || this.qrCount >= MAX_QR) {
        // Ключи не подходят, а привязку никто не просил (или QR-кодов уже хватит): не крутим их зря
        const reason = this.pairing ? "QR-код не отсканировали" : "номер не привязан";
        this.pairing = false;
        this.stopSocket();
        this.setState("idle", reason);
        return;
      }
      this.qrCount++;
      const png = await QRCode.toBuffer(u.qr, { width: 480, margin: 2 });
      this.opts.emit({ type: "qr", png: png.toString("base64"), n: this.qrCount });
    }
    if (u.reachoutTimeLock) {
      const t = u.reachoutTimeLock;
      this.restricted = {
        active: !!t.isActive,
        ...(t.isActive && t.timeEnforcementEnds ? { ends: iso(t.timeEnforcementEnds.getTime()) } : {}),
        ...(t.isActive && t.enforcementType ? { kind: String(t.enforcementType) } : {}),
      };
      this.opts.emit({ type: "limits", restricted: this.restricted, quota: this.quota });
    }
    if (u.connection === "open") {
      this.pairing = false;
      this.retry = 0;
      this.me = (phoneOfJid(sock.user?.id) ?? "").slice(-4);
      this.setState("open");
      void this.refreshLimits();
    }
    if (u.connection === "close") {
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      const registered = !!sock.authState.creds.me;
      if (code === DisconnectReason.loggedOut) {
        this.stopSocket();
        this.wipe();
        this.pairing = false;
        this.setState("idle", "устройство отвязано в WhatsApp");
        return;
      }
      if (code === DisconnectReason.forbidden) {
        // Так WhatsApp отвечает заблокированному номеру: не стучимся снова, пусть решит человек
        this.stopSocket();
        this.setState("stopped", "WhatsApp не пускает номер (403)");
        return;
      }
      if (!registered) {
        this.stopSocket();
        this.pairing = false;
        this.setState("idle", "QR-код не отсканировали");
        return;
      }
      // После сканирования QR WhatsApp просит переподключиться (515): это часть привязки
      const delay = code === DisconnectReason.restartRequired ? 0
        : code === DisconnectReason.connectionReplaced ? 300_000
        : BACKOFF[Math.min(this.retry, BACKOFF.length - 1)]!;
      this.retry++;
      this.setState("connecting", code === DisconnectReason.connectionReplaced ? "подключился другой экземпляр, жду 5 минут" : `обрыв ${code ?? ""}`.trim());
      this.stopSocket();
      this.timer = setTimeout(() => void this.connect().catch((err) => console.error(`whatsapp: ${(err as Error).message}`)), delay);
    }
  }

  /** Номер собеседника личного чата, в том числе чата с LID вместо номера. */
  private async phoneOf(sock: WASocket, key: WAMessage["key"]): Promise<string | null> {
    const jid = key.remoteJid ?? "";
    if (!isPnUser(jid) && !isLidUser(jid)) return null; // группы, рассылки, каналы
    const direct = phoneOfJid(jid) ?? phoneOfJid(key.remoteJidAlt);
    if (direct) return direct;
    if (!isLidUser(jid)) return null;
    return phoneOfJid(await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => null));
  }

  private async onMessage(sock: WASocket, m: WAMessage) {
    if (sock !== this.sock) return;
    const phone = await this.phoneOf(sock, m.key);
    if (!phone) return; // группы, рассылки, каналы
    const content = normalizeMessageContent(m.message) as WaContent | undefined;
    const parsed = parse(content);
    if (!parsed) return;
    const at = tsOf(m.messageTimestamp);
    if (parsed.type === "delete") this.opts.emit({ type: "delete", phone, id: parsed.target, at });
    else if (parsed.type === "edit") this.opts.emit({ type: "edit", phone, id: parsed.target, kind: parsed.kind, text: parsed.text, at });
    else {
      const name = !m.key.fromMe && typeof m.pushName === "string" ? m.pushName.trim().slice(0, 60) : "";
      const secs = !m.key.fromMe ? voiceSeconds(content) : null;
      this.opts.emit({ type: "message", phone, id: m.key.id ?? "", from_me: !!m.key.fromMe, kind: parsed.kind, text: parsed.text, at,
        ...(name ? { name } : {}), ...(secs !== null ? { seconds: secs } : {}) });
      // Голосовое собеседника: скачиваем запись и отдаём серверу на расшифровку (после самого сообщения)
      const media = !m.key.fromMe && m.key.id ? voiceMedia(content) : null;
      if (media) await this.sendAudio(sock, m, phone, media.seconds);
    }
  }

  private async sendAudio(sock: WASocket, m: WAMessage, phone: string, seconds: number | null) {
    let data: Buffer;
    try {
      data = await downloadMediaMessage(m, "buffer", {}, { logger: quiet as never, reuploadRequest: sock.updateMediaMessage });
    } catch (err) {
      console.warn(`whatsapp: голосовое не скачать: ${(err as Error).message.replace(/\d{6,}/g, "…")}`);
      return;
    }
    if (!data.length || data.length > AUDIO_MAX_BYTES) return;
    this.opts.emit({ type: "audio", phone, id: m.key.id ?? "", ...(seconds !== null ? { seconds } : {}), data: data.toString("base64") });
  }

  /** Ограничение номера и квота новых чатов. Ошибку запроса не считаем ограничением. */
  async refreshLimits(): Promise<void> {
    const sock = this.sock;
    if (!sock || this.state !== "open") return;
    try {
      await sock.fetchAccountReachoutTimelock(); // ответ приходит событием connection.update
    } catch (err) {
      console.warn(`whatsapp: ограничение не узнать: ${(err as Error).message}`);
    }
    try {
      const c = await sock.fetchNewChatMessageCap();
      this.quota = {
        ...(typeof c?.total_quota === "number" ? { total: c.total_quota } : {}),
        ...(typeof c?.used_quota === "number" ? { used: c.used_quota } : {}),
        ...(seconds(c?.cycle_end_timestamp) ? { ends: seconds(c?.cycle_end_timestamp)! } : {}),
        ...(typeof c?.capping_status === "string" ? { status: c.capping_status } : {}),
        at: iso(Date.now()),
      };
    } catch (err) {
      console.warn(`whatsapp: квоту не узнать: ${(err as Error).message}`);
    }
    this.opts.emit({ type: "limits", restricted: this.restricted, quota: this.quota });
  }

  /**
   * Отправить текст. firstMessage — первое сообщение в новый чат: тогда перед отправкой заново
   * спрашиваем ограничение и квоту и не пишем, если WhatsApp ограничил номер или квота кончилась.
   */
  async send(phone: string, text: string, firstMessage: boolean): Promise<{ id: string }> {
    const sock = this.sock;
    if (!sock || this.state !== "open") throw new WaError("not_connected", "WhatsApp не подключён");
    if (firstMessage) await this.refreshLimits();
    if (this.restricted.active) throw new WaError("restricted", `WhatsApp ограничил номер${this.restricted.ends ? ` до ${this.restricted.ends}` : ""}`);
    if (firstMessage && quotaSpent(this.quota)) {
      throw new WaError("quota", "WhatsApp: квота новых чатов на этот цикл кончилась");
    }
    const [found] = (await sock.onWhatsApp(`${phone}@s.whatsapp.net`)) ?? [];
    if (!found?.exists) throw new WaError("not_on_whatsapp", "номера нет в WhatsApp");
    let sent: WAMessage | undefined;
    try {
      await sock.sendPresenceUpdate("composing", found.jid).catch(() => undefined);
      await sleep((this.opts.typing ?? typingMs)(text));
      await sock.sendPresenceUpdate("paused", found.jid).catch(() => undefined);
      sent = await sock.sendMessage(found.jid, { text });
    } catch (err) {
      throw new WaError("failed", (err as Error).message.replace(/\d{6,}/g, "…"));
    } finally {
      // Не «в сети»: иначе телефон Мираса перестаёт показывать уведомления
      await sock.sendPresenceUpdate("unavailable").catch(() => undefined);
    }
    const id = sent?.key.id ?? "";
    if (!id) throw new WaError("failed", "WhatsApp не вернул номер сообщения");
    return { id };
  }

  /** Отвязать устройство (как «Выйти» в WhatsApp Web) и стереть ключи. */
  async logout(): Promise<void> {
    const sock = this.sock;
    this.pairing = false;
    if (sock && this.state === "open") await sock.logout().catch(() => undefined);
    this.stopSocket();
    this.wipe();
    this.setState("idle", "устройство отвязано");
  }

  stop() {
    this.stopSocket();
  }
}
