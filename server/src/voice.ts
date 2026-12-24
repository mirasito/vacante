// Голосовые сообщения (2026-12-21, Мирас: «аудио ты тоже должен прослушивать и отвечать текстом!»).
// Голосовые, аудио и кружки, которые люди присылают в @manager_vacante, в WhatsApp Мираса и боту, сервер
// расшифровывает сам, здесь же в Казахстане и бесплатно: whisper.cpp без выхода в интернет (служба
// vacante-voice, server/deploy/voice.sh). Запись лежит на диске только до расшифровки; в базе остаётся текст
// в столбце transcript у сообщения, его видят админка и ассистент (письмо chats.yml, business.ts → inbox).
//
// Очередь — папка voiceDir (/var/lib/vacante/voice): сервер кладёт запись в in/<номер задания>, служба
// (её запускает vacante-voice.path, как только в in/ что-то появилось) пишет out/<номер>.txt — первая строка
// язык, дальше текст — или out/<номер>.err и стирает запись. Сервер раз в 15 секунд забирает итоги.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Ctx } from "./app.ts";
import { langOf } from "./business-faq.ts";
import { iso } from "./seekers.ts";

export type VoiceSource = "biz" | "wa" | "bot";

/** Что расшифровываем: голосовые, аудиофайлы и кружки (в них тоже говорят). */
export const VOICE_KINDS = new Set(["voice", "audio", "video_note"]);
/** Длиннее пяти минут не расшифровываем: это уже не вопрос, а лекция или музыка, а сервер один. */
export const MAX_SECONDS = 300;
/** Кружок в минуту весит до 10 МБ, голосовое в пять минут — около 1 МБ. */
export const MAX_BYTES = 16 * 1024 * 1024;
/** Сколько разговор с нерасшифрованным голосовым ждёт расшифровку, прежде чем уйти ассистенту без неё. */
export const HOLD_MS = 30 * 60_000;
/** Сколько ждём итог от службы, прежде чем считать задание неудачным. */
export const EXPIRE_MS = 2 * 3_600_000;
/** Сколько ждём запись голосового от службы WhatsApp после самого сообщения (обычно приходит за секунды). */
export const AUDIO_WAIT_MS = 10 * 60_000;
/** Повторы скачивания из Telegram и пауза между ними. */
const DOWNLOAD_TRIES = 3;
const RETRY_MS = 60_000;
const TEXT_LIMIT = 4000;

const TABLE: Record<VoiceSource, { messages: string; chats: string }> = {
  biz: { messages: "biz_messages", chats: "biz_chats" },
  wa: { messages: "wa_messages", chats: "wa_chats" },
  bot: { messages: "bot_messages", chats: "bot_chats" },
};

interface JobRow {
  id: number;
  source: VoiceSource;
  message_ref: number;
  chat_ref: number;
  kind: string;
  seconds: number | null;
  file_id: string | null;
  status: string;
  tries: number;
  created_at: string;
  updated_at: string;
}

// Частые «галлюцинации» whisper на тишине и шуме: титры из обучающих видео и пометки вместо речи
const JUNK_LINE = /DimaTorzok|Синецкая|Егорова|Субтитры\s+(сделал|создавал|делал|подогнал|подготовил)|Продолжение следует|Редактор субтитров/i;
const JUNK_MARK = /\[[^\]\n]{0,40}\]|\((?:[^)\n]{0,20}музык[^)\n]{0,20}|[^)\n]{0,20}смех[^)\n]{0,20})\)|\*[^*\n]{0,20}музык[^*\n]{0,20}\*|♪+/gi;
const JUNK_WHOLE = /^(спасибо за (просмотр|внимание)|благодарю за внимание|субтитры|до новых встреч|подписывайтесь на канал)[.!…\s]*$/i;

/** Текст из итога whisper: без пометок вместо речи, без титров-галлюцинаций, одной строкой. */
export function cleanTranscript(raw: string): string {
  const text = raw
    .split(/\r?\n/)
    .filter((line) => !JUNK_LINE.test(line))
    .join(" ")
    .replace(JUNK_MARK, " ")
    .replace(/\s+/g, " ")
    .trim();
  return JUNK_WHOLE.test(text) ? "" : text.slice(0, TEXT_LIMIT);
}

/** Итог службы: «язык\nтекст». */
export function parseResult(raw: string): { lang: string | null; text: string } {
  const nl = raw.indexOf("\n");
  const head = (nl < 0 ? raw : raw.slice(0, nl)).trim();
  const lang = /^[a-z]{2,3}$/.test(head) ? head : null;
  return { lang, text: cleanTranscript(nl < 0 ? "" : raw.slice(nl + 1)) };
}

