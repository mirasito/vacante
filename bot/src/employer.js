// Вакансии от работодателей: анкета в боте, проверка модератором и отклики кандидатов.
// Здесь только тексты и разбор ответов, без сети и базы, чтобы всё проверялось тестами.
import options from "./options.json" with { type: "json" };
import { utm } from "./logic.js";
import { cardDetails, DETAILS_MAX, DETAILS_SHORT, longNote } from "./details.js";
import { NEED, parseTime, SHIFT_STEPS, shiftButtons, shiftCard, validDate } from "./shift.js";
import { tidyHints } from "./tidy.js";
import { COMPANY, PRIVATE_PERSON } from "./company.js";

export { COMPANY, PRIVATE_PERSON };

const CITY = Object.fromEntries(options.cities);
export const BOT_USERNAME = "vacantekz_bot";
export const MAX_PENDING = 3; // столько вакансий одного работодателя может ждать проверки сразу

export const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

// Вопросы анкеты по порядку. null в поле значит «ещё не спрашивали», "" значит «пропущено».
export const STEPS = [
  { field: "city", ask: "В каком городе работа?" },
  { field: "title", ask: "Кого ищете? Напишите должность, например «Официант» или «Повар, помощник повара».", max: 80 },
  { field: "salary", ask: "Какая зарплата? Например «12 000 ₸ за смену» или «от 250 000 ₸ в месяц».", max: 80 },
  { field: "schedule", ask: "Какой график? Например «2/2 с 10:00 до 22:00».", max: 80, optional: true },
  { field: "address", ask: "Где работать? Улица и дом или ТЦ, чтобы кандидат понял, удобно ли добираться.", max: 120, optional: true },
  {
    field: "details",
    ask:
      "Что ещё важно знать кандидату: обязанности, условия (питание, развозка, оформление), требования. Одним сообщением. " +
      "Телефон писать не нужно: отклики придут вам сюда.",
    max: DETAILS_MAX, // длинный текст берём целиком, сокращает агент-модератор (details.js)
    optional: true,
  },
  COMPANY,
];
const FIELDS = STEPS.map((s) => s.field);

export const STATUS = { draft: "черновик", payment: "ждёт оплаты", pending: "на проверке", approved: "опубликована", rejected: "отклонена", closed: "закрыта" };

// Анкета вакансии или смены (kind = 'shift', см. shift.js)
export const stepsFor = (job) => (job && job.kind === "shift" ? SHIFT_STEPS : STEPS);

export function newJob(kind = "vacancy") {
  const fields = kind === "shift" ? [...SHIFT_STEPS.map((s) => s.field), "shift_end"] : FIELDS;
  return Object.fromEntries(fields.map((f) => [f, null]));
}

export function nextStep(job) {
  return stepsFor(job).find((s) => job[s.field] == null) || null;
}

// Вопросы, на которые отвечают только кнопками
const BUTTON_FIELDS = ["city", "shift_date", "need"];

function rows(buttons, perRow) {
  const out = [];
  for (let i = 0; i < buttons.length; i += perRow) out.push(buttons.slice(i, i + perRow));
  return out;
}

const CANCEL = { text: "Отменить", callback_data: "jobcancel" };

// Кнопка на первом вопросе: анкету открыл соискатель (ссылки «Нанимаете?» и «Нужны люди на смену?» видят все)
export const SEEKER_BUTTON = { text: "🙋 Я ищу работу, а не сотрудников", callback_data: "jobseeker" };

// Первый экран анкеты — объявление одним сообщением, без вопросов: из 16 анкет, начатых 14–20.12, 9 бросили
// на первом вопросе (город из 18 кнопок) или до него. Город, должность и оплату бот берёт из текста (paste.js)
// и спрашивает только то, чего не нашёл. Кто хочет по вопросам, нажимает кнопку: тогда первый вопрос — город
export const ASK_BUTTON = { text: "📝 Ответить на вопросы по одному", callback_data: "jobask" };
const ONE_MESSAGE_EXAMPLE = {
  vacancy: "«Нужен повар в кафе, Астана, 12 000 ₸ за смену, график 2/2»",
  shift: "«Нужны 2 грузчика на смену 25.12, Алматы, 15 000 ₸, с 9 до 18»",
};

export function firstScreen(kind) {
  return {
    text:
      `<b>Пришлите объявление одним сообщением</b>: кого ищете, город и оплату. Например: ${ONE_MESSAGE_EXAMPLE[kind === "shift" ? "shift" : "vacancy"]}.\n\n` +
      "Подойдёт и готовый текст, ссылка на hh.kz или пост в Telegram, файл или фото. Я сам заполню анкету и спрошу только то, чего не хватит.",
    keyboard: [[ASK_BUTTON], [SEEKER_BUTTON], [CANCEL]],
  };
}

// Ответ на первом экране, в котором не нашлось ни должности, ни оплаты, ни города
export const FIRST_AGAIN =
  "Не понял, кого вы ищете. Напишите одним сообщением должность, город и оплату, например «Нужен грузчик, Алматы, 15 000 ₸ за смену», " +
  "или нажмите «Ответить на вопросы по одному».";

// Соискатель написал «Ищу работу» в анкету работодателя
export const SEEKER_TEXT = /(?:^|[\s,.!])(?:ищу|нужна|нужен|хочу|ищем)\s+(?:работу|подработку|работа|работы)(?![а-яё])|жұмыс\s+(?:іздеймін|керек)|^резюме/i;
export const SEEKER_HINT = "Похоже, вы ищете работу. Это анкета для работодателей. Нажмите кнопку ниже, покажу вакансии рядом с вами.";

// Соискатель заполнил анкету работодателя до конца и заплатил (№132, 01.01.2027: «Кого ищете» — «Работу», в описании
// «ищу работу»). Здесь только явное: «Нужна работа? Приходите», «ищу на работу повара» пишут и работодатели
const SEEKER_TITLE = /^(?:ищу\s+|нужна\s+)?(?:[а-яё-]+ую\s+)?(?:работ[ауы]|подработк[ауи])$|^резюме|^жұмыс(?:\s+(?:іздеймін|керек))?$/i;
const SEEKER_WORDS = /(?:^|[^а-яё])ищу\s+(?:[а-яё-]+ую\s+)?(?:работу|подработку)(?![а-яё])|жұмыс\s+іздеймін/i;
export const seekerJob = (j) => SEEKER_TITLE.test((j.title || "").trim()) || SEEKER_WORDS.test(`${j.title || ""}\n${j.details || ""}`);
export const SEEKER_STOP =
  "Похоже, вы сами ищете работу, а здесь вакансии размещают работодатели, и это платно. " +
  "Смотреть вакансии и откликаться можно бесплатно: https://vacante.kz/app/. " +
  "Если вы ищете сотрудников, напишите в «Кого ищете» должность и уберите из описания «ищу работу».";

// Частые должности кнопками: на вопросе «Кого ищете?» уходило больше всего работодателей
export const TITLE_CHOICES = {
  vacancy: ["Официант", "Повар", "Бариста", "Продавец-консультант", "Кассир", "Администратор", "Уборщица", "Грузчик", "Курьер"],
  shift: ["Официант", "Повар", "Помощник повара", "Грузчик", "Разнорабочий", "Уборщица", "Промоутер", "Кассир", "Курьер"],
};
const titleChoices = (kind) => TITLE_CHOICES[kind === "shift" ? "shift" : "vacancy"];

