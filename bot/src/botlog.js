// Переписка бота с работодателями (2026-12-02, Мирас: «Где вообще все коммуникации с ботом? Я ничего не вижу
// по боту»). Бот о людях ничего не хранит, поэтому за время одного обновления (или будильника) собирает, что
// работодатель написал или нажал и что ему ответил бот, и в конце отдаёт серверу в Казахстане
// (server/src/botchats.ts, админка → «Переписка бота»). Пишем только чаты, где у человека есть вакансия в боте
// и он не модератор.
//
// Сообщение работодателя своими словами (не ответ на вопрос анкеты) бот пересылает в @manager_vacante через
// сервер, ответ менеджера приходит работодателю сюда же. Включается переменной EMPLOYER_CHATS = "on" (wrangler.toml).
import { serverKey } from "./server.js";
import { send } from "./telegram.js";
import { HELP } from "./texts.js";

const enabled = (env) => env.EMPLOYER_CHATS === "on" && !!env.SERVER_URL && !!env.DB;

// Что бот отправил: метод Bot API → вид сообщения в переписке
const SENT = { sendMessage: "text", editMessageText: "edit", sendPhoto: "photo", sendDocument: "document", sendVideo: "video" };

export const FORWARDED =
  "Спасибо! Передал ваше сообщение менеджеру vacante.kz, ответ придёт сюда, в этот чат.\n\n" +
  "Разместить вакансию: /vacancy, ваши вакансии: /myjobs";

/**
 * env и ctx на одно обновление: env.botlog собирает переписку, ctx запоминает фоновые задачи, чтобы отдать
 * переписку серверу, когда они закончатся. flush() — в ctx.waitUntil после ответа Telegram.
 */
export function scope(env, ctx) {
  if (!enabled(env)) return { env, ctx, flush: null };
  const tasks = [];
  const scopedEnv = { ...env, botlog: [], botlogGone: new Map() };
  const scopedCtx = {
    waitUntil(promise) {
      tasks.push(promise);
      ctx.waitUntil(promise);
    },
    passThroughOnException() {
      ctx.passThroughOnException?.();
    },
  };
  return {
    env: scopedEnv,
    ctx: scopedCtx,
    async flush() {
      // Фоновые задачи могут добавить новые: ждём, пока новых не останется
      for (let done = 0; done < tasks.length;) {
        const batch = tasks.slice(done);
        done = tasks.length;
        await Promise.allSettled(batch);
      }
      await flushLog(scopedEnv).catch((err) => console.warn(`переписка бота: ${err?.message ?? err}`));
    },
  };
}

/**
 * Черновик удалён (отменил анкету, оказался соискателем): чата в вакансиях больше нет, и без этой записи
 * последнее нажатие не дошло бы до сервера, а в админке остался бы «черновик, вопрос …». Статус: cancelled, seeker.
 */
export function noteGone(env, draft, status) {
  if (!env.botlogGone) return;
  const chat = draft.employer_chat;
  env.botlogGone.set(chat, [...(env.botlogGone.get(chat) || []), { ...draft, status, step: null }]);
}

/** Что пришло от человека: сообщение или нажатая кнопка. */
export function noteUpdate(env, update) {
  if (!env.botlog) return;
  const m = update.message;
  if (m && m.chat?.type === "private" && m.from && !m.from.is_bot) {
    const { kind, text } = contentOf(m);
    // Голосовое, аудио или кружок: сервер скачает запись по file_id и расшифрует (server/src/voice.ts)
    const media = m.voice || m.audio || m.video_note;
    const file = media?.file_id ? { id: media.file_id, seconds: media.duration ?? null } : null;
    env.botlog.push({ chat: m.chat.id, author: "employer", kind, text, from: m.from, at: Date.now(), ...(file ? { file } : {}) });
    return;
  }
  const q = update.callback_query;
  if (q?.message && q.from && q.message.chat?.id > 0) {
    const label = (q.message.reply_markup?.inline_keyboard || []).flat().find((b) => b.callback_data === q.data)?.text;
    env.botlog.push({ chat: q.message.chat.id, author: "employer", kind: "button", text: label || q.data || "", from: q.from, at: Date.now() });
  }
}

