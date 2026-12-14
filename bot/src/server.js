// Сервер Vacante в Казахстане (server/ в репозитории) хранит профили соискателей, а бот о людях
// ничего не хранит. Обновления, которые могут касаться профиля, бот передаёт серверу на
// /internal/telegram, и сервер сам отвечает человеку. Это номер из окна Telegram «Поделиться
// номером», которое открывает приложение, кружок для профиля, /start video, /otkliki,
// /napominaniya и кнопки под сообщениями сервера («v:…» у кружка, «r:…» у напоминаний).

/** Ключ для /internal/telegram: считается из токена бота так же, как на сервере (internalKey). */
export async function serverKey(token) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode("vacante-server-internal"));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Передаёт обновление серверу. true, если сервер его обработал и ответил сам; false, если
 * обновление не для профиля или сервер недоступен: тогда бот отвечает как раньше.
 */
export async function relayToServer(env, update) {
  if (!env.SERVER_URL) return false;
  try {
    const res = await fetch(`${env.SERVER_URL}/internal/telegram`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
      body: JSON.stringify(update),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      console.warn(`server /internal/telegram: ${res.status}`);
      return false;
    }
    const data = await res.json().catch(() => ({}));
    return data.handled === true;
  } catch (err) {
    console.warn(`server /internal/telegram: ${err}`);
    return false;
  }
}

const FILE_DOWN = "Не получилось прочитать файл. Вставьте текст вакансии сообщением или ответьте на вопрос.";

/**
 * Текст объявления из файла или фото, которые работодатель прислал в анкету: сервер скачивает файл из Telegram
 * и читает его (server/src/extract.ts: PDF, Word, фото с распознаванием). → { text } или { error } для человека.
 */
export async function extractFile(env, file) {
  if (!env.SERVER_URL) return { error: FILE_DOWN };
  try {
    const res = await fetch(`${env.SERVER_URL}/internal/extract`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
      body: JSON.stringify({ file_id: file.file_id, mime: file.mime || "", name: file.name || "" }),
      signal: AbortSignal.timeout(45_000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && typeof data.text === "string" && data.text) return { text: data.text };
    if (!res.ok) console.warn(`server /internal/extract: ${res.status}`);
    return { error: res.status === 422 && typeof data.error === "string" ? data.error : FILE_DOWN };
  } catch (err) {
    console.warn(`server /internal/extract: ${err}`);
    return { error: FILE_DOWN };
  }
}

/**
 * Сколько раз на сайте и в приложении нажали «Позвонить», WhatsApp, Telegram или «Откликнуться в боте» на вакансии
 * №jobId с дня since (ГГГГ-ММ-ДД по Казахстану): server/src/internal.ts, /internal/job-clicks. null — сервер недоступен.
 */
export async function jobClicks(env, jobId, since) {
  if (!env.SERVER_URL) return null;
  try {
    const res = await fetch(`${env.SERVER_URL}/internal/job-clicks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
      body: JSON.stringify({ job_id: jobId, since }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return Number.isInteger(data.contacts) ? data.contacts : null;
  } catch (err) {
    console.warn(`server /internal/job-clicks: ${err}`);
    return null;
  }
}

/**
 * Кабинеты работодателя на сайте p.vacante.kz/e/ для этого чата: компании, где он подтверждённый участник
 * (server/src/internal.ts, /internal/cabinets) → [{ name, url }]. Сервер недоступен — пустой список.
 */
export async function siteCabinets(env, chat) {
  if (!env.SERVER_URL) return [];
  try {
    const res = await fetch(`${env.SERVER_URL}/internal/cabinets`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
      body: JSON.stringify({ chat }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    return Array.isArray(data.cabinets)
      ? data.cabinets.filter((c) => c && typeof c.name === "string" && typeof c.url === "string" && c.url.startsWith("https://")).slice(0, 3)
      : [];
  } catch (err) {
    console.warn(`server /internal/cabinets: ${err}`);
    return [];
  }
}

/**
 * Профиль соискателя для отклика одним касанием на вакансию от работодателя (server/src/internal.ts,
 * /internal/apply-card). commit=false — что увидит работодатель; commit=true — сервер записывает отклик в «Мои»
 * отправленным через бота и отдаёт текст со ссылкой на профиль. → { card, phone, video } или null: профиля нет
 * или сервер недоступен, тогда отклик идёт как раньше, текстом.
 */
export async function applyCard(env, from, job, commit) {
  if (!env.SERVER_URL) return null;
  try {
    const res = await fetch(`${env.SERVER_URL}/internal/apply-card`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
      body: JSON.stringify({
        user_id: from.id,
        commit,
        job: { id: job.id, title: job.title, employer: job.company || null, city: job.city || null, address: job.address || null },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      console.warn(`server /internal/apply-card: ${res.status}`);
      return null;
    }
    const data = await res.json().catch(() => ({}));
    return typeof data.card === "string" && data.card ? data : null;
  } catch (err) {
    console.warn(`server /internal/apply-card: ${err}`);
    return null;
  }
}