// Экран вопроса анкеты
export function askScreen(step, now = new Date()) {
  let text = `${progress(step)}${step.ask}`;
  if (step.field === "shift_date" || step.field === "need") return { text, keyboard: [...shiftButtons(step.field, now), [CANCEL]] };
  if (step.field === "city") {
    const cities = options.cities.map(([slug, title]) => ({ text: title, callback_data: `jobcity:${slug}` }));
    return { text, keyboard: [...rows(cities, 3), [SEEKER_BUTTON], [CANCEL]] };
  }
  if (step.field === "title") {
    const kind = SHIFT_STEPS.includes(step) ? "shift" : "vacancy";
    const titles = titleChoices(kind).map((t, i) => ({ text: t, callback_data: `jobtitle:${i}` }));
    text += "\n\nНажмите кнопку или напишите свою должность.";
    return { text, keyboard: [...rows(titles, 3), [CANCEL]] };
  }
  if (step.field === "company") return { text, keyboard: [[{ text: `👤 ${PRIVATE_PERSON}`, callback_data: "skip:company" }], [CANCEL]] };
  const keyboard = step.optional ? [[{ text: "Пропустить", callback_data: `skip:${step.field}` }, CANCEL]] : [[CANCEL]];
  return { text, keyboard };
}

// «Вопрос 2 из 7»: работодатель видит, сколько осталось до конца анкеты
function progress(step) {
  const steps = SHIFT_STEPS.includes(step) ? SHIFT_STEPS : STEPS;
  const i = steps.indexOf(step);
  return i < 0 ? "" : `<i>Вопрос ${i + 1} из ${steps.length}</i>\n`;
}

// Ответ текстом на текущий вопрос → обновлённая вакансия или ошибка
export function answer(job, field, text) {
  const step = stepsFor(job).find((s) => s.field === field);
  if (!step || BUTTON_FIELDS.includes(field)) return { error: field === "city" || !step ? "Выберите город кнопкой." : "Выберите кнопкой." };
  const value = String(text ?? "").trim().replace(/\s+\n/g, "\n");
  if (!value) return { error: "Напишите ответ текстом." };
  if (value.length > step.max) return { error: `Слишком длинно: ${value.length} символов. Сократите до ${step.max}, пожалуйста.` };
  if (field === "shift_start") {
    const t = parseTime(value);
    if (!t) return { error: "Не понял время. Напишите начало и конец, например «10:00–22:00» или «с 9 до 18»." };
    return { job: { ...job, shift_start: t.start, shift_end: t.end } };
  }
  return { job: { ...job, [field]: value } };
}

// Нажатие кнопки анкеты → обновлённая вакансия, или null, если кнопка из старого сообщения
export function pressed(job, data, now = new Date()) {
  const [action, value] = data.split(":");
  if (action === "jobredo") return { ...job, ...newJob(job.kind) };
  if (action === "jobtitle") {
    const title = titleChoices(job.kind)[Number(value)];
    return job.step === "title" && title ? { ...job, title } : null;
  }
  if (action === "jobcity") return job.step === "city" && CITY[value] ? { ...job, city: value } : null;
  if (action === "jobdate") return job.step === "shift_date" && validDate(value, now) ? { ...job, shift_date: value } : null;
  if (action === "jobneed") return job.step === "need" && NEED.includes(Number(value)) ? { ...job, need: Number(value) } : null;
  const step = stepsFor(job).find((s) => s.field === value);
  if (action === "skip" && step?.optional && job.step === value) return { ...job, [value]: "" };
  return null;
}

export function card(job) {
  if (job.kind === "shift") return shiftCard(job);
  const place = [CITY[job.city] || "Казахстан", job.address].filter(Boolean).join(", ");
  const lines = [`<b>${esc(job.title)}</b>`, `🏢 ${esc(job.company || PRIVATE_PERSON)}`, `📍 ${esc(place)}`, `💰 <b>${esc(job.salary)}</b>`];
  if (job.schedule) lines.push(`🕒 ${esc(job.schedule)}`);
  if (job.details) lines.push("", esc(cardDetails(job.details)));
  return lines.join("\n");
}

// Подсказки к предпросмотру (tidy.js tidyHints): поля не меняем, работодатель поправит сам
export const HINTS = {
  details_cut: "✂️ Описание обрывается на «…». Если скопировали только начало объявления, нажмите «Заполнить заново» и вставьте его целиком.",
  company_person: "🏢 В названии компании ФИО. Кандидаты ищут заведение по названию: лучше написать его, например «Салон Арай» или «Кафе Зерно».",
};

// Предпросмотр анкеты и выбор тарифа. price: цена «Базового» (postPrice) или 0, если размещение бесплатное
// (модератору или без реквизитов). boost: условия «Про» (boostOffer) или null. credits: сколько «Про» осталось в пакетах.
// admin: модератор каналов, ему ещё кнопка «🛡 Без оплаты (модератор)».
export function previewScreen(job, price = 0, boost = null, credits = 0, now = new Date(), admin = false) {
  const what = job.kind === "shift" ? "смену" : "вакансию";
  const where = job.kind === "shift"
    ? "смена появится на vacante.kz в разделе «Подработка и смены» и в подборках"
    : "вакансия появится на vacante.kz и в подборках подписчикам бота";
  const notes = [longNote(job.details), ...tidyHints(job).map((h) => HINTS[h])].filter(Boolean);
  const head = `Проверьте ${what}:\n\n${card(job)}\n\n${notes.map((n) => `${n}\n\n`).join("")}`;
  const redo = [{ text: "Заполнить заново", callback_data: "jobredo" }, CANCEL];
  if (!price) {
    return {
      text: `${head}Если всё верно, отправьте на проверку, это до часа. Потом ${where}.`,
      keyboard: [[{ text: "✅ Отправить на проверку", callback_data: "jobsend" }], redo],
    };
  }
  const pro = boost && offerFor(boost, job, now);
  const lines = [`Выберите тариф. После оплаты и проверки (обычно до часа) ${where}.`, "", `✅ <b>Базовый, ${money(price)}</b>: ${tariffText("basic", job)}`];
  if (pro) lines.push(`🔥 <b>Про, ${money(pro.price)}</b>: ${tariffText("pro", job, pro)}`);
  const keyboard = [[{ text: `✅ Базовый: ${money(price)}`, callback_data: "jobsend" }]];
  if (pro) keyboard.push([{ text: `🔥 Про: ${money(pro.price)}`, callback_data: "jobpro" }]);
  if (pro && job.kind !== "shift" && credits > 0) {
    keyboard.push([{ text: `🔥 Про из пакета, осталось ${credits}`, callback_data: "jobcredit" }]);
  } else if (pro && job.kind !== "shift" && boost.packs?.length) {
    keyboard.push([{ text: "📦 Пакеты Про со скидкой", callback_data: "packs" }]);
  }
  if (admin) keyboard.push([{ text: "🛡 Без оплаты (вы модератор)", callback_data: "jobfree" }]);
  keyboard.push(redo);
  return { text: head + lines.join("\n"), keyboard };
}

// Что даёт тариф, одной строкой
export function tariffText(kind, job, pro = null) {
  if (kind === "basic") {
    return job.kind === "shift"
      ? "раздел «Подработка и смены» на сайте и в приложении, подборки тем, кто ищет подработку, канал города."
      : "сайт и приложение на 30 дней, подборки подписчикам бота, пост в канале города, отклики сюда в чат.";
  }
  // INSTAGRAM в wrangler.toml: Про-вакансии выходят в Instagram vacante (vacante/instagram.py)
  const ig = pro && pro.instagram ? `, пост и сторис в нашем Instagram ${pro.instagram}` : "";
  if (job.kind === "shift") return `всё из Базового, смена первой в разделе города до её начала с пометкой «🔥 Срочно», закреп в канале${ig}.`;
  return `всё из Базового, ${pro.days} дней первой в списке города с пометкой «🔥 Срочно», закреп в канале города ` +
    `и повторный пост через неделю${ig}, в конце итог по откликам.`;
}

// Свои Telegram-каналы vacante по городам (город → @канал). Точный список работающих каналов бот берёт
// из feed.json сайта (site.js), это запасной вариант, если сайт не ответил.
export const DEFAULT_CHANNELS = { astana: "@vacanteastana", almaty: "@vacantealmaty" };

