-- Опрос соискателей (2026-12-02, Мирас: «поспрашиваем у тех, кто отклики делал и не делал… максимально ненавязчиво»).
-- Один вопрос в бот на человека за волну, по тому, где он сейчас: профиль без откликов, отклики без приглашений,
-- пригласили, вышел на работу (server/src/survey.ts). Вопрос — новый вид напоминания survey: так он идёт
-- по общим правилам бота (с 9 до 21, одна подсказка в день). В sqlite CHECK не поменять, поэтому таблица
-- напоминаний пересоздаётся с теми же данными (как в 0028_digest.sql, плюс feed_until из 0029).
CREATE TABLE reminders_new (
  id INTEGER PRIMARY KEY,
  seeker_id INTEGER NOT NULL REFERENCES seekers (id) ON DELETE CASCADE,
  application_id INTEGER REFERENCES applications (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'write_again', 'status_check', 'interview_eve', 'interview_soon', 'how_was_it', 'start_eve', 'profile', 'week', 'custom',
    'contact_check', 'digest', 'survey'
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

-- Ответы из бота: одна строка на человека за волну. answer — код кнопки (NULL, если сразу «Своими словами»),
-- text — ответ своими словами (его видно только в админке, в «Статистику» идут только числа).
-- Удаляется вместе с профилем
CREATE TABLE survey_answers (
  id INTEGER PRIMARY KEY,
  seeker_id INTEGER NOT NULL REFERENCES seekers (id) ON DELETE CASCADE,
  wave TEXT NOT NULL,
  segment TEXT NOT NULL,
  answer TEXT,
  text TEXT,
  text_asked_at TEXT,
  at TEXT NOT NULL,
  UNIQUE (seeker_id, wave)
);

-- Ответы в приложении без входа (карточка «Что помешало откликнуться?»): только числа за день
CREATE TABLE survey_counts (
  day TEXT NOT NULL,
  wave TEXT NOT NULL,
  segment TEXT NOT NULL,
  answer TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, wave, segment, answer)
);
