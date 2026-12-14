-- Отклики в боте на вакансии, которые работодатель разместил через @vacantekz_bot (D1 бота, таблица applications):
-- только числа по вакансии и дню (время Казахстана), без людей. Их привозит часовой сбор (vacante/crm_sync.py →
-- /internal/crm/finish), снимок заменяет таблицу целиком. Кабинет p.vacante.kz/e/ показывает их рядом с нажатиями
-- на сайте: один кабинет и для работодателей из каналов, и для работодателей из бота (разбор UX 14.12, пункт 16).
CREATE TABLE bot_applies (
  job_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (job_id, day)
);
