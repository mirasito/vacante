-- Единая аналитика (Мирас 07.12: «сколько человек пользовались картой, листают ленту, свайпают, сколько в среднем
-- смотрят вакансий») и лента уведомлений соискателя в приложении.

-- Чем пользуются в приложении (Mini App, /app/ на сайте): по дням, виду запуска и функции — сколько людей и сколько
-- действий. О человеке ничего: «сегодня этой функцией уже пользовался» помнит само устройство, как у открытий
-- (funnel_returns). Список функций проверяет код (FEATURES в server/src/usage.ts): новая функция миграции не требует.
CREATE TABLE app_usage (
  day TEXT NOT NULL,       -- ГГГГ-ММ-ДД по времени Казахстана
  platform TEXT NOT NULL,  -- tg — Telegram, web — браузер, native — приложение из магазина
  feature TEXT NOT NULL,   -- app, feed, scroll, swipe, save, details, map, map_open, filters, near, apply
  people INTEGER NOT NULL DEFAULT 0,   -- людей за день
  actions INTEGER NOT NULL DEFAULT 0,  -- действий за день (просмотренных карточек, свайпов, открытий)
  PRIMARY KEY (day, platform, feature)
);

-- Сколько из тех, кто пользовался функцией в этот день, пользовался ею gap дней назад: за период из суммы людей
-- по дням вычитаются те, чей прошлый раз попал в тот же период (как funnel_returns у открытий).
CREATE TABLE app_usage_returns (
  day TEXT NOT NULL,
  platform TEXT NOT NULL,
  feature TEXT NOT NULL,
  gap INTEGER NOT NULL CHECK (gap BETWEEN 1 AND 90),
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, platform, feature, gap)
);

-- Лента уведомлений собирается из того, что уже лежит в базе (просмотры, ответы работодателя, напоминания);
-- здесь только до какого момента человек её прочитал: всё позже — непрочитанное.
ALTER TABLE seekers ADD COLUMN notices_read_at TEXT;
