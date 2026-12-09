-- WhatsApp Мираса через службу vacante-wa (server/wa, server/src/whatsapp.ts; Мирас 09.12 выбрал «Без API, мой номер»).
-- Здесь только чаты с работодателями, которым vacante написал сам: их номера из открытых объявлений.
-- Сообщения из остальных чатов Мираса служба на сервер не передаёт, в базе их нет.
CREATE TABLE wa_chats (
  id INTEGER PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,            -- только цифры: 77011234567
  employer_id INTEGER,                   -- работодатель в CRM, если знаем
  label TEXT NOT NULL DEFAULT '',        -- название работодателя: для админки и ассистента
  vacancies TEXT NOT NULL DEFAULT '[]',  -- id вакансий, о которых писали
  lang TEXT,
  created_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  last_in_at TEXT,                       -- последнее сообщение работодателя
  last_owner_at TEXT,                    -- Мирас написал сам с телефона
  waiting INTEGER NOT NULL DEFAULT 0,    -- работодатель ждёт ответа
  agent_at TEXT,                         -- ассистент посмотрел разговор и оставил его Мирасу
  stopped_at TEXT                        -- ответил «нет» или попросил не писать: первыми больше не пишем
);

CREATE TABLE wa_messages (
  id INTEGER PRIMARY KEY,
  chat_ref INTEGER NOT NULL REFERENCES wa_chats (id),
  wa_id TEXT NOT NULL,                   -- номер сообщения в WhatsApp
  -- client — работодатель, owner — Мирас с телефона, outreach — наше первое письмо, agent — ассистент,
  -- note — пометка вместо письма, которое ушло раньше вручную из WhatsApp Web
  author TEXT NOT NULL CHECK (author IN ('client', 'owner', 'outreach', 'agent', 'note')),
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT,
  UNIQUE (chat_ref, wa_id)
);

-- Очередь первых писем: служба отправляет их по одному с паузами (whatsapp.ts, startWhatsAppOutbox)
CREATE TABLE wa_outbox (
  id INTEGER PRIMARY KEY,
  chat_ref INTEGER NOT NULL REFERENCES wa_chats (id),
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'cancelled')),
  sent_at TEXT,
  error TEXT
);
CREATE INDEX wa_outbox_status ON wa_outbox (status, id);

-- Состояние службы и рассылки: key → value (state, paused, pause_reason, restricted, quota, qr_message …)
CREATE TABLE wa_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
