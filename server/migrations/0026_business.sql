-- Чаты рабочего аккаунта @manager_vacante (server/src/business.ts). Аккаунт подключает бота @vacantekz_bot
-- в Telegram Business → Чат-боты, бот передаёт серверу каждое сообщение этих чатов, сервер их хранит здесь
-- (в Казахстане, как профили), отвечает на частые вопросы и отдаёт остальные ассистенту.

-- Подключения: кто подключил бота и что ему разрешено
CREATE TABLE biz_connections (
  id TEXT PRIMARY KEY,                  -- business_connection_id из Telegram
  owner_id INTEGER NOT NULL,            -- id аккаунта, который подключил бота (@manager_vacante)
  owner_chat INTEGER,                   -- чат владельца с ботом: туда бот пишет о подключении
  owner_name TEXT NOT NULL DEFAULT '',
  owner_username TEXT,
  can_reply INTEGER NOT NULL DEFAULT 0, -- владелец разрешил боту отвечать
  enabled INTEGER NOT NULL DEFAULT 1,   -- 0: бота отключили
  updated_at TEXT NOT NULL
);

-- Разговоры: один на собеседника. id — наш номер, только его видит ассистент (без имени и id в Telegram)
CREATE TABLE biz_chats (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,            -- чей это чат: аккаунт, подключивший бота
  connection_id TEXT NOT NULL,          -- последнее подключение, через него бот отвечает
  chat_id INTEGER NOT NULL,             -- id собеседника в Telegram
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT,
  username TEXT,
  lang TEXT,                            -- ru или kk: на каком языке он пишет
  created_at TEXT NOT NULL,
  last_at TEXT NOT NULL,                -- последнее сообщение в любую сторону
  last_in_at TEXT,                      -- последнее сообщение собеседника
  last_owner_at TEXT,                   -- последний ответ владельца руками
  last_auto_at TEXT,                    -- последний ответ бота (автоответ или ассистент)
  waiting INTEGER NOT NULL DEFAULT 0,   -- 1: последнее сообщение собеседника пока без ответа
  agent_at TEXT,                        -- ассистент смотрел разговор и решил не отвечать
  auto_topics TEXT NOT NULL DEFAULT '{}', -- тема автоответа → когда на неё отвечали (JSON)
  UNIQUE (owner_id, chat_id)
);
CREATE INDEX biz_chats_last ON biz_chats (last_at);

-- Сообщения. author: client — собеседник, owner — владелец аккаунта руками, auto — автоответ,
-- agent — ответ ассистента, bot — другое сообщение от имени бота
CREATE TABLE biz_messages (
  id INTEGER PRIMARY KEY,
  chat_ref INTEGER NOT NULL REFERENCES biz_chats (id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('client', 'owner', 'auto', 'agent', 'bot')),
  kind TEXT NOT NULL DEFAULT 'text',    -- text, photo, voice, video, video_note, document, sticker, contact, location, other
  text TEXT NOT NULL DEFAULT '',        -- текст или подпись; у удалённых пусто
  at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT,                      -- сообщение удалили в Telegram: текст стираем, строку оставляем
  UNIQUE (chat_ref, message_id)
);
CREATE INDEX biz_messages_chat ON biz_messages (chat_ref, at);
