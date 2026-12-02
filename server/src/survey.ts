// Опрос соискателей (2026-12-02, Мирас: «поспрашиваем у тех, кто отклики делал и не делал… максимально ненавязчиво,
// от начала пользования до успешного трудоустройства»). Миграция 0030_survey.sql.
//
// В боте: один вопрос на человека за волну (напоминание вида survey, reminder-bot.ts), по тому, где он сейчас:
// профиль без откликов, отклики без приглашений, пригласили, вышел на работу. Ответ — кнопкой, по желанию
// «✍️ Своими словами» (ответ на сообщение бота, бот передаёт его серверу). Ответы — в таблице survey_answers,
// одна строка на человека за волну; текст своими словами видно только в админке.
// В приложении: карточка «Что помешало откликнуться?» после закрытого без отправки окна отклика, без входа
// тоже, — только числа за день (survey_counts).
import { adminGuard } from "./auth.ts";
import { clientIp } from "./admin-logins.ts";
import type { Ctx } from "./app.ts";
import type { Db } from "./db.ts";
import { HttpError, route, type Route } from "./http.ts";
import { iso } from "./seekers.ts";
import { localDay } from "./time.ts";

/** Волна опроса: с какого и до какого дня (по Казахстану, не включая until) бот задаёт вопрос. */
export const WAVE = { id: "2612", from: "2026-12-03", until: "2026-12-17" } as const;
/** Сколько дней после профиля человека не спрашиваем: сначала пусть посмотрит вакансии. */
export const FRESH_DAYS = 2;
/**
 * Начало сообщения «Напишите ответ…» в боте. Ответ на сообщение с такой меткой бот на Cloudflare передаёт серверу
 * (SERVER_REPLY в bot/src/index.js), а internal.ts сохраняет его как ответ своими словами.
 */
export const SURVEY_ASK = { ru: "✍️ Ответ на опрос", kk: "✍️ Сауалнамаға жауап" } as const;
export const isSurveyReply = (asked: string | undefined) => !!asked && Object.values(SURVEY_ASK).some((m) => asked.startsWith(m));

/** Вопросы в боте по этапу и коды кнопок. Порядок кнопок — как здесь. */
export const BOT_SEGMENTS = {
  not_applied: ["none_fit", "far", "pay", "how", "shy", "look"],
  applied: ["more_near", "answers", "what_write", "trusted", "profile", "ok"],
  invited: ["match", "pay", "terms", "closed", "skipped"],
  hired: ["near", "fast", "profile", "reminders", "digest", "other"],
} as const;
export type BotSegment = keyof typeof BOT_SEGMENTS;

/** Карточка в приложении после закрытого окна отклика. */
export const APP_SEGMENTS = {
  sheet_close: ["not_fit", "no_answer", "what_write", "no_whatsapp", "later"],
} as const;
type AppSegment = keyof typeof APP_SEGMENTS;

const DAY_MS = 24 * 60 * 60_000;
const TEXT_MAX = 1000;
/** Сколько дней после вопроса принимаем ответ кнопкой и ответ своими словами. */
const OPEN_DAYS = 14;
/** Сколько ответов карточки в приложении в день считаем от одного человека или адреса. */
const APP_PER_DAY = 5;

/** Этап человека сейчас: по самой продвинутой стадии его откликов. */
export function segmentOf(db: Db, seekerId: number): BotSegment {
  const stages = new Set(
    (db.prepare("SELECT stage, sent_at FROM applications WHERE seeker_id = ?").all(seekerId) as { stage: string; sent_at: string | null }[])
      .flatMap((a) => [a.stage, a.sent_at ? "was_sent" : ""]),
  );
  if (stages.has("hired") || stages.has("offer")) return "hired";
  if (stages.has("invited") || stages.has("interview")) return "invited";
  if (stages.has("was_sent") || ["sent", "seen", "no_answer", "rejected"].some((s) => stages.has(s))) return "applied";
  return "not_applied";
}

/** Ответ кнопкой. false — такой кнопки у этого вопроса нет. */
export function saveAnswer(db: Db, seekerId: number, segment: BotSegment, answer: string, now: number): boolean {
  if (!(BOT_SEGMENTS[segment] as readonly string[]).includes(answer)) return false;
  db.prepare(
    `INSERT INTO survey_answers (seeker_id, wave, segment, answer, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (seeker_id, wave) DO UPDATE SET segment = excluded.segment, answer = excluded.answer, at = excluded.at`,
  ).run(seekerId, WAVE.id, segment, answer, iso(now));
  return true;
}

