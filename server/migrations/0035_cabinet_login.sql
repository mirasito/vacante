-- Вход в кабинет работодателя по ссылке p.vacante.kz/e/<ключ> (server/src/cabinet-auth.ts, Мирас 07.12): без входа
-- на странице только вакансии и число нажатий, имена, телефоны и профили кандидатов — после входа через Telegram,
-- Google или код на почту. Кто вошёл, открыв ссылку из нашего письма, получает доступ к этому работодателю.

-- Кто входил: один Telegram, один аккаунт Google или одна почта — одна строка
CREATE TABLE cabinet_accounts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('tg', 'google', 'email')),
  subject TEXT NOT NULL,               -- tg: id в Telegram; google: sub; email: адрес в нижнем регистре
  name TEXT,                           -- имя из Telegram или Google
  email TEXT,                          -- почта Google или почта, на которую пришёл код
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL,
  UNIQUE (kind, subject)
);

-- К каким работодателям у входа есть доступ. Первый по времени (не убранный) — владелец: видит остальных и может убрать
CREATE TABLE cabinet_access (
  account_id INTEGER NOT NULL REFERENCES cabinet_accounts (id) ON DELETE CASCADE,
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  via TEXT NOT NULL,                   -- link: вошёл, открыв ссылку из нашего письма
  created_at TEXT NOT NULL,
  removed_at TEXT,                     -- владелец убрал доступ: эта же ссылка его больше не вернёт
  PRIMARY KEY (account_id, employer_id)
);
CREATE INDEX cabinet_access_employer ON cabinet_access (employer_id);

-- Начатые входы: Telegram ждёт «Да, войти» в боте, почта ждёт код из письма. Живут минуты, старые стираются
CREATE TABLE cabinet_codes (
  id TEXT PRIMARY KEY,                 -- случайный: t.me/<бот>?start=ecab_<id> или адрес страницы ввода кода
  kind TEXT NOT NULL CHECK (kind IN ('tg', 'email')),
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  browser TEXT NOT NULL,               -- sha256 метки из куки браузера, который начал вход: войдёт только он
  email TEXT,
  secret TEXT,                         -- подпись кода из письма (сам код не храним)
  tries INTEGER NOT NULL DEFAULT 0,
  account_id INTEGER REFERENCES cabinet_accounts (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX cabinet_codes_created ON cabinet_codes (created_at);
