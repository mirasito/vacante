// Работодатель размещает вакансию или смену: анкета, предпросмотр, отправка на проверку, закрытие.
import { creditsLeft, endDialog, getJob, myJobs, setDialog, useCredit } from "./db.js";
import { fetchPasted, fileOf, findCity, looksPasted, onlyCity, parseVacancy, pasteUrl } from "./paste.js";
import { extractFile, siteCabinets } from "./server.js";
import * as job from "./employer.js";
import { sendNotice, wakeSite } from "./notices.js";
import * as shift from "./shift.js";
import { FIELD_NAMES, tidyJob } from "./tidy.js";
import { answerCallback, edit, screen, send, tg } from "./telegram.js";
import { postPay } from "./payments.js";
import { freeText, noteGone } from "./botlog.js";

const postIntro = (price) =>
  `Вакансия выйдет${price ? ` за ${job.money(price)}` : ""} ` +
  "на vacante.kz, в приложении, в подборках подписчикам бота и в Telegram-канале вашего города, отклики кандидатов придут сюда.";

// Новый черновик вместо старого. Возвращает id черновика или текст ошибки.
// cameFrom — откуда пришёл работодатель (jobs.came_from): его называет каждый вход в анкету, список в index.js
export async function newDraft(env, chatId, from, kind, cameFrom) {
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE employer_chat = ? AND status IN ('pending', 'payment')")
    .bind(chatId)
    .first("n");
  if (pending >= job.MAX_PENDING) {
    return { error: `У вас уже ${pending} вакансии ждут оплаты или проверки. Оплатите или закройте их: /myjobs` };
  }
  await env.DB.prepare("DELETE FROM jobs WHERE employer_chat = ? AND status = 'draft'").bind(chatId).run();
  const { meta } = await env.DB.prepare(
    "INSERT INTO jobs (employer_chat, employer_name, step, kind, came_from) VALUES (?, ?, 'city', ?, ?)",
  )
    .bind(chatId, job.employerName(from), kind, cameFrom)
    .run();
  await setDialog(env, chatId, "post", meta.last_row_id);
  return { id: meta.last_row_id };
}

export async function startPost(env, m, kind, cameFrom) {
  const chatId = m.chat.id;
  const created = await newDraft(env, chatId, m.from, kind, cameFrom);
  if (created.error) return send(env, chatId, created.error);
  // Первым — объявление одним сообщением (employer.js firstScreen), вопросы по одному — по кнопке
  const { text, keyboard } = job.firstScreen(kind);
  const price = await postPriceFor(env, chatId);
  // Из меню работодателя: про размещение там уже рассказали, сразу к делу
  const intro = cameFrom === "menu" ? "" : `\n\n${kind === "shift" ? shift.shiftIntro(price) : postIntro(price)}`;
  return send(env, chatId, `${text}${intro}`, keyboard);
}

/** Как заполнили анкету (jobs.filled): line — одной строкой, text — готовым текстом, link, file, ask — по вопросам.
 * Первое и пишем: по нему отчёт видит, помог ли первый экран «одним сообщением». */
const markFilled = (env, id, how) =>
  env.DB.prepare("UPDATE jobs SET filled = ? WHERE id = ? AND filled IS NULL").bind(how, id).run();

// Поля из вставленного текста, которые можно взять в анкету этого вида
const PASTE_FIELDS = { vacancy: ["city", "title", "company", "salary", "schedule", "address", "details"],
  shift: ["city", "title", "company", "salary", "address", "details"] };

/** Разбирает вставленный текст или ссылку в черновик. → { draft } или { error }.
 * fromFile: текст из файла или фото, ссылки в нём не открываем, разбираем сам текст.
 * keepOptional: необязательные вопросы, ответа на которые в тексте нет, всё равно задать (короткое сообщение). */
export async function pasteInto(env, draft, text, fromFile = false, keepOptional = false) {
  const url = fromFile ? null : pasteUrl(text);
  if (url?.kind === "other") return { error: "Эту ссылку открыть не могу. Вставьте текст вакансии сообщением или ответьте на вопрос." };
  const found = url ? await fetchPasted(url, fetch, env.SITE_URL || undefined) : parseVacancy(text);
  if (!found || !Object.keys(found).length) {
    return { error: url ? "Не получилось открыть ссылку. Вставьте текст вакансии сообщением или ответьте на вопрос." : null };
  }
  const next = { ...draft };
  for (const field of PASTE_FIELDS[draft.kind === "shift" ? "shift" : "vacancy"]) {
    if (next[field] == null && found[field]) next[field] = found[field];
  }
  // Необязательное, чего в тексте не нашлось, не спрашиваем: всё видно в предпросмотре. Кроме компании: её
  // спросим последней, с кнопкой «Частное лицо»
  if (!keepOptional) {
    for (const step of job.stepsFor(draft)) if (step.optional && step.field !== "company" && next[step.field] == null) next[step.field] = "";
  }
  return { draft: next, found: Object.keys(found).length };
}

