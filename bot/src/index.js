// Бот @vacantekz_bot. Соискатели настраивают подписку на новые вакансии (logic.js),
// работодатели размещают вакансии через анкету, агент-модератор или админы каналов их проверяют,
// а кандидаты откликаются прямо в боте (employer.js). Решения агента приходят на /api/moderate
// из workflow moderate.yml.
// Telegram присылает обновления вебхуком на /telegram. Всё хранится в D1,
// а подборки каждый час рассылает `python -m vacante digest` из GitHub Actions.
// Ещё воркер раз в час будит это обновление, если расписание GitHub его пропустило (cron.js).
// Профили соискателей хранит сервер в Казахстане: что касается профиля, бот передаёт ему (server.js).
import { applyAnswer, applyButton, startApply } from "./applying.js";
import { freeText, noteUpdate, scope } from "./botlog.js";
import { cabinetApi, cors } from "./cabinet.js";
import { cleanTries, crmApi, jobsApi } from "./crm.js";
import { wakeDaily, wakeReport, wakeUpdate } from "./cron.js";
import { endDialog, load, save } from "./db.js";
import * as job from "./employer.js";
import * as bot from "./logic.js";
import { cleanLogins, confirmLogin, loginApi, startLogin } from "./login.js";
import { countMember } from "./members.js";
import { becomeAdmin, moderate, moderationApi, reportApi } from "./moderation.js";
import {
  askInvoice, boostFromCredit, boostJob, confirmPayment, invoiceAnswer, packPaid, packPay, paid, postLater, postPaid, postPay, proEnding, proReports, showPacks,
} from "./payments.js";
import { postApi } from "./webpost.js";
import { closeJob, employerButton, employerMenu, myJobsView, nudgeButton, nudgeDrafts, postAnswer, postButton, postEdit, repeatButton, resumeButton, showApplications, startPost } from "./posting.js";
import { relayToServer } from "./server.js";
import { attendance, shiftCron, shiftDecision, startTake, subscribeShifts, takeAnswer } from "./taking.js";
import { answerCallback, screen, send, tg } from "./telegram.js";
import { HELP } from "./texts.js";
import { tiktokCallback } from "./tiktok.js";
import { xproApi } from "./xpro.js";

// Будильник смен вызывают тесты и scheduled ниже
export { nudgeDrafts, proEnding, proReports, shiftCron };

const GREETING =
  "Привет! Это бот vacante.kz. Я собираю вакансии из десятков Telegram-каналов.\n\n" +
  "🃏 Их можно листать свайпами в приложении: вправо сохранить, влево пропустить.\n" +
  "🔔 А ещё я могу присылать новые вакансии по вашему городу и сфере: «🔔 Присылать вакансии».\n\n" +
  "Ищете сотрудников? Нажмите «🏢 Ищу сотрудников».";

// На /start вопрос соискателя «Где ищете работу?» не задаём сразу: его видели и работодатели.
// Он приходит по кнопке «🔔 Присылать вакансии» (callback settings), /settings открывает его сразу.
const SUBSCRIBE_BUTTON = { text: "🔔 Присылать вакансии", callback_data: "settings" };

// Откуда работодатель пришёл в анкету → jobs.came_from, заполнено всегда. Команды /vacancy и /smena: cmd,
// кнопки внутри бота: menu (posting.js), вставка из кабинета: app, форма на сайте: web и web_<from> (webpost.js),
// «Разместить ещё раз» копией старой вакансии: again в /myjobs, web_again в кабинете (posting.js repeatJob).
// Ссылки ?start=post_<метка> и ?start=smena_<метка>: сама метка (site, land, tg, app и любая новая до 12 букв,
// код для неё менять не нужно), без метки link. У двух меток в базе своё имя: pf — кнопка на странице профиля
// кандидата (server/src/page.ts), ch — разовый пост для работодателей в наших каналах (vacante/announce.py)
const ENTRY = /^(post|smena)(?:_([a-z]+))?$/;
const PODBORKA = /^podborka(?:_([a-z-]{2,30}))?$/;
const ENTRY_FROM = { pf: "profile", ch: "channel" };
// Так называются входы не по ссылке: ссылке эти имена не отдаём, иначе её не отличить от команды или кнопки
const NOT_LINKS = ["cmd", "menu", "web", "again"];
const entryFrom = (label = "") =>
  Object.hasOwn(ENTRY_FROM, label) ? ENTRY_FROM[label] : /^[a-z]{1,12}$/.test(label) && !NOT_LINKS.includes(label) ? label : "link";

