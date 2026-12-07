// TikTok: подключение аккаунта vacante, чтобы мультики (cartoons/) сами приходили во «Входящие» TikTok черновиком.
//   GET /tiktok/callback?code=&state= — сюда TikTok возвращает после «Разрешить» (Login Kit, адрес прописан
//   в приложении TikTok for Developers). Ссылку для подключения шлёт модераторам workflow «Мультик»
//   (cartoons/40-kanalov/send_tiktok.py): state = "<unix-время>.<HMAC-SHA256(TIKTOK_CLIENT_SECRET, tiktok-connect:<время>)>",
//   живёт STATE_MINUTES. Бот меняет code на токены и кладёт их в D1 (tiktok_auth, одна строка);
//   дальше send_tiktok.py сам их обновляет (access живёт 2 часа, refresh — 180 дней, каждый раз новый).
// Публичная автопубликация TikTok разрешена только приложениям после аудита, а инструменты для своего аккаунта
// аудит не проходят (Мирас 2026-12-07 выбрал черновики): поэтому только video.upload, без video.publish.

export const STATE_MINUTES = 60;
export const SCOPES = "user.info.basic,video.upload";
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

export async function stateSig(secret, ts) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`tiktok-connect:${ts}`)));
}

/** Подпись state верна и ссылка не старше STATE_MINUTES. */
export async function validState(secret, state, nowSec = Math.floor(Date.now() / 1000)) {
  const [ts, sig] = String(state || "").split(".");
  if (!/^\d{10}$/.test(ts || "") || !/^[0-9a-f]{64}$/.test(sig || "")) return false;
  const age = nowSec - Number(ts);
  if (age < -60 || age > STATE_MINUTES * 60) return false;
  return sig === (await stateSig(secret, ts));
}

function page(title, text, status = 200) {
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title></head>
<body style="font:18px/1.5 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;color:#1B2023">
<h1 style="font-size:26px">${esc(title)}</h1><p>${esc(text)}</p></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export async function tiktokCallback(request, env, fetcher = fetch) {
  const url = new URL(request.url);
  const q = url.searchParams;
  if (!env.TIKTOK_CLIENT_KEY || !env.TIKTOK_CLIENT_SECRET) {
    return page("TikTok не настроен", "У бота нет ключей приложения TikTok (секреты TIKTOK_CLIENT_KEY и TIKTOK_CLIENT_SECRET).", 503);
  }
  if (q.get("error")) {
    return page("TikTok не подключён", `TikTok ответил: ${q.get("error_description") || q.get("error")}. Попробуйте ссылку из Telegram ещё раз.`, 400);
  }
  if (!q.get("code") || !(await validState(env.TIKTOK_CLIENT_SECRET, q.get("state")))) {
    return page("Ссылка устарела", "Эта ссылка для подключения TikTok больше не действует. Новую пришлёт бот вместе со следующим мультиком.", 403);
  }
  const r = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      code: q.get("code"),
      grant_type: "authorization_code",
      redirect_uri: `${url.origin}/tiktok/callback`,
    }),
  });
  let data = {};
  try {
    data = await r.json();
  } catch {
    // TikTok ответил не JSON — ниже это ошибка
  }
  if (!r.ok || !data.access_token || !data.refresh_token) {
    return page("TikTok не подключён", `TikTok не выдал доступ: ${data.error_description || data.error || r.status}.`, 502);
  }
  if (!String(data.scope || "").includes("video.upload")) {
    return page("TikTok не подключён", "Нужно оставить галочку на загрузке видео. Откройте ссылку из Telegram ещё раз.", 400);
  }
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO tiktok_auth (id, open_id, scope, access_token, access_expires, refresh_token, refresh_expires, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET open_id = excluded.open_id, scope = excluded.scope, access_token = excluded.access_token,
       access_expires = excluded.access_expires, refresh_token = excluded.refresh_token,
       refresh_expires = excluded.refresh_expires, updated_at = excluded.updated_at`,
  ).bind(
    data.open_id || "", data.scope || "", data.access_token, now + Number(data.expires_in || 0),
    data.refresh_token, now + Number(data.refresh_expires_in || 0), new Date().toISOString(),
  ).run();
  return page("TikTok подключён", "Готово. Новые мультики будут приходить во «Входящие» TikTok черновиком, останется нажать «Опубликовать». Эту вкладку можно закрыть.");
}
