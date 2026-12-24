-- Ассистент отвечает работодателям в боте @vacantekz_bot (2026-12-14, Мирас: «боту пишет работодатель — тоже
-- сам отвечай!!!»). Сообщение работодателя своими словами по-прежнему пересылается в @manager_vacante, а раз в
-- час вместе с чатами @manager_vacante и WhatsApp достаётся ассистенту (workflow chats.yml, server/src/botchats.ts).

-- Когда ассистент посмотрел разговор и оставил его Мирасу: до нового сообщения работодателя не показываем
ALTER TABLE bot_chats ADD COLUMN agent_at TEXT;

-- Новый автор сообщения: assistant — ответ ассистента через бота. CHECK в SQLite не поменять, пересоздаём таблицу
CREATE TABLE bot_messages_new (
  id INTEGER PRIMARY KEY,
  chat_ref INTEGER NOT NULL REFERENCES bot_chats (id) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK (author IN ('employer', 'bot', 'manager', 'assistant')),
  kind TEXT NOT NULL DEFAULT 'text',
  text TEXT NOT NULL DEFAULT '',
  buttons TEXT,
  at TEXT NOT NULL
);
INSERT INTO bot_messages_new (id, chat_ref, author, kind, text, buttons, at)
SELECT id, chat_ref, author, kind, text, buttons, at FROM bot_messages;
DROP TABLE bot_messages;
ALTER TABLE bot_messages_new RENAME TO bot_messages;
CREATE INDEX bot_messages_chat ON bot_messages (chat_ref, at);