const PASTED = "✍️ Заполнил анкету из вашего текста. Если чего-то не хватит, спрошу, а в конце покажу карточку для проверки.";
const FROM_FILE = "📄 Заполнил анкету из вашего файла. Если чего-то не хватило, спрошу, а в конце покажу карточку для проверки.";
const NOTHING_IN_FILE = "Прочитал файл, но не нашёл в нём вакансии. Вставьте текст сообщением или ответьте на вопрос.";
// «Здравствуйте» на первом экране — не должность
const GREETING = /^(?:здравствуйте|здраствуйте|привет|добрый\s+(?:день|вечер)|доброе\s+утро|салем|сәлем|ассалам\S*|hello|hi|да|нет|ок|хорошо|спасибо|рахмет)[\s!.,)]*$/i;
/** Короткое сообщение на первом экране — объявление: нашлись два поля из должности, оплаты, города и графика
 * («Повар, Астана»), или это одна должность без вопроса («Грузчик на склад») — остальное спросим. */
const oneMessageOk = (before, after, text) => {
  const found = ["title", "salary", "city", "schedule"].filter((f) => before[f] == null && after[f]);
  if (found.length >= 2) return true;
  // Выбрали «по вопросам» и отвечают на вопрос о городе: одно слово — не должность, а неудачный ответ
  return before.filled !== "ask" && found[0] === "title" && !text.includes("?") && after.title.split(/\s+/).length <= 6;
};
const FIELD_WORDS = { city: "город", title: "должность", salary: "оплату", schedule: "график", address: "адрес", company: "название" };
// «✍️ Взял из сообщения: должность, город, оплату.» — что легло в анкету из короткого сообщения
const takenNote = (before, after) => {
  const taken = Object.keys(FIELD_WORDS).filter((f) => before[f] == null && after[f] != null && after[f] !== "");
  return `✍️ Взял из сообщения: ${taken.map((f) => FIELD_WORDS[f]).join(", ")}. Осталось несколько вопросов, в конце покажу карточку для проверки.`;
};

/** Кабинет в приложении: вакансия из вставленного текста, дальше анкета в чате с ботом. */
export async function pasteFromApp(env, user, text) {
  const chatId = user.id;
  // Сначала разбираем: если не вышло, начатая в боте анкета остаётся как была
  const r = await pasteInto(env, { ...job.newJob("vacancy"), kind: "vacancy" }, text);
  if (!r.draft) return { error: r.error || "Не нашёл в тексте вакансии. Вставьте объявление целиком или разместите через бота" };
  const created = await newDraft(env, chatId, user, "vacancy", "app");
  if (created.error) return created;
  const sent = await advance(env, chatId, { ...r.draft, id: created.id }, undefined, PASTED);
  if (sent && sent.ok === false) return { error: "Не получилось написать вам в Telegram. Откройте бота @vacantekz_bot и нажмите «Старт»" };
  return { message: "Готово! Анкета заполнена, проверьте её в чате с ботом", draft: created.id };
}

// Цена размещения. Одна для всех: модераторы (админы каналов) тоже видят тарифы и оплату, как работодатели,
// а бесплатно размещают только отдельной кнопкой «🛡 Без оплаты» (раньше им всё было бесплатно молча,
// и проверка пути работодателя выглядела как публикация без оплаты).
async function postPriceFor(env) {
  return job.postPrice(job.boostOffer(env));
}

export async function isAdmin(env, chatId) {
  return !!(await env.DB.prepare("SELECT chat_id FROM admins WHERE chat_id = ?").bind(chatId).first());
}

// Меню работодателя: /employer, ?start=employer и кнопка «🏢 Ищу сотрудников» на /start
export async function employerMenu(env, chatId, messageId) {
  const { text, keyboard } = job.employerMenu(await postPriceFor(env, chatId), job.boostOffer(env), env.SITE_URL);
  return messageId ? edit(env, chatId, messageId, text, keyboard) : send(env, chatId, text, keyboard);
}

// Кнопки меню работодателя. Профиль компании ведёт сервер: передаём ему команду /company от имени работодателя.
export async function employerButton(env, q, relay) {
  const chatId = q.message.chat.id;
  const m = { message_id: q.message.message_id, chat: q.message.chat, from: q.from, date: Math.floor(Date.now() / 1000) };
  const action = q.data.split(":")[1];
  await answerCallback(env, q);
  if (!action) return employerMenu(env, chatId);
  if (action === "vacancy") return startPost(env, m, "vacancy", "menu");
  if (action === "shift") return startPost(env, m, "shift", "menu");
  if (action === "jobs") return send(env, chatId, ...screen(await myJobsView(env, chatId)));
  if (action === "company") {
    await endDialog(env, chatId);
    if (await relay({ message: { ...m, text: "/company" } })) return;
    return send(env, chatId, "Профиль компании сейчас недоступен, попробуйте через несколько минут: /company");
  }
}

// «📩 Отклики №12» в /myjobs: бот заново присылает сообщения с откликами этой вакансии, последние 20
const SHOW_APPLICATIONS = 20;

