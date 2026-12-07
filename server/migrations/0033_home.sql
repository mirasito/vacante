-- «Где вы живёте?» раз в день (2026-12-07, Мирас: «у тех, у кого не заполнен город в профиле, раз в день от бота
-- напоминать, чтобы выбрали, и показать, какие это преимущества даёт»). Город в профиле обязателен, а дом с 04.12
-- быстрая анкета не спрашивает: на 07.12 дом указан в 13 профилях из 235. Новый вид напоминания home, ключ
-- home:<день>. В sqlite CHECK не поменять, поэтому таблица напоминаний пересоздаётся с теми же данными
-- (как в 0032_hot.sql плюс новый вид).
CREATE TABLE reminders_new (
  id INTEGER PRIMARY KEY,
  seeker_id INTEGER NOT NULL REFERENCES seekers (id) ON DELETE CASCADE,
  application_id INTEGER REFERENCES applications (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'write_again', 'status_check', 'interview_eve', 'interview_soon', 'how_was_it', 'start_eve', 'profile', 'week', 'custom',
    'contact_check', 'digest', 'survey', 'hot', 'home'
  )),
  key TEXT,
  text TEXT,
  due_at TEXT NOT NULL,
  expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sent', 'done', 'dismissed')),
  closed_by TEXT CHECK (closed_by IN ('seeker', 'system')),
  sent_at TEXT,
  message_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  feed_until TEXT,
  UNIQUE (seeker_id, key)
);
INSERT INTO reminders_new (id, seeker_id, application_id, kind, key, text, due_at, expires_at, status, closed_by, sent_at, message_id,
  created_at, updated_at, feed_until)
SELECT id, seeker_id, application_id, kind, key, text, due_at, expires_at, status, closed_by, sent_at, message_id, created_at, updated_at,
  feed_until
FROM reminders;
DROP TABLE reminders;
ALTER TABLE reminders_new RENAME TO reminders;
CREATE INDEX reminders_due ON reminders (status, due_at);
CREATE INDEX reminders_seeker ON reminders (seeker_id, due_at);
CREATE INDEX reminders_application ON reminders (application_id);
