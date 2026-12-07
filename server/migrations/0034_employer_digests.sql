-- Ежедневная сводка работодателю из каналов в бот (server/src/employer-cabinet.ts, Мирас 07.12): кто нажал ссылку
-- t.me/<бот>?start=otk_<id>-<код> из нашего письма. Код — подпись номера работодателя ключом из токена бота, в базе его нет.
CREATE TABLE employer_digests (
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  tg_chat INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_day TEXT,                       -- за какой день (ГГГГ-ММ-ДД, время Казахстана) уже прислали сводку
  last_app INTEGER NOT NULL DEFAULT 0, -- последний отклик с профилем, который уже был в сводке
  sent INTEGER NOT NULL DEFAULT 0,     -- сколько сводок ушло
  stopped_at TEXT,                     -- «Не присылать» или бот заблокирован
  PRIMARY KEY (employer_id, tg_chat)
);
