-- Подписки и отписки своих каналов по дням (2026-12-08, Мирас: «сводку по тг каналам новые подписчики отписки»).
-- Telegram присылает боту chat_member, когда человек вступает в канал или выходит (бот — админ каналов, тип
-- обновления включён в allowed_updates в .github/workflows/bot.yml). Хранятся только числа по каналу и дню: кто
-- именно, не пишется. Читает отчёт Мирасу (vacante/report.py, картинка «Telegram-каналы»).
CREATE TABLE IF NOT EXISTS channel_members (
  chat TEXT NOT NULL,                -- @имя канала маленькими буквами, у частного канала — его id (-100…)
  day TEXT NOT NULL,                 -- по времени Казахстана (UTC+5)
  joined INTEGER NOT NULL DEFAULT 0,
  gone INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat, day)
);
