-- Попытка отклика и «Удалось связаться?» (2026-12-02, разбор откликов соискателей).
--
-- 1. Человек нажал в окне отклика «Открыть WhatsApp», «Позвонить», Telegram, hh.kz или пост, но «Да, отправлено»
--    ещё не нажал: из WhatsApp в Telegram возвращаются не все. Отклик остаётся «Нравится», а попытка
--    записывается: когда и каким способом. Через час бот спрашивает «Удалось связаться?».
ALTER TABLE applications ADD COLUMN tried_at TEXT;
ALTER TABLE applications ADD COLUMN tried_method TEXT CHECK (tried_method IN ('whatsapp', 'telegram', 'call', 'hh', 'bot', 'post'));

-- 2. Новый вид напоминания contact_check. В sqlite CHECK не поменять, поэтому таблица пересоздаётся
--    с теми же данными, индексами и связями (как 0004_reminders.sql плюс новый вид).
CREATE TABLE reminders_new (
  id INTEGER PRIMARY KEY,
  seeker_id INTEGER NOT NULL REFERENCES seekers (id) ON DELETE CASCADE,
  application_id INTEGER REFERENCES applications (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'write_again', 'status_check', 'interview_eve', 'interview_soon', 'how_was_it', 'start_eve', 'profile', 'week', 'custom',
    'contact_check'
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

-- 3. Шаги окна отклика обезличенными числами за день: открыл окно, выбрал способ, нашли ли контакт,
--    открыл WhatsApp или звонок, ответил «Да» или «Нет», на каком шаге закрыл. Видно у всех, с профилем
--    и без (who), по виду вакансии (vkind: channel, hh, bot, olx, other) и способу (method, '' — без способа).
CREATE TABLE apply_steps (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  vkind TEXT NOT NULL,
  who TEXT NOT NULL CHECK (who IN ('profile', 'plain')),
  step TEXT NOT NULL,
  method TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source, vkind, who, step, method)
);