// Где выйдет вакансия этого города: «и в канале @vacantealmaty» или пусто, если своего канала там нет
// Вакансии работодателей выходят в каналы с 8:00 до 22:00 по Казахстану (vacante/autopost.py, DIRECT_HOURS)
// и только после агента-модератора, а он заходит раз в час. Поэтому днём пост выходит в течение часа, а вакансия,
// одобренная поздно вечером или ночью, — утром. Пишем это работодателю, чтобы он не решил, что пост потерялся
// (2026-12-01: Про одобрили в 21:42, агент закончил в 21:57, публикация запустилась в 22:00, пост вышел в 8:03).
export function channelWhen(now = new Date()) {
  const hour = (now.getUTCHours() + 5) % 24;
  if (hour >= 22) return "завтра утром, после 8:00: ночью мы в каналы не публикуем";
  if (hour === 21) return "сегодня до 22:00 или, если не успеет, завтра утром после 8:00: ночью мы в каналы не публикуем";
  if (hour < 8) return "сегодня утром, после 8:00: ночью мы в каналы не публикуем";
  return "в течение часа";
}

function inChannel(city, channels, now = new Date()) {
  const channel = (channels || DEFAULT_CHANNELS)[city];
  return channel ? `. Пост в нашем Telegram-канале ${channel} выйдет ${channelWhen(now)}` : "";
}

// Меню работодателя: кнопка «🏢 Ищу сотрудников» на /start, команда /employer и ссылка ?start=employer.
// price: цена размещения (0, если бесплатно), boost: условия «Срочно» или null.
export const EMPLOYER_BUTTON = { text: "🏢 Ищу сотрудников", callback_data: "emp" };

export function employerMenu(price = 0, boost = null, siteUrl = SITE) {
  const cost = price ? `Тариф Базовый: ${money(price)}.` : "Размещение бесплатное.";
  const faster = boost ? ` Нужно быстрее: тариф Про за ${money(boost.price)}, ${boost.days} дней первой в городе и закреп в канале.` +
    (boost.packs?.length ? ` Пакеты Про дешевле: ${boost.packs.map((p) => `${p.count} за ${money(p.price)}`).join(", ")}.` : "") : "";
  return {
    text:
      "🏢 <b>Найдём сотрудников</b>\n\n" +
      "Ответьте на несколько вопросов, это пара минут. Мы проверим вакансию (обычно до часа) и выпустим её " +
      "на vacante.kz, в приложении Vacante, в подборках тем, кто ищет работу, и в Telegram-канале вашего города. " +
      "Отклики кандидатов придут сюда, в этот чат.\n\n" +
      `${cost}${faster}\n\n` +
      "📝 <b>Вакансия</b>: постоянная работа.\n⚡ <b>Смена на день</b>: люди на конкретный день, с оплатой за смену.",
    keyboard: [
      [{ text: "📱 Кабинет работодателя", web_app: { url: `${siteUrl}/app/?tab=employer` } }],
      [{ text: "📝 Вакансия", callback_data: "emp:vacancy" }, { text: "⚡ Смена на день", callback_data: "emp:shift" }],
      [{ text: "📋 Мои вакансии и отклики", callback_data: "emp:jobs" }],
      ...(boost?.packs?.length ? [[{ text: "📦 Пакеты Про со скидкой", callback_data: "packs" }]] : []),
      [{ text: "🏢 Профиль компании и заведения", callback_data: "emp:company" }],
    ],
  };
}

export function employerName(from) {
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ");
  return from.username ? `${name} (@${from.username})` : name;
}

// Карточка у модераторов: пока вакансия ждёт, с кнопками решения, потом с тем, кто и что решил
export function moderationScreen(job, now = new Date()) {
  const head = `🆕 Вакансия от работодателя №${job.id}\nОт: ${esc(job.employer_name)}\n\n${card(job)}\n\n`;
  if (job.status !== "pending") return { text: head + decisionLine(job, now), keyboard: [] };
  return {
    text:
      head +
      (SEEKER_TEXT.test(`${job.title}\n${job.details || ""}`) || seekerJob(job)
        ? "⚠️ Похоже, это не вакансия: человек сам ищет работу. Проверьте текст до публикации.\n\n" : "") +
      "Агент проверит и оформит её в течение часа (с 8 до 22). Кнопки нужны, только если хотите решить сами: " +
      "«Опубликовать» сразу выпустит вакансию на сайт как есть, а в канал она выйдет после оформления агентом." +
      (job.early ? "\n\n💳 Перевод ещё сверяют: днём Базовый уходит на проверку сразу после «Я оплатил». Если перевода нет, «Не пришли» в карточке оплаты снимет вакансию." : ""),
    keyboard: [[
      { text: "✅ Опубликовать", callback_data: `mod:ok:${job.id}` },
      { text: "❌ Отклонить", callback_data: `mod:no:${job.id}` },
    ]],
  };
}

// boost: если включена услуга «Срочно», под сообщением кнопка поднять вакансию
// channels: свои каналы по городам (DEFAULT_CHANNELS или из feed.json), siteUrl: адрес сайта для ссылки на вакансию
export function approvedScreen(job, boost = null, now = new Date(), channels = DEFAULT_CHANNELS, siteUrl = SITE) {
  boost = offerFor(boost, job, now);
  const text = approvedText(job, channels, siteUrl, now);
  if (!boost || isBoosted(job, now)) return { text: text + (isBoosted(job, now) ? `\n\n🔥 Тариф Про до ${localDate(job.boost_until)}.` : ""), keyboard: [] };
  const pin = (channels || DEFAULT_CHANNELS)[job.city] ? " и закреплённый пост в канале" : "";
  if (boost.shift) {
    const more = `\n\nНужно быстрее? Тариф Про за ${money(boost.price)}: смена первой в разделе «Подработка и смены» города до её начала${pin}.`;
    return { text: text + more, keyboard: [[boostButton(job, boost)]] };
  }
  const more =
    `\n\nНужно быстрее? Тариф Про за ${money(boost.price)}: ${boost.days} дней первой в списке города на сайте ` +
    `с пометкой «🔥 Срочно»${pin}.`;
  return { text: text + more, keyboard: [[boostButton(job, boost)]] };
}

const SITE = "https://vacante.kz";

// Ссылка на страницу вакансии на сайте: её сборка сайта делает из id вакансии бота (vacante/direct.py)
export const jobUrl = (job, siteUrl = SITE) => `${siteUrl}/v/bot-${job.id}/`;

export function approvedText(job, channels = DEFAULT_CHANNELS, siteUrl = SITE, now = new Date()) {
  const link = `\n\n🌐 Страница на сайте (появится через несколько минут): ${utm(jobUrl(job, siteUrl), "approved", job.city)}`;
  if (job.kind === "shift") {
    return (
      `✅ Смена прошла проверку и публикуется:\n\n${card(job)}\n\n` +
      `Через несколько минут она будет на vacante.kz в разделе «Подработка и смены», в приложении, в подборках тем, ` +
      `кто ищет подработку${inChannel(job.city, channels, now)}. Кто захочет выйти, нажмёт «Беру смену»: просьба придёт сюда, вы подтвердите одной кнопкой. ` +
      `Когда наберёте всех, смена сама уйдёт с сайта.${link}\n\nВаши смены: /myjobs`
    );
  }
  return (
    `✅ Вакансия прошла проверку и публикуется:\n\n${card(job)}\n\n` +
    `Через несколько минут она будет на vacante.kz, в приложении, в подборках подписчикам бота${inChannel(job.city, channels, now)}. ` +
    `Отклики кандидатов придут сюда, в этот чат.${link}\n\nВсе отклики и закрыть вакансию: /myjobs`
  );
}

export function rejectedText(job, reason) {
  const why = reason
    ? `Причина: ${esc(reason)}`
    : "Мы размещаем только настоящие вакансии с понятной зарплатой и условиями, без предоплат и «работы в интернете».";
  const refund = job.post_paid ? `\n\nОплату за размещение (${money(job.post_paid)}) вернём на ваш Kaspi в течение дня.` : "";
  return `Вакансию «${esc(job.title)}» не опубликовали. ${why}${refund}\n\nМожно исправить и отправить снова: /vacancy`;
}

