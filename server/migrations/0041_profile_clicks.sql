-- Кнопки «Позвонить» и «WhatsApp» на странице профиля кандидата p.vacante.kz/<код> (page.ts, разбор UX 14.12):
-- нажатия по дням (время Казахстана), только числа. Показатель «действия работодателя после просмотра профиля»
-- в недельном отчёте Мирасу (server/deploy/report.sql). Превью ссылок не считаются.
CREATE TABLE profile_clicks (
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('call', 'wa')),
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);
