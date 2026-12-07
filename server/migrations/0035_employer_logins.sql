-- Вход работодателя в кабинет по ссылке p.vacante.kz/e/<ключ> (server/src/employer-login.ts, Мирас 07.12):
-- все отклики с профилями видны только после входа через Telegram, Google или почту.
-- Кто и как входил в какой кабинет: subject — номер в Telegram, sub из Google или адрес почты.
CREATE TABLE employer_logins (
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('tg', 'google', 'email')),
  subject TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  email TEXT,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  visits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (employer_id, provider, subject)
);

-- Код для входа по почте: в базе только подпись кода, сам код есть лишь в письме. Строка на адрес,
-- новый код заменяет старый; sent и window — сколько писем ушло на адрес за текущий час.
CREATE TABLE employer_login_codes (
  email TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 1,
  window_at TEXT NOT NULL
);