export async function showApplications(env, q) {
  const found = await getJob(env, Number(q.data.split(":")[1]));
  if (!found || found.employer_chat !== q.message.chat.id) return answerCallback(env, q, "Вакансия не найдена: /myjobs");
  await answerCallback(env, q);
  return resendApplications(env, q.message.chat.id, found.id);
}

/** Присылает в чат работодателя отклики на его вакансию ещё раз. Для кнопки в /myjobs и кабинета в приложении. */
export async function resendApplications(env, chatId, jobId) {
  const found = await getJob(env, jobId);
  if (!found || found.employer_chat !== chatId) return { error: "Вакансия не найдена: /myjobs" };
  const { results } = await env.DB.prepare(
    "SELECT notice_id FROM applications WHERE job_id = ? ORDER BY id DESC",
  ).bind(found.id).all();
  const ids = results.map((r) => r.notice_id).filter(Boolean).slice(0, SHOW_APPLICATIONS).reverse();
  await send(env, chatId, job.applicationsIntro(found, ids.length, results.length));
  for (const id of ids) await tg(env, "copyMessage", { chat_id: chatId, from_chat_id: chatId, message_id: id });
  return { shown: ids.length, total: results.length };
}

// Предпросмотр с выбором тарифа: Базовый, Про и Про из пакета (модератору ещё «Без оплаты»)
async function preview(env, chatId, draft, note = "") {
  const price = await postPriceFor(env, chatId);
  const screen = job.previewScreen(draft, price, price ? job.boostOffer(env) : null, price ? await creditsLeft(env, chatId) : 0,
    new Date(), price ? await isAdmin(env, chatId) : false);
  return note ? { ...screen, text: `${note}\n\n${screen.text}` } : screen;
}

// «✨ Поправили оформление: зарплата, график»: что изменил tidy.js перед предпросмотром
export const tidiedNote = (changed) =>
  changed.length ? `✨ Поправили оформление: ${changed.map((f) => FIELD_NAMES[f]).join(", ")}. Если что-то не так, нажмите «Заполнить заново».` : "";

export async function postAnswer(env, m, d) {
  const chatId = m.chat.id;
  const draft = await getJob(env, d.job_id);
  if (!draft || draft.status !== "draft") {
    // Анкета уже отправлена (ждёт оплаты или проверки): это вопрос своими словами, его видит менеджер (botlog.js)
    await endDialog(env, chatId);
    return freeText(env, m);
  }
  if (!draft.step) return send(env, chatId, ...screen(await preview(env, chatId, draft))); // анкета заполнена, ждём кнопку
  const askAgain = () => job.askScreen(job.stepsFor(draft).find((s) => s.field === draft.step)).keyboard;
  // Объявление файлом или фото: на любом вопросе. Текст достаёт сервер, дальше как вставленный текст
  const file = fileOf(m);
  if (file) {
    if (file.error) return send(env, chatId, file.error, askAgain());
    await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
    const got = await extractFile(env, file);
    if (got.error) return send(env, chatId, got.error, askAgain());
    const r = await pasteInto(env, draft, [m.caption, got.text].filter(Boolean).join("\n\n"), true);
    if (r.draft && r.found) {
      await markFilled(env, draft.id, "file");
      return advance(env, chatId, r.draft, undefined, FROM_FILE);
    }
    return send(env, chatId, NOTHING_IN_FILE, askAgain());
  }
  const text = m.text || m.caption || "";
  // В начале анкеты можно вставить объявление целиком или ссылку на него
  if ((draft.step === "city" || draft.step === "title") && looksPasted(text)) {
    const r = await pasteInto(env, draft, text);
    // На вопросе «Кого ищете?» длинная должность — обычный ответ, если разбор её не нашёл
    if (r.draft && (draft.step !== "title" || r.draft.title)) {
      await markFilled(env, draft.id, pasteUrl(text) ? "link" : "text");
      return advance(env, chatId, r.draft, undefined, PASTED);
    }
    if (r.error) return send(env, chatId, r.error, job.askScreen(job.stepsFor(draft).find((s) => s.field === draft.step)).keyboard);
  }
  if (draft.step === "city") {
    const city = findCity(text);
    // Город словами вместо кнопки: «Алматы», «в Астане»
    if (city && onlyCity(text)) return advance(env, chatId, { ...draft, city });
    // Первый экран: объявление одной строкой, «Нужен повар, Астана, 12 000 ₸ за смену»
    const again = draft.filled === "ask" ? askAgain() : job.firstScreen(draft.kind).keyboard;
    if (job.SEEKER_TEXT.test(text)) return send(env, chatId, job.SEEKER_HINT, job.firstScreen(draft.kind).keyboard);
    const r = text.trim() && !GREETING.test(text.trim()) ? await pasteInto(env, draft, text, false, true) : {};
    if (r.draft && oneMessageOk(draft, r.draft, text)) {
      await markFilled(env, draft.id, "line");
      return advance(env, chatId, r.draft, undefined, takenNote(draft, r.draft));
    }
    // Вопрос вместо объявления («Сколько стоит?»): его видит менеджер, анкета ждёт дальше
    if (text.includes("?")) return freeText(env, m);
    if (city) return advance(env, chatId, { ...draft, city });
    return send(env, chatId, draft.filled === "ask" ? "Выберите город кнопкой." : job.FIRST_AGAIN, again);
  }
  const { job: next, error } = job.answer(draft, draft.step, text);
  if (error) return send(env, chatId, error, job.askScreen(job.stepsFor(draft).find((s) => s.field === draft.step)).keyboard);
  return advance(env, chatId, next);
}