const STOPPED = "Больше не присылаю. Чтобы снова получать вакансии, нажмите /start.";

const PROFILE_DOWN = "Профиль сейчас недоступен, попробуйте через несколько минут.";

// Кнопка «Записать кружок» в приложении открывает чат с ботом командой /start video
const VIDEO_START = /^\/start(@\w+)?\s+video$/;

// Ссылка из нашего письма работодателю из канала: сводка по его вакансиям каждый день (server/src/employer-cabinet.ts)
const OTK_START = /^\/start(@\w+)?\s+otk_\d{1,9}-[0-9a-f]{20}$/;
const DIGEST_DOWN = "Сводка сейчас недоступна, попробуйте через несколько минут.";

// «Войти через Telegram» на странице кабинета работодателя p.vacante.kz/e/…: вопрос «Войти?» и кнопку «ec:…»
// ведёт сервер (server/src/cabinet-auth.ts)
const ECAB_START = /^\/start(@\w+)?\s+ecab_[0-9a-f]{24}$/;
const CABINET_DOWN = "Вход сейчас недоступен, попробуйте через несколько минут.";

// Отклики и напоминания списком: они хранятся в профиле, поэтому отвечает сервер
// Профиль работодателя /company тоже на сервере: там CRM работодателей и их заведения (server/src/crm-bot.ts)
const SERVER_COMMAND = /^\/(otkliki|napominaniya|company)(@\w+)?$/;

// Ответы на вопросы сервера: о компании («🏠 Новое заведение», «🔎 Поиск компании») и на опрос своими словами
// (SURVEY_ASK в server/src/survey.ts)
// и ответы @manager_vacante на пересланное сообщение работодателя или на копию ответа ассистента
// (FORWARD_MARK и AGENT_MARK в server/src/botchats.ts)
const SERVER_REPLY = /^(🏠 Новое заведение|🔎 Поиск компании|✍️ Ответ на опрос|✍️ Сауалнамаға жауап|✉️ Работодатель написал боту|🤖 Ассистент ответил работодателю)/;

export default {
  // Переписка с работодателями (botlog.js): всё, что бот отправил за этот запрос, уходит серверу после ответа
  async fetch(request, env, ctx) {
    const s = scope(env, ctx);
    try {
      return await route(request, s.env, s.ctx);
    } finally {
      if (s.flush) ctx.waitUntil(s.flush());
    }
  },

  // Раз в час (crons в wrangler.toml): подстраховка расписания GitHub, см. cron.js
  async scheduled(event, env, ctx) {
    const s = scope(env, ctx);
    wake(s.env, s.ctx);
    if (s.flush) ctx.waitUntil(s.flush());
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === "POST" && url.pathname === "/api/moderate") return moderationApi(request, env, ctx);
  if (url.pathname === "/api/crm") return crmApi(request, env);  // CRM заведений в админке сайта
  if (url.pathname === "/api/jobs") return jobsApi(request, env);  // кто размещал вакансии, там же
  if (url.pathname === "/api/cabinet") return cabinetApi(request, env, ctx);  // кабинет работодателя в приложении
  if (url.pathname === "/api/post") return postApi(request, env, cors(request, env), ctx);  // форма размещения на сайте
  if (url.pathname === "/api/login") {  // вход на сайт через бота, см. login.js
    const headers = cors(request, env);
    return request.method === "OPTIONS" ? new Response(null, { status: 204, headers }) : loginApi(request, env, headers);
  }
  if (request.method === "POST" && url.pathname === "/internal/report") return reportApi(request, env);  // жалобы из приложения
  if (request.method === "POST" && url.pathname === "/internal/xpro") return xproApi(request, env);  // Про из кабинета на сайте
  if (request.method === "GET" && url.pathname === "/tiktok/callback") return tiktokCallback(request, env);  // подключение TikTok
  if (request.method !== "POST" || url.pathname !== "/telegram") {
    return new Response("vacante.kz bot", { status: 200 });
  }
  const secret = await bot.webhookSecret(env.TELEGRAM_BOT_TOKEN);
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  try {
    const update = await request.json();
    noteUpdate(env, update);
    await handle(update, env, ctx);
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
  }
  return new Response("ok"); // всегда 200, иначе Telegram будет повторять то же обновление
}

