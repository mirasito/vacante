// Жалобы соискателей на вакансии: сохраняем каждую (таблица reports, миграция 0025) и показываем в админке
// vacante.kz/admin/ во вкладке «Жалобы». Модераторам в бот жалоба по-прежнему приходит сразу (v2.ts → бот),
// здесь же записано, скольким из них бот её отправил. Записи старше KEEP_DAYS удаляются.
import type { Db } from "./db.ts";
import { iso } from "./seekers.ts";

export const REPORT_REASONS = ["fraud", "prepay", "contacts", "closed", "wrong", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

const KEEP_DAYS = 180;
const DAY_MS = 24 * 60 * 60_000;

export interface Report {
  vacancy_id: string;
  title: string;
  employer: string;
  url: string;
  reason: ReportReason;
  text: string;
  from: number;
}

export interface ReportRow {
  id: number;
  at: string;
  vacancy_id: string;
  title: string;
  employer: string;
  url: string;
  reason: ReportReason;
  text: string;
  tg_id: number;
  delivered: number | null;
  status: "new" | "done";
  done_at: string | null;
}

const cleanedAt = new WeakMap<Db, number>();

/** Сохраняет жалобу и возвращает её id. Раз в час заодно удаляет записи старше KEEP_DAYS. */
export function saveReport(db: Db, r: Report, now: number): number {
  const { lastInsertRowid } = db.prepare(
    "INSERT INTO reports (at, vacancy_id, title, employer, url, reason, text, tg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(iso(now), r.vacancy_id, r.title, r.employer, r.url, r.reason, r.text, r.from);
  if (now - (cleanedAt.get(db) ?? 0) > 60 * 60_000) {
    cleanedAt.set(db, now);
    db.prepare("DELETE FROM reports WHERE at < ?").run(iso(now - KEEP_DAYS * DAY_MS));
  }
  return Number(lastInsertRowid);
}

/** Сколько модераторов получили жалобу в бот. */
export function markDelivered(db: Db, id: number, delivered: number): void {
  db.prepare("UPDATE reports SET delivered = ? WHERE id = ?").run(delivered, id);
}

/** Последние жалобы, новые сверху. */
export function recentReports(db: Db, limit = 300): ReportRow[] {
  return db.prepare(
    "SELECT id, at, vacancy_id, title, employer, url, reason, text, tg_id, delivered, status, done_at FROM reports ORDER BY id DESC LIMIT ?",
  ).all(limit) as unknown as ReportRow[];
}

/** Отметка модератора «Разобрано» или снова «Новая». false — такой жалобы нет. */
export function setReportStatus(db: Db, id: number, status: "new" | "done", now: number): boolean {
  const { changes } = db.prepare("UPDATE reports SET status = ?, done_at = ? WHERE id = ?")
    .run(status, status === "done" ? iso(now) : null, id);
  return Number(changes) > 0;
}