// Строка под карточкой у модераторов после решения
export function decisionLine(job, now = new Date()) {
  const by = job.decided_by ? `: ${esc(job.decided_by)}` : "";
  if (job.status === "approved") {
    // Модератор нажал «Опубликовать» сам: сайт обновится сразу, а пост в канале ждёт оформления агентом
    return `✅ Опубликована${by}` + (job.reviewed_at ? "" :
      `\nНа сайте появится через несколько минут. Пост в канале города выйдет ${channelWhen(now)}: сначала агент оформит текст.`);
  }
  if (job.status === "rejected") {
    return `❌ Отклонена${by}` + (job.post_paid ? `\n💸 Работодатель заплатил ${money(job.post_paid)} за размещение: верните перевод.` : "");
  }
  return `Уже ${STATUS[job.status]}`;
}

// Решение агента-модератора (см. .claude/skills/moderate-vacancies): оформленные поля вакансии
const PERIODS = ["month", "day", "hour"];
const PAY_LIMITS = { hour: [300, 15_000], day: [2_000, 150_000], month: [40_000, 5_000_000] }; // как в parse.py

export function reviewFields(job, fields = {}) {
  const next = { ...job };
  for (const step of STEPS.filter((s) => s.field !== "city")) {
    if (fields[step.field] === undefined) continue;
    if (job.kind === "shift" && step.field === "schedule") continue; // день и время смены задаёт сам работодатель кнопками
    const value = String(fields[step.field] ?? "").trim();
    if (!value && !step.optional) return { error: `${step.field}: пусто` };
    // Работодатель может прислать длинное описание, а агент обязан сократить его до DETAILS_SHORT (details.js)
    const max = step.field === "details" ? DETAILS_SHORT : step.max;
    if (value.length > max) return { error: `${step.field}: длиннее ${max}` };
    next[step.field] = value;
  }
  if (fields.salary_period !== undefined || fields.salary_min !== undefined || fields.salary_max !== undefined) {
    const period = fields.salary_period ?? null;
    const pay = [fields.salary_min ?? null, fields.salary_max ?? null];
    if (period === null) {
      if (pay.some((v) => v !== null)) return { error: "salary_period: нужен вместе с суммой" };
    } else {
      if (!PERIODS.includes(period)) return { error: "salary_period: month, day или hour" };
      const [lo, hi] = PAY_LIMITS[period];
      if (pay.every((v) => v === null)) return { error: "salary_min или salary_max: нужна сумма" };
      if (pay.some((v) => v !== null && !(Number.isInteger(v) && v >= lo && v <= hi))) {
        return { error: `salary: сумма за ${period} вне ${lo}–${hi}` };
      }
      if (pay[0] !== null && pay[1] !== null && pay[0] > pay[1]) return { error: "salary_min больше salary_max" };
    }
    [next.salary_min, next.salary_max, next.salary_period] = [...pay, period];
  }
  return { job: next };
}

