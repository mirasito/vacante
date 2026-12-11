-- Кабинет работодателя: вход по номеру телефона и «Про» прямо из кабинета (Мирас 11.12: «подключение сразу в топ
-- вакансии через предложение, которое рассылаешь, по входу верному номера, чтобы сразу видно было кабинет, все
-- отклики»; server/src/cabinet-auth.ts, server/src/cabinet-pro.ts).
--
-- Вход по номеру: тот номер, на который мы написали, стоит в его же объявлении. Новый вид входа phone. В sqlite
-- CHECK не поменять, поэтому таблицы входов пересоздаются с теми же данными (как в 0032_hot.sql). Старые таблицы
-- удаляются, когда на них уже никто не ссылается (сначала зависимые), иначе ON DELETE CASCADE стёр бы доступы.

CREATE TABLE cabinet_accounts_new (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('tg', 'google', 'email', 'phone')),
  subject TEXT NOT NULL,               -- tg: id в Telegram; google: sub; email: адрес в нижнем регистре; phone: цифры 77011234567
  name TEXT,
  email TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL,
  UNIQUE (kind, subject)
);
INSERT INTO cabinet_accounts_new (id, kind, subject, name, email, created_at, last_login_at)
SELECT id, kind, subject, name, email, created_at, last_login_at FROM cabinet_accounts;

CREATE TABLE cabinet_access_new (
  account_id INTEGER NOT NULL REFERENCES cabinet_accounts_new (id) ON DELETE CASCADE,
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  via TEXT NOT NULL,                   -- link: вошёл, открыв ссылку из нашего письма; phone: ввёл номер из своего объявления
  created_at TEXT NOT NULL,
  removed_at TEXT,
  PRIMARY KEY (account_id, employer_id)
);
INSERT INTO cabinet_access_new (account_id, employer_id, via, created_at, removed_at)
SELECT account_id, employer_id, via, created_at, removed_at FROM cabinet_access;

CREATE TABLE cabinet_codes_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('tg', 'email')),
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  browser TEXT NOT NULL,
  email TEXT,
  secret TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  account_id INTEGER REFERENCES cabinet_accounts_new (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
INSERT INTO cabinet_codes_new (id, kind, employer_id, browser, email, secret, tries, account_id, created_at)
SELECT id, kind, employer_id, browser, email, secret, tries, account_id, created_at FROM cabinet_codes;

DROP TABLE cabinet_access;
DROP TABLE cabinet_codes;
DROP TABLE cabinet_accounts;
-- Переименование правит и ссылки в новых таблицах: cabinet_accounts_new → cabinet_accounts
ALTER TABLE cabinet_accounts_new RENAME TO cabinet_accounts;
ALTER TABLE cabinet_access_new RENAME TO cabinet_access;
ALTER TABLE cabinet_codes_new RENAME TO cabinet_codes;
CREATE INDEX cabinet_access_employer ON cabinet_access (employer_id);
CREATE INDEX cabinet_codes_created ON cabinet_codes (created_at);

-- «Про» из кабинета: работодатель нажал «Я оплатил» под реквизитами Kaspi. Деньги и решение модератора — в боте
-- (bot/src/xpro.js, payments.kind = 'ext'), здесь заказ для кабинета и чтобы написать работодателю о решении.
CREATE TABLE cabinet_pro (
  id INTEGER PRIMARY KEY,              -- номер заказа: его знает бот (payments.ext → order)
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  vacancy_id TEXT NOT NULL,            -- id вакансии на сайте
  title TEXT NOT NULL,
  city TEXT,
  account_id INTEGER REFERENCES cabinet_accounts (id) ON DELETE SET NULL,  -- кто нажал «Я оплатил»
  amount INTEGER NOT NULL,
  days INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  payment_id INTEGER,                  -- номер оплаты в боте
  until TEXT,                          -- до когда Про (ISO, UTC), после «Деньги пришли»
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX cabinet_pro_employer ON cabinet_pro (employer_id, vacancy_id);
