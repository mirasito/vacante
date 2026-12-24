// WhatsApp Мираса на сервере (Мирас 09.12: «ватсапп на сервер подключили и тебя, чтобы ты там отвечал», выбрал
// «Без API, мой номер»). Сам WhatsApp держит служба vacante-wa (server/wa): она привязана к его номеру как ещё одно
// устройство и передаёт сюда сообщения всех личных чатов (Мирас 09.12: «читай все чаты и отвечай везде где пишут,
// все это официально твой аккаунт теперь»).
//
// Здесь:
// - чаты (миграция 0037_whatsapp.sql): работодатели, которым vacante написал сам, и все, кто написал на номер;
// - очередь первых писем: не больше DAILY в день, с 10:00 до 20:00 по Астане, со случайной паузой 20–40 минут
//   (Мирас 08.12: «уменьшим рассылку до 20 человек в день … с интервалами», 09.12: «рандомные интервалы»). Ограничил WhatsApp номер или
//   письмо не ушло — рассылка встаёт на паузу, Мирасу приходит сообщение; снять паузу может только человек;
// - ответы работодателей ассистенту раз в час вместе с чатами @manager_vacante (business.ts, workflow chats.yml);
// - QR-код для привязки и важные события — Мирасу в чат @manager_vacante с ботом.
import { createHmac } from "node:crypto";

import type { Ctx } from "./app.ts";
import { adminGuard, bearer, internalGuard, sameKey } from "./auth.ts";
import { langOf } from "./business-faq.ts";
import { tx } from "./db.ts";
import { cabinetKey } from "./employer-cabinet.ts";
import { HttpError, route, type Route } from "./http.ts";
import { open, serverKey, type Sealed } from "./seal.ts";
import { iso } from "./seekers.ts";
import { MAX_BYTES, transcriptField, VOICE_KINDS } from "./voice.ts";
import { localDayStart, OFFSET_MS } from "./time.ts";

/** Общий ключ сервера и службы vacante-wa: считается из токена бота, выкладка кладёт его службе в /etc/vacante/wa.env. */
export const waKey = (botToken: string) => createHmac("sha256", botToken).update("vacante-wa").digest("hex");

/** Сколько первых писем в день и в какие часы (по Астане, минуты от полуночи). */
export const DAILY = 20;
export const WINDOW_START = 10 * 60;
export const WINDOW_END = 20 * 60;
/** Пауза между первыми письмами. */
export const GAP_MIN_MS = 20 * 60_000;
export const GAP_MAX_MS = 40 * 60_000;
/** На сообщения старше суток ассистент уже не отвечает. */
export const REPLY_WINDOW_MS = 24 * 3_600_000;
/** Второе письмо в наш чат без ответа — не раньше, чем через трое суток после нашего последнего. */
export const FOLLOWUP_AFTER_MS = 3 * 24 * 3_600_000;
const TEXT_LIMIT = 1500;
/** Событие службы с записью голосового: base64 от MAX_BYTES (voice.ts) и немного на поля. */
const WA_EVENT_LIMIT = Math.ceil((MAX_BYTES * 4) / 3) + 64 * 1024;
const AGENT_NOTE = { ru: "🤖 Ответ ассистента vacante.kz", kk: "🤖 vacante.kz ассистентінің жауабы" } as const;

/** «Нет» на наше письмо: больше первыми не пишем, отвечать не нужно. */
const STOP = /^\s*(?:нет|не\s+надо|не\s+нужно|не\s+интересно|неактуально|не\s+актуально|не\s+пишите|не\s+беспокойте|стоп|stop|отпишите|жоқ|керек\s+емес|қажет\s+емес)[\s.!,)]*$/i;

export type WaState = "idle" | "pairing" | "connecting" | "open" | "stopped" | "unknown";

export interface WaStatus {
  state: WaState;
  reason?: string;
  since?: string;
  me?: string;
  restricted?: { active: boolean; ends?: string; kind?: string };
  quota?: { total?: number; used?: number; ends?: string; status?: string } | null;
  chats?: number;
}

export class WaSendError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Служба vacante-wa на 127.0.0.1. */
export interface WaService {
  status(): Promise<WaStatus>;
  pair(): Promise<WaStatus>;
  logout(): Promise<WaStatus>;
  limits(): Promise<WaStatus>;
  send(phone: string, text: string, first: boolean): Promise<{ id: string }>;
}

export function httpWaService(url: string, key: string, fetchImpl: typeof fetch = fetch): WaService {
  const base = url.replace(/\/$/, "");
  async function call<T>(method: string, path: string, body?: unknown, timeout = 20_000): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new WaSendError("not_connected", "служба WhatsApp не отвечает");
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string } & T;
    if (!res.ok) throw new WaSendError(data.error ?? "failed", data.message ?? data.error ?? `служба ответила ${res.status}`);
    return data;
  }
  return {
    status: () => call<WaStatus>("GET", "/status").catch((err: WaSendError): WaStatus => ({ state: "unknown", reason: err.message })),
    pair: () => call<WaStatus>("POST", "/pair", {}),
    logout: () => call<WaStatus>("POST", "/logout", {}),
    limits: () => call<WaStatus>("POST", "/limits", {}),
    send: (phone, text, first) => call<{ id: string }>("POST", "/send", { phone, text, first }, 60_000),
  };
}

/** Номер в виде сервера: только цифры, казахстанский 8… → 7…. */
export function waPhone(raw: string | null | undefined): string | null {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) digits = `7${digits.slice(1)}`;
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