export async function postButton(env, q, ctx) {
  const chatId = q.message.chat.id;
  const messageId = q.message.message_id;
  const d = await env.DB.prepare("SELECT * FROM dialogs WHERE chat_id = ? AND mode = 'post'").bind(chatId).first();
  const draft = d && (await getJob(env, d.job_id));
  if (!draft || draft.status !== "draft") return answerCallback(env, q, "Анкета уже закрыта. Новая вакансия: /vacancy");
  await answerCallback(env, q);
  if (q.data === "jobseeker") {
    // Анкету открыл соискатель: черновик убираем, считаем и показываем, где искать работу
    await env.DB.prepare("DELETE FROM jobs WHERE id = ?").bind(draft.id).run();
    noteGone(env, draft, "seeker");
    await endDialog(env, chatId);
    await env.DB.prepare(
      `INSERT INTO role_switches (day, came_from, n) VALUES (date('now', '+5 hours'), ?, 1)
       ON CONFLICT(day, came_from) DO UPDATE SET n = n + 1`,
    ).bind(draft.came_from || "").run();
    return edit(env, chatId, messageId, ...screen(job.seekerScreen(env.SITE_URL, draft.kind)));
  }
  if (q.data === "jobcancel") {
    if (job.nudgeStage(draft) === "empty") {
      await env.DB.prepare("DELETE FROM jobs WHERE id = ?").bind(draft.id).run();
      noteGone(env, draft, "cancelled");
    } else {
      // Что-то уже заполнено: не удаляем, бот один раз спросит, что не получилось (nudgeDrafts, стадия cancelled)
      await env.DB.prepare(
        "UPDATE jobs SET cancelled_at = datetime('now'), updated_at = datetime('now'), nudged = 0, nudged_at = NULL WHERE id = ?",
      ).bind(draft.id).run();
    }
    await endDialog(env, chatId);
    return edit(env, chatId, messageId, "Отменили. Разместить вакансию заново: /vacancy");
  }
  // «Ответить на вопросы по одному» на первом экране: показываем первый вопрос — город
  if (q.data === "jobask") {
    if (draft.step !== "city") return null;
    await markFilled(env, draft.id, "ask");
    return edit(env, chatId, messageId, ...screen(job.askScreen(job.stepsFor(draft)[0])));
  }
  if (q.data === "jobsend") return draft.step ? null : submit(env, chatId, messageId, draft, ctx);
  if (q.data === "jobfree") return draft.step ? null : submit(env, chatId, messageId, draft, ctx, "free");
  if (q.data === "jobpro") return draft.step ? null : submit(env, chatId, messageId, draft, ctx, "pro");
  if (q.data === "jobcredit") return draft.step ? null : submit(env, chatId, messageId, draft, ctx, "credit");
  // Ответ на «Похоже, это та же вакансия»: новая (jobnew:тариф) или вместо старой (jobrep:тариф:номер)
  const [dupAction, dupTariff, dupOld] = q.data.split(":");
  if ((dupAction === "jobnew" || dupAction === "jobrep") && !draft.step && DUP_TARIFFS[dupTariff]) {
    const dup = dupAction === "jobnew" ? "new" : Number(dupOld);
    return submit(env, chatId, messageId, draft, ctx, DUP_TARIFFS[dupTariff], dup);
  }
  const next = job.pressed(draft, q.data);
  return next && advance(env, chatId, next, messageId);
}

// Следующий вопрос анкеты или, когда всё заполнено, предпросмотр. По кнопке правим то же сообщение.
async function advance(env, chatId, draft, messageId, note) {
  const step = job.nextStep(draft);
  draft = { ...draft, step: step ? step.field : null };
  // Анкета заполнена: сразу приводим текст в порядок, в предпросмотре работодатель видит уже аккуратный вариант
  let tidied = "";
  if (!step) {
    const t = tidyJob(draft);
    draft = t.job;
    tidied = tidiedNote(t.changed);
  }
  // У смены график — это её день и время: «Смена 07.11, 10:00–22:00»
  if (draft.kind === "shift") draft.schedule = draft.shift_date && draft.shift_start ? shift.scheduleText(draft) : null;
  await env.DB.prepare(
    `UPDATE jobs SET step = ?, city = ?, title = ?, company = ?, salary = ?, schedule = ?, address = ?, details = ?,
       shift_date = ?, shift_start = ?, shift_end = ?, need = ?, updated_at = datetime('now') WHERE id = ?`,
  )
    .bind(draft.step, draft.city, draft.title, draft.company, draft.salary, draft.schedule, draft.address, draft.details,
      draft.shift_date ?? null, draft.shift_start ?? null, draft.shift_end ?? null, draft.need ?? null, draft.id)
    .run();
  const { text: body, keyboard } = step ? job.askScreen(step) : await preview(env, chatId, draft, tidied);
  const text = note ? `${note}\n\n${body}` : body;
  return messageId ? edit(env, chatId, messageId, text, keyboard) : send(env, chatId, text, keyboard);
}

