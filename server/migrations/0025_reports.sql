-- Жалобы соискателей на вакансии (POST /me/report, server/src/reports.ts). До 2026-12-02 жалоба уходила только
-- модераторам в бот и нигде не хранилась: её видел тот, кто открыл чат. Теперь каждая жалоба лежит здесь,
-- видна в админке (вкладка «Жалобы», GET /admin/reports) и в workflow «Статистика». Хранится 180 дней.
-- CHECK на reason нет намеренно: новый повод не должен требовать пересборки таблицы. Поводы проверяет код.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,                     -- ISO 8601, UTC
  vacancy_id TEXT NOT NULL,             -- id карточки на сайте: hh-…, tg-…, bot-…
  title TEXT NOT NULL DEFAULT '',
  employer TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',         -- только https://vacante.kz/…
  reason TEXT NOT NULL,                 -- fraud | prepay | contacts | closed | wrong | other
  text TEXT NOT NULL DEFAULT '',        -- что написал человек, до 500 знаков
  tg_id INTEGER NOT NULL,               -- Telegram id того, кто пожаловался: чтобы модератор мог ему написать
  delivered INTEGER,                    -- скольким модераторам бот отправил жалобу; NULL — бот не ответил
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done')),
  done_at TEXT                          -- когда модератор отметил «Разобрано»
);
CREATE INDEX reports_at ON reports (at);
