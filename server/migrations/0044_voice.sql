-- Голосовые сообщения (2026-12-21, Мирас: «аудио ты тоже должен прослушивать и отвечать текстом!»).
-- Голосовые, аудио и кружки в @manager_vacante, WhatsApp Мираса и боте сервер расшифровывает сам
-- (server/src/voice.ts, служба vacante-voice с whisper.cpp). В базе остаётся только текст, запись
-- стирается сразу после расшифровки.

-- Расшифровка сообщения: её видят админка и ассистент. NULL — не голосовое или расшифровки нет
ALTER TABLE biz_messages ADD COLUMN transcript TEXT;
ALTER TABLE wa_messages ADD COLUMN transcript TEXT;
ALTER TABLE bot_messages ADD COLUMN transcript TEXT;

-- Очередь расшифровки. source: biz — чаты @manager_vacante (biz_messages), wa — WhatsApp (wa_messages),
-- bot — бот @vacantekz_bot (bot_messages); message_ref — строка в этой таблице, chat_ref — её чат.
-- status: new — ждёт скачивания из Telegram, queued — запись в папке службы, done — расшифровано,
-- failed — не вышло, skipped — слишком длинное
CREATE TABLE voice_jobs (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('biz', 'wa', 'bot')),
  message_ref INTEGER NOT NULL,
  chat_ref INTEGER NOT NULL,
  kind TEXT NOT NULL,
  seconds INTEGER,
  file_id TEXT,                           -- что скачать из Telegram; стираем, когда скачали
  status TEXT NOT NULL CHECK (status IN ('new', 'queued', 'done', 'failed', 'skipped')),
  tries INTEGER NOT NULL DEFAULT 0,
  lang TEXT,                              -- язык, который узнал whisper: ru, kk…
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source, message_ref)
);
CREATE INDEX voice_jobs_status ON voice_jobs (status, updated_at);
CREATE INDEX voice_jobs_chat ON voice_jobs (source, chat_ref, status);
