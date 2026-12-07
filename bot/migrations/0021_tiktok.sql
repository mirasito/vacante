-- TikTok (2026-12-07, Мирас: «с тиктоком законектись… чтобы видео все туда сразу сами шли»). Токены аккаунта
-- TikTok vacante после «Разрешить» (bot/src/tiktok.js); send_tiktok.py обновляет их и шлёт мультики черновиком
-- во «Входящие» TikTok. Одна строка id = 1.
CREATE TABLE IF NOT EXISTS tiktok_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  open_id TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  access_token TEXT NOT NULL,
  access_expires INTEGER NOT NULL,
  refresh_token TEXT NOT NULL,
  refresh_expires INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