/** Минуты от полуночи по Астане. */
const localMinutes = (ms: number) => {
  const d = new Date(ms + OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

/** Наше первое письмо для ассистента: без строк с кандидатами (там имена и телефоны соискателей). */
export function outreachForAgent(text: string): string {
  return text
    .split("\n")
    .map((line) => (/^\s*•/.test(line) ? "• [кандидат]" : line))
    .join("\n");
}

/** Номера телефонов, почта, ИИН и карты вырезаны (как в чатах @manager_vacante). */
export function redactWa(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[почта]")
    .replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, "[карта]")
    .replace(/\b\d{12}\b/g, "[ИИН/БИН]")
    .replace(/(?:\+?[78])[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b/g, "[телефон]");
}

interface ChatRow {
  id: number;
  phone: string;
  employer_id: number | null;
  label: string;
  vacancies: string;
  lang: string | null;
  created_at: string;
  last_at: string;
  last_in_at: string | null;
  last_owner_at: string | null;
  waiting: number;
  agent_at: string | null;
  stopped_at: string | null;
}

export type WaEvent =
  | { type: "state"; state: WaState; reason?: string; me?: string }
  | { type: "qr"; png: string; n: number }
  | { type: "limits"; restricted?: WaStatus["restricted"]; quota?: WaStatus["quota"] }
  | { type: "message"; phone: string; id: string; from_me?: boolean; kind?: string; text?: string; at?: string; name?: string; seconds?: number }
  | { type: "edit"; phone: string; id: string; kind?: string; text?: string; at?: string }
  | { type: "delete"; phone: string; id: string; at?: string }
  // Запись голосового, аудио или кружка к уже присланному сообщению id: служба скачала её сама, data — base64
  | { type: "audio"; phone: string; id: string; seconds?: number; data: string };

/** Письма в очередь и чаты, начатые раньше вручную (workflow «WhatsApp», запечатано ключом сервера). */
export interface QueueBox {
  /** Новые первые письма: номер — из объявления этой вакансии (сервер сверяет с контактами вакансии). */
  messages?: { vacancy?: unknown; phone?: unknown; text?: unknown; label?: unknown }[];
  /** Чаты, которые начали раньше из WhatsApp Web: сервер находит номер по вакансии сам. */
  contacted?: { vacancy?: unknown; at?: unknown; label?: unknown; stop?: unknown }[];
  /** Отменить письма, которые ещё не ушли (all — все). */
  cancel?: unknown;
  /**
   * Письма не по объявлению (Мирас 24.12: брошенные вакансии в боте и компании из списка на обзвон), те же 20 в день.
   * Без followup — первое письмо на номер из карточки 2ГИС или из текста вакансии в боте, если с этим номером ещё
   * не переписывались. С followup — второе письмо в наш чат по вакансии (номер сервер берёт из объявления), где нам
   * не ответили, не раньше FOLLOWUP_AFTER_MS после нашего письма. ref — откуда письмо (bot-58, call-wefind), для журнала.
   */
  direct?: { ref?: unknown; phone?: unknown; vacancy?: unknown; text?: unknown; label?: unknown; followup?: unknown }[];
}

export function createWhatsApp(ctx: Ctx, service: WaService) {
  const db = ctx.db;
  const own = serverKey(ctx.config.botToken);
  let busy = false;

  const getState = (key: string): string | null =>
    (db.prepare("SELECT value FROM wa_state WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  const setState = (key: string, value: string | null) => {
    if (value === null) db.prepare("DELETE FROM wa_state WHERE key = ?").run(key);
    else db.prepare("INSERT INTO wa_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  };
  const chatByPhone = db.prepare("SELECT * FROM wa_chats WHERE phone = ?");
  // Чат начали мы (письмо из очереди или вручную из WhatsApp Web): «нет» в нём — отказ от наших писем
  const weWroteFirst = db.prepare("SELECT 1 FROM wa_messages WHERE chat_ref = ? AND author IN ('outreach', 'note') LIMIT 1");
  // Ответил работодатель или Мирас написал сам с телефона: второе письмо из очереди уже не к месту
  const hasReply = db.prepare("SELECT 1 FROM wa_messages WHERE chat_ref = ? AND author IN ('client', 'owner') LIMIT 1");
  const chatById = db.prepare("SELECT * FROM wa_chats WHERE id = ?");
  const vacancyTitle = db.prepare("SELECT title FROM employer_vacancies WHERE id = ?");
  const titleOf = (id: string) => (vacancyTitle.get(id) as { title: string } | undefined)?.title ?? null;

  // ——— Мирасу в Telegram: чат @manager_vacante с ботом (как пересылка писем работодателей, botchats.ts)
  function ownerChat(): number | null {
    const row = db.prepare("SELECT owner_chat FROM biz_connections WHERE enabled = 1 AND owner_chat IS NOT NULL ORDER BY updated_at DESC LIMIT 1")
      .get() as { owner_chat: number } | undefined;
    return row?.owner_chat ?? null;
  }

  async function notify(text: string): Promise<void> {
    const chat = ownerChat();
    if (!chat) {
      console.warn(`whatsapp: некому сообщить: ${text.slice(0, 80)}`);
      return;
    }
    await ctx.bot.call("sendMessage", { chat_id: chat, text, link_preview_options: { is_disabled: true } })
      .catch((err) => console.warn(`whatsapp: сообщение Мирасу: ${(err as Error).message}`));
  }

  /** QR-код картинкой: первый новым сообщением, следующие заменяют картинку в нём же. */
  async function sendQr(png: Buffer, n: number): Promise<void> {
    const chat = ownerChat();
    if (!chat) {
      console.warn("whatsapp: QR-код некому показать: @manager_vacante не подключён к боту");
      return;
    }
    const caption = [
      "Привязка WhatsApp к серверу vacante.kz.",
      "На телефоне: WhatsApp → Настройки (⋮) → Связанные устройства → Привязка устройства, и наведите камеру на этот код.",
      `Код меняется каждые 20 секунд (${n} из 6). Сервер будет читать только чаты с работодателями, которым мы писали.`,
    ].join("\n\n");
    const prev = Number(getState("qr_message") ?? 0);
    const form = new FormData();
    form.set("chat_id", String(chat));
    let method = "sendPhoto";
    if (n > 1 && prev > 0) {
      method = "editMessageMedia";
      form.set("message_id", String(prev));
      form.set("media", JSON.stringify({ type: "photo", media: "attach://qr", caption }));
      form.set("qr", new Blob([new Uint8Array(png)], { type: "image/png" }), "qr.png");
    } else {
      form.set("caption", caption);
      form.set("photo", new Blob([new Uint8Array(png)], { type: "image/png" }), "qr.png");
    }
    try {
      const res = await ctx.bot.fetch(`https://api.telegram.org/bot${ctx.bot.token}/${method}`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      const data = (await res.json()) as { ok?: boolean; result?: { message_id?: number }; description?: string };
      if (!data.ok) throw new Error(data.description ?? `Telegram ответил ${res.status}`);
      if (method === "sendPhoto" && data.result?.message_id) setState("qr_message", String(data.result.message_id));
    } catch (err) {
      console.warn(`whatsapp: QR-код: ${(err as Error).message}`);
    }
  }

  async function dropQr(): Promise<void> {
    const prev = Number(getState("qr_message") ?? 0);
    const chat = ownerChat();
    setState("qr_message", null);
    if (prev > 0 && chat) await ctx.bot.call("deleteMessage", { chat_id: chat, message_id: prev }).catch(() => undefined);
  }

  function pause(reason: string) {
    setState("paused", "1");
    setState("pause_reason", reason);
  }

  // ——— События службы
  /** Новое сообщение → его id; null, если такое уже записано. */
  function upsertMessage(chat: ChatRow, id: string, author: string, kind: string, text: string, at: string): number | null {
    const row = db.prepare(
      `INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (chat_ref, wa_id) DO NOTHING RETURNING id`,
    ).get(chat.id, id, author, kind, text.slice(0, 4000), at) as { id: number } | undefined;
    return row ? row.id : null;
  }

  async function event(ev: WaEvent): Promise<void> {
    const now = ctx.now();
    const at = (v: string | undefined) => {
      const t = Date.parse(v ?? "");
      return iso(Number.isFinite(t) && t <= now + 60_000 ? t : now);
    };
    if (ev.type === "state") {
      const before = getState("state");
      setState("state", ev.state);
      setState("state_reason", ev.reason ?? "");
      // «Подключён» и «отключился» — по одному разу: при переподключениях после выкладки Мирасу не пишем
      const linked = getState("linked") === "1";
      if (ev.state === "open") {
        await dropQr();
        if (!linked) {
          setState("linked", "1");
          await notify(`✅ WhatsApp подключён к серверу vacante.kz${ev.me ? ` (номер …${ev.me})` : ""}. Читаю личные чаты и отвечаю в них; группы и каналы сервер не видит.`);
        }
      } else if (ev.state === "idle") {
        if (linked) {
          setState("linked", null);
          await notify(`⚠️ WhatsApp отключился от сервера: ${ev.reason || "устройство отвязано"}. Рассылка и ответы в WhatsApp не идут, пока номер не привяжут снова.`);
        } else if (before === "pairing") {
          await dropQr();
          if (ev.reason) await notify(`WhatsApp не привязан: ${ev.reason}. Напишите, когда будете у телефона, пришлю новый код.`);
        }
      } else if (ev.state === "stopped" && before !== "stopped") {
        pause(ev.reason ?? "служба остановлена");
        await notify(`⛔ WhatsApp: ${ev.reason ?? "служба остановилась"}. Рассылку остановил.`);
      }
      return;
    }
    if (ev.type === "qr") {
      const png = Buffer.from(String(ev.png ?? ""), "base64");
      if (png.length > 100 && png.length < 2_000_000) await sendQr(png, Number(ev.n) || 1);
      return;
    }
    if (ev.type === "limits") {
      const was = JSON.parse(getState("restricted") ?? "{}") as { active?: boolean };
      if (ev.restricted) setState("restricted", JSON.stringify(ev.restricted));
      if (ev.quota !== undefined) setState("quota", JSON.stringify(ev.quota));
      if (ev.restricted?.active && !was.active) {
        const until = ev.restricted.ends ? ` до ${new Date(Date.parse(ev.restricted.ends) + OFFSET_MS).toISOString().slice(0, 16).replace("T", " ")} по Астане` : "";
        pause(`WhatsApp ограничил номер${until}`);
        await notify(`⛔ WhatsApp ограничил номер${until}: новые чаты начинать нельзя. Рассылку остановил, ответы в уже начатых чатах идут. Включу рассылку снова только по вашему слову.`);
      }
      return;
    }
    const phone = waPhone(ev.phone);
    let chat = phone ? (chatByPhone.get(phone) as ChatRow | undefined) : undefined;
    // Новый собеседник: Мирас отдал номер целиком, поэтому чат заводим на первое же сообщение (имя — из профиля WhatsApp)
    if (!chat && phone && ev.id && ev.type === "message") {
      const name = typeof ev.name === "string" ? ev.name.replace(/\s+/g, " ").trim().slice(0, 60) : "";
      const when = at(ev.at);
      chat = db.prepare("INSERT INTO wa_chats (phone, label, vacancies, created_at, last_at) VALUES (?, ?, '[]', ?, ?) RETURNING *")
        .get(phone, name, when, when) as unknown as ChatRow;
    }
    if (!chat || !ev.id) return;
    if (ev.type === "audio") {
      // Расшифровываем только то, что прислал собеседник: свои голосовые Мирас знает и так
      const msg = db.prepare("SELECT id, kind FROM wa_messages WHERE chat_ref = ? AND wa_id = ? AND author = 'client' AND deleted_at IS NULL")
        .get(chat.id, ev.id) as { id: number; kind: string } | undefined;
      const bytes = Buffer.from(String(ev.data ?? ""), "base64");
      if (msg && VOICE_KINDS.has(msg.kind) && bytes.length && bytes.length <= MAX_BYTES) {
        ctx.voice?.fromBytes({ source: "wa", messageRef: msg.id, chatRef: chat.id, kind: msg.kind, seconds: ev.seconds, bytes });
      }
      return;
    }
    if (ev.type === "delete") {
      db.prepare("UPDATE wa_messages SET text = '', transcript = NULL, deleted_at = ? WHERE chat_ref = ? AND wa_id = ?").run(at(ev.at), chat.id, ev.id);
      return;
    }
    const kind = typeof ev.kind === "string" && /^[a-z_]{1,20}$/.test(ev.kind) ? ev.kind : "text";
    const text = String(ev.text ?? "").slice(0, 4000);
    if (ev.type === "edit") {
      db.prepare("UPDATE wa_messages SET text = ?, kind = ?, edited_at = ? WHERE chat_ref = ? AND wa_id = ? AND deleted_at IS NULL")
        .run(text, kind, at(ev.at), chat.id, ev.id);
      return;
    }
    const when = at(ev.at);
    // Наше письмо или ответ ассистента приходят обратно от службы с тем же номером: запись уже есть
    const messageRef = upsertMessage(chat, ev.id, ev.from_me ? "owner" : "client", kind, text, when);
    if (messageRef === null) return;
    if (ev.from_me) {
      db.prepare("UPDATE wa_chats SET last_at = max(last_at, ?), last_owner_at = ?, waiting = 0 WHERE id = ?").run(when, when, chat.id);
      return;
    }
    // Голосовое собеседника: запись служба пришлёт следом событием «audio», а разговор подождёт её уже сейчас
    if (VOICE_KINDS.has(kind)) ctx.voice?.expect({ source: "wa", messageRef, chatRef: chat.id, kind, seconds: ev.seconds });
    const lang = text ? langOf(text) : chat.lang;
    if (kind === "text" && STOP.test(text) && weWroteFirst.get(chat.id)) {
      // «Нет» на наше письмо: как обещали, больше не пишем, и отвечать на него не нужно
      tx(db, () => {
        db.prepare("UPDATE wa_chats SET last_at = max(last_at, ?), last_in_at = ?, waiting = 0, lang = ?, stopped_at = coalesce(stopped_at, ?) WHERE id = ?")
          .run(when, when, lang, when, chat.id);
        db.prepare("UPDATE wa_outbox SET status = 'cancelled', error = 'ответил «нет»' WHERE chat_ref = ? AND status = 'queued'").run(chat.id);
      });
      return;
    }
    db.prepare("UPDATE wa_chats SET last_at = max(last_at, ?), last_in_at = ?, waiting = 1, lang = ? WHERE id = ?").run(when, when, lang, chat.id);
  }

  // ——— Очередь первых писем
  const contactOf = db.prepare("SELECT whatsapp, phone FROM vacancy_contacts WHERE vacancy_id = ?");
  const employerOf = db.prepare(
    `SELECT e.id AS employer_id, e.name AS name FROM employer_vacancies v JOIN venues p ON p.id = v.venue_id
     JOIN employers e ON e.id = p.employer_id WHERE v.id = ?`,
  );

  function ensureChat(phone: string, vacancy: string, label: string, now: number): ChatRow {
    const emp = employerOf.get(vacancy) as { employer_id: number; name: string } | undefined;
    const existing = chatByPhone.get(phone) as ChatRow | undefined;
    if (existing) {
      const list = JSON.parse(existing.vacancies || "[]") as string[];
      if (!list.includes(vacancy)) list.push(vacancy);
      db.prepare("UPDATE wa_chats SET vacancies = ?, employer_id = coalesce(employer_id, ?), label = CASE WHEN label = '' THEN ? ELSE label END WHERE id = ?")
        .run(JSON.stringify(list.slice(-20)), emp?.employer_id ?? null, emp?.name ?? label, existing.id);
      return chatById.get(existing.id) as unknown as ChatRow;
    }
    return db.prepare(
      `INSERT INTO wa_chats (phone, employer_id, label, vacancies, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    ).get(phone, emp?.employer_id ?? null, emp?.name ?? label, JSON.stringify([vacancy]), iso(now), iso(now)) as unknown as ChatRow;
  }

  function queue(box: Sealed) {
    let data: QueueBox;
    try {
      data = open<QueueBox>(box, own);
    } catch {
      throw new HttpError(400, "Письмо не открылось: запечатайте его ключом сервера");
    }
    const now = ctx.now();
    const results: { item: string; status: string; reason?: string }[] = [];
    const hasMessages = db.prepare("SELECT 1 FROM wa_messages WHERE chat_ref = ? LIMIT 1");
    const hasQueued = db.prepare("SELECT 1 FROM wa_outbox WHERE chat_ref = ? AND status = 'queued' LIMIT 1");
    const lastOurs = db.prepare("SELECT max(at) AS at FROM wa_messages WHERE chat_ref = ? AND author IN ('outreach', 'note', 'agent')");
    tx(db, () => {
      if (data.cancel === "all") {
        const { changes } = db.prepare("UPDATE wa_outbox SET status = 'cancelled', error = 'отменили' WHERE status = 'queued'").run();
        results.push({ item: "cancel", status: `cancelled ${Number(changes)}` });
      }
      for (const c of (data.contacted ?? []).slice(0, 500)) {
        const vacancy = String(c.vacancy ?? "");
        const contact = contactOf.get(vacancy) as { whatsapp: string | null; phone: string | null } | undefined;
        const phone = waPhone(contact?.whatsapp) ?? waPhone(contact?.phone);
        if (!phone) {
          results.push({ item: vacancy, status: "skipped", reason: "у вакансии нет номера" });
          continue;
        }
        const t = Date.parse(String(c.at ?? ""));
        const when = iso(Number.isFinite(t) ? t : now);
        const chat = ensureChat(phone, vacancy, String(c.label ?? "").slice(0, 120), now);
        upsertMessage(chat, `note-${vacancy}`, "note", "text",
          "Наше первое письмо ушло вручную из WhatsApp Web: вакансия на vacante.kz, сколько нажали «Позвонить» и «WhatsApp», кто откликнулся, ссылка на кабинет работодателя и сводку в Telegram, тариф «Про» 4 000 ₸ на 14 дней, «если неактуально, ответьте «нет»».",
          when);
        if (c.stop === true) db.prepare("UPDATE wa_chats SET stopped_at = coalesce(stopped_at, ?), waiting = 0 WHERE id = ?").run(when, chat.id);
        results.push({ item: vacancy, status: c.stop === true ? "stopped" : "known" });
      }
      for (const m of (data.messages ?? []).slice(0, 100)) {
        const vacancy = String(m.vacancy ?? "");
        const phone = waPhone(String(m.phone ?? ""));
        const text = typeof m.text === "string" ? m.text.trim() : "";
        const skip = (reason: string) => results.push({ item: vacancy, status: "skipped", reason });
        if (!phone || !text || text.length > 4000) { skip("нет номера или текста"); continue; }
        const contact = contactOf.get(vacancy) as { whatsapp: string | null; phone: string | null } | undefined;
        // Пишем только на номер из объявления этой же вакансии
        if (!contact || (waPhone(contact.whatsapp) !== phone && waPhone(contact.phone) !== phone)) { skip("номер не из объявления этой вакансии"); continue; }
        const existing = chatByPhone.get(phone) as ChatRow | undefined;
        if (existing?.stopped_at) { skip("просил не писать"); continue; }
        if (existing && (hasMessages.get(existing.id) || hasQueued.get(existing.id))) { skip("этому номеру уже писали"); continue; }
        const chat = ensureChat(phone, vacancy, String(m.label ?? "").slice(0, 120), now);
        db.prepare("INSERT INTO wa_outbox (chat_ref, text, created_at) VALUES (?, ?, ?)").run(chat.id, text, iso(now));
        results.push({ item: vacancy, status: "queued" });
      }
      for (const d of (data.direct ?? []).slice(0, 100)) {
        const ref = String(d.ref ?? "").trim().slice(0, 60);
        const text = typeof d.text === "string" ? d.text.trim() : "";
        const label = String(d.label ?? "").trim().slice(0, 120);
        const skip = (reason: string) => results.push({ item: ref, status: "skipped", reason });
        if (!ref || !label || !text || text.length > 4000) { skip("нет ref, названия или текста"); continue; }
        if (d.followup === true) {
          const contact = contactOf.get(String(d.vacancy ?? "")) as { whatsapp: string | null; phone: string | null } | undefined;
          const phone = waPhone(contact?.whatsapp) ?? waPhone(contact?.phone);
          const chat = phone ? (chatByPhone.get(phone) as ChatRow | undefined) : undefined;
          if (!chat || !weWroteFirst.get(chat.id)) { skip("по этой вакансии мы ещё не писали"); continue; }
          if (chat.stopped_at) { skip("просил не писать"); continue; }
          if (hasReply.get(chat.id)) { skip("уже ответили, разговор ведёт ассистент"); continue; }
          if (hasQueued.get(chat.id)) { skip("письмо уже в очереди"); continue; }
          const last = (lastOurs.get(chat.id) as { at: string | null } | undefined)?.at;
          if (last && now - Date.parse(last) < FOLLOWUP_AFTER_MS) { skip("наше письмо было меньше трёх дней назад"); continue; }
          db.prepare("INSERT INTO wa_outbox (chat_ref, text, created_at, kind) VALUES (?, ?, ?, 'followup')").run(chat.id, text, iso(now));
          results.push({ item: ref, status: "queued" });
          continue;
        }
        const phone = waPhone(String(d.phone ?? ""));
        if (!phone) { skip("нет номера"); continue; }
        const existing = chatByPhone.get(phone) as ChatRow | undefined;
        if (existing?.stopped_at) { skip("просил не писать"); continue; }
        if (existing && (hasMessages.get(existing.id) || hasQueued.get(existing.id))) { skip("этому номеру уже писали"); continue; }
        const chat = existing ?? (db.prepare(
          "INSERT INTO wa_chats (phone, label, created_at, last_at) VALUES (?, ?, ?, ?) RETURNING *",
        ).get(phone, label, iso(now), iso(now)) as unknown as ChatRow);
        if (!chat.label) db.prepare("UPDATE wa_chats SET label = ? WHERE id = ?").run(label, chat.id);
        db.prepare("INSERT INTO wa_outbox (chat_ref, text, created_at) VALUES (?, ?, ?)").run(chat.id, text, iso(now));
        results.push({ item: ref, status: "queued" });
      }
    });
    return results;
  }

  /** Следующее письмо из очереди, если пора. Возвращает, что сделали (для журнала и тестов). */
  async function tick(): Promise<string> {
    if (busy) return "busy";
    const now = ctx.now();
    if (getState("paused") === "1") return "paused";
    const minutes = localMinutes(now);
    if (minutes < WINDOW_START || minutes >= WINDOW_END) return "night";
    const sentToday = Number((db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE status = 'sent' AND sent_at >= ?")
      .get(iso(localDayStart(now))) as { n: number }).n);
    if (sentToday >= DAILY) return "daily";
    const nextAt = Date.parse(getState("next_at") ?? "");
    if (Number.isFinite(nextAt) && now < nextAt) return "wait";
    const job = db.prepare(
      `SELECT o.id, o.text, o.kind, c.id AS chat_id, c.phone, c.stopped_at FROM wa_outbox o JOIN wa_chats c ON c.id = o.chat_ref
       WHERE o.status = 'queued' ORDER BY o.id LIMIT 1`,
    ).get() as { id: number; text: string; kind: string; chat_id: number; phone: string; stopped_at: string | null } | undefined;
    if (!job) return "empty";
    const fail = (status: "failed" | "cancelled", error: string) =>
      db.prepare("UPDATE wa_outbox SET status = ?, error = ? WHERE id = ?").run(status, error, job.id);
    const followup = job.kind === "followup";
    // Пока письмо ждало, работодатель или Мирас могли написать сами: тогда первое письмо уже не первое,
    // а второе (followup) не нужно, если нам ответили
    if (job.stopped_at) { fail("cancelled", "просил не писать"); return "cancelled"; }
    if (followup ? hasReply.get(job.chat_id) : db.prepare("SELECT 1 FROM wa_messages WHERE chat_ref = ? LIMIT 1").get(job.chat_id)) {
      fail("cancelled", followup ? "уже ответили" : "чат уже начат");
      return "cancelled";
    }
    busy = true;
    try {
      const sent = await service.send(job.phone, job.text, !followup);
      const done = iso(ctx.now());
      tx(db, () => {
        db.prepare("UPDATE wa_outbox SET status = 'sent', sent_at = ?, error = NULL WHERE id = ?").run(done, job.id);
        db.prepare("INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES (?, ?, 'outreach', 'text', ?, ?) ON CONFLICT (chat_ref, wa_id) DO UPDATE SET author = 'outreach'")
          .run(job.chat_id, sent.id, job.text, done);
        db.prepare("UPDATE wa_chats SET last_at = max(last_at, ?) WHERE id = ?").run(done, job.chat_id);
      });
      const gap = GAP_MIN_MS + Math.floor(Math.random() * (GAP_MAX_MS - GAP_MIN_MS));
      setState("next_at", iso(ctx.now() + gap));
      return "sent";
    } catch (err) {
      const e = err instanceof WaSendError ? err : new WaSendError("failed", (err as Error).message);
      if (e.code === "not_on_whatsapp") {
        fail("failed", "номера нет в WhatsApp");
        return "not_on_whatsapp";
      }
      if (e.code === "not_connected") return "offline"; // письмо подождёт, о разрыве Мирасу пишет событие state
      if (e.code === "restricted" || e.code === "quota") {
        pause(e.message);
        await notify(`⛔ ${e.message}. Рассылку остановил, письма в очереди ждут. Включу снова только по вашему слову.`);
        return e.code;
      }
      fail("failed", e.message.slice(0, 300));
      pause(`письмо не ушло: ${e.message.slice(0, 200)}`);
      await notify(`⚠️ Письмо работодателю в WhatsApp не ушло (${e.message.slice(0, 200)}). На всякий случай остановил рассылку, разберусь.`);
      return "failed";
    } finally {
      busy = false;
    }
  }

  // ——— Ассистент: ждущие ответа чаты (их забирает chats.yml вместе с @manager_vacante) и его ответы
  const recent = db.prepare("SELECT author, kind, text, transcript, at FROM wa_messages WHERE chat_ref = ? AND deleted_at IS NULL ORDER BY at DESC, id DESC LIMIT ?");

  function inboxChats(limit: number) {
    const now = ctx.now();
    // Голосовое ещё расшифровывается (voice.ts): разговор подождёт, чтобы ассистент ответил на текст
    const hold = ctx.voice?.notPending("wa", "c.id") ?? { sql: "1", args: [] };
    const rows = db.prepare(
      `SELECT c.* FROM wa_chats c WHERE c.waiting = 1 AND c.last_in_at >= ?
         AND (c.agent_at IS NULL OR c.agent_at < c.last_in_at) AND (c.last_owner_at IS NULL OR c.last_owner_at < c.last_in_at)
         AND ${hold.sql}
       ORDER BY c.last_in_at LIMIT ?`,
    ).all(iso(now - REPLY_WINDOW_MS), ...hold.args, limit) as unknown as ChatRow[];
    return rows.map((c) => {
      // true — работодатель, которому vacante написал первым; false — человек написал на номер сам (кто угодно)
      const first = !!weWroteFirst.get(c.id);
      return {
        conv: `wa-${c.id}`,
        source: "whatsapp",
        employer: c.label || null,
        we_wrote_first: first,
        ...(first ? linksFor(c) : {}),
        lang: c.lang === "kk" ? "kk" : "ru",
        messages: (recent.all(c.id, 12) as { author: string; kind: string; text: string; transcript: string | null; at: string }[]).reverse().map((m) => ({
          from: m.author === "client" ? "client" : m.author === "owner" ? "manager" : m.author === "agent" ? "assistant" : "vacante",
          minutes_ago: Math.max(0, Math.round((now - Date.parse(m.at)) / 60_000)),
          ...(m.kind === "text" ? {} : { kind: m.kind }),
          text: redactWa(m.author === "outreach" ? outreachForAgent(m.text) : m.text).slice(0, TEXT_LIMIT),
          ...transcriptField(m.kind, m.transcript, redactWa, TEXT_LIMIT),
        })),
      };
    });
  }

  /**
   * Ссылки для ответа работодателю, которому мы написали первыми: в первом письме ссылок нет
   * (короткий вопрос), их присылает ассистент, когда работодатель ответил с интересом.
   * links.cabinet — его кабинет (отклики, вакансии), links.pro — оплата «Про» по каждой вакансии из наших писем.
   */
  function linksFor(c: ChatRow) {
    if (c.employer_id == null) return {};
    const key = cabinetKey(ctx.config.botToken, c.employer_id);
    const base = `${ctx.config.profileOrigin}/e/${key}`;
    const ids = (JSON.parse(c.vacancies || "[]") as unknown[]).filter((v): v is string => typeof v === "string").slice(-3);
    return {
      links: {
        cabinet: base,
        pro: ids.map((id) => ({ vacancy: id, title: titleOf(id), url: `${base}/pro/${id}` })),
      },
    };
  }

  async function reply(conv: string, r: { text?: unknown; skip?: unknown; stop?: unknown }) {
    const id = Number(/^wa-(\d+)$/.exec(conv)?.[1] ?? NaN);
    const chat = Number.isSafeInteger(id) ? (chatById.get(id) as ChatRow | undefined) : undefined;
    if (!chat) return { conv, status: "skipped", reason: "нет такого разговора" };
    const now = ctx.now();
    if (r.stop === true) {
      tx(db, () => {
        db.prepare("UPDATE wa_chats SET stopped_at = coalesce(stopped_at, ?) WHERE id = ?").run(iso(now), chat.id);
        db.prepare("UPDATE wa_outbox SET status = 'cancelled', error = 'просил не писать' WHERE chat_ref = ? AND status = 'queued'").run(chat.id);
      });
    }
    if (r.skip === true || (r.stop === true && typeof r.text !== "string")) {
      db.prepare("UPDATE wa_chats SET agent_at = ?, waiting = CASE WHEN ? THEN 0 ELSE waiting END WHERE id = ?").run(iso(now), r.stop === true ? 1 : 0, chat.id);
      return { conv, status: r.stop === true ? "stopped" : "seen" };
    }
    const text = typeof r.text === "string" ? r.text.trim() : "";
    if (!text || text.length > 3000) return { conv, status: "skipped", reason: "пустой или слишком длинный текст" };
    if (!chat.waiting) return { conv, status: "skipped", reason: "уже ответили" };
    if (!chat.last_in_at || now - Date.parse(chat.last_in_at) > REPLY_WINDOW_MS) return { conv, status: "skipped", reason: "работодатель писал больше суток назад" };
    if (chat.last_owner_at && chat.last_owner_at >= chat.last_in_at) return { conv, status: "skipped", reason: "Мирас уже ответил" };
    const full = `${text}\n\n${AGENT_NOTE[chat.lang === "kk" ? "kk" : "ru"]}`;
    let sent: { id: string };
    try {
      sent = await service.send(chat.phone, full, false);
    } catch (err) {
      return { conv, status: "skipped", reason: `WhatsApp: ${(err as Error).message.slice(0, 120)}` };
    }
    const done = iso(ctx.now());
    const fresh = chatById.get(chat.id) as unknown as ChatRow;
    db.prepare("INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES (?, ?, 'agent', 'text', ?, ?) ON CONFLICT (chat_ref, wa_id) DO UPDATE SET author = 'agent'")
      .run(chat.id, sent.id, full, done);
    // Пока ответ уходил, работодатель мог написать ещё: тогда разговор по-прежнему ждёт
    db.prepare("UPDATE wa_chats SET last_at = max(last_at, ?), waiting = CASE WHEN ? THEN 0 ELSE waiting END WHERE id = ?")
      .run(done, fresh.last_in_at === chat.last_in_at ? 1 : 0, chat.id);
    return { conv, status: "sent" };
  }

  /**
   * Сообщение работодателю о его же заказе (Про из кабинета включили или перевод не нашли, cabinet-pro.ts). Только в чат,
   * где переписка уже есть: первым письмом это не уходит, очередь и дневной предел первых писем не трогает.
   * true — ушло.
   */
  async function notice(phone: string, text: string): Promise<boolean> {
    const digits = waPhone(phone);
    const chat = digits ? (chatByPhone.get(digits) as ChatRow | undefined) : undefined;
    if (!chat || !db.prepare("SELECT 1 FROM wa_messages WHERE chat_ref = ? LIMIT 1").get(chat.id)) return false;
    let sent: { id: string };
    try {
      sent = await service.send(chat.phone, text, false);
    } catch (err) {
      console.warn(`whatsapp: сообщение о заказе: ${(err as Error).message}`);
      return false;
    }
    const done = iso(ctx.now());
    db.prepare("INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES (?, ?, 'agent', 'text', ?, ?) ON CONFLICT (chat_ref, wa_id) DO UPDATE SET author = 'agent'")
      .run(chat.id, sent.id, text, done);
    db.prepare("UPDATE wa_chats SET last_at = max(last_at, ?) WHERE id = ?").run(done, chat.id);
    return true;
  }

  // ——— Для workflow «WhatsApp» и админки: без номеров и текстов
  async function overview() {
    const now = ctx.now();
    const wa = await service.status();
    const count = (sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
    return {
      whatsapp: { state: wa.state, reason: wa.reason ?? "", me: wa.me ?? "", restricted: wa.restricted ?? null, quota: wa.quota ?? null },
      paused: getState("paused") === "1",
      pause_reason: getState("pause_reason") ?? "",
      next_at: getState("next_at"),
      daily: DAILY,
      sent_today: count("SELECT COUNT(*) AS n FROM wa_outbox WHERE status = 'sent' AND sent_at >= ?", iso(localDayStart(now))),
      queued: count("SELECT COUNT(*) AS n FROM wa_outbox WHERE status = 'queued'"),
      failed_today: count("SELECT COUNT(*) AS n FROM wa_outbox WHERE status = 'failed' AND created_at >= ?", iso(localDayStart(now) - 86_400_000)),
      chats: count("SELECT COUNT(*) AS n FROM wa_chats"),
      answered: count("SELECT COUNT(*) AS n FROM wa_chats WHERE last_in_at IS NOT NULL"),
      stopped: count("SELECT COUNT(*) AS n FROM wa_chats WHERE stopped_at IS NOT NULL"),
      waiting: count("SELECT COUNT(*) AS n FROM wa_chats WHERE waiting = 1"),
    };
  }

  async function manage(action: string) {
    if (action === "pair") {
      await service.pair();
    } else if (action === "logout") {
      await service.logout();
    } else if (action === "limits") {
      await service.limits();
    } else if (action === "pause") {
      pause("остановили вручную");
    } else if (action === "resume") {
      setState("paused", null);
      setState("pause_reason", null);
      setState("next_at", null);
    } else if (action !== "status") {
      throw new HttpError(400, "action: status, pair, pause, resume, limits или logout");
    }
    return overview();
  }

  return {
    event,
    queue,
    tick,
    inboxChats,
    reply,
    notice,
    overview,
    manage,
    conversations() {
      return db.prepare(
        `SELECT c.id, c.label, c.lang, c.created_at, c.last_at, c.last_in_at, c.waiting, c.stopped_at,
           (SELECT COUNT(*) FROM wa_messages m WHERE m.chat_ref = c.id) AS count
         FROM wa_chats c ORDER BY c.last_at DESC LIMIT 1000`,
      ).all();
    },
    conversation(id: number) {
      const chat = db.prepare("SELECT id, label, lang, vacancies, created_at, last_at, last_in_at, waiting, stopped_at FROM wa_chats WHERE id = ?").get(id);
      if (!chat) throw new HttpError(404, "Нет такого чата");
      const messages = db.prepare("SELECT author, kind, text, transcript, at, edited_at, deleted_at FROM wa_messages WHERE chat_ref = ? ORDER BY at, id LIMIT 3000").all(id);
      return { chat, messages };
    },
  };
}

export type WhatsApp = ReturnType<typeof createWhatsApp>;

/** Рассылка: раз в минуту смотрим, не пора ли следующее письмо. */
export function startWhatsAppOutbox(wa: WhatsApp): () => void {
  const timer = setInterval(() => {
    wa.tick().catch((err) => console.error(`whatsapp: рассылка: ${(err as Error).message}`));
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

export function whatsappRoutes(ctx: Ctx, wa: WhatsApp): Route[] {
  const admin = adminGuard(ctx);
  const internal = internalGuard(ctx);
  const key = waKey(ctx.config.botToken);
  const fromService = (req: Parameters<Route["handler"]>[0]) => {
    if (!sameKey(bearer(req), key)) throw new HttpError(403, "Нет доступа");
  };
  return [
    // Служба vacante-wa: события
    route("POST", "api", "/internal/wa/event", async (req) => {
      fromService(req);
      // Событие «audio» несёт запись голосового (base64), поэтому предел больше обычных 64 КБ
      let ev: WaEvent;
      try {
        ev = JSON.parse((await req.bytes(WA_EVENT_LIMIT)).toString("utf8") || "{}") as WaEvent;
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, "Не JSON");
      }
      if (!ev || typeof ev.type !== "string") throw new HttpError(400, "Нет события");
      await wa.event(ev);
      return { json: { ok: true } };
    }),
    // Workflow «WhatsApp» (whatsapp.yml): состояние, привязка, пауза и очередь писем (запечатано ключом сервера)
    route("POST", "api", "/internal/wa/manage", async (req) => {
      internal(req);
      const body = (await req.json<{ action?: string }>()) ?? {};
      return { json: await wa.manage(String(body.action ?? "status")) };
    }),
    route("POST", "api", "/internal/wa/queue", async (req) => {
      internal(req);
      const body = (await req.json<{ box?: Sealed }>()) ?? {};
      if (!body.box) throw new HttpError(400, "Нет письма");
      return { json: { results: wa.queue(body.box), ...(await wa.overview()) } };
    }),
    // Админка: чаты WhatsApp под паролем админки
    route("GET", "api", "/admin/whatsapp", async (req) => {
      admin(req);
      return { json: { ...(await wa.overview()), chats: wa.conversations() } };
    }),
    route("GET", "api", "/admin/whatsapp/:id", (req) => {
      admin(req);
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, "Нет такого чата");
      return { json: wa.conversation(id) };
    }),
  ];
}
