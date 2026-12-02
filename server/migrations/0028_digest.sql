-- Подборка новых вакансий в бот (2026-12-02, разбор откликов соискателей): из 199 профилей боту разрешили писать 197,
-- а новые вакансии по своим профессиям получали только 49 подписчиков бота. Раз в день в 11:00 человек с профилем
-- получает новые вакансии по профессиям из профиля, ближние к дому первыми, и сколько вакансий в «Мои» ждут отклика.
--
-- Новый вид напоминания digest. В sqlite CHECK не поменять, поэтому таблица пересоздаётся с теми же данными,
-- индексами и связями (как в 0027_contact_check.sql плюс новый вид).
CREATE TABLE reminders_new (
  id INTEGER PRIMARY KEY,
  seeker_id INTEGER NOT NULL REFERENCES seekers (id) ON DELETE CASCADE,
  application_id INTEGER REFERENCES applications (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'write_again', 'status_check', 'interview_eve', 'interview_soon', 'how_was_it', 'start_eve', 'profile', 'week', 'custom',
    'contact_check', 'digest'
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
  UNIQUE (seeker_id, key)
);
INSERT INTO reminders_new (id, seeker_id, application_id, kind, key, text, due_at, expires_at, status, closed_by, sent_at, message_id,
  created_at, updated_at)
SELECT id, seeker_id, application_id, kind, key, text, due_at, expires_at, status, closed_by, sent_at, message_id, created_at, updated_at
FROM reminders;
DROP TABLE reminders;
ALTER TABLE reminders_new RENAME TO reminders;
CREATE INDEX reminders_due ON reminders (status, due_at);
CREATE INDEX reminders_seeker ON reminders (seeker_id, due_at);
CREATE INDEX reminders_application ON reminders (application_id);
