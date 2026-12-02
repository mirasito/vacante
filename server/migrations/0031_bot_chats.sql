-- Переписка бота @vacantekz_bot с работодателями (2026-12-02, Мирас: «Где вообще все коммуникации с ботом?
-- Я ничего не вижу по боту», выбрал «С работодателями»). Бот на Cloudflare о людях ничего не хранит, поэтому
-- после каждого обновления передаёт сюда (/internal/botlog) сообщения в чатах тех, у кого есть вакансия в боте:
-- что работодатель написал или нажал и что ответил бот. Хранится только здесь, в Казахстане, видно в админке
-- → «Переписка бота». Сообщение работодателя своими словами бот пересылает в @manager_vacante (/internal/botforward),
-- а ответ менеджера на пересланное уходит работодателю от имени бота (server/src/botchats.ts).

-- Чат работодателя с ботом: один на человека
CREATE TABLE bot_chats (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL UNIQUE,      -- id работодателя в Telegram (его личный чат с ботом)
  name TEXT NOT NULL DEFAULT '',
  username TEXT,
  jobs TEXT NOT NULL DEFAULT '[]',      -- его вакансии в боте, последние первыми: [{id, title, status, step, pro, kind}]
  created_at TEXT NOT NULL,
  last_at TEXT NOT NULL,                -- последнее сообщение в любую сторону
  last_in_at TEXT,                      -- последнее сообщение или нажатие работодателя
  waiting INTEGER NOT NULL DEFAULT 0,   -- 1: написал своими словами, менеджер пока не ответил
  forwarded_at TEXT                     -- последняя пересылка в @manager_vacante
);
CREATE INDEX bot_chats_last ON bot_chats (last_at);

-- Сообщения. author: employer — работодатель, bot — бот, manager — ответ менеджера через бота.
-- kind: text, button (нажал кнопку, text — её надпись), edit (бот изменил своё сообщение), photo, document, …
CREATE TABLE bot_messages (
  id INTEGER PRIMARY KEY,
  chat_ref INTEGER NOT NULL REFERENCES bot_chats (id) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK (author IN ('employer', 'bot', 'manager')),
  kind TEXT NOT NULL DEFAULT 'text',
  text TEXT NOT NULL DEFAULT '',
  buttons TEXT,                         -- надписи кнопок под сообщением бота через « · »
  at TEXT NOT NULL
);
CREATE INDEX bot_messages_chat ON bot_messages (chat_ref, at);

-- Пересланные в @manager_vacante сообщения: на какое сообщение в чате менеджера с ботом ответить, чтобы ответ
-- ушёл этому работодателю
CREATE TABLE bot_forwards (
  owner_chat INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  chat_ref INTEGER NOT NULL REFERENCES bot_chats (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  PRIMARY KEY (owner_chat, message_id)
);
