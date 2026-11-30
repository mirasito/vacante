-- Напоминания о незаконченной вакансии по расписанию (posting.js nudgeDrafts): jobs.nudged теперь считает,
-- сколько напоминаний было, nudged_at — когда последнее; следующее считается от него или от действия работодателя
ALTER TABLE jobs ADD COLUMN nudged_at TEXT;

-- Что с напоминаниями происходит, по дням: только числа, без того, кому писали
CREATE TABLE nudges (
  day TEXT NOT NULL,      -- по времени Казахстана
  stage TEXT NOT NULL,    -- empty, form, preview, payment (employer.js nudgeStage)
  touch INTEGER NOT NULL, -- какое по счёту напоминание, с нуля
  action TEXT NOT NULL,   -- sent, blocked (бот заблокирован), go (нажали «Продолжить» или «Оплатить»), drop («Не нужно»)
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, stage, touch, action)
);