/** «✍️ Своими словами»: ждём ответа на сообщение бота. */
export function askText(db: Db, seekerId: number, segment: BotSegment, now: number): void {
  db.prepare(
    `INSERT INTO survey_answers (seeker_id, wave, segment, text_asked_at, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (seeker_id, wave) DO UPDATE SET text_asked_at = excluded.text_asked_at`,
  ).run(seekerId, WAVE.id, segment, iso(now), iso(now));
}

/** Кнопки под вопросом опроса ещё работают: ответить можно и после того, как напоминание закрылось. */
export const surveyOpen = (r: { sent_at: string | null }, now: number) => !!r.sent_at && now < Date.parse(r.sent_at) + OPEN_DAYS * DAY_MS;

/** Ответ своими словами. false — его не просили (или давно). */
export function saveText(db: Db, seekerId: number, text: string, now: number): boolean {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
  if (!clean) return false;
  const { changes } = db
    .prepare(
      `UPDATE survey_answers SET text = CASE WHEN text IS NULL THEN ? ELSE text || ' / ' || ? END
       WHERE id = (SELECT id FROM survey_answers WHERE seeker_id = ? AND text_asked_at >= ? ORDER BY text_asked_at DESC LIMIT 1)`,
    )
    .run(clean, clean, seekerId, iso(now - OPEN_DAYS * DAY_MS));
  return Number(changes) > 0;
}

function countApp(db: Db, segment: AppSegment, answer: string, now: number) {
  db.prepare(
    `INSERT INTO survey_counts (day, wave, segment, answer, n) VALUES (?, ?, ?, ?, 1)
     ON CONFLICT (day, wave, segment, answer) DO UPDATE SET n = n + 1`,
  ).run(localDay(now), WAVE.id, segment, answer);
}

export function surveyRoutes(ctx: Ctx): Route[] {
  // Предел ответов карточки в день — только в памяти процесса, как у шагов окна отклика (funnel.ts)
  let day = "";
  const taken = new Map<string, number>();
  return [
    // Ответ карточки в приложении: можно и без входа (сайт открывает приложение без Telegram). Человек не записывается
    route("POST", "api", "/me/survey", async (req) => {
      let key: string;
      try {
        key = `u${ctx.auth(req).user.id}`;
      } catch {
        key = `ip${clientIp(req)}`;
      }
      const body = (await req.json<Record<string, unknown>>()) ?? {};
      const segment = body.segment as AppSegment;
      if (!Object.hasOwn(APP_SEGMENTS, segment)) throw new HttpError(400, `Поле segment: ${Object.keys(APP_SEGMENTS).join(", ")}`);
      if (!(APP_SEGMENTS[segment] as readonly unknown[]).includes(body.answer)) {
        throw new HttpError(400, `Поле answer: ${APP_SEGMENTS[segment].join(", ")}`);
      }
      const now = ctx.now();
      if (localDay(now) !== day) {
        day = localDay(now);
        taken.clear();
      }
      const n = taken.get(key) ?? 0;
      if (n < APP_PER_DAY) {
        taken.set(key, n + 1);
        countApp(ctx.db, segment, body.answer as string, now);
      }
      return { status: 204 };
    }),

    // Админка, вкладка «Опрос»: числа по вопросам и ответы своими словами (без имён и номеров)
    route("GET", "api", "/admin/survey", (req) => {
      adminGuard(ctx)(req);
      const bot = ctx.db
        .prepare(
          `SELECT segment, coalesce(answer, '') AS answer, COUNT(*) AS n FROM survey_answers WHERE wave = ?
           GROUP BY 1, 2 ORDER BY 1, 3 DESC, 2`,
        )
        .all(WAVE.id);
      const asked = ctx.db
        .prepare("SELECT COUNT(*) AS sent FROM reminders WHERE kind = 'survey' AND key = ? AND sent_at IS NOT NULL")
        .get(`survey:${WAVE.id}`) as { sent: number };
      const app = ctx.db
        .prepare("SELECT segment, answer, SUM(n) AS n FROM survey_counts WHERE wave = ? GROUP BY 1, 2 ORDER BY 1, 3 DESC, 2")
        .all(WAVE.id);
      const texts = ctx.db
        .prepare(
          `SELECT at, segment, coalesce(answer, '') AS answer, text FROM survey_answers
           WHERE wave = ? AND text IS NOT NULL ORDER BY at DESC LIMIT 500`,
        )
        .all(WAVE.id);
      return {
        headers: { "Cache-Control": "no-store" },
        json: { wave: WAVE, sent: Number(asked.sent), bot, app, texts },
      };
    }),
  ];
}
