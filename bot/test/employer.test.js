import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";

import * as job from "../src/employer.js";
import options from "../src/options.json" with { type: "json" };

const filled = { ...job.newJob(), id: 5, city: "astana", title: "Повар <горячий цех>", company: "Кафе", salary: "300 000 ₸" };

test("анкета идёт по порядку, необязательное пропускается", () => {
  let draft = { ...job.newJob(), step: "city" };
  assert.equal(job.nextStep(draft).field, "city");
  assert.equal(job.pressed(draft, "jobcity:atlantis"), null);
  draft = job.pressed(draft, "jobcity:astana");
  assert.equal(job.nextStep(draft).field, "title");
  assert.equal(job.pressed({ ...draft, step: "title" }, "skip:title"), null); // должность обязательна
  assert.equal(job.answer(draft, "title", "   ").error, "Напишите ответ текстом.");
  assert.match(job.answer(draft, "title", "я".repeat(81)).error, /81 символов/);
  draft = job.answer(draft, "title", "  Повар  ").job;
  assert.equal(draft.title, "Повар");
  const done = { ...filled, schedule: "", address: "", details: "" };
  assert.equal(job.nextStep(done), null);
  assert.deepEqual(job.pressed(done, "jobredo"), { ...done, ...job.newJob() });
});

test("«Компания» — последний вопрос, необязательный: «Частное лицо» вместо названия", () => {
  assert.equal(job.STEPS.at(-1).field, "company");
  let draft = { ...filled, company: null, schedule: "", address: "", details: "", step: "company" };
  assert.equal(job.nextStep(draft).field, "company");
  const ask = job.askScreen(job.nextStep(draft));
  assert.match(ask.text, /^<i>Вопрос 7 из 7<\/i>\nПоследний вопрос/);
  assert.deepEqual(ask.keyboard[0], [{ text: "👤 Частное лицо", callback_data: "skip:company" }]);
  draft = job.pressed(draft, "skip:company");
  assert.equal(draft.company, "");
  assert.equal(job.nextStep(draft), null);
  assert.match(job.card(draft), /^<b>Повар &lt;горячий цех&gt;<\/b>\n🏢 Частное лицо\n/);
});

test("карточка экранирует HTML и не показывает пустые поля", () => {
  const card = job.card({ ...filled, schedule: "", details: "" });
  assert.equal(card, "<b>Повар &lt;горячий цех&gt;</b>\n🏢 Кафе\n📍 Астана\n💰 <b>300 000 ₸</b>");
});

