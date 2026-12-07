-- Заходы работодателей в кабинет (2026-12-07, Мирас: «кто заходил по работодателям — как будто не получил полную
-- статистику»). Раньше вход в кабинет нигде не оставался: коды входа на сайт живут 10 минут. Теперь по человеку
-- и дню: сколько раз открыл кабинет (opens) и сколько раз нажал там «Отклики» (apps). Пишется только тем, у кого
-- есть анкета вакансии или смены (bot/src/cabinet.js countVisit); в лог «Статистики» идут числа и номера вакансий.
CREATE TABLE IF NOT EXISTS cabinet_visits (
  chat_id INTEGER NOT NULL,
  day TEXT NOT NULL,                 -- по времени Казахстана (UTC+5)
  opens INTEGER NOT NULL DEFAULT 0,
  apps INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, day)
);