// Кнопки «Это другая вакансия» / «Заменить» помнят, какой тариф выбрали: jobsend — Базовый, jobpro — Про
const DUP_TARIFFS = { jobsend: "basic", jobpro: "pro" };
const TARIFF_BUTTON = { basic: "jobsend", pro: "jobpro" };

const sameText = (a, b) => {
  const norm = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return !!norm(a) && norm(a) === norm(b);
};

/**
 * Похожая вакансия того же работодателя, которая ещё ждёт оплаты (или оплачена и на проверке меньше суток):
 * тот же адрес, то же название компании или та же должность. Так работодатель, который хотел исправить
 * отправленную вакансию, подавал её второй раз и платил дважды (№84 и №85, 11.12.2026). Смены не сверяем:
 * у одного заведения их много на разные дни. → { old, paid } или null
 */
export async function similarJob(env, chatId, draft) {
  if (draft.kind === "shift") return null;
  const { results } = await env.DB.prepare(
    `SELECT j.*, EXISTS (SELECT 1 FROM payments p WHERE p.job_id = j.id AND p.status IN ('pending', 'confirmed')) AS paid
     FROM jobs j WHERE j.employer_chat = ? AND j.id != ? AND j.kind = 'vacancy'
       AND (j.status = 'payment' OR (j.status = 'pending' AND j.updated_at >= datetime('now', '-1 day'))) ORDER BY j.id DESC`,
  ).bind(chatId, draft.id).all();
  const old = results.find((o) => sameText(o.address, draft.address) || sameText(o.company, draft.company) || sameText(o.title, draft.title));
  return old ? { old, paid: !!old.paid || old.status !== "payment" } : null;
}

/** «Заменить №… этой»: старая вакансия на оплате, за которую не платили, закрывается. → true, если закрыли */
async function replaceOld(env, chatId, oldId) {
  const { meta } = await env.DB.prepare(
    `UPDATE jobs SET status = 'closed', updated_at = datetime('now') WHERE id = ? AND employer_chat = ? AND status = 'payment'
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.job_id = jobs.id AND p.status IN ('pending', 'confirmed'))`,
  ).bind(oldId, chatId).run();
  return meta.changes > 0;
}

/**
 * «✏️ Изменить или отменить» под реквизитами: вакансия на оплате, за которую ещё не нажали «Я оплатил»,
 * возвращается в черновик под тем же номером. → { draft } или { error }
 */
export async function unsubmitJob(env, chatId, id) {
  const found = await getJob(env, id);
  if (!found || found.employer_chat !== chatId || found.status !== "payment") return { error: "Эта вакансия уже не ждёт оплаты: /myjobs" };
  const waiting = await env.DB.prepare("SELECT 1 AS x FROM payments WHERE job_id = ? AND status = 'pending'").bind(id).first();
  if (waiting) return { error: "Уже сверяем ваш перевод. Что поправить, напишите в чат с ботом: исправим без второй оплаты" };
  // reviewed_at: агент оформит текст заново, когда вакансия снова уйдёт на оплату. Напоминания о черновике — с начала
  await env.DB.prepare(
    `UPDATE jobs SET status = 'draft', step = NULL, pro = 0, cancelled_at = NULL, nudged = 0, nudged_at = NULL, reviewed_at = NULL,
       updated_at = datetime('now') WHERE id = ? AND status = 'payment'`,
  ).bind(id).run();
  return { draft: await getJob(env, id) };
}

export async function postEdit(env, q) {
  const chatId = q.message.chat.id;
  const r = await unsubmitJob(env, chatId, Number(q.data.split(":")[1]));
  if (r.error) return answerCallback(env, q, r.error);
  await answerCallback(env, q);
  await setDialog(env, chatId, "post", r.draft.id);
  return send(env, chatId, ...screen(await preview(env, chatId, r.draft, job.editedNote(r.draft))));
}

