-- Открытия кабинета работодателя p.vacante.kz/e/<ключ> и страницы «Поднять в топ» /e/<ключ>/pro/<вакансия> по дням
-- (время Казахстана): шаг воронки «письмо → кабинет → вход → сводка → «Поднять в топ» → оплата» в отчёте Мирасу
-- (server/deploy/report.sql). Только число на работодателя и день; превью ссылок (WhatsApp, Telegram) не считаются.
CREATE TABLE cabinet_hits (
  day TEXT NOT NULL,
  employer_id INTEGER NOT NULL REFERENCES employers (id) ON DELETE CASCADE,
  page TEXT NOT NULL CHECK (page IN ('cabinet', 'pro')),
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, employer_id, page)
);