/** Вид сообщения человека и его текст (подпись, имя файла, номер из контакта). */
export function contentOf(m) {
  const caption = m.caption || "";
  if (typeof m.text === "string") return { kind: "text", text: m.text };
  if (m.photo) return { kind: "photo", text: caption };
  if (m.document) return { kind: "document", text: [m.document.file_name, caption].filter(Boolean).join(" ") };
  if (m.voice) return { kind: "voice", text: caption };
  if (m.video_note) return { kind: "video_note", text: "" };
  if (m.video || m.animation) return { kind: "video", text: caption };
  if (m.audio) return { kind: "audio", text: caption };
  if (m.sticker) return { kind: "sticker", text: m.sticker.emoji || "" };
  if (m.contact) return { kind: "contact", text: [m.contact.first_name, m.contact.last_name, m.contact.phone_number].filter(Boolean).join(" ") };
  if (m.location) return { kind: "location", text: `${m.location.latitude}, ${m.location.longitude}` };
  return { kind: "other", text: caption };
}

/** Текст сообщения бота без HTML-разметки. */
export function plain(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

// Что бот отправил, записывает tg() в telegram.js: { sent: метод, body, at }
function sentEntry(r) {
  if (!SENT[r.sent]) return null;
  const chat = Number(r.body.chat_id);
  if (!Number.isSafeInteger(chat) || chat <= 0) return null;
  const raw = r.body.text ?? r.body.caption ?? "";
  const text = r.body.parse_mode === "HTML" ? plain(raw) : String(raw);
  const markup = r.body.reply_markup || {};
  const buttons = [...(markup.inline_keyboard || []), ...(markup.keyboard || [])].flat()
    .map((b) => (typeof b === "string" ? b : b?.text)).filter(Boolean).join(" · ");
  return { chat, author: "bot", kind: SENT[r.sent], text, buttons, at: r.at };
}

/** Имя и @username из «Имя (@username)» в jobs.employer_name. */
function nameOf(employerName = "") {
  const m = /^(.*?)\s*\(@([A-Za-z0-9_]{3,})\)$/.exec(employerName || "");
  return m ? { name: m[1], username: m[2] } : { name: employerName || "", username: null };
}

const fromName = (from) => [from.first_name, from.last_name].filter(Boolean).join(" ");

// D1 принимает до 100 параметров в запросе
const CHUNK = 90;
// Сервер принимает тело до 64 КБ и до 100 чатов за раз (server/src/http.ts, botchats.ts): шлём пачками с запасом
const BATCH_BYTES = 48 * 1024;
const BATCH_CHATS = 50;
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Чаты → пачки для /internal/botlog. Чат больше пачки делим по сообщениям: сервер склеит части по chat_id. */
export function batches(chats, limit = BATCH_BYTES, most = BATCH_CHATS) {
  const out = [];
  let current = [];
  let size = 0;
  const add = (chat) => {
    const n = bytes(chat);
    if (current.length && (size + n > limit || current.length >= most)) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(chat);
    size += n;
  };
  for (const chat of chats) {
    if (bytes(chat) <= limit) {
      add(chat);
      continue;
    }
    let part = [];
    for (const m of chat.messages) {
      if (part.length && bytes({ ...chat, messages: [...part, m] }) > limit) {
        add({ ...chat, messages: part });
        part = [];
      }
      part.push(m);
    }
    if (part.length) add({ ...chat, messages: part });
  }
  if (current.length) out.push(current);
  return out;
}

/** Вакансии этих чатов (последние первыми) и кто из них модератор. */
async function employers(env, ids) {
  const jobs = new Map();
  const admins = new Set();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const marks = part.map(() => "?").join(", ");
    const { results } = await env.DB.prepare(
      `SELECT id, employer_chat, employer_name, title, status, step, pro, kind, cancelled_at FROM jobs WHERE employer_chat IN (${marks}) ORDER BY id DESC`,
    ).bind(...part).all();
    for (const j of results) {
      if (!jobs.has(j.employer_chat)) jobs.set(j.employer_chat, []);
      jobs.get(j.employer_chat).push(j);
    }
    const { results: rows } = await env.DB.prepare(`SELECT chat_id FROM admins WHERE chat_id IN (${marks})`).bind(...part).all();
    for (const r of rows) admins.add(r.chat_id);
  }
  return { jobs, admins };
}

