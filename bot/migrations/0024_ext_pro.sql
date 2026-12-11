-- «Про» для вакансии, которую мы взяли из чужого канала, hh или OLX (Мирас 11.12: «подключение сразу в топ через
-- предложение, которое рассылаешь»). Работодатель входит в кабинет p.vacante.kz/e/… по своему номеру и жмёт
-- «Я оплатил»; сервер (server/src/cabinet-pro.ts) передаёт заказ боту (/internal/xpro), модераторы подтверждают
-- перевод той же карточкой «Деньги пришли / Не пришли», что и остальные оплаты. Сбор берёт сроки из ext_boosts.
ALTER TABLE payments ADD COLUMN vacancy TEXT;  -- kind = 'ext': id вакансии на сайте
ALTER TABLE payments ADD COLUMN ext TEXT;      -- kind = 'ext': заказ с сервера (JSON: order, title, city, employer, who, comment)

CREATE TABLE ext_boosts (
  vacancy_id TEXT PRIMARY KEY,                 -- id вакансии на сайте
  until TEXT NOT NULL,                         -- до какого времени Про (UTC, как datetime('now'))
  payment_id INTEGER NOT NULL,                 -- последняя подтверждённая оплата
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
