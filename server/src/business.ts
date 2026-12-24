// Чаты рабочего аккаунта @manager_vacante. Аккаунт подключает бота @vacantekz_bot в Telegram Business →
// Чат-боты, и Telegram присылает боту каждое сообщение своих личных чатов: от собеседника, от владельца
// аккаунта и от самого бота. Бот на Cloudflare передаёт их сюда (/internal/telegram), сервер хранит их
// в Казахстане (миграция 0026_business.sql), на частые вопросы сразу отвечает (business-faq.ts), а
// остальные раз в час отдаёт ассистенту запечатанными (seal.ts, workflow chats.yml) и отправляет его ответы.
//
// Работает только с аккаунтами из BUSINESS_ACCOUNTS (по умолчанию manager_vacante): подключить бота к
// своему аккаунту может любой обладатель Telegram Business, но чужие чаты мы не храним и в них не пишем.
import type { Ctx } from "./app.ts";
import { adminGuard, internalGuard } from "./auth.ts";
import { faqReply, langOf, topicOf, type Lang, type Prices, type Topic } from "./business-faq.ts";
import { HttpError, route, type Route } from "./http.ts";
import { open, publicText, seal, serverKey, type Sealed } from "./seal.ts";
import { iso } from "./seekers.ts";
import { transcriptField } from "./voice.ts";