// Отменённый черновик (jobs.cancelled_at) показываем как «отменил анкету», как удалённый (noteGone)
const jobOf = (j) => ({ id: j.id, title: j.title || null, status: j.cancelled_at ? "cancelled" : j.status,
  step: (!j.cancelled_at && j.step) || null, pro: j.pro ? 1 : 0, kind: j.kind || "vacancy" });

async function toServer(env, path, body, timeout) {
  const res = await fetch(`${env.SERVER_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`server ${path}: ${res.status}`);
  return res.json().catch(() => ({}));
}

/** Отдать собранную переписку серверу: только чаты работодателей (есть вакансия в боте), без модераторов. */
export async function flushLog(env) {
  if (!enabled(env) || !env.botlog?.length) return 0;
  const entries = env.botlog.splice(0).map((r) => (r.sent ? sentEntry(r) : r)).filter(Boolean);
  const ids = [...new Set(entries.map((e) => e.chat))];
  if (!ids.length) return 0;
  const { jobs, admins } = await employers(env, ids);
  const chats = [];
  for (const id of ids) {
    const own = [...(env.botlogGone?.get(id) || []), ...(jobs.get(id) || [])].sort((a, b) => b.id - a.id);
    if (!own?.length || admins.has(id)) continue;
    const mine = entries.filter((e) => e.chat === id).sort((a, b) => a.at - b.at);
    const from = mine.find((e) => e.from)?.from;
    const fallback = nameOf(own[0].employer_name);
    chats.push({
      chat_id: id,
      name: from ? fromName(from) : fallback.name,
      username: from ? from.username || null : fallback.username,
      jobs: own.slice(0, 10).map(jobOf),
      messages: mine.map((e) => ({
        author: e.author,
        kind: e.kind,
        text: String(e.text || "").slice(0, 4000),
        ...(e.buttons ? { buttons: e.buttons } : {}),
        ...(e.file ? { file: e.file } : {}),
        at: new Date(e.at).toISOString(),
      })),
    });
  }
  if (!chats.length) return 0;
  let failed = 0;
  for (const batch of batches(chats)) {
    try {
      await toServer(env, "/internal/botlog", { chats: batch }, 8000);
    } catch (err) {
      failed += batch.length;
      console.warn(`переписка бота: ${err?.message ?? err}`);
    }
  }
  if (failed === chats.length) throw new Error("сервер не принял переписку");
  return chats.length - failed;
}

/**
 * Человек написал своими словами, а бот ничего от него не ждёт. Работодателю: переслать менеджеру и сказать
 * об этом (раз в полчаса). Остальным и если сервер недоступен — подсказка бота, как раньше.
 */
export async function freeText(env, m) {
  if (enabled(env) && m.from && !m.from.is_bot) {
    try {
      const r = await forward(env, m);
      if (r?.forwarded) return r.ack ? send(env, m.chat.id, FORWARDED) : null;
    } catch (err) {
      console.warn(`пересылка менеджеру: ${err?.message ?? err}`);
    }
  }
  return send(env, m.chat.id, HELP);
}

async function forward(env, m) {
  const { kind, text } = contentOf(m);
  if (kind === "sticker" || (kind === "text" && !text.trim())) return null;
  const { results: own } = await env.DB.prepare(
    "SELECT id, employer_name, title, status, step, pro, kind, cancelled_at FROM jobs WHERE employer_chat = ? ORDER BY id DESC LIMIT 5",
  ).bind(m.chat.id).all();
  if (!own.length) return null;
  if (await env.DB.prepare("SELECT 1 FROM admins WHERE chat_id = ?").bind(m.chat.id).first()) return null;
  return toServer(env, "/internal/botforward", {
    chat_id: m.chat.id,
    message_id: m.message_id,
    name: fromName(m.from),
    username: m.from.username || null,
    jobs: own.map(jobOf),
    kind,
    text,
  }, 5000);
}