// tariff: basic (Базовый), pro (Про с оплатой сразу за размещение и подъём), credit (Про из пакета)
// или free (только модератору: без оплаты). Возвращает { job, outcome: payment | pending } или { error }.
// Платный тариф, а у работодателя похожая вакансия ждёт оплаты: { duplicate: { old, paid } } без отправки,
// пока он не ответит dup: "new" (это другая) или номер старой (заменить её этой).
// Общая для кнопок бота и формы на сайте (webSubmit).
export async function submitDraft(env, chatId, draft, tariff = "basic", ctx, dup = null) {
  // До оплаты: за резюме деньги пришлось бы возвращать
  if (job.seekerJob(draft)) return { error: job.SEEKER_STOP, seeker: true };
  const boost = job.boostOffer(env);
  const price = await postPriceFor(env);
  if (price && (tariff === "basic" || tariff === "pro")) {
    if (typeof dup === "number" && dup > 0) {
      if (!(await replaceOld(env, chatId, dup))) return { error: `№${dup} уже не заменить: за неё оплатили или её закрыли. Ваши вакансии: /myjobs` };
    } else if (dup !== "new") {
      const similar = await similarJob(env, chatId, draft);
      if (similar) return { duplicate: similar };
    }
  }
  if (tariff === "credit") {
    // Про из пакета: без оплаты, срок Про считаем с этой минуты (проверка обычно до часа)
    if (draft.kind === "shift" || !price || !boost) return { error: "Про из пакета сейчас недоступен" };
    if (!(await useCredit(env, chatId))) return { error: "В пакетах не осталось Про" };
    await env.DB.prepare(
      `UPDATE jobs SET status = 'pending', step = NULL, pro = 1, boost_until = datetime('now', '+' || ? || ' days'),
         updated_at = datetime('now') WHERE id = ?`,
    ).bind(boost.days, draft.id).run();
    await endDialog(env, chatId);
    const saved = { ...draft, status: "pending", pro: 1 };
    await notifyModerators(env, saved, ctx);
    return { job: saved, outcome: "pending", credits: await creditsLeft(env, chatId) };
  }
  if (tariff === "free" && !(price && (await isAdmin(env, chatId)))) return { error: "Без оплаты размещают только модераторы" };
  if (price && tariff !== "free") {
    // Платное размещение: сначала оплата, на проверку вакансия уйдёт только после подтверждения перевода
    const pro = tariff === "pro" && boost ? 1 : 0;
    await env.DB.prepare("UPDATE jobs SET status = 'payment', step = NULL, pro = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(pro, draft.id).run();
    await endDialog(env, chatId);
    wakeSite(env, ctx);  // агент-модератор оформит текст, пока работодатель платит (moderation.json)
    return { job: { ...draft, status: "payment", pro }, outcome: "payment" };
  }
  await env.DB.prepare("UPDATE jobs SET status = 'pending', step = NULL, updated_at = datetime('now') WHERE id = ?").bind(draft.id).run();
  await endDialog(env, chatId);
  const saved = { ...draft, status: "pending" };
  await notifyModerators(env, saved, ctx);
  return { job: saved, outcome: "pending" };
}

const SENT = "⏳ Отправили на проверку, обычно это до часа. Напишу, когда опубликуем. Ваши вакансии: /myjobs";

async function submit(env, chatId, messageId, draft, ctx, tariff = "basic", dup = null) {
  const r = await submitDraft(env, chatId, draft, tariff, ctx, dup);
  if (r.duplicate) {
    return edit(env, chatId, messageId, ...screen(job.duplicateScreen(draft, r.duplicate.old, TARIFF_BUTTON[tariff], r.duplicate.paid)));
  }
  if (r.error) {
    const view = await preview(env, chatId, draft);
    return edit(env, chatId, messageId, ...screen(typeof dup === "number" || r.seeker ? { ...view, text: `${r.error}\n\n${view.text}` } : view));
  }
  if (r.outcome === "payment") return edit(env, chatId, messageId, ...screen(job.postPayScreen(r.job, job.boostOffer(env))));
  const extra = tariff === "credit" ? `🔥 Тариф Про из пакета, осталось: ${r.credits}.\n` : tariff === "free" ? "🛡 Без оплаты, как модератор.\n" : "";
  return edit(env, chatId, messageId, `${job.card(draft)}\n\n${extra}${SENT}`);
}

async function notifyModerators(env, found, ctx) {
  const { results } = await env.DB.prepare("SELECT chat_id FROM admins").all();
  for (const admin of results) await sendNotice(env, admin.chat_id, found);
  // Обновление сайта выкладывает и очередь на проверку (moderation.json в ветке data), её читает агент
  wakeSite(env, ctx);
}

/** «Мои вакансии» со ссылкой на кабинет на сайте, если работодатель там есть. */
export async function myJobsView(env, chatId) {
  const [jobs, cabinets] = await Promise.all([myJobs(env, chatId), siteCabinets(env, chatId)]);
  return job.myJobsScreen(jobs, job.boostOffer(env), new Date(), cabinets);
}

export async function closeJob(env, q) {
  const chatId = q.message.chat.id;
  const closed = await closeOwnJob(env, chatId, Number(q.data.split(":")[1]));
  await answerCallback(env, q, closed ? "Вакансия закрыта, с сайта она уйдёт в течение часа" : undefined);
  const { text, keyboard } = await myJobsView(env, chatId);
  return edit(env, chatId, q.message.message_id, text, keyboard);
}

/** Закрывает свою вакансию: true, если закрыли. */
export async function closeOwnJob(env, chatId, id) {
  const { meta } = await env.DB.prepare(
    `UPDATE jobs SET status = 'closed', updated_at = datetime('now')
     WHERE id = ? AND employer_chat = ? AND status IN ('payment', 'pending', 'approved')`,
  )
    .bind(id, chatId)
    .run();
  return meta.changes > 0;
}

/** «Разместить ещё раз»: новый черновик — копия своей закрытой или ушедшей с сайта вакансии, анкета уже
 * заполнена, дальше предпросмотр и тариф. cameFrom: again (кнопка в /myjobs) или web_again (кабинет). → { draft } или { error } */
export async function repeatJob(env, chatId, from, id, cameFrom) {
  const old = await getJob(env, id);
  if (!old || old.employer_chat !== chatId || !job.canRepeat(old)) return { error: "Эту вакансию нельзя разместить ещё раз. Новая: /vacancy" };
  const created = await newDraft(env, chatId, from, "vacancy", cameFrom);
  if (created.error) return created;
  // Обязательные поля на месте, поэтому анкета сразу заполнена; tidy.js поправит оформление при предпросмотре
  const copy = { ...job.newJob("vacancy"), id: created.id, kind: "vacancy", status: "draft", employer_chat: chatId };
  for (const field of PASTE_FIELDS.vacancy) copy[field] = old[field] ?? null;
  const step = job.nextStep(copy);
  const draft = step ? { ...copy, step: step.field } : tidyJob({ ...copy, step: null }).job;
  await env.DB.prepare(
    `UPDATE jobs SET step = ?, city = ?, title = ?, company = ?, salary = ?, schedule = ?, address = ?, details = ?,
       updated_at = datetime('now') WHERE id = ?`,
  ).bind(draft.step ?? null, draft.city, draft.title, draft.company, draft.salary, draft.schedule, draft.address, draft.details, draft.id).run();
  return { draft, from: old };
}

export async function repeatButton(env, q) {
  const chatId = q.message.chat.id;
  const r = await repeatJob(env, chatId, q.from, Number(q.data.split(":")[1]), "again");
  if (r.error) return answerCallback(env, q, r.error);
  await answerCallback(env, q);
  const step = r.draft.step && job.stepsFor(r.draft).find((s) => s.field === r.draft.step);
  const { text, keyboard } = step ? job.askScreen(step) : await preview(env, chatId, r.draft);
  return send(env, chatId, `${job.repeatNote(r.from)}\n\n${text}`, keyboard);
}

// Платная услуга «🔥 Срочно»: работодатель переводит деньги на Kaspi и жмёт «Я оплатил»,
// модераторы получают карточку и подтверждают перевод кнопкой, после этого вакансия поднимается

// «▶️ Продолжить» и «Не нужно» под напоминанием о брошенной анкете
export async function resumeButton(env, q) {
  const chatId = q.message.chat.id;
  const [action, id] = q.data.split(":");
  const draft = await getJob(env, Number(id));
  if (!draft || draft.employer_chat !== chatId || draft.status !== "draft") {
    return answerCallback(env, q, "Анкета уже закрыта. Новая вакансия: /vacancy");
  }
  await answerCallback(env, q);
  if (action === "jobdrop") {
    await env.DB.prepare("DELETE FROM jobs WHERE id = ?").bind(draft.id).run();
    noteGone(env, draft, "cancelled");
    await endDialog(env, chatId);
    return edit(env, chatId, q.message.message_id, "Хорошо, убрал анкету. Если понадобятся сотрудники: /employer");
  }
  // Отменённую анкету вернули: дальше она обычный черновик
  if (draft.cancelled_at) await env.DB.prepare("UPDATE jobs SET cancelled_at = NULL WHERE id = ?").bind(draft.id).run();
  await setDialog(env, chatId, "post", draft.id);
  const step = job.nextStep(draft);
  // Ничего не заполнено и вопросы не выбирали: снова первый экран «одним сообщением»
  const fresh = step?.field === "city" && job.nudgeStage(draft) === "empty" && draft.filled !== "ask";
  const { text, keyboard } = fresh ? job.firstScreen(draft.kind) : step ? job.askScreen(step) : await preview(env, chatId, draft);
  return edit(env, chatId, q.message.message_id, text, keyboard);
}

const sqlTime = (date) => date.toISOString().slice(0, 19).replace("T", " ");

/** Считает напоминание или нажатие под ним за день по Казахстану (таблица nudges) */
async function countNudge(env, stage, touch, action, now = new Date()) {
  const day = new Date(now.getTime() + 5 * 3600e3).toISOString().slice(0, 10);
  await env.DB.prepare(
    `INSERT INTO nudges (day, stage, touch, action, n) VALUES (?, ?, ?, ?, 1)
     ON CONFLICT (day, stage, touch, action) DO UPDATE SET n = n + 1`,
  ).bind(day, stage, touch, action).run();
}

/**
 * Раз в час (днём по Казахстану): напоминания тем, кто не закончил вакансию — бросил анкету, не отправил
 * заполненную или выбрал тариф и не оплатил. Расписание и тексты в employer.js (NUDGE_GAPS_MIN, nudgeScreen):
 * через час, через сутки, через 3 и через 7 дней, одному работодателю не чаще раза в сутки. Нажавшему «Отменить» —
 * одно сообщение часов через 12: что не получилось (если в анкете что-то было заполнено). Модераторам не пишем:
 * их анкеты обычно проверка бота. Кто заблокировал бота, тому больше не пишем.
 */
export async function nudgeDrafts(env, now = new Date()) {
  const hour = (now.getUTCHours() + 5) % 24;
  if (hour < job.NUDGE_HOURS[0] || hour >= job.NUDGE_HOURS[1]) return 0;
  const at = (min) => sqlTime(new Date(now.getTime() - min * 60e3));
  const boost = job.boostOffer(env);
  const { results } = await env.DB.prepare(
    `SELECT j.* FROM jobs j
      WHERE (j.status = 'draft' OR (j.status = 'payment' AND NOT EXISTS (
              SELECT 1 FROM payments p WHERE p.job_id = j.id AND p.kind = 'post' AND p.status = 'pending')))
        AND j.nudged < ? AND j.updated_at >= ?
        AND max(j.updated_at, coalesce(j.nudged_at, '')) <= ?
        AND NOT EXISTS (SELECT 1 FROM admins a WHERE a.chat_id = j.employer_chat)
        AND NOT EXISTS (SELECT 1 FROM jobs o WHERE o.employer_chat = j.employer_chat AND o.id != j.id AND o.nudged_at > ?)
      ORDER BY j.id LIMIT 60`,
  ).bind(job.NUDGE_GAPS_MIN.length, at(job.NUDGE_MAX_DAYS * 24 * 60), at(job.NUDGE_GAPS_MIN[0]), at(20 * 60)).all();
  const done = new Set(); // одному работодателю одно напоминание за раз, даже если вакансий несколько
  let sent = 0;
  for (const row of results) {
    if (job.seekerJob(row)) continue; // сам ищет работу (SEEKER_STOP): звать его оплатить вакансию не надо
    const stage = job.nudgeStage(row);
    if (done.has(row.employer_chat) || row.nudged >= job.nudgeLimit(stage)) continue;
    if (stage === "payment" && !(boost && job.postPriceFor(row, boost, now))) continue; // оплата выключена
    const base = row.nudged_at && row.nudged_at > row.updated_at ? row.nudged_at : row.updated_at;
    if (base > at(job.nudgeGap(stage, row.nudged))) continue;
    // Отметку ставим до отправки: сбой не даст двух напоминаний. Кто за это время что-то ответил, того пропускаем
    const { meta } = await env.DB.prepare(
      "UPDATE jobs SET nudged = nudged + 1, nudged_at = ? WHERE id = ? AND nudged = ? AND updated_at = ? AND status = ?",
    ).bind(sqlTime(now), row.id, row.nudged, row.updated_at, row.status).run();
    if (!meta.changes) continue;
    done.add(row.employer_chat);
    const price = stage === "payment" ? job.postPriceFor(row, boost, now) : 0;
    try {
      const r = await send(env, row.employer_chat, ...screen(job.nudgeScreen(row, { touch: row.nudged, price, siteUrl: env.SITE_URL })));
      if (r && r.ok === false && r.error_code === 403) {
        // Заблокировал бота или удалил чат: больше не пишем ни по одной его анкете
        await env.DB.prepare("UPDATE jobs SET nudged = ? WHERE employer_chat = ? AND status IN ('draft', 'payment')")
          .bind(job.NUDGE_GAPS_MIN.length, row.employer_chat).run();
        await countNudge(env, stage, row.nudged, "blocked", now);
        continue;
      }
      await countNudge(env, stage, row.nudged, "sent", now);
      sent++;
    } catch (e) {
      // Сеть или лимит запросов: это напоминание пропало, следующее придёт по расписанию
      console.log(`напоминание о вакансии не отправлено: ${e?.message ?? e}`);
    }
  }
  return sent;
}

// Кнопки под напоминанием: nudge:go|drop:<id>:<какое по счёту>
export async function nudgeButton(env, q) {
  const chatId = q.message.chat.id;
  const [, action, id, touch] = q.data.split(":");
  const found = await getJob(env, Number(id));
  if (!found || found.employer_chat !== chatId || !["draft", "payment"].includes(found.status)) {
    return answerCallback(env, q, "Анкета уже закрыта. Новая вакансия: /vacancy");
  }
  const stage = job.nudgeStage(found);
  await countNudge(env, stage, Number(touch) || 0, action === "drop" ? "drop" : "go");
  if (stage !== "payment") return resumeButton(env, { ...q, data: `${action === "drop" ? "jobdrop" : "jobresume"}:${found.id}` });
  if (action !== "drop") return postPay(env, { ...q, data: `postpay:${found.id}` });
  await closeOwnJob(env, chatId, found.id);
  await answerCallback(env, q);
  return edit(env, chatId, q.message.message_id, `Хорошо, закрыл вакансию №${found.id}. Если понадобятся сотрудники: /employer`);
}