function wake(env, ctx) {
  ctx.waitUntil(wakeUpdate(env).then((result) => console.log(`update.yml: ${result}`)));
  // Утренние ролики и черновик поста: расписания GitHub у них нет, запускает только этот будильник
  ctx.waitUntil(wakeDaily(env).then((result) => console.log(`утро: ${JSON.stringify(result)}`)));
  // Отчёт Мирасу в личку около 9:25 по Казахстану: расписание GitHub его пропускало
  ctx.waitUntil(wakeReport(env).then((result) => console.log(`отчёт: ${result}`))
    .catch((err) => console.error(err && err.stack ? err.stack : err)));
  // Смены: напоминания, вопрос «кто пришёл» и закрытие прошедших
  ctx.waitUntil(shiftCron(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
  // Напоминание тем, кто бросил анкету работодателя
  ctx.waitUntil(nudgeDrafts(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
  // Напоминание тем, кто начал настраивать подписку и не включил её
  ctx.waitUntil(nudgeSubscribers(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
  // «Про» кончается завтра: итог и «Продлить»; и итог тем, у кого срок закончился
  ctx.waitUntil(proEnding(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
  ctx.waitUntil(proReports(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
  // Старые коды входа на сайт: каждый POST /api/login только добавляет строку, чистим здесь
  ctx.waitUntil(cleanLogins(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
  // Счётчики неверных паролей админки с кончившимся окном
  ctx.waitUntil(cleanTries(env).catch((err) => console.error(err && err.stack ? err.stack : err)));
}

// Обновления Telegram Business: личные чаты аккаунта @manager_vacante, к которому подключён бот
const BUSINESS = ["business_connection", "business_message", "edited_business_message", "deleted_business_messages"];

async function handle(update, env, ctx) {
  if (BUSINESS.some((k) => k in update)) return relayBusiness(update, env);
  if (update.chat_member) return countMember(env, update.chat_member);  // вступили в свой канал или вышли
  const m = update.message;
  if (m && m.chat.type === "private") {
    // Номер из окна «Поделиться номером» в приложении сервер кладёт в профиль, если приложение
    // его только что попросило, иначе это ответ в отклике, и его ведёт бот, как раньше.
    // Кружок, /start video, /otkliki и /napominaniya целиком на сервере: он хранит профили.
    // Обычное видео сервер берёт, только если у человека есть профиль (подскажет записать кружок),
    // иначе оно остаётся боту
    const text = (m.text || "").trim();
    const command = VIDEO_START.test(text) || SERVER_COMMAND.test(text) || OTK_START.test(text) || ECAB_START.test(text);
    const answer = !!text && SERVER_REPLY.test(m.reply_to_message?.text || "");
    const profile = !!m.video_note || command || answer;
    if (command) await endDialog(env, m.chat.id); // команда прерывает анкету или отклик, как любая другая
    if (m.contact || m.video || profile) {
      if (await relayToServer(env, update)) return;
      if (profile) return send(env, m.chat.id, OTK_START.test(text) ? DIGEST_DOWN : ECAB_START.test(text) ? CABINET_DOWN : PROFILE_DOWN);
    }
    return onMessage(m, env);
  }
  const q = update.callback_query;
  if (!q || !q.message) return;
  const data = q.data || "";
  // Кнопки под сообщениями сервера: о кружке («Убрать из профиля») и под напоминаниями
  // и «Не присылать сводку» под сводкой работодателю («es:…», server/src/employer-cabinet.ts),
  // «Да, войти» в кабинет работодателя на сайте («ec:…», server/src/cabinet-auth.ts)
  if (data.startsWith("v:") || data.startsWith("r:") || data.startsWith("c:") || data.startsWith("es:") || data.startsWith("ec:")) {
    if (await relayToServer(env, update)) return;
    return answerCallback(env, q, PROFILE_DOWN);
  }
  if (data.startsWith("login:")) return confirmLogin(env, q);
  if (data.startsWith("mod:")) return moderate(env, q, ctx);
  if (data.startsWith("sh:")) return shiftDecision(env, q, ctx);
  if (data.startsWith("att:")) return attendance(env, q);
  if (data.startsWith("close:")) return closeJob(env, q);
  if (data.startsWith("again:")) return repeatButton(env, q);
  if (data.startsWith("boost:")) return boostJob(env, q);
  if (data.startsWith("paid:")) return paid(env, q);
  if (data.startsWith("pay:")) return confirmPayment(env, q, ctx);
  if (data.startsWith("postpay:")) return postPay(env, q);
  if (data.startsWith("postpaid:")) return postPaid(env, q, ctx);
  if (data.startsWith("postlater:")) return postLater(env, q);
  if (data.startsWith("postedit:")) return postEdit(env, q);
  if (data.startsWith("postinv:") || data.startsWith("packinv:")) return askInvoice(env, q);
  if (data.startsWith("jobresume:") || data.startsWith("jobdrop:")) return resumeButton(env, q);
  if (data.startsWith("nudge:")) return nudgeButton(env, q);
  if (data.startsWith("job") || data.startsWith("skip:")) return postButton(env, q, ctx);
  if (data === "emp" || data.startsWith("emp:")) return employerButton(env, q, (u) => relayToServer(env, u));
  if (data.startsWith("apps:")) return showApplications(env, q);
  if (data.startsWith("ap:") || data.startsWith("aw:")) return applyButton(env, q);
  if (data === "packs") return showPacks(env, q);
  if (data.startsWith("pack:")) return packPay(env, q);
  if (data.startsWith("packpaid:")) return packPaid(env, q);
  if (data.startsWith("usecredit:")) return boostFromCredit(env, q, ctx);
  return subscriptionButton(env, q);
}

async function onMessage(m, env) {
  const chatId = m.chat.id;
  const text = (m.text || "").trim();
  const [command, arg = ""] = text.startsWith("/") ? text.split(/\s+/) : [];
  if (!command) {
    // Не команда: ответ на вопрос анкеты или отклик, если бот его ждёт
    const d = await env.DB.prepare("SELECT * FROM dialogs WHERE chat_id = ?").bind(chatId).first();
    if (d && d.mode === "post") return postAnswer(env, m, d);
    if (d && d.mode === "apply") return applyAnswer(env, m, d);
    if (d && d.mode === "take") return takeAnswer(env, m, d);
    if (d && d.mode === "invoice") return invoiceAnswer(env, m, d);
    // Своими словами: работодателю передаём менеджеру, остальным подсказка (botlog.js)
    return freeText(env, m);
  }
  await endDialog(env, chatId); // любая команда прерывает анкету или отклик
  const name = command.split("@")[0];
  if (name === "/start" && arg.startsWith("apply_")) return startApply(env, m, Number(arg.slice(6)));
  if (name === "/start" && arg.startsWith("login_")) return startLogin(env, m, arg.slice(6));
  if (name === "/start" && arg.startsWith("take_")) return startTake(env, m, Number(arg.slice(5)));
  if (name === "/vacancy") return startPost(env, m, "vacancy", "cmd");
  if (name === "/smena") return startPost(env, m, "shift", "cmd");
  // Ссылки на анкету: ?start=post, ?start=smena и с меткой, откуда пришли: post_site, smena_tg (см. entryFrom)
  const entry = name === "/start" && ENTRY.exec(arg);
  if (entry) return startPost(env, m, entry[1] === "smena" ? "shift" : "vacancy", entryFrom(entry[2]));
  if ((name === "/start" && arg === "employer") || name === "/employer") return employerMenu(env, chatId);
  if ((name === "/start" && arg === "smeny") || name === "/smeny") return subscribeShifts(env, chatId);
  // Кнопка «Подборка в Telegram» в шапке сайта (разбор UX 14.12): сразу настройка подписки, со страницы города —
  // этот город уже выбран и первый вопрос «Какая работа интересна?». Без выбора сфер ничего не включаем: подписка
  // на все вакансии Алматы — это десяток сообщений в день
  const podborka = name === "/start" && PODBORKA.exec(arg);
  if (podborka) {
    const { sub, show } = bot.press(await load(env, chatId), bot.isCity(podborka[1]) ? `city:${podborka[1]}` : "go:city");
    await save(env, chatId, sub);
    const { text, keyboard } = bot.screen(show, sub);
    return send(env, chatId, text, keyboard);
  }
  if (name === "/start" && bot.fromLink(arg)) {
    // Кнопка «Пришлём, когда появится» из приложения: подписка сразу с городом, сферой и зарплатой
    const sub = bot.fromLink(arg);
    await save(env, chatId, { ...sub, setup: "done" });
    return send(env, chatId, `✅ Подписка включена: ${bot.summary(sub)}.\n\nНовые вакансии пришлю сюда. Изменить: /settings, отписаться: /stop`);
  }
  // ?start=myjobs — «Поднять в топ» у вакансии из бота в кабинете на сайте: её Про подключается здесь
  if (name === "/myjobs" || (name === "/start" && arg === "myjobs")) return send(env, chatId, ...screen(await myJobsView(env, chatId)));
  if (name === "/admin") return becomeAdmin(env, m);
  if (name === "/start" || name === "/settings") {
    const sub = await load(env, chatId);
    // /start шаг настройки не трогает: его жмут и работодатели. /settings сразу задаёт вопрос «Где ищете работу?»
    if (name === "/settings") sub.setup = bot.reached(sub.setup, "city");
    await save(env, chatId, sub);
    if (name === "/start") {
      return send(env, chatId, GREETING, [[bot.appButton(env.SITE_URL, sub.city)], [SUBSCRIBE_BUTTON], [job.EMPLOYER_BUTTON]]);
    }
    const { text: question, keyboard } = bot.screen("city", sub);
    return send(env, chatId, question, keyboard);
  }
  if (name === "/stop") {
    await save(env, chatId, { ...(await load(env, chatId)), active: 0, setup: "stopped" });
    return send(env, chatId, STOPPED);
  }
  return send(env, chatId, HELP);
}

/**
 * Чаты @manager_vacante бот сам не хранит и не ведёт: всё передаёт серверу в Казахстане (server/src/business.ts),
 * тот сохраняет переписку и отвечает на частые вопросы. Тарифы для автоответа берутся отсюда, из wrangler.toml.
 */
async function relayBusiness(update, env) {
  const offer = job.boostOffer(env);
  const prices = offer ? { post: offer.postPrice, boost: offer.price, boostDays: offer.days, packs: offer.packs } : null;
  if (!(await relayToServer(env, { ...update, vacante: { prices } }))) {
    console.warn(`Telegram Business: сервер не принял обновление ${update.update_id ?? ""}`);
  }
}

// Подписка соискателя: кнопки экрана настроек
async function subscriptionButton(env, q) {
  const chatId = q.message.chat.id;
  if (q.data === "settings") {
    // Кнопка под подборкой: настройки новым сообщением, саму подборку не трогаем
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
    const sub = await load(env, chatId);
    // Вопрос «Где ищете работу?» задан: запоминаем шаг, по нему видно, кто открыл настройку и ушёл
    await save(env, chatId, { ...sub, setup: bot.reached(sub.setup, "city") });
    const { text, keyboard } = bot.screen("city", sub);
    return send(env, chatId, text, keyboard);
  }
  const { sub, show } = bot.press(await load(env, chatId), q.data || "");
  await save(env, chatId, sub);
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
  if (show === "stopped") {
    return tg(env, "editMessageText", { chat_id: chatId, message_id: q.message.message_id, text: STOPPED });
  }
  const { text, keyboard } = bot.screen(show, sub);
  // Подписка готова: тут же предлагаем полистать вакансии этого города в приложении
  const rows = show === "done" ? [[bot.appButton(env.SITE_URL, sub.city)], ...keyboard] : keyboard;
  await tg(env, "editMessageText", {
    chat_id: chatId,
    message_id: q.message.message_id,
    text,
    reply_markup: { inline_keyboard: rows },
  });
  if (show === "done") {
    const feed = await fetch(`${env.SITE_URL}/feed.json`, { cf: { cacheTtl: 300 } }).then((r) => r.json());
    await send(env, chatId, bot.examples(sub, feed.vacancies));
  }
}

// С этого времени бот записывает шаг настройки подписки (миграция 0014 выложена 30.11 вместе с PR #216, время UTC).
// У строк до него шаг пуст у всех, и city NULL там же значит «весь Казахстан»: не отличить того, кто только нажал
// /start, от того, кто подписался на весь Казахстан и потом нажал /stop
export const SETUP_SINCE = "2026-11-30 06:00:00";

/**
 * Раз в час: тем, кто начал настраивать подписку час–сутки назад и не включил её, одно напоминание днём.
 * С 07.12 (Мирас: «делай все рекомендации») — и тем, кто только нажал /start и настройку так и не открыл, сколько бы
 * времени ни прошло: таких больше трети. Только строки после SETUP_SINCE: у старых неизвестно, кто остановил подписку
 * сам. Работодателям (есть анкета вакансии) не пишем. По 30 за час, только днём.
 */
export async function nudgeSubscribers(env, now = new Date()) {
  const hour = (now.getUTCHours() + 5) % 24;
  if (hour < job.NUDGE_HOURS[0] || hour >= job.NUDGE_HOURS[1]) return 0;
  const at = (min) => new Date(now.getTime() - min * 60e3).toISOString().slice(0, 19).replace("T", " ");
  const { results } = await env.DB.prepare(
    `SELECT * FROM subscribers s WHERE active = 0 AND nudged = 0 AND updated_at <= ?
       AND ((setup IN ('city', 'cats', 'perks') AND updated_at >= ?)
         OR (setup IS NULL AND city IS NULL AND created_at >= ?
           AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.employer_chat = s.chat_id)))
       ORDER BY updated_at, chat_id LIMIT 30`,
  ).bind(at(job.NUDGE_AFTER_MIN), at(24 * 60), SETUP_SINCE).all();
  let sent = 0;
  for (const row of results) {
    // Отметку ставим до отправки: сбой не даст второго напоминания. Кто за это время что-то нажал, того пропускаем
    const { meta } = await env.DB.prepare("UPDATE subscribers SET nudged = 1 WHERE chat_id = ? AND nudged = 0 AND updated_at = ?")
      .bind(row.chat_id, row.updated_at).run();
    if (!meta.changes) continue;
    try {
      await send(env, row.chat_id, ...screen(bot.nudgeScreen(bot.fromRow(row))));
      sent++;
    } catch (e) {
      // Сеть или лимит запросов: этому человеку напоминания уже не будет, остальным пишем дальше
      console.log(`напоминание о подписке не отправлено: ${e?.message ?? e}`);
    }
  }
  return sent;
}

// Работодатель: анкета вакансии
