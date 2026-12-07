// Лента уведомлений соискателя в приложении (Мирас 07.12: «есть в его кабинете соискателя все уведомления?»).
//
// Отдельно уведомления не хранятся: лента собирается из того, что уже есть в базе. Просмотры профиля
// (views: по ссылке отклика или общей, «Показать телефон»), ответы работодателя (application_events: приглашение,
// отказ, оффер), его сообщения (messages) и напоминания и подборки, которые бот отправил (reminders). Поэтому
// в ленте сразу и прошлое, а удаление отклика или профиля стирает и уведомления о нём.
// Бот пишет не обо всём (повторные просмотры и просмотры по общей ссылке только здесь), а то, что бот
// не смог доставить (человек заблокировал его), в ленте тоже есть: отметка delivered = false.

import type { Ctx } from "./app.ts";
import type { Db } from "./db.ts";
import { HttpError, route, type Route } from "./http.ts";
import { getSeeker, iso } from "./seekers.ts";

/** Сколько уведомлений отдаём: дальше старое, его никто не листает. */
export const NOTICES_LIMIT = 100;
/** Непрочитанными считаем только свежие: иначе в первый раз светилась бы вся история. */
export const UNREAD_DAYS = 14;

export type NoticeKind = "view" | "phone" | "invited" | "interview" | "offer" | "hired" | "rejected" | "message" | "reminder";

export interface Notice {
  id: string;
  kind: NoticeKind;
  at: string;
  /** Отклик, к которому относится: название вакансии, работодатель и город, как в «Мои». */
  application: { id: number; vacancy_id: string; title: string; title_kk: string | null; employer: string | null; city: string | null } | null;
  /** Кто открыл профиль, если известно (заведение из отклика). */
  viewer: string | null;
  /** Текст: начало сообщения работодателя или своё напоминание. */
  text: string | null;
  /** Вид напоминания (write_again, digest, hot, …), только у kind reminder. */
  reminder: string | null;
  /** Дошло ли сообщение бота (только у напоминаний): false — бот заблокирован или не запускался. */
  delivered: boolean | null;
  unread: boolean;
}

type Row = {
  id: string;
  kind: string;
  at: string;
  application_id: number | null;
  viewer: string | null;
  text: string | null;
  reminder: string | null;
  delivered: number | null;
};

export function listNotices(db: Db, seekerId: number, now: number, limit = NOTICES_LIMIT): { notices: Notice[]; unread: number } {
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT 'v' || v.id AS id, CASE WHEN v.phone_shown = 1 THEN 'phone' ELSE 'view' END AS kind, v.at AS at,
           v.application_id AS application_id, v.viewer AS viewer, NULL AS text, NULL AS reminder, NULL AS delivered
         FROM views v WHERE v.seeker_id = ?
         UNION ALL
         -- «Просмотрен» не берём: о нём уже говорит просмотр профиля
         SELECT 'e' || e.id, e.stage, e.at, e.application_id, NULL, NULL, NULL, NULL
         FROM application_events e JOIN applications a ON a.id = e.application_id
         WHERE a.seeker_id = ? AND e.by = 'employer' AND e.stage IN ('invited', 'interview', 'offer', 'hired', 'rejected')
         UNION ALL
         SELECT 'm' || m.id, 'message', m.at, m.application_id, NULL, substr(m.text, 1, 300), NULL, NULL
         FROM messages m JOIN applications a ON a.id = m.application_id
         WHERE a.seeker_id = ? AND m.by = 'employer'
         UNION ALL
         -- Напоминания, которые бот отправлял. Подборки приходят несколько раз в день: в ленте одна, последняя за день.
         -- Вопросы опроса — не уведомление
         SELECT 'r' || r.id, 'reminder', r.sent_at, r.application_id, NULL, CASE WHEN r.kind = 'custom' THEN r.text END,
           r.kind, r.message_id IS NOT NULL
         FROM reminders r
         WHERE r.seeker_id = ? AND r.sent_at IS NOT NULL AND r.kind NOT IN ('survey', 'digest')
         UNION ALL
         SELECT 'r' || MAX(r.id), 'reminder', MAX(r.sent_at), NULL, NULL, NULL, 'digest', MAX(r.message_id IS NOT NULL)
         FROM reminders r
         WHERE r.seeker_id = ? AND r.sent_at IS NOT NULL AND r.kind = 'digest'
         GROUP BY date(r.sent_at, '+5 hours')
       ) ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(seekerId, seekerId, seekerId, seekerId, seekerId, limit) as unknown as Row[];

  const ids = [...new Set(rows.map((r) => r.application_id).filter((id): id is number => id !== null))];
  const apps = new Map<number, Notice["application"]>();
  if (ids.length) {
    const found = db
      .prepare(
        `SELECT id, vacancy_id, title, title_kk, employer, city FROM applications
         WHERE seeker_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
      )
      .all(seekerId, ...ids) as unknown as NonNullable<Notice["application"]>[];
    for (const a of found) apps.set(a.id, { ...a });
  }

  const read = (db.prepare("SELECT notices_read_at FROM seekers WHERE id = ?").get(seekerId) as { notices_read_at: string | null } | undefined)
    ?.notices_read_at;
  const fresh = iso(now - UNREAD_DAYS * 86_400_000);
  const since = read && read > fresh ? read : fresh;
  let unread = 0;
  const notices = rows.map((r): Notice => {
    const isNew = r.at > since;
    if (isNew) unread++;
    return {
      id: r.id,
      kind: r.kind as NoticeKind,
      at: r.at,
      // Отклик могли удалить, а просмотр по его ссылке остался: тогда без вакансии
      application: r.application_id !== null ? (apps.get(r.application_id) ?? null) : null,
      viewer: r.viewer,
      text: r.text,
      reminder: r.reminder,
      delivered: r.delivered === null ? null : r.delivered === 1,
      unread: isNew,
    };
  });
  return { notices, unread };
}

export function markNoticesRead(db: Db, seekerId: number, now: number): void {
  db.prepare("UPDATE seekers SET notices_read_at = ? WHERE id = ?").run(iso(now), seekerId);
}

export function noticeRoutes(ctx: Ctx): Route[] {
  const seekerOf = (req: Parameters<Route["handler"]>[0]) => {
    const { user } = ctx.auth(req);
    const seeker = getSeeker(ctx.db, user.id);
    if (!seeker) throw new HttpError(404, "Профиля ещё нет");
    return seeker;
  };
  return [
    route("GET", "api", "/me/notices", (req) => {
      const seeker = seekerOf(req);
      return { headers: { "Cache-Control": "no-store" }, json: listNotices(ctx.db, seeker.id, ctx.now()) };
    }),
    // Открыл ленту: всё, что в ней было, прочитано
    route("POST", "api", "/me/notices/read", (req) => {
      const seeker = seekerOf(req);
      markNoticesRead(ctx.db, seeker.id, ctx.now());
      return { json: { unread: 0 } };
    }),
  ];
}