// Ключ, с которым moderate.yml передаёт боту решения агента: sha256("moderation:" + токен бота)
export async function moderationKey(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`moderation:${token}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function applyIntro(job) {
  return (
    `Отклик на вакансию:\n\n${card(job)}\n\n` +
    "Напишите одним сообщением о себе: имя, возраст, опыт и номер телефона. " +
    "Или нажмите кнопку внизу, чтобы отправить номер из Telegram."
  );
}

// Есть профиль Vacante: отклик одним касанием. preview — что сервер отдал по /internal/apply-card без записи
export function profileApplyIntro(job, preview) {
  const extra = [preview.video ? "ссылку на профиль с кружком" : "ссылку на профиль", preview.phone ? `номер ${esc(preview.phone)}` : null]
    .filter(Boolean)
    .join(" и ");
  return (
    `Отклик на вакансию:\n\n${card(job)}\n\n` +
    `У вас есть профиль Vacante. Работодатель получит сообщение:\n\n<i>${esc(preview.card)}</i>\n\nи ${extra}.`
  );
}

export const profileApplyKeyboard = (id) => [
  [{ text: "👤 Отправить профиль", callback_data: `ap:${id}` }],
  [{ text: "✍️ Написать о себе", callback_data: `aw:${id}` }],
];

export const PROFILE_SENT =
  "✅ Профиль отправлен работодателю, он свяжется с вами сам.\n\nОтклик сохранён в приложении Vacante, во вкладке «Мои»: там видно, открыл ли работодатель профиль.";

export const CONTACT_KEYBOARD = {
  keyboard: [[{ text: "📱 Отправить мой номер", request_contact: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

export function applicationText(job, from, text, phone) {
  const who = [employerName(from), phone ? `📱 ${phone}` : null].filter(Boolean).join(", ");
  const link = from.username ? "" : `\n<a href="tg://user?id=${from.id}">Написать кандидату</a>`;
  const about = text ? esc(text.slice(0, 2000)) + "\n\n" : "";
  return `📩 Отклик на «${esc(job.title)}»\n\n${about}👤 ${esc(who)}${link}`;
}

// «📩 Отклики №12»: бот заново присылает сообщения с откликами (хранит только их номера в чате)
export function applicationsIntro(j, shown, total) {
  if (!total) return `На «${esc(j.title)}» пока нет откликов. Как только кто-то откликнется, сообщение придёт сюда.`;
  const lines = [`📩 Отклики на «${esc(j.title)}»: ${total}.`];
  if (shown) lines.push(shown < total ? `Ниже ещё раз последние ${shown}, остальные выше в этом чате.` : "Ниже они ещё раз.");
  else lines.push("Они выше в этом чате.");
  return lines.join(" ");
}

// Кнопки кабинетов на сайте p.vacante.kz/e/ (server.js siteCabinets): один — «Кабинет на сайте», несколько — по названию
const cabinetButtons = (cabinets) =>
  cabinets.map((c) => [{ text: (cabinets.length > 1 ? `📊 Кабинет: ${c.name}` : "📊 Кабинет на сайте: нажатия и отклики").slice(0, 60), url: c.url }]);
export const CABINET_LINE = "📊 В кабинете на сайте — сколько людей нажали «Позвонить», WhatsApp и откликнулись по каждой вакансии, и «Поднять в топ».";

// Список вакансий работодателя: jobs с полем applications (число откликов).
// boost: условия «🔥 Срочно» (boostOffer) или null, если платная услуга выключена.
// cabinets: кабинеты на сайте этого чата [{ name, url }] — тот же кабинет, что у работодателей из каналов
export function myJobsScreen(jobs, boost = null, now = new Date(), cabinets = []) {
  if (!jobs.length) {
    return { text: `У вас пока нет вакансий. Разместить: /vacancy${cabinets.length ? `\n\n${CABINET_LINE}` : ""}`,
      keyboard: [[{ text: "📝 Разместить вакансию", callback_data: "emp:vacancy" }], ...cabinetButtons(cabinets)] };
  }
  const lines = jobs.map((j) => `№${j.id} ${j.kind === "shift" ? "⚡ " : ""}<b>${esc(j.title)}</b>, ${esc(CITY[j.city] || "")}` +
    (j.kind === "shift" && j.shift_date ? ` ${j.shift_date.slice(8, 10)}.${j.shift_date.slice(5, 7)}` : "") + `: ${STATUS[j.status]}` +
    (j.kind === "shift" && j.status !== "draft" ? `, взяли ${j.confirmed ?? 0} из ${j.need ?? "?"}, просились: ${j.applications}`
      : j.status === "approved" ? `, откликов: ${j.applications}` : "") +
    (j.status === "approved" && isBoosted(j, now) ? `, 🔥 срочно до ${localDate(j.boost_until)}` : ""));
  const keyboard = [];
  // «Разместить ещё раз»: закрытая или ушедшая с сайта по сроку вакансия копией, сразу к проверке и тарифу.
  // Не больше трёх кнопок, одинаковые вакансии (должность, заведение, город) — одной
  const repeat = new Map();
  for (const j of jobs.filter((j) => canRepeat(j, now))) {
    const key = [j.title, j.company, j.city].map((v) => String(v || "").toLowerCase()).join("|");
    if (repeat.size < 3 && !repeat.has(key)) repeat.set(key, j);
  }
  for (const j of jobs.filter((j) => ["approved", "pending", "payment"].includes(j.status))) {
    if (j.kind !== "shift" && j.applications > 0) {
      keyboard.push([{ text: `📩 Отклики №${j.id}: ${j.applications}`, callback_data: `apps:${j.id}` }]);
    }
    if (boost && j.status === "approved") keyboard.push([boostButton(j, offerFor(boost, j, now), now)]);
    if (j.status === "payment") keyboard.push([{ text: `💳 Оплатить №${j.id}: ${money(postPriceFor(j, boost, now))}`, callback_data: `postpay:${j.id}` }]);
    keyboard.push([{ text: `Закрыть №${j.id} ${j.title}`.slice(0, 60), callback_data: `close:${j.id}` }]);
  }
  for (const j of repeat.values()) keyboard.push([{ text: `🔁 Ещё раз: ${j.title}`.slice(0, 60), callback_data: `again:${j.id}` }]);
  keyboard.push(...cabinetButtons(cabinets));
  return { text: `Ваши вакансии:\n\n${lines.join("\n")}\n\nОтклики приходят сюда в чат, кнопка «📩 Отклики» покажет их ещё раз. Новая вакансия: /vacancy` +
    (cabinets.length ? `\n\n${CABINET_LINE}` : ""), keyboard };
}

// Платная услуга «🔥 Срочно»: вакансия первой в списке своего города на сайте с пометкой и повторный пост
// в канале. Оплата переводом на Kaspi, модератор подтверждает её кнопкой. Без реквизитов (секрет
// KASPI_DETAILS) услуга выключена, и кнопки не показываются.
export function boostOffer(env) {
  const kaspi = String(env.KASPI_DETAILS || "").trim();
  if (!kaspi) return null;
  return { price: Number(env.BOOST_PRICE) || 4000, days: Number(env.BOOST_DAYS) || 14, kaspi,
    shiftPrice: Number(env.SHIFT_BOOST_PRICE) || 1000, postPrice: env.POST_PRICE === undefined ? 1000 : Number(env.POST_PRICE) || 0,
    packs: parsePacks(env.PACKS), instagram: String(env.INSTAGRAM || "").trim() };
}

// Пакеты «Про»: PACKS = "3:10000:60,10:30000:90" — сколько вакансий, цена в тенге, сколько дней действует пакет
export function parsePacks(value) {
  return String(value || "").split(",").map((part) => part.trim().split(":").map(Number))
    .filter(([count, price, days]) => count > 0 && price > 0 && days > 0)
    .map(([count, price, days]) => ({ count, price, days }));
}

export function packsScreen(boost, credits = 0) {
  const lines = boost.packs.map((p) =>
    `📦 <b>${p.count} ${vacancies(p.count)} Про за ${money(p.price)}</b>: ${money(Math.round(p.price / p.count))} за одну вместо ${money(boost.price)}, ` +
    `использовать в течение ${p.days} дней.`);
  return {
    text:
      "<b>Пакеты Про</b>\n\nДля сетей и тех, кто нанимает часто. Каждая вакансия из пакета получает тариф Про: " +
      `${boost.days} дней первой в городе, закреп в канале, повторный пост и итог по откликам.\n\n${lines.join("\n")}` +
      (credits ? `\n\nСейчас у вас осталось Про: ${credits}.` : ""),
    keyboard: boost.packs.map((p) => [{ text: `📦 ${p.count} Про: ${money(p.price)}`, callback_data: `pack:${p.count}` }]),
  };
}

export function packPayScreen(pack, boost) {
  return {
    text:
      `📦 <b>Пакет: ${pack.count} ${vacancies(pack.count)} Про за ${money(pack.price)}</b>\n\n` +
      `Как оплатить: переведите <b>${money(pack.price)}</b> на Kaspi\n${esc(boost.kaspi)}\n` +
      `В комментарии к переводу напишите «Пакет ${pack.count}». Потом нажмите кнопку ниже: мы сверим перевод и включим пакет.\n\n` +
      OFFER_LINE,
    keyboard: [[{ text: "✅ Я оплатил", callback_data: `packpaid:${pack.count}` }], [{ ...INVOICE_BUTTON, callback_data: `packinv:${pack.count}` }]],
  };
}

export function packWaitText(pack) {
  return `⏳ Сверяем перевод за пакет «${pack.count} Про». Обычно это до пары часов днём. Напишу, как только включим.`;
}

export function packReadyText(count, until) {
  return (
    `📦 Пакет включён: ${count} ${vacancies(count)} Про до ${localDate(until)}.\n\n` +
    "При новой вакансии выберите «🔥 Про из пакета», а уже опубликованную поднимите в /myjobs кнопкой «🔥 Про». /vacancy"
  );
}

// «Про» заканчивается (за сутки): что дал тариф и кнопка продлить на тот же срок. clicks — нажатия «Позвонить»,
// WhatsApp и «Откликнуться» на сайте и в приложении (null — сервер не ответил, тогда без этой строки)
export function proEndingScreen(j, applications, clicks, boost) {
  const got = [`откликов в боте ${applications}`, ...(clicks ? [`нажали «Позвонить», WhatsApp или «Откликнуться» на сайте и в приложении ${clicks} раз`] : [])];
  return {
    text:
      `⏳ Тариф Про по «${esc(j.title)}» заканчивается ${localDate(j.boost_until)}.\n\n` +
      `📊 За это время: ${got.join(", ")}.\n\n` +
      `Продлите Про ещё на ${boost.days} дней: вакансия останется первой в городе на vacante.kz и закреплённой в канале. ` +
      "Без продления она останется на сайте по тарифу Базовый, среди остальных вакансий.",
    keyboard: [[{ text: `🔥 Продлить на ${boost.days} дней — ${money(boost.price)}`, callback_data: `boost:${j.id}` }]],
  };
}

// Итог «Про», когда срок закончился: сколько откликов, и предложение продлить
export function proReportScreen(j, applications, boost) {
  const text =
    `📊 Итог тарифа Про по «${esc(j.title)}»: откликов ${applications}.\n\n` +
    (j.status === "approved" ? "Вакансия остаётся на сайте по тарифу Базовый. Нужно ещё людей? Продлите Про." : "Вакансия уже закрыта.");
  const keyboard = boost && j.status === "approved" ? [[boostButton(j, offerFor(boost, j))]] : [];
  return { text, keyboard };
}

// Платное размещение (POST_PRICE, по умолчанию 1 000 ₸): вакансия или смена уходит на проверку только после
// оплаты. Без реквизитов Kaspi или с POST_PRICE = "0" размещение бесплатное, как раньше.
export const postPrice = (boost) => (boost && boost.postPrice > 0 ? boost.postPrice : 0);

// Цена размещения этой вакансии: «Про» (j.pro = 1) или «Базовый»
export const postPriceFor = (j, boost, now = new Date()) => (j.pro ? offerFor(boost, j, now).price : postPrice(boost));

export function postPayScreen(j, boost, now = new Date()) {
  const price = postPriceFor(j, boost, now);
  const what = j.kind === "shift" ? "смены" : "вакансии";
  return {
    text:
      `💳 <b>Размещение ${what} по тарифу ${j.pro ? "Про" : "Базовый"} за ${money(price)}</b>\n\n${card(j)}\n\n` +
      `Как оплатить: переведите <b>${money(price)}</b> на Kaspi\n${esc(boost.kaspi)}\n` +
      `В комментарии к переводу напишите «№${j.id}». Потом нажмите кнопку ниже: мы сверим перевод и отправим ` +
      `${j.kind === "shift" ? "смену" : "вакансию"} на проверку. Если не пропустим, деньги вернём.\n\n` + OFFER_LINE,
    keyboard: [
      [{ text: "✅ Я оплатил", callback_data: `postpaid:${j.id}` }],
      [{ ...INVOICE_BUTTON, callback_data: `postinv:${j.id}` }],
      [{ text: EDIT_BUTTON, callback_data: `postedit:${j.id}` }],
      [{ text: "Оплачу позже", callback_data: `postlater:${j.id}` }],
    ],
  };
}

// Ушла на оплату, а в тексте ошибка: вакансия возвращается в черновик под тем же номером (posting.unsubmitJob).
// Без этой кнопки работодатель подавал вакансию ещё раз и платил за обе (№84 и №85, 11.12.2026)
export const EDIT_BUTTON = "✏️ Изменить или отменить";
export const editedNote = (j) =>
  `✏️ Вакансия №${j.id} снова в черновике, номер тот же. Поправьте её («Заполнить заново» — и можно вставить объявление целиком) ` +
  "и выберите тариф. Платить нужно один раз.";

/** Похожая вакансия того же работодателя ещё ждёт оплаты (posting.similarJob): та же или новая? tariff — jobsend, jobpro. */
export function duplicateScreen(draft, old, tariff, oldPaid) {
  const what = `№${old.id} «${esc(old.title)}»`;
  const text =
    `⚠️ Похоже, это та же вакансия, что ${what}: ${old.status === "payment" ? "она ещё ждёт оплаты" : "она на проверке"}.\n\n` +
    (oldPaid
      ? `По №${old.id} вы уже нажали «Я оплатил». Если хотели её исправить, напишите сюда, что поменять: поправим без второй оплаты.`
      : `Если хотели исправить №${old.id}, замените её этой: платить нужно только за одну.`);
  const keyboard = [];
  if (!oldPaid && old.status === "payment") keyboard.push([{ text: `🔄 Заменить №${old.id} этой`, callback_data: `jobrep:${tariff}:${old.id}` }]);
  keyboard.push([{ text: "✅ Это другая вакансия", callback_data: `jobnew:${tariff}` }]);
  keyboard.push([CANCEL]);
  return { text, keyboard };
}

// Счёт на компанию: ТОО и ИП платят с расчётного счёта, на личный Kaspi перевести не могут. Работодатель присылает
// реквизиты, модератор выставляет счёт и, когда деньги пришли, жмёт ту же «Деньги пришли» (payments.invoice)
export const INVOICE_BUTTON = { text: "🧾 Нужен счёт на ТОО или ИП" };
// Оплата — акцепт публичной оферты (vacante/site/templates/oferta.html): строка под реквизитами на каждом экране оплаты
export const OFFER_URL = "https://vacante.kz/oferta/";
export const OFFER_LINE = `Оплачивая, вы принимаете условия <a href="${OFFER_URL}">публичной оферты</a>.`;
export const INVOICE_MAX = 300;

/** Реквизиты для счёта одной строкой или null: нужен БИН или ИИН (12 цифр) и ещё хоть что-то словами. */
export function invoiceText(raw) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, INVOICE_MAX);
  const digits = text.replace(/(\d)[\s-](?=\d)/g, "$1");
  return /(^|\D)\d{12}(\D|$)/.test(digits) && /\p{L}{2}/u.test(text) ? text : null;
}

export function invoiceAskText(what) {
  return (
    `🧾 <b>Счёт на ${what}</b>\n\nПришлите одним сообщением:\n1. БИН компании или ИИН ИП (12 цифр)\n2. Название, например ТОО «Арман»\n` +
    "3. Почту или WhatsApp, куда прислать счёт\n\nНапример: <i>БИН 123456789012, ТОО «Арман», buh@arman.kz</i>"
  );
}

export const INVOICE_AGAIN =
  "Не вижу БИН или ИИН: это 12 цифр. Пришлите одним сообщением БИН или ИИН, название компании и почту или WhatsApp для счёта. " +
  "Передумали — /myjobs";

/** Счёт попросили. after — что будет, когда деньги придут. */
export function invoiceWaitText(amount, after) {
  return `🧾 Приняли. Счёт на ${money(amount)} пришлём в рабочее время, обычно в тот же день. Когда оплата поступит, ${after}. Напишу сюда.`;
}

export function postWaitText(j) {
  return (
    `⏳ Сверяем перевод за размещение №${j.id} «${esc(j.title)}». Обычно это до пары часов днём. ` +
    "Как только деньги придут, отправим на проверку и напишу. Ваши вакансии: /myjobs"
  );
}

// Базовый без ожидания сверки (payments.js requestPost early): вакансия уже на проверке, перевод сверим позже
export function postEarlyText(j) {
  return (
    `✅ Спасибо! ${j.kind === "shift" ? "Смена" : "Вакансия"} №${j.id} «${esc(j.title)}» уже на проверке, обычно это до часа. ` +
    "Напишу, когда опубликуем. Перевод сверим позже: если он не найдётся, снимем с сайта до оплаты. Ваши вакансии: /myjobs"
  );
}

export function earlyPaidText(j) {
  if (j.status === "rejected") {
    return `💳 Перевод за №${j.id} «${esc(j.title)}» получили. Её не опубликовали, поэтому деньги вернём на ваш Kaspi в течение дня.`;
  }
  return `💳 Перевод за размещение №${j.id} «${esc(j.title)}» получили, спасибо! Ваши вакансии: /myjobs`;
}

export const EARLY_PULLED = "\n\nПока перевода нет, вакансия снова ждёт оплаты и на сайте не показывается. Оплатите и нажмите «Я оплатил», она вернётся после сверки.";

export function postLaterText(j) {
  return `Хорошо. ${j.kind === "shift" ? "Смена ждёт" : "Вакансия ждёт"} оплаты: оплатить можно в /myjobs, кнопка «💳 Оплатить №${j.id}».`;
}

export function postPaidText(j) {
  return (
    `💳 ${j.pro ? "Тариф Про оплачен" : "Оплата получена"}, спасибо! «${esc(j.title)}» на проверке, обычно это до часа. ` +
    "Напишу, когда опубликуем. Ваши вакансии: /myjobs"
  );
}

// «Срочно» для смены дешевле и действует до дня смены включительно (не меньше суток)
export function offerFor(boost, j, now = new Date()) {
  if (!boost || j.kind !== "shift" || !j.shift_date) return boost;
  const days = Math.max(1, Math.ceil((Date.parse(`${j.shift_date}T19:00:00Z`) - now.getTime()) / 86400e3));
  return { ...boost, price: boost.shiftPrice, days, shift: true };
}

// «1 вакансия», «3 вакансии», «10 вакансий»
export function vacancies(n) {
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? "вакансия" : d >= 2 && d <= 4 && (h < 12 || h > 14) ? "вакансии" : "вакансий";
}

export const money = (n) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ₸`;
const sqliteTime = (s) => new Date(`${String(s).replace(" ", "T")}Z`);  // datetime('now') в D1 — это UTC

/** Сколько дней вакансия работодателя на сайте (Базовый; vacante/store.py EMPLOYER_DAYS). */
export const JOB_DAYS = 30;

/** Вакансию можно разместить ещё раз копией: она закрыта или уже ушла с сайта по сроку. Смены — нет, у них дата. */
export function canRepeat(j, now = new Date()) {
  if (j.kind === "shift" || !j.title) return false;
  if (j.status === "closed") return true;
  const since = j.approved_at || j.created_at;
  return j.status === "approved" && !!since && now - sqliteTime(since) > JOB_DAYS * 86400e3;
}

/** Строка над предпросмотром копии. */
export const repeatNote = (j) =>
  `🔁 Скопировал вакансию №${j.id}. Проверьте карточку: если что-то поменялось (зарплата, график), нажмите «Заполнить заново».`;

export function isBoosted(j, now = new Date()) {
  return Boolean(j.boost_until) && sqliteTime(j.boost_until) > now;
}

// Дата по времени Казахстана (UTC+5): «05.11»
export function localDate(s) {
  const d = new Date(sqliteTime(s).getTime() + 5 * 3600e3);
  return `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function boostButton(j, boost, now = new Date()) {
  const what = isBoosted(j, now) ? "Продлить Про" : "🔥 Про";
  return { text: `${what} №${j.id}: ${money(boost.price)}`, callback_data: `boost:${j.id}` };
}

export function boostScreen(j, boost, now = new Date(), channels = DEFAULT_CHANNELS, credits = 0) {
  boost = offerFor(boost, j, now);
  const chat = (channels || DEFAULT_CHANNELS)[j.city];
  const channel = chat ? `\n2. Пост в нашем канале ${chat} (${CITY[j.city]}) с той же пометкой, закреплённый наверху канала на все ${boost.days} дней.` : "";
  return {
    text:
      (boost.shift ? `🔥 <b>Тариф Про до начала смены за ${money(boost.price)}</b>\n\n${card(j)}\n\n`
        : `🔥 <b>Тариф Про на ${boost.days} дней за ${money(boost.price)}</b>\n\n${card(j)}\n\n`) +
      `1. Вакансия первой в списке города на vacante.kz с пометкой «🔥 Срочно».${channel}` +
      (boost.shift || !chat ? "" : "\n3. Повторный пост в канале через неделю, в конце итог по откликам.") + "\n\n" +
      `Как оплатить: переведите <b>${money(boost.price)}</b> на Kaspi\n${esc(boost.kaspi)}\n` +
      `В комментарии к переводу напишите «№${j.id}». Потом нажмите кнопку ниже: мы сверим перевод и поднимем вакансию.\n\n` +
      OFFER_LINE,
    keyboard: [
      [{ text: "✅ Я оплатил", callback_data: `paid:${j.id}` }],
      ...(credits > 0 && !boost.shift ? [[{ text: `🔥 Списать из пакета, осталось ${credits}`, callback_data: `usecredit:${j.id}` }]] : []),
    ],
  };
}

export const PAYMENT_STATUS = { pending: "ждёт проверки", confirmed: "подтверждена", rejected: "не найдена" };

// Карточка оплаты у модераторов: пока ждёт, с кнопками, потом с решением
// Другие «Я оплатил» того же работодателя за сутки (payments.samePayer): один перевод мог уйти за две вакансии
const PAY_STATE = { pending: "ждёт", confirmed: "✅ пришла", rejected: "❌ не пришла" };
function othersLine(others, p) {
  if (!others?.length) return "";
  const what = (o) => (o.kind === "pack" ? `пакет «${o.pack} Про»` : `№${o.job_id}`);
  const list = others.map((o) => `${what(o)} — ${money(o.amount)}, ${PAY_STATE[o.status] || o.status}`).join("; ");
  const total = others.reduce((sum, o) => sum + Number(o.amount || 0), Number(p.amount || 0));
  return `⚠️ Этот работодатель за сутки оплачивает ещё: ${list}. Проверьте, что пришёл отдельный перевод на каждую ` +
    `(или один на ${money(total)}), а не один на ${money(p.amount)} за всё.\n\n`;
}

export function paymentScreen(p, j, others = []) {
  if (p.kind === "ext") return extPaymentScreen(p);
  const pack = p.kind === "pack";
  const what = pack ? `Оплата пакета «${p.pack} Про»` : p.kind === "post" ? (j.pro ? "Оплата размещения Про" : "Оплата размещения") : "Оплата Про";
  const head =
    `💳 ${what} №${p.id}: <b>${money(p.amount)}</b>${p.kind === "post" && !j.pro ? "" : ` на ${p.days} дней`}\n` +
    (pack ? `От: ${esc(j.employer_name)}\n\n` : `Вакансия №${j.id} «${esc(j.title)}», ${esc(j.company || PRIVATE_PERSON)}\nОт: ${esc(j.employer_name)}\n\n`);
  const comment = pack ? `Пакет ${p.pack}` : `№${j.id}`;
  // Счёт на компанию: реквизиты видны, пока решения нет (после бот их стирает, в карточке они остаются)
  const invoice = p.invoice == null ? "" : p.invoice ? `🧾 Просят счёт на компанию:\n${esc(p.invoice)}\n\n` : "🧾 Оплата по счёту\n\n";
  if (p.status !== "pending") {
    const by = p.decided_by ? `: ${esc(p.decided_by)}` : "";
    const no = p.invoice == null ? "❌ Перевод не найден" : "❌ Оплата не поступила";
    return { text: head + invoice + (p.status === "confirmed" ? `✅ Деньги пришли${by}` : `${no}${by}`), keyboard: [] };
  }
  return {
    text: head + invoice + othersLine(others, p) + (p.invoice == null
      ? `Проверьте в Kaspi перевод на ${money(p.amount)} с комментарием «${comment}».` +
        (p.early ? "\n⚡ Вакансия уже на проверке, не дожидаясь сверки. «Не пришли» вернёт её в «ждёт оплаты» и снимет с сайта." : "")
      : `Выставьте счёт на ${money(p.amount)}, в назначении платежа «${comment}». Когда деньги придут на счёт, нажмите «Деньги пришли».`),
    keyboard: [[
      { text: "✅ Деньги пришли", callback_data: `pay:ok:${p.id}` },
      { text: "❌ Не пришли", callback_data: `pay:no:${p.id}` },
    ]],
  };
}

/** Заказ «Про» из кабинета работодателя на сайте (payments.kind = 'ext'): что прислал сервер, или пустой. */
export function extOrder(p) {
  try {
    const o = JSON.parse(p.ext || "{}");
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

// Карточка оплаты Про из кабинета p.vacante.kz: вакансия не из бота, а из чужого канала, hh или OLX
function extPaymentScreen(p) {
  const o = extOrder(p);
  const place = [o.title ? `«${esc(o.title)}»` : "", o.city ? esc(CITY[o.city] || o.city) : ""].filter(Boolean).join(", ");
  const head =
    `💳 Оплата Про из кабинета №${p.id}: <b>${money(p.amount)}</b> на ${p.days} дней\n` +
    `Вакансия ${place}${o.employer ? `, ${esc(o.employer)}` : ""}\n${SITE}/v/${esc(p.vacancy)}/\n` +
    (o.who ? `Вошёл: ${esc(o.who)}\n` : "") + "\n";
  if (p.status !== "pending") {
    const by = p.decided_by ? `: ${esc(p.decided_by)}` : "";
    return { text: head + (p.status === "confirmed" ? `✅ Деньги пришли${by}` : `❌ Перевод не найден${by}`), keyboard: [] };
  }
  return {
    text: head + `Проверьте в Kaspi перевод на ${money(p.amount)}${o.comment ? ` с комментарием «${esc(o.comment)}»` : ""}. ` +
      "После «Деньги пришли» вакансия станет первой в списке города с «🔥 Срочно», а пост в канале выйдет и закрепится.",
    keyboard: [[
      { text: "✅ Деньги пришли", callback_data: `pay:ok:${p.id}` },
      { text: "❌ Не пришли", callback_data: `pay:no:${p.id}` },
    ]],
  };
}

export function paymentWaitText(j) {
  return `⏳ Сверяем перевод за вакансию №${j.id} «${esc(j.title)}». Обычно это до пары часов днём. Напишу, как только поднимем.`;
}

export function boostedText(j, channels = DEFAULT_CHANNELS, now = new Date()) {
  const chat = (channels || DEFAULT_CHANNELS)[j.city];
  return (
    `🔥 Тариф Про включён! Вакансия «${esc(j.title)}» отмечена «🔥 Срочно» до ${localDate(j.boost_until)}: ` +
    "через несколько минут она будет первой в списке своего города на vacante.kz." +
    (chat ? ` А в нашем канале ${chat} выйдет пост, закреплённый до конца срока, — ${channelWhen(now)}.` : "") +
    "\n\nВаши вакансии: /myjobs"
  );
}

export function paymentRejectedText(j, kind = "boost", invoice = false) {
  if (invoice) {
    return `Оплата по счёту за №${j.id} «${esc(j.title)}» к нам не поступила. Если уже оплатили, ответьте на письмо со счётом, разберёмся. Ваши вакансии: /myjobs`;
  }
  return (
    `Мы не нашли перевод за ${kind === "post" ? "размещение" : "вакансию"} №${j.id} «${esc(j.title)}». ` +
    "Если вы уже переводили, проверьте сумму и комментарий и нажмите «Я оплатил» ещё раз: /myjobs"
  );
}

export const ADMIN_STATUSES = ["creator", "administrator"];

// Соискатель открыл анкету работодателя и нажал «Я ищу работу»: ведём его к вакансиям
export function seekerScreen(siteUrl, kind = "vacancy") {
  const what = kind === "shift" ? "смены и подработку" : "вакансии";
  return {
    text:
      "Понял! Эта анкета для работодателей, которые ищут сотрудников.\n\n" +
      `Чтобы найти работу, листайте ${what} в приложении, а новые вакансии по вашему городу я могу присылать сюда.`,
    keyboard: [
      [{ text: "🃏 Смотреть вакансии", web_app: { url: `${siteUrl}/app/` } }],
      [{ text: "🔔 Присылать новые вакансии", callback_data: "settings" }],
    ],
  };
}

// Напоминания о незаконченной вакансии (posting.js nudgeDrafts). Пишем только днём по Казахстану и не чаще
// раза в сутки: через час после последнего действия, потом примерно через сутки, через 3 и через 7 дней, и всё.
// Отсчёт каждый раз от последнего: действия работодателя или прошлого напоминания. Минус час к суткам, чтобы
// следующее пришло в тот же час, что и прошлое, а не на час позже: будильник раз в час.
export const NUDGE_GAPS_MIN = [60, 23 * 60, 47 * 60, 95 * 60];
// Открыл анкету и ничего не ответил (в ноябре так бросили треть анкет, многие за 0 секунд): возможно, нажал
// случайно, поэтому одно напоминание часа через три, с подсказкой просто вставить текст
export const NUDGE_EMPTY_AFTER_MIN = 180;
// Начал анкету и нажал «Отменить»: одно сообщение часов через 12 (ночью ждём утра) — что не получилось
export const NUDGE_CANCELLED_AFTER_MIN = 12 * 60;
export const NUDGE_HOURS = [9, 21]; // по времени Казахстана, ночью не пишем
export const NUDGE_AFTER_MIN = 60; // напоминание о незаконченной подписке (index.js nudgeSubscribers): одно, через час
export const NUDGE_MAX_DAYS = 10; // анкеты, брошенные раньше, не трогаем: напоминание через месяц уже не к месту

/** Где остановился работодатель: empty — ничего не ответил, form — на вопросах, preview — всё заполнил,
 * но не отправил, payment — выбрал тариф и не оплатил (не нажал «Я оплатил»), cancelled — сам нажал «Отменить». */
export function nudgeStage(j) {
  if (j.status === "payment") return "payment";
  if (j.cancelled_at) return "cancelled";
  if (!j.step) return "preview";
  return stepsFor(j).some((s) => j[s.field] != null && j[s.field] !== "") ? "form" : "empty";
}

/** Сколько всего напоминаний положено анкете на этом этапе */
export const nudgeLimit = (stage) => (stage === "empty" || stage === "cancelled" ? 1 : NUDGE_GAPS_MIN.length);

/** Через сколько минут после последнего действия или напоминания пора писать (touch — сколько уже было) */
export const nudgeGap = (stage, touch) =>
  stage === "empty" ? NUDGE_EMPTY_AFTER_MIN : stage === "cancelled" ? NUDGE_CANCELLED_AFTER_MIN : NUDGE_GAPS_MIN[touch];

/**
 * Текст напоминания. touch — номер напоминания с нуля, price — цена размещения для payment,
 * siteUrl — для анкет, начатых в форме на сайте: им кнопка «Продолжить на сайте».
 */
export function nudgeScreen(j, { touch = 0, price = 0, siteUrl = SITE } = {}) {
  const stage = nudgeStage(j);
  const last = touch >= nudgeLimit(stage) - 1;
  const what = j.kind === "shift" ? "смену" : "вакансию";
  const title = j.title ? ` «${esc(j.title)}»` : "";
  const who = touch === 0 ? "Вы" : "Недавно вы";
  const where = j.kind === "shift"
    ? "Смену увидят на vacante.kz, в приложении и в подборке подписчикам бота, отклики придут сюда."
    : "Вакансия выйдет на vacante.kz, в приложении, в подборке подписчикам бота и в Telegram-канале вашего города, отклики придут сюда.";
  const tail = last && stage !== "empty" && stage !== "cancelled" ? "\n\nЭто последнее напоминание, дальше писать не буду." : "";
  const tag = `${j.id}:${touch}`;
  const drop = { text: "Не нужно", callback_data: `nudge:drop:${tag}` };
  let text;
  let go;
  if (stage === "payment") {
    text = `${who} выбрали тариф для${title || ` ${what === "смену" ? "смены" : "вакансии"}`} №${j.id}, ` +
      `но оплата не пришла. ${money(price)} на Kaspi, и мы проверим и опубликуем её, обычно в течение часа. Если не пропустим, деньги вернём.`;
    if (touch > 0) text += `\n\n${where}`;
    go = { text: `💳 Оплатить ${money(price)}`, callback_data: `nudge:go:${tag}` };
  } else if (stage === "preview") {
    text = `${who} заполнили ${what}${title}, осталось проверить карточку и отправить. Это одна кнопка.`;
    if (touch > 0) text += `\n\n${where}`;
    go = { text: "👀 Проверить и отправить", callback_data: `nudge:go:${tag}` };
  } else if (stage === "cancelled") {
    // Свои слова уходят менеджеру в @manager_vacante (botlog.js forward): черновик остался, значит, это работодатель
    text = `Вы начали размещать ${what}${title} и нажали «Отменить». Что-то не получилось или осталось непонятно? ` +
      "Напишите сюда своими словами, ответит менеджер.\n\nЕсли отменили случайно, ответы сохранились: продолжим с того же места.";
    go = { text: "▶️ Продолжить", callback_data: `nudge:go:${tag}` };
  } else if (stage === "empty") {
    text = `Вы открыли размещение, но не начали. <b>Есть готовое объявление?</b> Пост в другом канале, вакансия на hh.kz, ` +
      "листовка: просто пришлите его сюда сообщением, ссылкой, PDF, Word или фото, я сам заполню анкету. Нет текста: ответьте на пару вопросов.";
    go = { text: "▶️ Начать", callback_data: `nudge:go:${tag}` };
  } else {
    const steps = stepsFor(j);
    const i = steps.findIndex((s) => s.field === j.step);
    const left = i >= 0 ? ` Осталось ${steps.length - i} из ${steps.length} вопросов, это пара минут.` : "";
    text = `${who} начали размещать ${what}${title}, но не закончили.${left}`;
    if (touch === 1) text += "\n\nЕсли есть готовый текст объявления, пришлите его целиком: остальное заполню сам.";
    if (touch > 1) text += `\n\n${where}`;
    text += "\n\nПродолжим с того же места?";
    go = { text: "▶️ Продолжить", callback_data: `nudge:go:${tag}` };
  }
  const keyboard = [[go, drop]];
  // Начатую в форме на сайте можно закончить там же: форма откроет тот же черновик
  if (String(j.came_from || "").startsWith("web") && stage !== "payment") {
    keyboard.unshift([{ text: "🌐 Продолжить на сайте", url: utm(`${siteUrl}/app/?tab=post&from=nudge`, "nudge", j.city) }]);
  }
  return { text: text + tail, keyboard };
}
