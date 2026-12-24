// Переписка бота @vacantekz_bot с работодателями (миграция 0031_bot_chats.sql). Бот на Cloudflare о людях
// ничего не хранит: после каждого обновления он отдаёт сюда (/internal/botlog) сообщения в чатах тех, у кого
// есть вакансия в боте, а сервер хранит их в Казахстане и показывает в админке → «Переписка бота».
//
// Когда работодатель пишет боту своими словами (не ответ на вопрос анкеты), бот передаёт сообщение сюда
// (/internal/botforward), а сервер пересылает его в чат @manager_vacante с ботом. Менеджер отвечает на это
// сообщение в Telegram (или в админке), и ответ уходит работодателю от имени бота.
//
// Если менеджер не ответил, разговор раз в час достаётся ассистенту вместе с чатами @manager_vacante и WhatsApp
// (workflow chats.yml, business.ts → inbox/replies, разговоры «bot-<номер>»; 2026-12-14, Мирас: «боту пишет
// работодатель — тоже сам отвечай!!!»). Ответ ассистента уходит работодателю от бота, а Мирасу — копия под карточкой.
import type { Ctx } from "./app.ts";
import { adminGuard, internalGuard } from "./auth.ts";
import { AGENT_NOTE, redact } from "./business.ts";
import { langOf, type Lang } from "./business-faq.ts";
import { tx } from "./db.ts";
import { HttpError, route, type Route } from "./http.ts";
import { transcriptField } from "./voice.ts";

/** Начало пересланного сообщения: по нему бот понимает, что ответ менеджера нужно передать серверу. */
export const FORWARD_MARK = "✉️ Работодатель написал боту";
/** Начало копии ответа ассистента в чате @manager_vacante: на неё тоже можно ответить, чтобы дописать работодателю. */
export const AGENT_MARK = "🤖 Ассистент ответил работодателю";
const MANAGER_NOTE = "💬 Менеджер vacante.kz:";
/** Сколько ждём ответа работодателю: потом ассистент разговор уже не берёт (боту Telegram писать не мешает, но поздно). */
export const BOT_REPLY_WINDOW_MS = 3 * 86_400_000;
/** Последние сообщения разговора для ассистента: в боте много экранов анкеты, берём больше, чем в чатах. */
const INBOX_MESSAGES = 16;
/** Экран бота для ассистента: начало текста, кнопки отдельно. */
const BOT_TEXT_LIMIT = 600;
const CLIENT_TEXT_LIMIT = 1500;

const MAX_CHATS = 100;
const MAX_MESSAGES = 300;
const TEXT_LIMIT = 4000;
/** Повторное «Спасибо, передал менеджеру» не чаще раза в полчаса: остальное и так идёт тому же менеджеру. */
export const ACK_EVERY_MS = 30 * 60_000;

const STATUS: Record<string, string> = {
  draft: "черновик",
  payment: "ждёт оплаты",
  pending: "на проверке",
  approved: "опубликована",
  rejected: "отклонена",
  closed: "закрыта",
  cancelled: "отменил анкету",
  seeker: "оказался соискателем",
};
const STEP: Record<string, string> = {
  title: "должность",
  city: "город",
  company: "название",
  salary: "зарплата",
  schedule: "график",
  address: "адрес",
  details: "описание",
  date: "дата",
  time: "время",
};

export interface BotJob {
  id: number;
  title: string | null;
  status: string;
  step: string | null;
  pro: number;
  kind: string;
}

interface ChatRow {
  id: number;
  chat_id: number;
  name: string;
  username: string | null;
  jobs: string;
  created_at: string;
  last_at: string;
  last_in_at: string | null;
  waiting: number;
  forwarded_at: string | null;
  agent_at: string | null;
}

interface ManagerMessage {
  message_id: number;
  from?: { id: number };
  chat: { id: number; type: string };
  text?: string;
  reply_to_message?: { message_id?: number; text?: string };
}

const at = (ms: number) => new Date(ms).toISOString();
const str = (v: unknown, limit: number) => (typeof v === "string" ? v.slice(0, limit) : "");
const chatIdOf = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

