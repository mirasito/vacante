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
