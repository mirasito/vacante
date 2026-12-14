-- Подборка соискателю (server/src/reminders.ts DIGEST): с 14.12 раз в день, «🔔 Присылать чаще» — до четырёх раз
-- (digest_often = 1). После пяти неоткрытых подборок бот спрашивает «Присылать дальше?»: «Да» пишет digest_ack_at,
-- и счёт неоткрытых идёт заново с этого времени (или с последнего входа в приложение, seen_at).
ALTER TABLE seekers ADD COLUMN digest_often INTEGER NOT NULL DEFAULT 0;
ALTER TABLE seekers ADD COLUMN digest_ack_at TEXT;