function jobsOf(v: unknown): BotJob[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 20).flatMap((j) => {
    const id = Number(j?.id);
    if (!Number.isSafeInteger(id) || id <= 0) return [];
    return [{
      id,
      title: str(j.title, 200) || null,
      status: str(j.status, 20) || "draft",
      step: str(j.step, 40) || null,
      pro: j.pro ? 1 : 0,
      kind: j.kind === "shift" ? "shift" : "vacancy",
    }];
  });
}

/** «№58 «Воспитатель», ждёт оплаты, Про» — как вакансия выглядит в пересланном сообщении. */
export function jobLine(j: BotJob): string {
  const status = j.status === "draft" && j.step
    ? `черновик, остановился на вопросе «${STEP[j.step] ?? j.step}»`
    : (STATUS[j.status] ?? j.status);
  return `№${j.id}${j.title ? ` «${j.title}»` : ""}${j.kind === "shift" ? " (смена)" : ""}, ${status}${j.pro ? ", Про" : ""}`;
}

export function createBotChats(ctx: Ctx) {
  const db = ctx.db;
  const putChat = db.prepare(
    `INSERT INTO bot_chats (chat_id, name, username, jobs, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (chat_id) DO UPDATE SET
       name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE bot_chats.name END,
       username = COALESCE(excluded.username, bot_chats.username),
       jobs = CASE WHEN excluded.jobs <> '[]' THEN excluded.jobs ELSE bot_chats.jobs END
     RETURNING *`,
  );
  const putMessage = db.prepare("INSERT INTO bot_messages (chat_ref, author, kind, text, buttons, at) VALUES (?, ?, ?, ?, ?, ?)");
  const chatById = db.prepare("SELECT * FROM bot_chats WHERE id = ?");
  const ownerConn = db.prepare(
    "SELECT owner_id, owner_chat FROM biz_connections WHERE enabled = 1 AND owner_chat IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
  );

  function upsert(c: Record<string, unknown>, now: string): ChatRow | null {
    const chatId = chatIdOf(c.chat_id);
    if (!chatId) return null;
    const jobs = jobsOf(c.jobs);
    return putChat.get(chatId, str(c.name, 200).trim(), str(c.username, 64).replace(/^@/, "") || null,
      JSON.stringify(jobs), now, now) as unknown as ChatRow;
  }

  /** Записать сообщение и сдвинуть отметки чата. */
  function record(chat: ChatRow, author: "employer" | "bot" | "manager" | "assistant", kind: string, text: string, buttons: string | null, when: string): number {
    const id = Number(putMessage.run(chat.id, author, kind, text, buttons, when).lastInsertRowid);
    if (author === "employer") {
      db.prepare("UPDATE bot_chats SET last_at = max(last_at, ?), last_in_at = max(coalesce(last_in_at, ''), ?) WHERE id = ?")
        .run(when, when, chat.id);
    } else {
      db.prepare("UPDATE bot_chats SET last_at = max(last_at, ?) WHERE id = ?").run(when, chat.id);
    }
    return id;
  }

  /**
   * Сообщения от бота: { chats: [{ chat_id, name, username, jobs, messages: [{ author, kind, text, buttons, at, file }] }] }.
   * file { id, seconds } — у голосового или аудио работодателя: сервер скачает его и расшифрует (voice.ts).
   */
  function log(body: { chats?: unknown }): { chats: number; messages: number } {
    const chats = Array.isArray(body.chats) ? body.chats.slice(0, MAX_CHATS) : [];
    const now = ctx.now();
    let saved = 0;
    let count = 0;
    const voiceJobs: Parameters<NonNullable<Ctx["voice"]>["fromTelegram"]>[0][] = [];
    tx(db, () => {
      for (const c of chats as Record<string, unknown>[]) {
        const chat = upsert(c ?? {}, at(now));
        if (!chat) continue;
        count++;
        const messages = Array.isArray(c.messages) ? c.messages.slice(0, MAX_MESSAGES) : [];
        for (const m of messages as Record<string, unknown>[]) {
          const author = m?.author === "employer" ? "employer" : m?.author === "bot" ? "bot" : null;
          if (!author) continue;
          const kind = typeof m.kind === "string" && /^[a-z_]{1,20}$/.test(m.kind) ? m.kind : "text";
          const t = Date.parse(str(m.at, 40));
          // Время бота, но не из будущего и не старше суток: иначе берём время сервера
          const when = Number.isFinite(t) && t <= now + 60_000 && t > now - 86_400_000 ? at(t) : at(now);
          const id = record(chat, author, kind, str(m.text, TEXT_LIMIT), str(m.buttons, 1000) || null, when);
          const file = (m.file ?? {}) as { id?: unknown; seconds?: unknown };
          if (author === "employer" && typeof file.id === "string" && file.id) {
            voiceJobs.push({ source: "bot", messageRef: id, chatRef: chat.id, kind, seconds: Number(file.seconds), fileId: file.id.slice(0, 300) });
          }
          saved++;
        }
      }
    });
    for (const job of voiceJobs) ctx.voice?.fromTelegram(job);
    return { chats: count, messages: saved };
  }

  /**
   * Переслать сообщение работодателя в @manager_vacante. → forwarded: false, если аккаунт не подключён
   * (тогда бот отвечает как раньше); ack: пора ли сказать работодателю «Передал менеджеру».
   */
  async function forward(body: Record<string, unknown>): Promise<{ forwarded: boolean; ack?: boolean }> {
    const conn = ownerConn.get() as { owner_id: number; owner_chat: number } | undefined;
    const chatId = chatIdOf(body.chat_id);
    if (!conn || !chatId) return { forwarded: false };
    const now = ctx.now();
    const before = db.prepare("SELECT forwarded_at FROM bot_chats WHERE chat_id = ?").get(chatId) as { forwarded_at: string | null } | undefined;
    const chat = upsert(body, at(now))!;
    const jobs = JSON.parse(chat.jobs) as BotJob[];
    const kind = typeof body.kind === "string" && /^[a-z_]{1,20}$/.test(body.kind) ? body.kind : "text";
    const text = str(body.text, TEXT_LIMIT).trim();
    const who = [chat.name || "Без имени", chat.username ? `@${chat.username}` : ""].filter(Boolean).join(" ");
    const card = [
      FORWARD_MARK,
      who,
      ...jobs.slice(0, 3).map(jobLine),
      "",
      kind === "text" ? text : `[${kind}]${text ? ` ${text}` : ""} (ниже)`,
      "",
      "Ответьте на это сообщение (Ответить), и бот отправит ответ работодателю от vacante.kz. " +
        "Если не ответите, в ближайший час (с 8 до 23) ответит ассистент, копия придёт сюда.",
    ].join("\n");
    let sent: { message_id: number };
    try {
      sent = await ctx.bot.call<{ message_id: number }>("sendMessage", {
        chat_id: conn.owner_chat,
        text: card.slice(0, 4096),
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      console.warn(`пересылка в @manager_vacante: ${(err as Error).message}`);
      return { forwarded: false };
    }
    const messageId = Number(body.message_id);
    if (kind !== "text" && Number.isSafeInteger(messageId) && messageId > 0) {
      // Фото чека, файл или голосовое: копия под карточкой, чтобы менеджер видел, что прислали
      await ctx.bot.call("copyMessage", {
        chat_id: conn.owner_chat,
        from_chat_id: chatId,
        message_id: messageId,
        reply_parameters: { message_id: sent.message_id, allow_sending_without_reply: true },
      }).catch((err) => console.warn(`копия для @manager_vacante: ${(err as Error).message}`));
    }
    db.prepare("INSERT OR REPLACE INTO bot_forwards (owner_chat, message_id, chat_ref, at) VALUES (?, ?, ?, ?)")
      .run(conn.owner_chat, sent.message_id, chat.id, at(now));
    db.prepare("UPDATE bot_chats SET waiting = 1, forwarded_at = ? WHERE id = ?").run(at(now), chat.id);
    const last = before?.forwarded_at ? Date.parse(before.forwarded_at) : 0;
    return { forwarded: true, ack: !last || now - last >= ACK_EVERY_MS };
  }

  /** Отправить работодателю ответ менеджера от имени бота и записать его. */
  async function answer(chat: ChatRow, text: string): Promise<void> {
    await ctx.bot.call("sendMessage", {
      chat_id: chat.chat_id,
      text: `${MANAGER_NOTE}\n\n${text}`,
      link_preview_options: { is_disabled: true },
    });
    record(chat, "manager", "text", text, null, at(ctx.now()));
    db.prepare("UPDATE bot_chats SET waiting = 0 WHERE id = ?").run(chat.id);
  }

  /** Менеджер ответил в Telegram на пересланное сообщение. true, если это такой ответ (обработан здесь). */
  async function onManagerReply(m: ManagerMessage): Promise<boolean> {
    const replied = m.reply_to_message;
    const mark = !!replied?.text && (replied.text.startsWith(FORWARD_MARK) || replied.text.startsWith(AGENT_MARK));
    if (!replied || !mark || !m.from) return false;
    const say = (text: string) => ctx.bot.call("sendMessage", { chat_id: m.chat.id, text }).catch(() => undefined);
    const owner = db.prepare("SELECT 1 FROM biz_connections WHERE owner_id = ? AND enabled = 1").get(m.from.id);
    if (!owner) {
      await say("Отвечать работодателям через бота может только аккаунт @manager_vacante.");
      return true;
    }
    const f = db.prepare("SELECT chat_ref FROM bot_forwards WHERE owner_chat = ? AND message_id = ?")
      .get(m.chat.id, replied.message_id ?? 0) as { chat_ref: number } | undefined;
    const chat = f && (chatById.get(f.chat_ref) as ChatRow | undefined);
    if (!chat) {
      await say(`Не нашёл, кому это. Ответьте на сообщение «${FORWARD_MARK}».`);
      return true;
    }
    const text = (m.text ?? "").trim();
    if (!text) {
      await say("Пока передаю работодателю только текст.");
      return true;
    }
    try {
      await answer(chat, text.slice(0, 3500));
    } catch (err) {
      await say(`❌ Не доставлено: ${(err as Error).message}`);
      return true;
    }
    await say(`✅ Отправил: ${chat.name || "работодатель"}${chat.username ? ` @${chat.username}` : ""}.`);
    return true;
  }

  const recent = db.prepare("SELECT author, kind, text, transcript, buttons, at FROM bot_messages WHERE chat_ref = ? ORDER BY at DESC, id DESC LIMIT ?");
  const lastCard = db.prepare("SELECT owner_chat, message_id FROM bot_forwards WHERE chat_ref = ? ORDER BY at DESC, message_id DESC LIMIT 1");

  /** Язык разговора по тому, что работодатель писал сам (не кнопки). */
  function langOfChat(chatRef: number): Lang {
    const rows = recent.all(chatRef, INBOX_MESSAGES) as { author: string; kind: string; text: string; transcript: string | null }[];
    // Свои слова работодателя: текст и расшифровки голосовых
    const own = rows.filter((m) => m.author === "employer" && (m.kind === "text" || m.transcript))
      .map((m) => (m.kind === "text" ? m.text : m.transcript)).join("\n");
    return own ? langOf(own) : "ru";
  }

  /**
   * Разговоры, где работодатель написал боту своими словами, а ответа ещё нет: для письма ассистенту (business.ts →
   * inbox). Без имени, @username и id Telegram; телефоны, почта, ИИН и карты вырезаны.
   */
  function inboxChats(limit: number) {
    const now = ctx.now();
    // Голосовое ещё расшифровывается (voice.ts): разговор подождёт, чтобы ассистент ответил на текст
    const hold = ctx.voice?.notPending("bot", "c.id") ?? { sql: "1", args: [] };
    const rows = db.prepare(
      `SELECT c.* FROM bot_chats c WHERE c.waiting = 1 AND c.forwarded_at >= ? AND (c.agent_at IS NULL OR c.agent_at < c.forwarded_at)
         AND ${hold.sql}
       ORDER BY c.forwarded_at LIMIT ?`,
    ).all(at(now - BOT_REPLY_WINDOW_MS), ...hold.args, limit) as unknown as ChatRow[];
    return rows.map((c) => ({
      conv: `bot-${c.id}`,
      source: "bot",
      lang: langOfChat(c.id),
      // Вакансии работодателя в боте, последние первыми: «№58 «Воспитатель», ждёт оплаты»
      jobs: (JSON.parse(c.jobs || "[]") as BotJob[]).slice(0, 5).map(jobLine),
      messages: (recent.all(c.id, INBOX_MESSAGES) as { author: string; kind: string; text: string; transcript: string | null; buttons: string | null; at: string }[])
        .reverse()
        .map((m) => ({
          from: m.author === "employer" ? "client" : m.author,
          minutes_ago: Math.max(0, Math.round((now - Date.parse(m.at)) / 60_000)),
          ...(m.kind === "text" ? {} : { kind: m.kind }),
          text: redact(m.text).slice(0, m.author === "bot" ? BOT_TEXT_LIMIT : CLIENT_TEXT_LIMIT),
          ...(m.author === "bot" && m.buttons ? { buttons: redact(m.buttons).slice(0, 300) } : {}),
          ...transcriptField(m.kind, m.transcript, redact, CLIENT_TEXT_LIMIT),
        })),
    }));
  }

  /** Ответ ассистента на разговор «bot-<номер>»: { text } — отправить работодателю, { skip: true } — оставить Мирасу. */
  async function agentReply(conv: string, r: { text?: unknown; skip?: unknown }) {
    const id = Number(/^bot-(\d+)$/.exec(conv)?.[1] ?? NaN);
    const chat = Number.isSafeInteger(id) ? (chatById.get(id) as ChatRow | undefined) : undefined;
    if (!chat) return { conv, status: "skipped", reason: "нет такого разговора" };
    const now = ctx.now();
    if (r.skip === true) {
      db.prepare("UPDATE bot_chats SET agent_at = ? WHERE id = ?").run(at(now), chat.id);
      return { conv, status: "seen" };
    }
    const text = typeof r.text === "string" ? r.text.trim() : "";
    if (!text || text.length > 3000) return { conv, status: "skipped", reason: "пустой или слишком длинный текст" };
    if (!chat.waiting) return { conv, status: "skipped", reason: "уже ответили" };
    if (!chat.forwarded_at || now - Date.parse(chat.forwarded_at) > BOT_REPLY_WINDOW_MS) {
      return { conv, status: "skipped", reason: "работодатель писал больше трёх суток назад" };
    }
    try {
      await ctx.bot.call("sendMessage", {
        chat_id: chat.chat_id,
        text: `${text}\n\n${AGENT_NOTE[langOfChat(chat.id)]}`,
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      return { conv, status: "skipped", reason: `Telegram не принял сообщение: ${(err as Error).message.slice(0, 120)}` };
    }
    record(chat, "assistant", "text", text, null, at(ctx.now()));
    // Пока ответ уходил, работодатель мог написать ещё: тогда разговор по-прежнему ждёт. Отметка ассистента — время
    // сообщения, на которое он ответил, а не время отправки: иначе новое сообщение выпало бы из ящика
    const fresh = chatById.get(chat.id) as unknown as ChatRow;
    db.prepare("UPDATE bot_chats SET agent_at = ?, waiting = CASE WHEN ? THEN 0 ELSE waiting END WHERE id = ?")
      .run(chat.forwarded_at, fresh.forwarded_at === chat.forwarded_at ? 1 : 0, chat.id);
    await copyToManager(chat, text);
    return { conv, status: "sent" };
  }

  /** Копия ответа ассистента в чат @manager_vacante, ответом на карточку: Мирас видит, что ответили, и может дописать. */
  async function copyToManager(chat: ChatRow, text: string): Promise<void> {
    const card = lastCard.get(chat.id) as { owner_chat: number; message_id: number } | undefined;
    if (!card) return;
    const who = [chat.name || "Без имени", chat.username ? `@${chat.username}` : ""].filter(Boolean).join(" ");
    try {
      const sent = await ctx.bot.call<{ message_id: number }>("sendMessage", {
        chat_id: card.owner_chat,
        text: `${AGENT_MARK}\n${who}\n\n${text}\n\nЧтобы дописать от себя, ответьте на это сообщение.`.slice(0, 4096),
        link_preview_options: { is_disabled: true },
        reply_parameters: { message_id: card.message_id, allow_sending_without_reply: true },
      });
      db.prepare("INSERT OR REPLACE INTO bot_forwards (owner_chat, message_id, chat_ref, at) VALUES (?, ?, ?, ?)")
        .run(card.owner_chat, sent.message_id, chat.id, at(ctx.now()));
    } catch (err) {
      console.warn(`копия ответа ассистента для @manager_vacante: ${(err as Error).message}`);
    }
  }

  const listChats = db.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM bot_messages m WHERE m.chat_ref = c.id) AS count,
       (SELECT m.text FROM bot_messages m WHERE m.chat_ref = c.id ORDER BY m.at DESC, m.id DESC LIMIT 1) AS last_text,
       (SELECT m.kind FROM bot_messages m WHERE m.chat_ref = c.id ORDER BY m.at DESC, m.id DESC LIMIT 1) AS last_kind,
       (SELECT m.author FROM bot_messages m WHERE m.chat_ref = c.id ORDER BY m.at DESC, m.id DESC LIMIT 1) AS last_author
     FROM bot_chats c ORDER BY c.last_at DESC LIMIT 1000`,
  );
  const chatPublic = (c: ChatRow) => ({
    id: c.id,
    chat_id: c.chat_id,
    name: c.name,
    username: c.username,
    jobs: JSON.parse(c.jobs || "[]") as BotJob[],
    created_at: c.created_at,
    last_at: c.last_at,
    last_in_at: c.last_in_at,
    waiting: !!c.waiting,
  });

  function chat(id: number) {
    const c = chatById.get(id) as ChatRow | undefined;
    if (!c) throw new HttpError(404, "Нет такого чата");
    const messages = db.prepare(
      "SELECT author, kind, text, transcript, buttons, at FROM bot_messages WHERE chat_ref = ? ORDER BY at, id LIMIT 3000",
    ).all(id);
    return { chat: chatPublic(c), messages };
  }

  return {
    log,
    forward,
    onManagerReply,
    inboxChats,
    agentReply,
    chat,
    list() {
      const rows = listChats.all() as unknown as (ChatRow & { count: number; last_text: string; last_kind: string; last_author: string })[];
      return {
        connected: !!ownerConn.get(),
        chats: rows.map((c) => ({
          ...chatPublic(c),
          count: Number(c.count),
          last: { author: c.last_author, kind: c.last_kind, text: (c.last_text ?? "").slice(0, 200) },
        })),
      };
    },
    /** Ответ из админки: так же, как ответ менеджера в Telegram. */
    async reply(id: number, text: string) {
      const c = chatById.get(id) as ChatRow | undefined;
      if (!c) throw new HttpError(404, "Нет такого чата");
      try {
        await answer(c, text);
      } catch (err) {
        throw new HttpError(502, `Telegram не принял сообщение: ${(err as Error).message}`);
      }
      return chat(id);
    },
  };
}

export type BotChats = ReturnType<typeof createBotChats>;

export function botChatRoutes(ctx: Ctx, chats: BotChats): Route[] {
  const admin = adminGuard(ctx);
  const internal = internalGuard(ctx);
  const idOf = (raw: string | undefined) => {
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(404, "Нет такого чата");
    return id;
  };
  return [
    route("POST", "api", "/internal/botlog", async (req) => {
      internal(req);
      return { json: chats.log((await req.json<{ chats?: unknown }>()) ?? {}) };
    }),
    route("POST", "api", "/internal/botforward", async (req) => {
      internal(req);
      return { json: await chats.forward((await req.json<Record<string, unknown>>()) ?? {}) };
    }),
    // Админка vacante.kz/admin/ → «Переписка бота»: под паролем админки
    route("GET", "api", "/admin/botchats", (req) => {
      admin(req);
      return { json: chats.list() };
    }),
    route("GET", "api", "/admin/botchats/:id", (req) => {
      admin(req);
      return { json: chats.chat(idOf(req.params.id)) };
    }),
    route("POST", "api", "/admin/botchats/:id/reply", async (req) => {
      admin(req);
      const id = idOf(req.params.id);
      const body = (await req.json<{ text?: unknown }>()) ?? {};
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 3500) throw new HttpError(400, "Напишите ответ, до 3500 знаков");
      return { json: await chats.reply(id, text) };
    }),
  ];
}