export interface VoiceInput {
  source: VoiceSource;
  /** id строки сообщения в biz_messages / wa_messages / bot_messages. */
  messageRef: number;
  chatRef: number;
  kind: string;
  seconds?: number | null;
}

export function createVoice(ctx: Ctx) {
  const db = ctx.db;
  const dir = ctx.config.voiceDir;
  const inDir = join(dir, "in");
  const outDir = join(dir, "out");
  const tmpDir = join(dir, "tmp");
  let ready = false;
  const ensureDirs = () => {
    if (ready) return;
    for (const d of [inDir, outDir, tmpDir]) mkdirSync(d, { recursive: true, mode: 0o700 });
    ready = true;
  };

  const insert = db.prepare(
    `INSERT INTO voice_jobs (source, message_ref, chat_ref, kind, seconds, file_id, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (source, message_ref) DO NOTHING RETURNING *`,
  );
  const jobById = db.prepare("SELECT * FROM voice_jobs WHERE id = ?");
  const setStatus = db.prepare("UPDATE voice_jobs SET status = ?, error = ?, file_id = CASE WHEN ? THEN NULL ELSE file_id END, updated_at = ? WHERE id = ?");

  const seconds = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };

  function add(input: VoiceInput, fileId: string | null): JobRow | null {
    if (!VOICE_KINDS.has(input.kind)) return null;
    const secs = seconds(input.seconds);
    const now = iso(ctx.now());
    const tooLong = secs !== null && secs > MAX_SECONDS;
    const job = insert.get(input.source, input.messageRef, input.chatRef, input.kind, secs, tooLong ? null : fileId,
      tooLong ? "skipped" : "new", now, now) as JobRow | undefined;
    if (job && tooLong) db.prepare("UPDATE voice_jobs SET error = 'длиннее пяти минут' WHERE id = ?").run(job.id);
    return job && !tooLong ? job : null;
  }

  /** Положить запись в папку службы: сначала во временную папку, потом одним переименованием в in/. */
  function spool(job: JobRow, bytes: Buffer) {
    ensureDirs();
    const tmp = join(tmpDir, String(job.id));
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, join(inDir, String(job.id)));
    setStatus.run("queued", null, 1, iso(ctx.now()), job.id);
  }

  async function download(job: JobRow): Promise<void> {
    if (!job.file_id) return;
    let bytes: Buffer;
    try {
      bytes = await ctx.bot.download(job.file_id, MAX_BYTES);
    } catch (err) {
      const tries = job.tries + 1;
      const failed = tries >= DOWNLOAD_TRIES;
      db.prepare("UPDATE voice_jobs SET tries = ?, status = ?, error = ?, file_id = CASE WHEN ? THEN NULL ELSE file_id END, updated_at = ? WHERE id = ?")
        .run(tries, failed ? "failed" : "new", `не скачать из Telegram: ${(err as Error).message}`.slice(0, 300), failed ? 1 : 0, iso(ctx.now()), job.id);
      return;
    }
    spool(job, bytes);
  }

  /** Сохранить расшифровку у сообщения и язык у чата (на нём ассистент и ответит). */
  function finish(job: JobRow, lang: string | null, text: string) {
    const t = TABLE[job.source];
    db.prepare("UPDATE voice_jobs SET status = 'done', lang = ?, error = ?, updated_at = ? WHERE id = ?")
      .run(lang, text ? null : "без слов", iso(ctx.now()), job.id);
    if (!text) return;
    // Сообщение могли удалить, пока шла расшифровка: тогда текст не нужен (у бота удалений нет)
    const alive = job.source === "bot" ? "" : " AND deleted_at IS NULL";
    db.prepare(`UPDATE ${t.messages} SET transcript = ? WHERE id = ?${alive}`).run(text, job.message_ref);
    // У бота язык разговора считается по словам работодателя при каждом письме (botchats.ts), хранить нечего
    if (job.source !== "bot") db.prepare(`UPDATE ${t.chats} SET lang = ? WHERE id = ?`).run(langOf(text), job.chat_ref);
  }

  return {
    /** Голосовое из Telegram (@manager_vacante, бот): скачиваем в фоне и отдаём службе. */
    fromTelegram(input: VoiceInput & { fileId: string }) {
      if (!input.fileId) return;
      const job = add(input, input.fileId);
      if (job) ctx.background(download(job));
    },

    /**
     * Голосовое WhatsApp пришло, запись служба пришлёт следом (fromBytes). Задание заводим сразу, чтобы разговор
     * не ушёл ассистенту в промежутке, пока запись качается; не пришла за AUDIO_WAIT_MS — отпускаем без неё.
     */
    expect(input: VoiceInput) {
      add(input, null);
    },

    /** Голосовое, которое уже скачала служба WhatsApp (задание могло быть заведено раньше через expect). */
    fromBytes(input: VoiceInput & { bytes: Buffer }) {
      if (!input.bytes.length || input.bytes.length > MAX_BYTES) return;
      const waiting = db.prepare("SELECT * FROM voice_jobs WHERE source = ? AND message_ref = ? AND status = 'new' AND file_id IS NULL")
        .get(input.source, input.messageRef) as JobRow | undefined;
      if (waiting) {
        const secs = seconds(input.seconds);
        if (secs !== null && secs > MAX_SECONDS) {
          db.prepare("UPDATE voice_jobs SET seconds = ?, status = 'skipped', error = 'длиннее пяти минут', updated_at = ? WHERE id = ?")
            .run(secs, iso(ctx.now()), waiting.id);
          return;
        }
        if (secs !== null) db.prepare("UPDATE voice_jobs SET seconds = ? WHERE id = ?").run(secs, waiting.id);
        spool(waiting, input.bytes);
        return;
      }
      const job = add(input, null);
      if (job) spool(job, input.bytes);
    },

    /** Итоги службы → в базу; повтор скачиваний; задания, которые так и не расшифровались. */
    async tick(): Promise<number> {
      ensureDirs();
      let done = 0;
      for (const name of readdirSync(outDir)) {
        const m = /^(\d+)\.(txt|err)$/.exec(name);
        if (!m) continue;
        const file = join(outDir, name);
        const job = jobById.get(Number(m[1])) as JobRow | undefined;
        try {
          if (job && m[2] === "txt") {
            const { lang, text } = parseResult(readFileSync(file, "utf8"));
            finish(job, lang, text);
            done++;
          } else if (job) {
            const reason = readFileSync(file, "utf8").trim().slice(0, 300) || "служба не расшифровала";
            setStatus.run("failed", reason, 1, iso(ctx.now()), job.id);
          }
        } finally {
          rmSync(file, { force: true });
        }
      }
      const now = ctx.now();
      const retry = db.prepare(
        "SELECT * FROM voice_jobs WHERE status = 'new' AND file_id IS NOT NULL AND updated_at < ? ORDER BY id LIMIT 5",
      ).all(iso(now - RETRY_MS)) as unknown as JobRow[];
      for (const job of retry) await download(job);
      // Запись из WhatsApp так и не пришла (служба не скачала): разговор больше не держим
      db.prepare("UPDATE voice_jobs SET status = 'failed', error = 'запись не пришла', updated_at = ? WHERE source = 'wa' AND status = 'new' AND file_id IS NULL AND created_at < ?")
        .run(iso(now), iso(now - AUDIO_WAIT_MS));
      const stale = db.prepare("SELECT id FROM voice_jobs WHERE status IN ('new', 'queued') AND created_at < ?")
        .all(iso(now - EXPIRE_MS)) as { id: number }[];
      for (const { id } of stale) {
        rmSync(join(inDir, String(id)), { force: true });
        setStatus.run("failed", "не дождались расшифровки", 1, iso(now), id);
      }
      return done;
    },

    /**
     * Условие SQL «в чате нет голосового, которое ещё расшифровывается»: такой разговор ассистент получит, когда
     * текст будет готов (или через HOLD_MS без него). chatCol — столбец id чата в запросе, например «c.id».
     */
    notPending(source: VoiceSource, chatCol: string): { sql: string; args: string[] } {
      return {
        sql: `NOT EXISTS (SELECT 1 FROM voice_jobs v WHERE v.source = '${source}' AND v.chat_ref = ${chatCol}
          AND v.status IN ('new', 'queued') AND v.created_at >= ?)`,
        args: [iso(ctx.now() - HOLD_MS)],
      };
    },
  };
}

export type Voice = ReturnType<typeof createVoice>;

/** Раз в 15 секунд забираем итоги службы расшифровки. */
export function startVoice(voice: Voice): () => void {
  const timer = setInterval(() => {
    voice.tick().catch((err) => console.error(`голосовые: ${(err as Error).message}`));
  }, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}

/** Поле расшифровки для письма ассистенту: только у голосовых собеседника и только если есть текст. */
export function transcriptField(kind: string, transcript: string | null | undefined, redact: (s: string) => string, limit: number) {
  return VOICE_KINDS.has(kind) && transcript ? { transcript: redact(transcript).slice(0, limit) } : {};
}