export interface BizUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface BizChat {
  id: number;
  type: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface BizMessage {
  business_connection_id?: string;
  message_id: number;
  date: number;
  edit_date?: number;
  from?: BizUser;
  chat: BizChat;
  /** Сообщение отправил бот от имени аккаунта. */
  sender_business_bot?: BizUser;
  text?: string;
  caption?: string;
  photo?: unknown[];
  voice?: { file_id?: string; duration?: number };
  audio?: { file_id?: string; duration?: number; title?: string };
  video?: { duration?: number };
  video_note?: { file_id?: string; duration?: number };
  animation?: unknown;
  document?: { file_name?: string };
  sticker?: { emoji?: string };
  contact?: { phone_number?: string; first_name?: string; last_name?: string };
  location?: { latitude: number; longitude: number };
  venue?: { title?: string; address?: string };
  poll?: { question?: string };
}

export interface BizConnection {
  id: string;
  user: BizUser;
  user_chat_id: number;
  date: number;
  is_enabled: boolean;
  /** До Bot API 9.0 право отвечать было полем can_reply, теперь rights.can_reply. */
  can_reply?: boolean;
  rights?: { can_reply?: boolean };
}

export interface BizDeleted {
  business_connection_id: string;
  chat: BizChat;
  message_ids: number[];
}

export interface BizUpdate {
  business_connection?: BizConnection;
  business_message?: BizMessage;
  edited_business_message?: BizMessage;
  deleted_business_messages?: BizDeleted;
  /** Бот добавляет к обновлению свои тарифы (bot/wrangler.toml), автоответ называет их. */
  vacante?: { prices?: Prices | null };
}

export const isBusinessUpdate = (u: object): boolean =>
  "business_connection" in u || "business_message" in u || "edited_business_message" in u || "deleted_business_messages" in u;

type Author = "client" | "owner" | "auto" | "agent" | "bot";

interface ConnRow {
  id: string;
  owner_id: number;
  owner_chat: number | null;
  owner_name: string;
  owner_username: string | null;
  can_reply: number;
  enabled: number;
  updated_at: string;
}

interface ChatRow {
  id: number;
  owner_id: number;
  connection_id: string;
  chat_id: number;
  first_name: string;
  last_name: string | null;
  username: string | null;
  lang: string | null;
  created_at: string;
  last_at: string;
  last_in_at: string | null;
  last_owner_at: string | null;
  last_auto_at: string | null;
  waiting: number;
  agent_at: string | null;
  auto_topics: string;
}

const HOUR = 3_600_000;
/** Владелец писал в чат недавно: автоответ не вмешивается в живой разговор. */
export const OWNER_ACTIVE_MS = 2 * HOUR;
/** На одну тему в одном чате автоответ не чаще раза в сутки. */
export const TOPIC_REPEAT_MS = 24 * HOUR;
/** Telegram даёт боту отвечать в чатах, где собеседник писал за последние 24 часа; берём с запасом. */
export const REPLY_WINDOW_MS = 23 * HOUR;
/** Сколько разговоров и сообщений в каждом отдаём ассистенту за раз. */
export const INBOX_CHATS = 15;
export const INBOX_MESSAGES = 12;
const TEXT_LIMIT = 1500;

/** Что за сообщение и его текст (подпись, имя файла, координаты). */
export function contentOf(m: BizMessage): { kind: string; text: string } {
  const caption = m.caption ?? "";
  if (typeof m.text === "string") return { kind: "text", text: m.text };
  if (m.photo) return { kind: "photo", text: caption };
  if (m.voice) return { kind: "voice", text: caption };
  if (m.video_note) return { kind: "video_note", text: "" };
  if (m.video || m.animation) return { kind: "video", text: caption };
  if (m.audio) return { kind: "audio", text: [m.audio.title, caption].filter(Boolean).join(" ") };
  if (m.document) return { kind: "document", text: [m.document.file_name, caption].filter(Boolean).join(" ") };
  if (m.sticker) return { kind: "sticker", text: m.sticker.emoji ?? "" };
  if (m.contact) {
    const c = m.contact;
    return { kind: "contact", text: [c.first_name, c.last_name, c.phone_number].filter(Boolean).join(" ") };
  }
  if (m.venue) return { kind: "location", text: [m.venue.title, m.venue.address].filter(Boolean).join(", ") };
  if (m.location) return { kind: "location", text: `${m.location.latitude}, ${m.location.longitude}` };
  if (m.poll) return { kind: "other", text: m.poll.question ?? "" };
  return { kind: "other", text: caption };
}

/** Убирает из текста для ассистента номера телефонов, почту, ИИН/БИН и номера карт. */
export function redact(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[почта]")
    .replace(/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, "[карта]")
    .replace(/\b\d{12}\b/g, "[ИИН/БИН]")
    .replace(/(?:\+?[78])[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b/g, "[телефон]");
}

/** Подпись под ответом ассистента: в чатах @manager_vacante и в боте (botchats.ts). */
export const AGENT_NOTE: Record<Lang, string> = {
  ru: "🤖 Ответ ассистента vacante.kz",
  kk: "🤖 vacante.kz ассистентінің жауабы",
};

const CONNECTED = (name: string, canReply: boolean) =>
  `✅ Бот подключён к аккаунту ${name}.\n\nСохраняю все его личные чаты (видно в vacante.kz/admin/ → «Чаты»), ` +
  `на частые вопросы отвечаю сразу, остальные раз в час смотрит ассистент.` +
  (canReply ? "" : "\n\n⚠️ Отвечать мне сейчас нельзя: в Telegram Business → Чат-боты включите право отвечать на сообщения.");
const DISCONNECTED = (name: string) => `Бот отключён от аккаунта ${name}: чаты больше не сохраняются и автоответов нет.`;
const FOREIGN = "Этот бот работает в чатах только у аккаунтов vacante.kz. Ваши чаты он не читает и не хранит, отключите его в Telegram Business → Чат-боты.";

export interface Business {
  handle(update: BizUpdate): Promise<boolean>;
}

export function createBusiness(ctx: Ctx): Business & {
  inbox(agentKey: string): { connected: boolean; count: number; whatsapp: number; bot: number; box: Sealed | null; server_key: string };
  replies(box: Sealed): Promise<{ conv: number | string; status: string; reason?: string }[]>;
  conversations(): unknown;
  conversation(id: number): unknown;
} {
  const db = ctx.db;
  const allowed = new Set(ctx.config.businessAccounts.map((a) => a.toLowerCase().replace(/^@/, "")));
  /** Подключения, которых нет в базе, потому что аккаунт чужой: в Telegram за ними повторно не ходим. */
  const foreign = new Set<string>();
  const own = serverKey(ctx.config.botToken);

  const getConn = db.prepare("SELECT * FROM biz_connections WHERE id = ?");
  const putConn = db.prepare(
    `INSERT INTO biz_connections (id, owner_id, owner_chat, owner_name, owner_username, can_reply, enabled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET owner_id = excluded.owner_id, owner_chat = excluded.owner_chat, owner_name = excluded.owner_name,
       owner_username = excluded.owner_username, can_reply = excluded.can_reply, enabled = excluded.enabled, updated_at = excluded.updated_at`,
  );
  const putChat = db.prepare(
    `INSERT INTO biz_chats (owner_id, connection_id, chat_id, first_name, last_name, username, created_at, last_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (owner_id, chat_id) DO UPDATE SET connection_id = excluded.connection_id,
       first_name = excluded.first_name, last_name = excluded.last_name, username = excluded.username
     RETURNING *`,
  );
  const chatById = db.prepare("SELECT * FROM biz_chats WHERE id = ?");
  const chatOf = db.prepare("SELECT * FROM biz_chats WHERE owner_id = ? AND chat_id = ?");
  const putMessage = db.prepare(
    `INSERT INTO biz_messages (chat_ref, message_id, author, kind, text, at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (chat_ref, message_id) DO NOTHING`,
  );
  // Своё отправленное сообщение пишем с автором auto или agent, даже если Telegram уже прислал его копию как bot
  const putOwnMessage = db.prepare(
    `INSERT INTO biz_messages (chat_ref, message_id, author, kind, text, at) VALUES (?, ?, ?, 'text', ?, ?)
     ON CONFLICT (chat_ref, message_id) DO UPDATE SET author = excluded.author`,
  );
  const editMessage = db.prepare(
    "UPDATE biz_messages SET text = ?, kind = ?, edited_at = ? WHERE chat_ref = ? AND message_id = ? AND deleted_at IS NULL",
  );
  const deleteMessage = db.prepare("UPDATE biz_messages SET text = '', transcript = NULL, deleted_at = ? WHERE chat_ref = ? AND message_id = ?");

  async function connection(id: string | undefined): Promise<ConnRow | null> {
    if (!id || foreign.has(id)) return null;
    const row = getConn.get(id) as ConnRow | undefined;
    if (row) return row.enabled ? row : null;
    // Бота подключили до того, как сервер научился чатам, или обновление о подключении потерялось
    try {
      const c = await ctx.bot.call<BizConnection>("getBusinessConnection", { business_connection_id: id });
      return saveConnection(c);
    } catch (err) {
      console.warn(`getBusinessConnection: ${(err as Error).message}`);
      return null;
    }
  }

  function saveConnection(c: BizConnection): ConnRow | null {
    const username = (c.user.username ?? "").toLowerCase();
    if (!allowed.has(username)) {
      foreign.add(c.id);
      return null;
    }
    foreign.delete(c.id);
    const canReply = (c.rights?.can_reply ?? c.can_reply) ? 1 : 0;
    const name = [c.user.first_name, c.user.last_name].filter(Boolean).join(" ");
    putConn.run(c.id, c.user.id, c.user_chat_id ?? null, name, c.user.username ?? null, canReply, c.is_enabled ? 1 : 0, iso(ctx.now()));
    return c.is_enabled ? (getConn.get(c.id) as unknown as ConnRow) : null;
  }

  async function onConnection(c: BizConnection): Promise<void> {
    const before = getConn.get(c.id) as ConnRow | undefined;
    const row = saveConnection(c);
    const name = c.user.username ? `@${c.user.username}` : c.user.first_name;
    let text: string | null = null;
    if (!allowed.has((c.user.username ?? "").toLowerCase())) text = c.is_enabled ? FOREIGN : null;
    else if (row && (!before || !before.enabled || before.can_reply !== row.can_reply)) text = CONNECTED(name, !!row.can_reply);
    else if (!c.is_enabled && before?.enabled) text = DISCONNECTED(name);
    if (text && c.user_chat_id) {
      // Владелец мог ни разу не открыть бота: тогда Telegram не даст написать, это не страшно
      await ctx.bot.call("sendMessage", { chat_id: c.user_chat_id, text }).catch(() => undefined);
    }
  }

  function chatFor(conn: ConnRow, chat: BizChat, at: string): ChatRow {
    return putChat.get(conn.owner_id, conn.id, chat.id, chat.first_name ?? "", chat.last_name ?? null, chat.username ?? null, at, at) as unknown as ChatRow;
  }

  function topics(row: ChatRow): Record<string, string> {
    try {
      return JSON.parse(row.auto_topics || "{}") as Record<string, string>;
    } catch {
      return {};
    }
  }

  /** Отправить ответ в чат от имени аккаунта и записать его. true, если Telegram его принял. */
  async function send(conn: ConnRow, chat: ChatRow, text: string, author: "auto" | "agent", resolves: boolean, topic?: Topic): Promise<boolean> {
    let sent: { message_id: number; date?: number };
    try {
      sent = await ctx.bot.call<{ message_id: number; date?: number }>("sendMessage", {
        business_connection_id: conn.id,
        chat_id: chat.chat_id,
        text,
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      console.warn(`ответ в чат ${chat.id}: ${(err as Error).message}`);
      return false;
    }
    const at = iso(ctx.now());
    putOwnMessage.run(chat.id, sent.message_id, author, text, at);
    const fresh = chatById.get(chat.id) as unknown as ChatRow;
    const marks = topic ? { ...topics(fresh), [topic]: at } : topics(fresh);
    // Пока ответ уходил, собеседник мог написать ещё: тогда разговор по-прежнему ждёт ответа
    const answered = resolves && fresh.last_in_at === chat.last_in_at;
    db.prepare("UPDATE biz_chats SET last_at = ?, last_auto_at = ?, auto_topics = ?, waiting = CASE WHEN ? THEN 0 ELSE waiting END WHERE id = ?")
      .run(at, at, JSON.stringify(marks), answered ? 1 : 0, chat.id);
    return true;
  }

  /** Автоответ на сообщение собеседника, если правила его узнали и он уместен. */
  async function autoReply(conn: ConnRow, chat: ChatRow, prevIn: string | null, text: string, prices: Prices | null): Promise<void> {
    if (!conn.can_reply) return;
    const topic = topicOf(text);
    if (!topic) return;
    const now = ctx.now();
    if (chat.last_owner_at && now - Date.parse(chat.last_owner_at) < OWNER_ACTIVE_MS) return;
    const last = topics(chat)[topic];
    if (last && now - Date.parse(last) < TOPIC_REPEAT_MS) return;
    // На простое «здравствуйте» отвечаем, только если человек пишет впервые за сутки
    if (topic === "hello" && prevIn && now - Date.parse(prevIn) < TOPIC_REPEAT_MS) return;
    const lang: Lang = chat.lang === "kk" ? "kk" : "ru";
    const reply = faqReply(topic, lang, prices, { site: ctx.config.siteUrl, bot: `https://t.me/${ctx.config.botUsername}` });
    await send(conn, chat, reply.text, "auto", reply.resolves, topic);
  }

  async function onMessage(m: BizMessage, edited: boolean, prices: Prices | null): Promise<boolean> {
    if (m.chat?.type !== "private") return false;
    const conn = await connection(m.business_connection_id);
    if (!conn) return true; // чужой или отключённый аккаунт: ничего не храним
    const at = iso((edited ? (m.edit_date ?? m.date) : m.date) * 1000 || ctx.now());
    const { kind, text } = contentOf(m);
    const author: Author = m.sender_business_bot ? "bot" : m.from?.id === conn.owner_id ? "owner" : "client";
    const existing = chatOf.get(conn.owner_id, m.chat.id) as ChatRow | undefined;
    const chat = chatFor(conn, m.chat, existing?.created_at ?? at);
    if (edited) {
      const { changes } = editMessage.run(text, kind, at, chat.id, m.message_id);
      if (Number(changes) > 0) return true;
      // Правку сообщения, которого у нас нет (было до подключения), сохраняем как обычное
    }
    const msgAt = iso(m.date * 1000 || ctx.now());
    const { changes, lastInsertRowid } = putMessage.run(chat.id, m.message_id, author, kind, text, msgAt);
    if (!Number(changes)) return true; // повтор того же обновления
    // Голосовое, аудио или кружок собеседника: сервер расшифрует его сам (voice.ts), ассистент ответит на текст
    const media = m.voice ?? m.audio ?? m.video_note;
    if (author === "client" && !edited && media?.file_id) {
      ctx.voice?.fromTelegram({ source: "biz", messageRef: Number(lastInsertRowid), chatRef: chat.id, kind, seconds: media.duration, fileId: media.file_id });
    }
    if (author === "client") {
      const lang = text ? langOf(text, m.from?.language_code) : chat.lang ?? null;
      db.prepare("UPDATE biz_chats SET last_at = max(last_at, ?), last_in_at = ?, waiting = 1, lang = ? WHERE id = ?")
        .run(msgAt, msgAt, lang, chat.id);
      if (!edited && text) {
        const fresh = chatById.get(chat.id) as unknown as ChatRow;
        ctx.background(autoReply(conn, fresh, existing?.last_in_at ?? null, text, prices));
      }
    } else if (author === "owner") {
      db.prepare("UPDATE biz_chats SET last_at = max(last_at, ?), last_owner_at = ?, waiting = 0 WHERE id = ?").run(msgAt, msgAt, chat.id);
    } else {
      db.prepare("UPDATE biz_chats SET last_at = max(last_at, ?) WHERE id = ?").run(msgAt, chat.id);
    }
    return true;
  }

  async function onDeleted(d: BizDeleted): Promise<boolean> {
    const conn = await connection(d.business_connection_id);
    if (!conn) return true;
    const chat = chatOf.get(conn.owner_id, d.chat.id) as ChatRow | undefined;
    if (!chat) return true;
    const at = iso(ctx.now());
    for (const id of d.message_ids ?? []) deleteMessage.run(at, chat.id, id);
    return true;
  }

  const recent = db.prepare(
    `SELECT author, kind, text, transcript, at FROM biz_messages WHERE chat_ref = ? AND deleted_at IS NULL ORDER BY at DESC, id DESC LIMIT ?`,
  );

  /** Разговоры, которые ждут ответа, запечатанные для ассистента: без имён, id Telegram, телефонов и почты. */
  function inbox(agentKey: string) {
    const now = ctx.now();
    // Голосовое ещё расшифровывается: разговор подождёт следующего часа (или HOLD_MS), чтобы ассистент ответил на текст
    const hold = ctx.voice?.notPending("biz", "c.id") ?? { sql: "1", args: [] };
    const rows = db.prepare(
      `SELECT c.* FROM biz_chats c JOIN biz_connections b ON b.id = c.connection_id
       WHERE c.waiting = 1 AND b.enabled = 1 AND b.can_reply = 1 AND c.last_in_at >= ?
         AND (c.agent_at IS NULL OR c.agent_at < c.last_in_at)
         AND (c.last_owner_at IS NULL OR c.last_owner_at < c.last_in_at)
         AND ${hold.sql}
       ORDER BY c.last_in_at LIMIT ?`,
    ).all(iso(now - REPLY_WINDOW_MS), ...hold.args, INBOX_CHATS) as unknown as ChatRow[];
    const chats = rows.map((c) => ({
      conv: c.id,
      lang: c.lang === "kk" ? "kk" : "ru",
      messages: (recent.all(c.id, INBOX_MESSAGES) as { author: Author; kind: string; text: string; transcript: string | null; at: string }[])
        .reverse()
        .map((m) => ({
          from: m.author === "client" ? "client" : m.author === "owner" ? "manager" : m.author === "agent" ? "assistant" : m.author,
          minutes_ago: Math.max(0, Math.round((now - Date.parse(m.at)) / 60_000)),
          ...(m.kind === "text" ? {} : { kind: m.kind }),
          text: redact(m.text).slice(0, TEXT_LIMIT),
          ...transcriptField(m.kind, m.transcript, redact, TEXT_LIMIT),
        })),
    }));
    // Ответы работодателей в WhatsApp Мираса (whatsapp.ts): разговоры вида «wa-<номер>», в том же письме.
    // Работодатели, которые написали своими словами боту @vacantekz_bot (botchats.ts): «bot-<номер>»
    const wa = ctx.whatsapp?.inboxChats(INBOX_CHATS) ?? [];
    const bot = ctx.botChats?.inboxChats(INBOX_CHATS) ?? [];
    const all = [...chats, ...wa, ...bot];
    return {
      connected: !!db.prepare("SELECT 1 FROM biz_connections WHERE enabled = 1 LIMIT 1").get(),
      count: all.length,
      whatsapp: wa.length,
      bot: bot.length,
      box: all.length ? seal({ generated_at: iso(now), chats: all }, agentKey) : null,
      server_key: publicText(own),
    };
  }

  /** Ответы ассистента: { replies: [{ conv, text } | { conv, skip: true }] }, запечатанные ключом сервера. */
  async function replies(box: Sealed) {
    let data: { replies?: { conv?: unknown; text?: unknown; skip?: unknown; stop?: unknown }[] };
    try {
      data = open(box, own);
    } catch {
      throw new HttpError(400, "Письмо не открылось: запечатайте ответы ключом сервера из server_key");
    }
    const out: { conv: number | string; status: string; reason?: string }[] = [];
    for (const r of (data.replies ?? []).slice(0, INBOX_CHATS * 4)) {
      if (typeof r.conv === "string" && r.conv.startsWith("wa-")) {
        out.push(ctx.whatsapp ? await ctx.whatsapp.reply(r.conv, r) : { conv: r.conv, status: "skipped", reason: "WhatsApp не подключён" });
        continue;
      }
      if (typeof r.conv === "string" && r.conv.startsWith("bot-")) {
        out.push(ctx.botChats ? await ctx.botChats.agentReply(r.conv, r) : { conv: r.conv, status: "skipped", reason: "переписки бота нет" });
        continue;
      }
      const conv = Number(r.conv);
      const chat = chatById.get(conv) as ChatRow | undefined;
      const skip = (reason: string) => out.push({ conv, status: "skipped", reason });
      if (!chat) { skip("нет такого разговора"); continue; }
      const now = ctx.now();
      if (r.skip === true) {
        db.prepare("UPDATE biz_chats SET agent_at = ? WHERE id = ?").run(iso(now), conv);
        out.push({ conv, status: "seen" });
        continue;
      }
      const text = typeof r.text === "string" ? r.text.trim() : "";
      if (!text || text.length > 3000) { skip("пустой или слишком длинный текст"); continue; }
      if (!chat.waiting) { skip("уже ответили"); continue; }
      if (!chat.last_in_at || now - Date.parse(chat.last_in_at) > REPLY_WINDOW_MS) { skip("собеседник писал больше суток назад"); continue; }
      if (chat.last_owner_at && chat.last_owner_at >= chat.last_in_at) { skip("менеджер уже ответил"); continue; }
      const conn = getConn.get(chat.connection_id) as ConnRow | undefined;
      if (!conn || !conn.enabled || !conn.can_reply) { skip("бот не может отвечать в этом аккаунте"); continue; }
      const lang: Lang = chat.lang === "kk" ? "kk" : "ru";
      const ok = await send(conn, chat, `${text}\n\n${AGENT_NOTE[lang]}`, "agent", true);
      out.push(ok ? { conv, status: "sent" } : { conv, status: "skipped", reason: "Telegram не принял сообщение" });
    }
    return out;
  }

  const listChats = db.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM biz_messages m WHERE m.chat_ref = c.id) AS count,
       (SELECT m.text FROM biz_messages m WHERE m.chat_ref = c.id ORDER BY m.at DESC, m.id DESC LIMIT 1) AS last_text,
       (SELECT m.kind FROM biz_messages m WHERE m.chat_ref = c.id ORDER BY m.at DESC, m.id DESC LIMIT 1) AS last_kind,
       (SELECT m.author FROM biz_messages m WHERE m.chat_ref = c.id ORDER BY m.at DESC, m.id DESC LIMIT 1) AS last_author
     FROM biz_chats c ORDER BY c.last_at DESC LIMIT 1000`,
  );
  const chatPublic = (c: ChatRow) => ({
    id: c.id,
    name: [c.first_name, c.last_name].filter(Boolean).join(" "),
    username: c.username,
    chat_id: c.chat_id,
    lang: c.lang,
    created_at: c.created_at,
    last_at: c.last_at,
    last_in_at: c.last_in_at,
    waiting: !!c.waiting,
  });

  return {
    inbox,
    replies,
    conversations() {
      const connections = (db.prepare("SELECT * FROM biz_connections ORDER BY updated_at DESC").all() as unknown as ConnRow[]).map((b) => ({
        owner: b.owner_username ? `@${b.owner_username}` : b.owner_name,
        can_reply: !!b.can_reply,
        enabled: !!b.enabled,
        updated_at: b.updated_at,
      }));
      const chats = (listChats.all() as unknown as (ChatRow & { count: number; last_text: string; last_kind: string; last_author: string })[]).map((c) => ({
        ...chatPublic(c),
        count: Number(c.count),
        last: { author: c.last_author, kind: c.last_kind, text: (c.last_text ?? "").slice(0, 200) },
      }));
      return { connections, chats };
    },
    conversation(id: number) {
      const c = chatById.get(id) as ChatRow | undefined;
      if (!c) throw new HttpError(404, "Нет такого чата");
      const messages = db.prepare(
        "SELECT message_id, author, kind, text, transcript, at, edited_at, deleted_at FROM biz_messages WHERE chat_ref = ? ORDER BY at, id LIMIT 3000",
      ).all(id);
      return { chat: chatPublic(c), messages };
    },
    async handle(update) {
      const prices = update.vacante?.prices ?? null;
      if (update.business_connection) {
        await onConnection(update.business_connection);
        return true;
      }
      if (update.business_message) return onMessage(update.business_message, false, prices);
      if (update.edited_business_message) return onMessage(update.edited_business_message, true, prices);
      if (update.deleted_business_messages) return onDeleted(update.deleted_business_messages);
      return false;
    },
  };
}

export function businessRoutes(ctx: Ctx, biz: ReturnType<typeof createBusiness>): Route[] {
  const admin = adminGuard(ctx);
  const internal = internalGuard(ctx);
  return [
    // Админка vacante.kz/admin/ → «Чаты»: под паролем админки
    route("GET", "api", "/admin/chats", (req) => {
      admin(req);
      return { json: biz.conversations() };
    }),
    route("GET", "api", "/admin/chats/:id", (req) => {
      admin(req);
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, "Нет такого чата");
      return { json: biz.conversation(id) };
    }),
    // Ассистент через workflow chats.yml: забрать ждущие разговоры (запечатанными его ключом) и отправить ответы
    route("POST", "api", "/internal/business/inbox", async (req) => {
      internal(req);
      const body = (await req.json<{ key?: string }>()) ?? {};
      try {
        return { json: biz.inbox(String(body.key ?? "")) };
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(400, "Нужен открытый ключ ассистента: 32 байта в base64url");
      }
    }),
    route("POST", "api", "/internal/business/replies", async (req) => {
      internal(req);
      const body = (await req.json<{ box?: Sealed }>()) ?? {};
      if (!body.box) throw new HttpError(400, "Нет письма с ответами");
      return { json: { results: await biz.replies(body.box) } };
    }),
  ];
}