test("отклик: имя, телефон и ссылка на кандидата без @username", () => {
  const text = job.applicationText(filled, { id: 3, first_name: "Ерлан" }, "Опыт 2 года", "+77010000000");
  assert.match(text, /^📩 Отклик на «Повар &lt;горячий цех&gt;»\n\nОпыт 2 года\n\n👤 Ерлан, 📱 \+77010000000/);
  assert.match(text, /tg:\/\/user\?id=3/);
  assert.doesNotMatch(job.applicationText(filled, { id: 3, first_name: "Ерлан", username: "erlan" }, "Привет"), /tg:\/\//);
});

test("мои вакансии: закрыть можно только открытые", () => {
  const screen = job.myJobsScreen([
    { ...filled, status: "approved", applications: 2 },
    { ...filled, id: 4, status: "rejected", applications: 0 },
  ]);
  assert.match(screen.text, /№5 <b>Повар &lt;горячий цех&gt;<\/b>, Астана: опубликована, откликов: 2/);
  assert.match(screen.text, /№4 .*: отклонена$/m);
  assert.deepEqual(screen.keyboard.map((row) => row[0].callback_data), ["apps:5", "close:5"]);
  assert.match(job.myJobsScreen([]).text, /пока нет вакансий/);
});

test("«Срочно»: условия из настроек, дата по Казахстану, пост в канале города, если он есть", () => {
  assert.equal(job.boostOffer({}), null);
  assert.deepEqual(job.boostOffer({ KASPI_DETAILS: " +7 700 ", BOOST_PRICE: "5000", BOOST_DAYS: "3" }), { price: 5000, days: 3, kaspi: "+7 700", shiftPrice: 1000, postPrice: 1000, packs: [], instagram: "" });
  // Instagram в описании Про — только когда он задан в настройках
  const pro = job.boostOffer({ KASPI_DETAILS: "x" });
  assert.doesNotMatch(job.tariffText("pro", { kind: "job" }, pro), /Instagram/);
  assert.match(job.tariffText("pro", { kind: "job" }, { ...pro, instagram: "@vacante.kz" }), /пост и сторис в нашем Instagram @vacante\.kz/);
  assert.equal(job.postPrice(job.boostOffer({ KASPI_DETAILS: "x", POST_PRICE: "0" })), 0);
  assert.equal(job.postPrice(null), 0);
  assert.equal(job.localDate("2026-11-05 20:00:00"), "06.11");
  const now = new Date("2026-11-01T00:00:00Z");
  assert.ok(job.isBoosted({ boost_until: "2026-11-01 00:00:01" }, now));
  assert.ok(!job.isBoosted({ boost_until: "2026-10-31 23:59:59" }, now));
  assert.ok(!job.isBoosted({ boost_until: null }, now));
  const boost = { price: 3000, days: 7, kaspi: "+7 700 <Мирас>" };
  assert.match(job.boostScreen(filled, boost).text, /в нашем канале @vacanteastana \(Астана\)/);
  assert.match(job.boostScreen(filled, boost).text, /\+7 700 &lt;Мирас&gt;/);
  assert.doesNotMatch(job.boostScreen({ ...filled, city: "shymkent" }, boost).text, /канале/);
  const live = { ...job.DEFAULT_CHANNELS, shymkent: "@vacanteshymkent" };
  assert.match(job.boostScreen({ ...filled, city: "shymkent" }, boost, new Date(), live).text, /@vacanteshymkent/);
  const approved = job.approvedScreen({ ...filled, city: "shymkent" }, null, new Date(), live).text;
  assert.match(approved, /нашем Telegram-канале @vacanteshymkent/);
  assert.match(approved, /https:\/\/vacante\.kz\/v\/bot-5\//);
  assert.doesNotMatch(job.approvedText({ ...filled, city: "taraz" }), /канале/);
});

test("когда выйдет пост в канале: днём в течение часа, поздно вечером и ночью — утром после 8:00", () => {
  // Время Казахстана = UTC+5
  assert.equal(job.channelWhen(new Date("2026-12-01T05:00:00Z")), "в течение часа"); // 10:00
  assert.equal(job.channelWhen(new Date("2026-12-01T15:59:00Z")), "в течение часа"); // 20:59
  assert.match(job.channelWhen(new Date("2026-12-01T16:42:00Z")), /^сегодня до 22:00 или, если не успеет, завтра утром после 8:00/); // 21:42
  assert.match(job.channelWhen(new Date("2026-12-01T17:30:00Z")), /^завтра утром, после 8:00/); // 22:30
  assert.match(job.channelWhen(new Date("2026-12-01T20:00:00Z")), /^сегодня утром, после 8:00/); // 01:00
  assert.match(job.channelWhen(new Date("2026-12-02T02:59:00Z")), /^сегодня утром, после 8:00/); // 7:59
  assert.equal(job.channelWhen(new Date("2026-12-02T03:00:00Z")), "в течение часа"); // 8:00

  const night = job.approvedScreen(filled, null, new Date("2026-12-01T18:00:00Z")).text; // 23:00
  assert.match(night, /Пост в нашем Telegram-канале @vacanteastana выйдет завтра утром, после 8:00/);
  assert.match(job.approvedScreen(filled, null, new Date("2026-12-01T06:00:00Z")).text, /канале @vacanteastana выйдет в течение часа\./);
  const shift = { ...filled, kind: "shift", shift_date: "2026-12-03", shift_start: "10:00", shift_end: "22:00", need: 2 };
  assert.match(job.approvedText(shift, job.DEFAULT_CHANNELS, undefined, new Date("2026-12-01T21:00:00Z")), /выйдет сегодня утром, после 8:00/);
  assert.match(job.boostedText({ ...filled, boost_until: "2026-12-15 16:42:50" }, job.DEFAULT_CHANNELS, new Date("2026-12-01T17:10:00Z")),
    /закреплённый до конца срока, — завтра утром, после 8:00/);
  assert.doesNotMatch(job.approvedScreen({ ...filled, city: "taraz" }, null, new Date("2026-12-01T18:00:00Z")).text, /8:00/);
});

test("«Срочно» для смены: до дня смены", () => {
  const boost = job.boostOffer({ KASPI_DETAILS: "Kaspi 8 777 000 00 00, Мирас" });
  const now = new Date("2026-11-06T07:00:00Z");
  const s = { ...filled, kind: "shift", shift_date: "2026-11-08", shift_start: "10:00", shift_end: "22:00", need: 2, status: "approved" };
  assert.deepEqual([job.offerFor(boost, s, now).price, job.offerFor(boost, s, now).days], [1000, 3]);
  assert.equal(job.offerFor(boost, filled, now).price, 4000);
  assert.match(job.boostScreen(s, boost, now).text, /до начала смены за 1 000 ₸/);
  assert.match(job.approvedScreen(s, boost, now).text, /Смена прошла проверку/);
  assert.match(job.myJobsScreen([{ ...s, applications: 3, confirmed: 1 }], boost, now).text, /⚡ <b>Повар &lt;горячий цех&gt;<\/b>, Астана 08\.11: опубликована, взяли 1 из 2, просились: 3/);
});

test("меню работодателя, вопрос N из M и повторный показ откликов", () => {
  const menu = job.employerMenu(0, { price: 2500, days: 14 });
  assert.match(menu.text, /Размещение бесплатное\. Нужно быстрее: тариф Про за 2 500 ₸, 14 дней/);
  assert.deepEqual(menu.keyboard[0][0].web_app, { url: "https://vacante.kz/app/?tab=employer" });
  assert.deepEqual(menu.keyboard.slice(1).flat().map((b) => b.callback_data), ["emp:vacancy", "emp:shift", "emp:jobs", "emp:company"]);
  assert.match(job.employerMenu(900).text, /Тариф Базовый: 900 ₸\./);
  assert.deepEqual(job.parsePacks("3:10000:60, 10:30000:90,x,0:1:1"), [{ count: 3, price: 10000, days: 60 }, { count: 10, price: 30000, days: 90 }]);
  assert.match(job.askScreen(job.STEPS[1]).text, /^<i>Вопрос 2 из 7<\/i>\nКого ищете/);
  assert.match(job.applicationsIntro(filled, 0, 0), /пока нет откликов/);
  assert.match(job.applicationsIntro(filled, 2, 2), /: 2\. Ниже они ещё раз/);
  assert.match(job.applicationsIntro(filled, 1, 3), /последние 1, остальные выше/);
  assert.match(job.applicationsIntro(filled, 0, 3), /Они выше в этом чате/);
});

test("форма на сайте сразу показывает те же города и должности, что отдаёт бот", () => {
  // Приложение рисует их до ответа /api/post, чтобы форма не прыгала; разойтись они не должны
  const defaults = JSON.parse(readFileSync(new URL("../../app/src/employer/postDefaults.json", import.meta.url), "utf8"));
  assert.deepEqual(defaults.cities, options.cities);
  assert.deepEqual(defaults.titles, job.TITLE_CHOICES.vacancy);
});

test("на каждом экране оплаты ссылка на публичную оферту: оплата — её акцепт", () => {
  const boost = { price: 4000, days: 14, kaspi: "+7 700 000 00 00", shiftPrice: 1000, postPrice: 1000, packs: [{ count: 3, price: 10000, days: 60 }] };
  const offer = /Оплачивая, вы принимаете условия <a href="https:\/\/vacante\.kz\/oferta\/">публичной оферты<\/a>\.$/;
  assert.match(job.postPayScreen(filled, boost).text, offer);
  assert.match(job.postPayScreen({ ...filled, pro: 1 }, boost).text, offer);
  assert.match(job.boostScreen(filled, boost).text, offer);
  assert.match(job.packPayScreen(boost.packs[0], boost).text, offer);
});

test("длинное описание не останавливает анкету: берём целиком, в Telegram показываем начало", () => {
  // 07.12.2026: «Слишком длинно: 1459 символов. Сократите до 1000, пожалуйста» — работодатель на этом застревал
  const draft = { ...filled, schedule: "", address: "", step: "details" };
  const text = "Ведение договорной работы и консультирование клиентов. ".repeat(27).trim(); // 1511 знаков
  const got = job.answer(draft, "details", text);
  assert.equal(got.error, undefined);
  assert.equal(got.job.details, text);
  assert.ok(job.card(got.job).endsWith(text)); // до 2000 знаков карточка показывает текст целиком
  const preview = job.previewScreen(got.job).text;
  assert.match(preview, /✂️ Описание длинное\. Перед публикацией модератор сократит его/);
  assert.doesNotMatch(preview, /Здесь видно его начало/);
  assert.doesNotMatch(job.previewScreen(filled).text, /✂️/); // короткое описание без пометки

  // Целое сообщение Telegram (4096 знаков) тоже берём, а в карточке только начало, обрезанное по слову
  const huge = "Обязанности: приём гостей, работа с кассой, порядок в зале. ".repeat(80).slice(0, 4096);
  const long = job.answer(draft, "details", huge).job;
  assert.equal(long.details, huge.trim());
  const card = job.card(long);
  assert.ok(card.endsWith("…"));
  assert.ok(card.length < 2600);
  assert.match(job.previewScreen(long).text, /Здесь видно его начало, а сохранили текст целиком/);
  assert.match(job.answer(draft, "details", `${huge}!`).error, /4097 символов/);

  // Смена: то же самое, раньше её описание обрывалось на 600 знаках
  const shift = { ...job.newJob("shift"), kind: "shift", step: "details" };
  assert.equal(job.answer(shift, "details", text).job.details, text);
});

test("карточка с самыми длинными полями помещается в одно сообщение Telegram", () => {
  // Telegram считает длину без разметки: теги не считаются, &lt; это один знак
  const visible = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const boost = { price: 4000, days: 14, kaspi: "+7 700 000 00 00, Мирас Б.", shiftPrice: 1000, postPrice: 1000,
    packs: [{ count: 3, price: 10000, days: 60 }], instagram: "@vacante.kz" };
  const big = { ...filled, title: "Т".repeat(80), company: "К".repeat(80), salary: "З".repeat(80), schedule: "Г".repeat(80),
    address: "А".repeat(120), details: "Описание вакансии со всеми условиями. ".repeat(120).slice(0, 4096),
    employer_name: "Имя Фамилия (@employer_name)", status: "pending" };
  const notes = 400; // «✨ Поправили оформление…» и «✍️ Заполнил анкету из вашего текста…» над предпросмотром
  const screens = [
    job.previewScreen(big, 1000, boost, 2, new Date(), true).text,
    job.postPayScreen(big, boost).text,
    job.postPayScreen({ ...big, pro: 1 }, boost).text,
    job.moderationScreen(big).text,
    job.approvedScreen({ ...big, status: "approved" }, boost).text,
    job.applyIntro(big),
  ];
  for (const text of screens) assert.ok(visible(text).length + notes <= 4096, `${visible(text).length} знаков`);
});

test("агент-модератор сокращает длинное описание: больше 1000 знаков бот от него не примет", () => {
  const long = { ...filled, details: "Подробно о работе. ".repeat(100) };
  assert.equal(job.reviewFields(long, { details: "д".repeat(1001) }).error, "details: длиннее 1000");
  assert.equal(job.reviewFields(long, { details: "Работа в зале.\nПитание за счёт компании." }).job.details, "Работа в зале.\nПитание за счёт компании.");
  assert.equal(job.reviewFields(long, { title: "Официант" }).job.details, long.details); // описание не трогал — остаётся как есть
});

test("предпросмотр: подсказки про обрезанное описание и ФИО вместо названия; оплата с «Изменить»", () => {
  const cut = { ...filled, company: "Ситкалиев А.К", details: "Маникюр и педикюр, работа с длиной..." };
  const text = job.previewScreen(cut, 1000).text;
  assert.match(text, /✂️ Описание обрывается на «…»/);
  assert.match(text, /🏢 В названии компании ФИО/);
  assert.doesNotMatch(job.previewScreen(filled, 1000).text, /обрывается|ФИО/);
  const pay = job.postPayScreen({ ...filled, status: "payment" }, { kaspi: "+7 700", price: 4000, days: 14, postPrice: 1000 });
  assert.ok(pay.keyboard.some((row) => row[0].callback_data === "postedit:5" && row[0].text === job.EDIT_BUTTON));
});

// №132 (01.01.2027): водитель заполнил анкету работодателя («Работу», «ИЩУ РАБОТУ») и заплатил 1 000 ₸
test("соискатель в анкете работодателя: явное «ищу работу» отличаем от объявлений работодателей", () => {
  for (const j of [
    { title: "Работу", details: "Минивэн 6МЕСТ ИЩУ РАБОТУ НОЧНАЯ РАЗВОЗКА ПЕРСОНАЛА" },
    { title: "Ищу работу" }, { title: "Подработка" }, { title: "Резюме водителя" }, { title: "Жұмыс іздеймін" },
    { title: "Водитель", details: "Ищу ночную работу, свой минивэн." }, { title: "Повар", details: "Жұмыс іздеймін, тәжірибем бар" },
  ]) assert.equal(job.seekerJob(j), true, JSON.stringify(j));
  for (const j of [
    { title: "Повар", details: "Нужна работа? Приходите к нам!" }, { title: "Официант", details: "Ищу на работу официанта." },
    { title: "Водитель", details: "Ищу на постоянную работу водителя." }, { title: "Работник склада" }, { title: "Разнорабочий", details: null },
    { title: "Жұмысшы" }, { title: "Повар", details: "Если вы ищете работу, звоните." },
  ]) assert.equal(job.seekerJob(j), false, JSON.stringify(j));
});

test("карточка модератора: предупреждает о резюме и пишет, когда выйдет пост в канале", () => {
  const j = { id: 132, status: "pending", employer_name: "Асан", city: "astana", title: "Работу", company: "", salary: "300 000 ₸", details: "ИЩУ РАБОТУ" };
  assert.match(job.moderationScreen(j).text, /⚠️ Похоже, это не вакансия/);
  assert.doesNotMatch(job.moderationScreen({ ...j, title: "Повар", details: "Питание." }).text, /⚠️/);
  const day = new Date("2027-01-01T05:23:00Z");
  const own = { ...j, status: "approved", decided_by: "Мирас", reviewed_at: null };
  assert.match(job.moderationScreen(own, day).text, /✅ Опубликована: Мирас\nНа сайте появится через несколько минут\. Пост в канале города выйдет в течение часа/);
  assert.match(job.moderationScreen({ ...own, reviewed_at: "2027-01-01 05:57:00" }, day).text, /✅ Опубликована: Мирас$/);
});
