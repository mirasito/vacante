import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { FORWARDED, batches, flushLog } from "../src/botlog.js";
import { moderationKey } from "../src/employer.js";
import worker, { nudgeDrafts, nudgeSubscribers } from "../src/index.js";
import { earlyHours } from "../src/payments.js";
import { webhookSecret } from "../src/logic.js";
import { OPEN_STEPS_PER_MINUTE } from "../src/webpost.js";

// D1 поверх встроенного в Node SQLite со всеми миграциями: проверяем настоящие запросы бота
function testDB() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), "utf8"));
  const plain = (row) => (row ? { ...row } : null);
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    first: async (column) => {
      const row = plain(db.prepare(sql).get(...args));
      return column ? (row ? row[column] : null) : row;
    },
    all: async () => ({ results: db.prepare(sql).all(...args).map(plain) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  return { prepare: (sql) => statement(sql), get: (sql, ...args) => plain(db.prepare(sql).get(...args)) };
}

function fakeEnv() {
  return {
    DB: testDB(),
    TELEGRAM_BOT_TOKEN: "1:test",
    SITE_URL: "https://vacante.kz",
    SERVER_URL: "https://api.vacante.kz",
    CHANNELS: "@vacanteastana,@vacantealmaty",
  };
}

// Поддельный Telegram: запоминает вызовы, админом канала считается только пользователь 900
function fakeFetch(calls) {
  let messageId = 1000;
  return async (url, init) => {
    if (String(url).endsWith("/feed.json")) {
      return Response.json({ vacancies: [{ id: "a", city: "almaty", category: "horeca", perks: [], pay: 0, html: "<b>Бариста</b>" }] });
    }
    // Сервер в Казахстане: номер в профиль он берёт, только если приложение его попросило
    if (String(url).startsWith("https://api.vacante.kz/")) {
      const body = JSON.parse(init.body);
      calls.push({ method: "server", url: String(url), auth: init.headers.authorization, body });
      // Кабинет на сайте есть у работодателя 100 (подтверждённый участник компании на сервере)
      if (String(url).endsWith("/internal/cabinets")) {
        return Response.json({ cabinets: body.chat === 100 ? [{ name: "Кофейня", url: "https://p.vacante.kz/e/7-0123456789abcdef0123" }] : [] });
      }
      return Response.json({ ok: true, handled: false });
    }
    if (String(url).startsWith("https://api.github.com/")) {
      calls.push({ method: "github", url: String(url) });
      return new Response(null, { status: 204 });
    }
    const method = String(url).split("/").pop();
    const body = JSON.parse(init.body);
    calls.push({ method, body });
    if (method === "getChatMember") {
      return Response.json({ ok: true, result: { status: body.user_id === 900 ? "creator" : "left" } });
    }
    return Response.json({ ok: true, result: method === "sendMessage" ? { message_id: ++messageId } : {} });
  };
}

// ctx как у Cloudflare: фоновые задачи (запуск обновления сайта) собираем, чтобы дождаться их в тесте
const ctx = { tasks: [], waitUntil(promise) { this.tasks.push(promise); } };

async function post(env, update, secret) {
  const headers = { "X-Telegram-Bot-Api-Secret-Token": secret ?? (await webhookSecret(env.TELEGRAM_BOT_TOKEN)) };
  return worker.fetch(new Request("https://bot.example/telegram", { method: "POST", headers, body: JSON.stringify(update) }), env, ctx);
}

async function moderateApi(env, decisions, key) {
  const headers = { Authorization: `Bearer ${key ?? (await moderationKey(env.TELEGRAM_BOT_TOKEN))}` };
  const res = await worker.fetch(
    new Request("https://bot.example/api/moderate", { method: "POST", headers, body: JSON.stringify({ decisions }) }), env, ctx);
  await Promise.all(ctx.tasks.splice(0));
  return res;
}

const user = (id, first_name, username) => ({ id, first_name, ...(username ? { username } : {}) });
const say = (env, from, text) => post(env, { message: { chat: { id: from.id, type: "private" }, from, text } });
const press = (env, from, data, message_id = 1) =>
  post(env, { callback_query: { id: "q", from, data, message: { chat: { id: from.id }, message_id } } });
const sentTo = (calls, chatId) => calls.filter((c) => c.method === "sendMessage" && c.body.chat_id === chatId);

test("от /start до «Готово» и первых примеров", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const me = user(7, "Аян");
  await say(env, me, "/start");
  assert.equal(calls[0].method, "sendMessage");
  assert.match(calls[0].body.text, /листать свайпами/);
  assert.deepEqual(calls[0].body.reply_markup.inline_keyboard[0][0].web_app, { url: "https://vacante.kz/app/" });
  // Вопрос соискателя не задаём сразу (его видели работодатели): он по кнопке «🔔 Присылать вакансии»
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.reply_markup.inline_keyboard[1][0], { text: "🔔 Присылать вакансии", callback_data: "settings" });
  await press(env, me, "settings");
  assert.match(calls.at(-1).body.text, /^Где ищете работу/);
  for (const data of ["city:almaty", "go:perks", "done"]) await press(env, me, data);
  const done = calls.findLast((c) => c.method === "editMessageText");
  assert.match(done.body.text, /^Готово!/);
  assert.deepEqual(done.body.reply_markup.inline_keyboard[0][0].web_app, { url: "https://vacante.kz/app/?city=almaty" });
  assert.deepEqual(env.DB.get("SELECT city, categories, perks, min_pay, active FROM subscribers WHERE chat_id = 7"),
    { city: "almaty", categories: "", perks: "", min_pay: 0, active: 1 });
  const last = calls.at(-1);
  assert.equal(last.method, "sendMessage");
  assert.equal(last.body.text, "Вот последние подходящие:\n\n<b>Бариста</b>");
  await say(env, me, "/stop");
  assert.equal(env.DB.get("SELECT active FROM subscribers WHERE chat_id = 7").active, 0);
});

test("шаги настройки подписки: вопрос о городе, «Готово» после города, правка, остановка, ссылка и /smeny", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const me = user(220, "Аян");
  const row = (id) => env.DB.get("SELECT active, setup FROM subscribers WHERE chat_id = ?", id);
  await say(env, me, "/start");
  assert.deepEqual(row(220), { active: 0, setup: null }); // только /start: вопроса о городе не видел
  await press(env, me, "settings");
  assert.deepEqual(row(220), { active: 0, setup: "city" });
  // После города можно сразу нажать «Готово», условия открываются отдельной кнопкой
  await press(env, me, "city:almaty");
  const cats = calls.at(-1).body;
  assert.match(cats.text, /^Какая работа интересна/);
  assert.deepEqual(cats.reply_markup.inline_keyboard.slice(-2), [
    [{ text: "← Город", callback_data: "go:city" }, { text: "Условия и зарплата →", callback_data: "go:perks" }],
    [{ text: "Готово ✅", callback_data: "done" }],
  ]);
  assert.deepEqual(row(220), { active: 0, setup: "cats" });
  await press(env, me, "go:perks");
  assert.deepEqual(row(220), { active: 0, setup: "perks" });
  await press(env, me, "go:cats"); // назад к сферам: шаг не уменьшается
  assert.deepEqual(row(220), { active: 0, setup: "perks" });
  await press(env, me, "done");
  assert.deepEqual(row(220), { active: 1, setup: "done" });

  // «⚙️ Изменить» у включённой подписки: подборки идут как шли, шаг меняется только с новым выбором
  await press(env, me, "go:city");
  assert.deepEqual(row(220), { active: 1, setup: "done" });
  await press(env, me, "city:astana");
  assert.deepEqual(row(220), { active: 1, setup: "cats" });
  await press(env, me, "done");
  assert.deepEqual(row(220), { active: 1, setup: "done" });
  await press(env, me, "stop");
  assert.deepEqual(row(220), { active: 0, setup: "stopped" });
  // После остановки посмотреть вопрос мало: настройка начинается заново с выбора
  await say(env, me, "/settings");
  await press(env, me, "settings");
  assert.deepEqual(row(220), { active: 0, setup: "stopped" });
  await press(env, me, "cat:horeca");
  assert.deepEqual(row(220), { active: 0, setup: "cats" });
  await say(env, me, "/stop");
  assert.deepEqual(row(220), { active: 0, setup: "stopped" });

  // К вопросу без /start: кнопка «🔔 Присылать новые вакансии» в анкете работодателя и команда /settings
  await press(env, user(221, "Дана"), "settings");
  await say(env, user(222, "Ерлан"), "/settings");
  assert.deepEqual([row(221), row(222)], [{ active: 0, setup: "city" }, { active: 0, setup: "city" }]);
  // Ссылка из приложения включает подписку сразу
  await say(env, user(223, "Асель"), "/start sub_almaty_all_0");
  assert.deepEqual(row(223), { active: 1, setup: "done" });
  // /smeny: без города тот же вопрос, с городом подписка включается сразу
  const shifts = user(224, "Тимур");
  await say(env, shifts, "/smeny");
  assert.deepEqual(row(224), { active: 0, setup: "city" });
  await press(env, shifts, "city:almaty");
  assert.deepEqual(row(224), { active: 0, setup: "cats" });
  await say(env, shifts, "/smeny");
  assert.deepEqual(row(224), { active: 1, setup: "done" });
  // «Подборка в Telegram» в шапке сайта: сразу настройка; со страницы города город уже выбран, подписку не включаем
  await say(env, user(227, "Айгуль"), "/start podborka_almaty");
  assert.match(calls.at(-1).body.text, /^Какая работа интересна/);
  assert.deepEqual(row(227), { active: 0, setup: "cats" });
  assert.equal(env.DB.get("SELECT city FROM subscribers WHERE chat_id = 227").city, "almaty");
  await say(env, user(228, "Бауыржан"), "/start podborka");
  assert.equal(calls.at(-1).body.text, "Где ищете работу?");
  await say(env, user(229, "Гульмира"), "/start podborka_moskva");
  assert.equal(calls.at(-1).body.text, "Где ищете работу?");
  assert.deepEqual([row(228), row(229)], [{ active: 0, setup: "city" }, { active: 0, setup: "city" }]);
  // Строки до миграции: в активной «Готово» уже нажимали, неактивная начинает с вопроса
  await env.DB.prepare("INSERT INTO subscribers (chat_id, city, active) VALUES (225, 'astana', 1), (226, 'astana', 0)").run();
  await press(env, user(225, "Жанар"), "settings");
  await press(env, user(226, "Нурлан"), "settings");
  assert.deepEqual([row(225), row(226)], [{ active: 1, setup: "done" }, { active: 0, setup: "city" }]);
});

test("незаконченная подписка: одно напоминание днём через час, остановившим и работодателям не пишем", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  // Бросили настройку: 201 на вопросе о городе, 202 после города и сферы, 203 на условиях
  await press(env, user(201, "Аян"), "settings");
  for (const data of ["settings", "city:almaty", "cat:horeca"]) await press(env, user(202, "Дана"), data);
  for (const data of ["settings", "city:all", "go:perks", "perk:0", "pay"]) await press(env, user(203, "Ерлан"), data);
  // 204 только /start: тоже напоминаем, сколько бы времени ни прошло (с 07.12).
  // Этим не пишем: 205 и 206 строки до миграции (city NULL там — «весь Казахстан», мог сам нажать /stop), 207 включил
  // подписку и потом менял город, 208 остановил, 215 нажал /start и начал анкету вакансии — работодатель
  await say(env, user(204, "Жанар"), "/start");
  await env.DB.prepare(`INSERT INTO subscribers (chat_id, city, created_at) VALUES (205, 'astana', '2026-11-20 10:00:00'),
    (206, NULL, '2026-11-29 10:00:00'), (215, NULL, datetime('now'))`).run();
  await env.DB.prepare("INSERT INTO jobs (employer_chat) VALUES (215)").run();
  for (const data of ["settings", "city:astana", "done", "go:city", "city:almaty"]) await press(env, user(207, "Тимур"), data);
  assert.deepEqual(env.DB.get("SELECT active, setup FROM subscribers WHERE chat_id = 207"), { active: 1, setup: "cats" });
  for (const data of ["settings", "city:astana"]) await press(env, user(208, "Асель"), data);
  await say(env, user(208, "Асель"), "/stop");
  // 209 бросил больше суток назад, 210 меньше часа назад
  await press(env, user(209, "Нурлан"), "settings");
  await press(env, user(210, "Айдос"), "settings");
  // Одни и те же часы для базы и будильника: настройку бросили в 01:00 по Казахстану, будильник в 08:59, 09:00 и 21:00
  await env.DB.prepare("UPDATE subscribers SET updated_at = '2026-11-19 20:00:00'").run();
  await env.DB.prepare("UPDATE subscribers SET updated_at = '2026-11-19 03:59:59' WHERE chat_id = 209").run();
  await env.DB.prepare("UPDATE subscribers SET updated_at = '2026-11-20 03:30:00' WHERE chat_id = 210").run();
  calls.length = 0;

  assert.equal(await nudgeSubscribers(env, new Date("2026-11-20T03:59:00Z")), 0); // рано
  assert.equal(await nudgeSubscribers(env, new Date("2026-11-20T16:00:00Z")), 0); // поздно
  assert.equal(calls.length, 0);
  const day = new Date("2026-11-20T04:00:00Z");
  assert.equal(await nudgeSubscribers(env, day), 4);
  assert.equal(await nudgeSubscribers(env, day), 0); // только один раз
  assert.deepEqual(calls.map((c) => c.body.chat_id), [201, 202, 203, 204]);
  assert.ok(calls.every((c) => c.method === "sendMessage"));
  const nudged = () => env.DB.get("SELECT group_concat(chat_id) AS ids FROM (SELECT chat_id FROM subscribers WHERE nudged = 1 ORDER BY chat_id)").ids;
  assert.equal(nudged(), "201,202,203,204");
  // Только /start: вопрос о городе со словами, что бот будет присылать
  const onlyStart = calls[3].body;
  assert.match(onlyStart.text, /^Вы запустили бота, но город не выбрали, поэтому вакансии я пока не присылаю\.\n\n/);
  assert.match(onlyStart.text, /Где ищете работу\?$/);
  assert.deepEqual(onlyStart.reply_markup.inline_keyboard[0][0], { text: "Алматы", callback_data: "city:almaty" });

  // Город не выбран: тот же вопрос с теми же кнопками. Выбран: что будем присылать и «Включить»
  const [noCity, chosen, withPerks] = calls.map((c) => c.body);
  assert.equal(noCity.text, "Вы просили присылать вакансии, но не выбрали город, поэтому я пока ничего не присылаю.\n\nГде ищете работу?");
  assert.deepEqual(noCity.reply_markup.inline_keyboard[0][0], { text: "Алматы", callback_data: "city:almaty" });
  const unfinished = "Вы просили присылать вакансии, но не закончили настройку, поэтому я пока ничего не присылаю.\n\n";
  assert.equal(chosen.text, `${unfinished}Могу присылать новые вакансии: Алматы · Кафе и рестораны. Включить?`);
  assert.deepEqual(chosen.reply_markup.inline_keyboard, [
    [{ text: "✅ Включить", callback_data: "done" }],
    [{ text: "⚙️ Настроить", callback_data: "go:city" }, { text: "Не нужно", callback_data: "stop" }],
  ]);
  assert.equal(withPerks.text, `${unfinished}Могу присылать новые вакансии: весь Казахстан · любая сфера · без опыта · от 200 000 ₸ в месяц. Включить?`);
  // Напоминание подписку не включает и шаг не меняет
  assert.deepEqual(env.DB.get("SELECT active, setup FROM subscribers WHERE chat_id = 202"), { active: 0, setup: "cats" });

  // Кто бросил в 08:30: в 09:29 часа ещё не прошло, в 20:59 можно. Кто бросил больше суток назад, напоминания не получит
  assert.equal(await nudgeSubscribers(env, new Date("2026-11-20T04:29:00Z")), 0);
  assert.equal(await nudgeSubscribers(env, new Date("2026-11-20T15:59:00Z")), 1);
  assert.equal(calls.at(-1).body.chat_id, 210);
  assert.equal(await nudgeSubscribers(env, new Date("2026-11-20T15:59:00Z")), 0);
  assert.equal(nudged(), "201,202,203,204,210");
});

test("кнопки под напоминанием о подписке: «Включить», «Настроить», «Не нужно» и выбор города", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const [on, tune, no, noCity] = [user(211, "Аян"), user(212, "Дана"), user(213, "Ерлан"), user(214, "Асель")];
  for (const who of [on, tune, no]) for (const data of ["settings", "city:almaty"]) await press(env, who, data);
  await press(env, noCity, "settings");
  await env.DB.prepare("UPDATE subscribers SET updated_at = '2026-11-20 05:00:00'").run();
  assert.equal(await nudgeSubscribers(env, new Date("2026-11-20T07:00:00Z")), 4);
  const edited = () => calls.findLast((c) => c.method === "editMessageText").body;
  const row = (id) => env.DB.get("SELECT city, active, setup, nudged FROM subscribers WHERE chat_id = ?", id);

  // «✅ Включить»: подписка включена, напоминание стало экраном «Готово», следом примеры вакансий
  await press(env, on, "done", 501);
  assert.equal(edited().message_id, 501);
  assert.match(edited().text, /^Готово! Буду присылать новые вакансии: Алматы · любая сфера\./);
  assert.deepEqual(row(211), { city: "almaty", active: 1, setup: "done", nudged: 1 });
  assert.equal(sentTo(calls, 211).at(-1).body.text, "Вот последние подходящие:\n\n<b>Бариста</b>");

  // «⚙️ Настроить»: в том же сообщении вопрос о городе, подписка сама не включается
  await press(env, tune, "go:city", 502);
  assert.equal(edited().message_id, 502);
  assert.equal(edited().text, "Где ищете работу?");
  assert.ok(edited().reply_markup.inline_keyboard.flat().some((b) => b.text === "✅ Алматы"));
  await press(env, tune, "city:astana", 502);
  assert.deepEqual(row(212), { city: "astana", active: 0, setup: "cats", nudged: 1 });

  // «Не нужно»: прежний текст остановки, без кнопок
  await press(env, no, "stop", 503);
  assert.deepEqual(edited(), { chat_id: 213, message_id: 503, text: "Больше не присылаю. Чтобы снова получать вакансии, нажмите /start." });
  assert.deepEqual(row(213), { city: "almaty", active: 0, setup: "stopped", nudged: 1 });

  // Город под напоминанием без города: в том же сообщении экран сфер, с него «Готово»
  await press(env, noCity, "city:astana", 504);
  assert.equal(edited().message_id, 504);
  assert.match(edited().text, /^Какая работа интересна/);
  assert.deepEqual(row(214), { city: "astana", active: 0, setup: "cats", nudged: 1 });
  await press(env, noCity, "done", 504);
  assert.deepEqual(row(214), { city: "astana", active: 1, setup: "done", nudged: 1 });

  // Второго напоминания не бывает: ни тому, кто поменял город и снова бросил, ни тому, кто отказался, а потом начал заново
  for (const data of ["settings", "city:astana"]) await press(env, no, data);
  assert.deepEqual(row(213), { city: "astana", active: 0, setup: "cats", nudged: 1 });
  await env.DB.prepare("UPDATE subscribers SET updated_at = '2026-11-21 05:00:00'").run();
  const sent = calls.length;
  assert.equal(await nudgeSubscribers(env, new Date("2026-11-21T07:00:00Z")), 0);
  assert.equal(calls.length, sent);
});

test("напоминание о подписке: сбой отправки и два будильника разом не дают повтора, за раз не больше 30", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const day = new Date("2026-11-20T07:00:00Z");
  const seed = (ids) => env.DB.prepare(
    `INSERT INTO subscribers (chat_id, setup, updated_at) VALUES ${ids.map((id) => `(${id}, 'city', '2026-11-20 05:00:00')`).join(", ")}`,
  ).run();

  // Отметка ставится до отправки: Telegram не ответил, но второй раз не пишем
  // Сбой одной отправки не прерывает остальных
  await seed([231, 235]);
  globalThis.fetch = async (url, init) => {
    if (JSON.parse(init.body).chat_id === 231) throw new Error("нет сети");
    return fakeFetch(calls)(url, init);
  };
  assert.equal(await nudgeSubscribers(env, day), 1);
  assert.equal(calls.length, 1);
  calls.length = 0;
  globalThis.fetch = fakeFetch(calls);
  assert.equal(await nudgeSubscribers(env, day), 0);
  assert.equal(calls.length, 0);

  // Два запуска одновременно: каждому человеку одно сообщение
  await seed([232, 233, 234]);
  const both = await Promise.all([nudgeSubscribers(env, day), nudgeSubscribers(env, day)]);
  assert.equal(both[0] + both[1], 3);
  assert.deepEqual(calls.map((c) => c.body.chat_id).sort(), [232, 233, 234]);

  // Больше 30 за запуск не шлём, остальным через час
  calls.length = 0;
  await seed(Array.from({ length: 31 }, (_, i) => 300 + i));
  assert.equal(await nudgeSubscribers(env, day), 30);
  assert.equal(await nudgeSubscribers(env, day), 1);
  assert.equal(new Set(calls.map((c) => c.body.chat_id)).size, 31);
});

test("часовой будильник воркера сам шлёт напоминание о подписке", async (t) => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  await press(env, user(241, "Аян"), "settings");
  await env.DB.prepare("UPDATE subscribers SET updated_at = '2026-11-20 05:00:00'").run();
  calls.length = 0;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T07:25:00Z") }); // 12:25 по Казахстану
  const cron = { tasks: [], waitUntil(promise) { this.tasks.push(promise); } };
  await worker.scheduled({}, env, cron);
  await Promise.all(cron.tasks);
  assert.deepEqual(calls.map((c) => [c.method, c.body.chat_id]), [["sendMessage", 241]]);
  assert.match(calls[0].body.text, /^Вы просили присылать вакансии, но не выбрали город/);
});

test("работодатель с /start: кнопка «Ищу сотрудников», меню и анкета из меню", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(110, "Айжан");
  await say(env, boss, "/start");
  assert.deepEqual(calls[0].body.reply_markup.inline_keyboard[2][0], { text: "🏢 Ищу сотрудников", callback_data: "emp" });
  assert.equal(sentTo(calls, 110).length, 1);  // без вопроса соискателя «Где ищете работу?»
  await press(env, boss, "emp");
  assert.match(sentTo(calls, 110).at(-1).body.text, /Найдём сотрудников/);
  await say(env, boss, "/employer");
  const menu = sentTo(calls, 110).at(-1).body;
  assert.match(menu.text, /Размещение бесплатное/);
  await press(env, boss, "emp:vacancy");
  assert.match(sentTo(calls, 110).at(-1).body.text, /^<b>Пришлите объявление одним сообщением<\/b>.*файл или фото\. Я сам заполню анкету и спрошу только то, чего не хватит\.$/s);  // без повтора меню
  await press(env, boss, "emp:jobs");
  assert.match(sentTo(calls, 110).at(-1).body.text, /пока нет вакансий/);
  await press(env, boss, "emp:company");
  const relayed = calls.findLast((c) => c.method === "server");
  assert.equal(relayed.body.message.text, "/company");
  assert.match(sentTo(calls, 110).at(-1).body.text, /Профиль компании сейчас недоступен/);
});

test("чужие запросы без секрета отклоняются", async () => {
  const res = await post(fakeEnv(), { message: { chat: { id: 1, type: "private" }, text: "/start" } }, "wrong");
  assert.equal(res.status, 403);
});

test("работодатель размещает вакансию, модератор одобряет, кандидат откликается", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана", "dana_cafe");
  const admin = user(900, "Мирас");
  const stranger = user(555, "Хитрец");
  const candidate = user(300, "Ерлан");

  // Модератор подтверждает, что он админ канала; посторонний модератором не становится
  await say(env, admin, "/admin");
  assert.match(sentTo(calls, 900).at(-1).body.text, /вы модератор/);
  await say(env, stranger, "/admin");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM admins").n, 1);

  // Анкета: город кнопкой, остальное текстом, необязательное можно пропустить
  await say(env, boss, "/start post");
  assert.match(sentTo(calls, 100).at(-1).body.text, /Пришлите объявление одним сообщением/);
  await press(env, boss, "jobcity:almaty", 11);
  assert.equal(calls.at(-1).method, "editMessageText");
  assert.match(calls.at(-1).body.text, /Кого ищете/);
  await say(env, boss, "Официант");
  await say(env, boss, "x".repeat(81));
  assert.match(sentTo(calls, 100).at(-1).body.text, /Слишком длинно/);
  await say(env, boss, "12 000 ₸ за смену");
  await say(env, boss, "2/2");
  await press(env, boss, "skip:schedule", 12); // устаревшая кнопка: график уже ответили, ничего не меняет
  await press(env, boss, "skip:address", 13);
  await say(env, boss, "Питание и развозка");
  // «Компания» — последний вопрос, с кнопкой «Частное лицо»
  const last = sentTo(calls, 100).at(-1).body;
  assert.match(last.text, /^<i>Вопрос 7 из 7<\/i>\nПоследний вопрос: как называется заведение или компания\?/);
  assert.equal(last.reply_markup.inline_keyboard[0][0].callback_data, "skip:company");
  await say(env, boss, "Кафе «Зерно»");
  const preview = sentTo(calls, 100).at(-1).body;
  assert.match(preview.text, /Проверьте вакансию/);
  assert.match(preview.text, /<b>Официант<\/b>\n🏢 Кафе «Зерно»\n📍 Алматы\n💰 <b>12 000 ₸ за смену<\/b>\n🕒 2\/2/);
  assert.deepEqual(env.DB.get("SELECT status, step, address FROM jobs"), { status: "draft", step: null, address: "" });

  // На проверку: модератор получает карточку с кнопками
  await press(env, boss, "jobsend", 14);
  const job = env.DB.get("SELECT * FROM jobs");
  assert.equal(job.status, "pending");
  const moderation = sentTo(calls, 900).at(-1).body;
  assert.match(moderation.text, /Дана \(@dana_cafe\)/);
  assert.deepEqual(moderation.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`mod:ok:${job.id}`, `mod:no:${job.id}`]);

  // Чужие нажатия ничего не меняют
  await press(env, stranger, `mod:ok:${job.id}`);
  await press(env, stranger, `close:${job.id}`);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "pending");

  await press(env, admin, `mod:ok:${job.id}`, 21);
  const approved = env.DB.get("SELECT status, approved_at FROM jobs");
  assert.equal(approved.status, "approved");
  assert.ok(approved.approved_at);
  assert.match(sentTo(calls, 100).at(-1).body.text, /прошла проверку/);
  await press(env, admin, `mod:no:${job.id}`, 21); // повторное нажатие: решение уже принято
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "approved");
  assert.match(calls.filter((c) => c.method === "editMessageText").at(-1).body.text, /✅ Опубликована: Мирас/);

  // Отклик: ссылка из карточки на сайте, номер кнопкой «Отправить мой номер»
  await say(env, candidate, `/start apply_${job.id}`);
  const intro = sentTo(calls, 300).at(-1).body;
  assert.match(intro.text, /Отклик на вакансию/);
  assert.equal(intro.reply_markup.keyboard[0][0].request_contact, true);
  await post(env, { message: { chat: { id: 300, type: "private" }, from: candidate, contact: { phone_number: "+77010000000" } } });
  // Сервер спросили про профиль (его нет) и про номер (не ждал): номер для отклика
  assert.deepEqual(calls.filter((c) => c.method === "server" && !c.url.endsWith("/cabinets")).map((c) => c.url.split("/").pop()), ["apply-card", "telegram"]);
  const application = sentTo(calls, 100).at(-1).body.text;
  assert.match(application, /Отклик на «Официант»/);
  assert.match(application, /Ерлан, 📱 \+77010000000/);
  assert.match(application, /tg:\/\/user\?id=300/);
  assert.match(sentTo(calls, 300).at(-1).body.text, /Отклик отправлен/);
  await say(env, candidate, `/start apply_${job.id}`);
  assert.match(sentTo(calls, 300).at(-1).body.text, /уже откликнулись/);

  // Работодатель видит отклики и закрывает вакансию; после этого откликнуться нельзя
  await say(env, boss, "/myjobs");
  const jobs = sentTo(calls, 100).at(-1).body;
  assert.match(jobs.text, /опубликована, откликов: 1/);
  assert.equal(jobs.reply_markup.inline_keyboard[0][0].callback_data, `apps:${job.id}`);
  // Тот же кабинет на сайте, что у работодателей из каналов: кнопка-ссылка внизу и строка о нём
  assert.deepEqual(jobs.reply_markup.inline_keyboard.at(-1), [{ text: "📊 Кабинет на сайте: нажатия и отклики", url: "https://p.vacante.kz/e/7-0123456789abcdef0123" }]);
  assert.match(jobs.text, /В кабинете на сайте/);
  // «Поднять в топ» у вакансии из бота в кабинете на сайте ведёт сюда же: ?start=myjobs
  await say(env, boss, "/start myjobs");
  assert.equal(sentTo(calls, 100).at(-1).body.text, jobs.text);
  // «📩 Отклики»: бот присылает то же сообщение с откликом ещё раз, сам текст отклика не хранит
  const noticeId = env.DB.get("SELECT notice_id FROM applications").notice_id;
  assert.ok(noticeId);
  await press(env, stranger, `apps:${job.id}`);
  assert.equal(calls.filter((c) => c.method === "copyMessage").length, 0);
  await press(env, boss, `apps:${job.id}`);
  assert.match(sentTo(calls, 100).at(-1).body.text, /Отклики на «Официант»: 1\. Ниже они ещё раз/);
  assert.deepEqual(calls.filter((c) => c.method !== "server").at(-1), { method: "copyMessage", body: { chat_id: 100, from_chat_id: 100, message_id: noticeId } });
  await press(env, boss, `close:${job.id}`, 31);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "closed");
  await say(env, user(301, "Асель"), `/start apply_${job.id}`);
  assert.match(sentTo(calls, 301).at(-1).body.text, /уже закрыта/);
});

test("работодатель со страницы профиля кандидата: та же анкета, в вакансии отметка, откуда пришёл", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  await say(env, user(100, "Дана", "dana_cafe"), "/start post_pf");
  assert.match(sentTo(calls, 100).at(-1).body.text, /Пришлите объявление одним сообщением/);
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 100").came_from, "profile");
  await say(env, user(101, "Ерлан"), "/start post");
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 101").came_from, "link");  // ссылка без метки
});

test("вакансии до /admin ждут модератора, лимит на проверке, отмена анкеты", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана");
  const fill = async () => {
    await say(env, boss, "/vacancy");
    await press(env, boss, "jobcity:astana");
    for (const answer of ["Повар", "300 000 ₸"]) await say(env, boss, answer);
    for (const field of ["schedule", "address", "details"]) await press(env, boss, `skip:${field}`);
    await say(env, boss, "Кафе");
    await press(env, boss, "jobsend");
  };
  for (let i = 0; i < 3; i++) await fill();
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE status = 'pending'").n, 3);
  await say(env, boss, "/vacancy");
  assert.match(sentTo(calls, 100).at(-1).body.text, /уже 3 вакансии ждут оплаты или проверки/);

  // Модератор появился позже: получает всё, что ждёт проверки
  await say(env, user(900, "Мирас"), "/admin");
  const toAdmin = sentTo(calls, 900);
  assert.match(toAdmin[0].body.text, /Сейчас ждут: 3/);
  assert.equal(toAdmin.length, 4);

  // Отмена анкеты: черновик удаляется, текст больше не считается ответом
  await press(env, user(900, "Мирас"), "mod:no:1");
  await say(env, boss, "/vacancy");
  await press(env, boss, "jobcancel");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE status = 'draft'").n, 0);
  await say(env, boss, "Повар");
  assert.match(sentTo(calls, 100).at(-1).body.text, /Работодателям: \/employer/);
  assert.ok(sentTo(calls, 100).some((c) => /не опубликовали/.test(c.body.text)));
});

test("агент оформляет и публикует вакансию, отклоняет с причиной, правит опубликованную", async () => {
  const env = { ...fakeEnv(), GH_DISPATCH_TOKEN: "gh", GITHUB_REPO: "mirasito/vacante" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана");
  const admin = user(900, "Мирас", "mirasimus");
  await say(env, admin, "/admin");
  const fill = async (title, salary) => {
    await say(env, boss, "/vacancy");
    await press(env, boss, "jobcity:almaty");
    for (const answer of [title, salary]) await say(env, boss, answer);
    await say(env, boss, "Обычный с девяти до шести");
    for (const field of ["address", "details"]) await press(env, boss, `skip:${field}`);
    await say(env, boss, "Алматысу");
    await press(env, boss, "jobsend");
    await Promise.all(ctx.tasks.splice(0));
  };
  await fill("Электрик первого разряда", "2500 00 + бонусы");
  assert.equal(calls.filter((c) => c.method === "github").length, 1); // заявка сразу обновляет очередь на сайте
  await fill("Работа в интернете", "100 000");
  await fill("Сварщик", "400 000");

  // Без ключа нельзя
  assert.equal((await moderateApi(env, [], "wrong")).status, 403);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE status = 'pending'").n, 3);

  // Мирас успел сам опубликовать №3 как есть
  const notice3 = env.DB.get("SELECT message_id FROM notices WHERE job_id = 3");
  await press(env, admin, "mod:ok:3", notice3.message_id);

  calls.length = 0;
  const res = await moderateApi(env, [
    { id: 1, verdict: "approve", fields: { title: "Электрик 1-го разряда", company: "Алматы Су", salary: "250 000 ₸ в месяц + бонусы",
      schedule: "09:00–18:00", salary_min: 250000, salary_period: "month" } },
    { id: 2, verdict: "reject", reason: "похоже на «работу в интернете», а не на настоящую вакансию" },
    { id: 3, verdict: "approve", fields: { salary: "400 000 ₸ в месяц", salary_min: 400000, salary_period: "month" } },
    { id: 4, verdict: "approve" },
    { id: 1, verdict: "edit", fields: { salary_min: 250, salary_period: "month" } },
  ]);
  assert.deepEqual((await res.json()).results, [
    { id: 1, result: "approved" },
    { id: 2, result: "rejected" },
    { id: 3, result: "edited" },
    { id: 4, result: "error: нет такой вакансии" },
    { id: 1, result: "error: salary: сумма за month вне 40000–5000000" },
  ]);

  const first = env.DB.get("SELECT * FROM jobs WHERE id = 1");
  assert.equal(first.status, "approved");
  assert.equal(first.decided_by, "агент");
  assert.ok(first.reviewed_at && first.approved_at);
  assert.deepEqual([first.salary, first.salary_min, first.salary_max, first.salary_period, first.schedule],
    ["250 000 ₸ в месяц + бонусы", 250000, null, "month", "09:00–18:00"]);
  const toBoss = calls.filter((c) => c.method === "sendMessage" && c.body.chat_id === 100).map((c) => c.body.text);
  assert.match(toBoss[0], /прошла проверку[\s\S]*Электрик 1-го разряда[\s\S]*💰 <b>250 000 ₸ в месяц \+ бонусы<\/b>/);
  assert.match(toBoss[1], /не опубликовали\. Причина: похоже на «работу в интернете»/);
  assert.equal(toBoss.length, 2); // правка уже опубликованной №3 работодателю не пишется

  // Карточки у модератора обновились: кто решил, без кнопок
  const edits = calls.filter((c) => c.method === "editMessageText" && c.body.chat_id === 900);
  assert.match(edits[0].body.text, /✅ Опубликована: агент$/);
  assert.equal(edits[0].body.reply_markup, undefined);
  assert.match(edits[1].body.text, /❌ Отклонена: агент$/);
  assert.match(edits[2].body.text, /💰 <b>400 000 ₸ в месяц<\/b>[\s\S]*✅ Опубликована: Мирас \(@mirasimus\)$/);
  const third = env.DB.get("SELECT decided_by, reviewed_at FROM jobs WHERE id = 3");
  assert.equal(third.decided_by, "Мирас (@mirasimus)");
  assert.ok(third.reviewed_at);
  assert.equal(calls.filter((c) => c.method === "github").length, 1); // одно обновление сайта на всю пачку

  // Снять опубликованную с сайта (тест, жалоба): статус closed, работодателю пишем только с notify
  calls.length = 0;
  const closed = await moderateApi(env, [
    { id: 3, verdict: "close" },
    { id: 1, verdict: "close", reason: "просят предоплату", notify: true },
    { id: 2, verdict: "close" },
  ]);
  assert.deepEqual((await closed.json()).results, [
    { id: 3, result: "closed" },
    { id: 1, result: "closed" },
    { id: 2, result: "skipped: отклонена" },
  ]);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 3").status, "closed");
  assert.equal(env.DB.get("SELECT decided_by FROM jobs WHERE id = 3").decided_by, "Мирас (@mirasimus)");
  const told = calls.filter((c) => c.method === "sendMessage" && c.body.chat_id === 100).map((c) => c.body.text);
  assert.deepEqual(told, ["Вакансию №1 «Электрик 1-го разряда» сняли с vacante.kz. Причина: просят предоплату"]);
  assert.equal(calls.filter((c) => c.method === "github").length, 1);
});

test("«Срочно»: работодатель платит на Kaspi, модератор подтверждает, вакансия поднимается", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", BOOST_PRICE: "3000", BOOST_DAYS: "7" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана", "dana_cafe");
  const admin = user(900, "Мирас");
  const stranger = user(555, "Хитрец");
  await say(env, admin, "/admin");
  env.DB.prepare(
    `INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, approved_at)
     VALUES (100, 'Дана', 'pending', 'astana', 'Повар', 'Кафе', '300 000 ₸', NULL)`,
  ).run();
  await press(env, admin, "mod:ok:1", 21);
  const approved = sentTo(calls, 100).at(-1).body;
  assert.match(approved.text, /Тариф Про за 3 000 ₸/);
  assert.equal(approved.reply_markup.inline_keyboard[0][0].callback_data, "boost:1");

  // Чужую вакансию поднять нельзя
  await press(env, stranger, "boost:1");
  await press(env, stranger, "paid:1");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM payments").n, 0);

  await press(env, boss, "boost:1");
  const offer = sentTo(calls, 100).at(-1).body;
  assert.match(offer.text, /\+7 700 000 00 00, Мирас Б\./);
  assert.match(offer.text, /«№1»/);
  await press(env, boss, "paid:1", 31);
  await press(env, boss, "paid:1", 31); // второй раз: уже сверяем
  assert.deepEqual(env.DB.get("SELECT job_id, amount, days, status FROM payments"), { job_id: 1, amount: 3000, days: 7, status: "pending" });
  const card = sentTo(calls, 900).at(-1).body;
  assert.match(card.text, /Оплата Про №1: <b>3 000 ₸<\/b>/);
  assert.deepEqual(card.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["pay:ok:1", "pay:no:1"]);

  await press(env, stranger, "pay:ok:1");
  assert.equal(env.DB.get("SELECT boost_until FROM jobs").boost_until, null);
  await press(env, admin, "pay:ok:1", 41);
  const boosted = env.DB.get("SELECT boost_until, julianday(boost_until) - julianday('now') AS left FROM jobs");
  assert.ok(boosted.left > 6.99 && boosted.left < 7.01);
  assert.match(sentTo(calls, 100).at(-1).body.text, /Тариф Про включён/);
  assert.equal(env.DB.get("SELECT status, decided_by FROM payments").decided_by, "Мирас");
  assert.match(calls.filter((c) => c.method === "editMessageText").at(-1).body.text, /✅ Деньги пришли: Мирас/);

  // Продление считается от конца текущего «Срочно»; неподтверждённый перевод ничего не меняет
  await press(env, boss, "paid:1", 32);
  await press(env, admin, "pay:no:2", 42);
  assert.match(sentTo(calls, 100).at(-1).body.text, /не нашли перевод/);
  await press(env, boss, "paid:1", 33);
  await press(env, admin, "pay:ok:3", 43);
  await press(env, admin, "pay:ok:3", 43); // повторное нажатие не продлевает ещё раз
  const left = env.DB.get("SELECT julianday(boost_until) - julianday('now') AS left FROM jobs").left;
  assert.ok(left > 13.99 && left < 14.01);

  await say(env, boss, "/myjobs");
  const mine = sentTo(calls, 100).at(-1).body;
  assert.match(mine.text, /🔥 срочно до \d\d\.\d\d/);
  assert.match(mine.reply_markup.inline_keyboard[0][0].text, /Продлить Про №1: 3 000 ₸/);
});

test("платное размещение: оплата на Kaspi, потом проверка; модератор размещает бесплатно; при отказе вернуть деньги", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "900" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана", "dana_cafe");
  const admin = user(900, "Мирас");
  await say(env, admin, "/admin");

  await say(env, boss, "/vacancy");
  assert.match(sentTo(calls, 100).at(-1).body.text, /Вакансия выйдет за 900 ₸/);
  await press(env, boss, "jobcity:astana", 11);
  await say(env, boss, "Повар");
  await say(env, boss, "300 000 ₸");
  await press(env, boss, "skip:schedule", 12);
  await press(env, boss, "skip:address", 12);
  await press(env, boss, "skip:details", 12);
  await press(env, boss, "skip:company", 12); // «Частное лицо»
  const preview = calls.at(-1).body;
  assert.match(preview.text, /Выберите тариф[\s\S]*Базовый, 900 ₸[\s\S]*Про, 4 000 ₸/);
  assert.deepEqual(preview.reply_markup.inline_keyboard.slice(0, 2).map((r) => r[0].text), ["✅ Базовый: 900 ₸", "🔥 Про: 4 000 ₸"]);

  // «К оплате»: вакансия ждёт оплаты, модераторам пока ничего
  const before = sentTo(calls, 900).length;
  await press(env, boss, "jobsend", 12);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "payment");
  assert.match(calls.at(-1).body.text, /переведите <b>900 ₸<\/b> на Kaspi\n\+7 700 000 00 00, Мирас Б\.[\s\S]*«№1»/);
  assert.equal(sentTo(calls, 900).length, before);
  await press(env, boss, "postlater:1", 12);
  await say(env, boss, "/myjobs");
  const mine = sentTo(calls, 100).at(-1).body;
  assert.match(mine.text, /ждёт оплаты/);
  assert.equal(mine.reply_markup.inline_keyboard[0][0].callback_data, "postpay:1");

  await press(env, user(555, "Хитрец"), "postpaid:1");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM payments").n, 0);
  await press(env, boss, "postpaid:1", 13);
  await press(env, boss, "postpaid:1", 13); // второй раз: уже сверяем
  assert.deepEqual(env.DB.get("SELECT kind, amount, status FROM payments"), { kind: "post", amount: 900, status: "pending" });
  assert.match(sentTo(calls, 900).at(-1).body.text, /Оплата размещения №1: <b>900 ₸<\/b>\n/);

  // Перевод не нашли: вакансия так и ждёт оплаты
  await press(env, admin, "pay:no:1", 41);
  assert.match(sentTo(calls, 100).at(-1).body.text, /не нашли перевод за размещение/);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "payment");

  // Деньги пришли: вакансия на проверке, модераторы получают карточку
  await press(env, boss, "postpaid:1", 14);
  await press(env, admin, "pay:ok:2", 42);
  assert.deepEqual(env.DB.get("SELECT status, post_paid FROM jobs"), { status: "pending", post_paid: 900 });
  assert.match(sentTo(calls, 100).at(-1).body.text, /Оплата получена[\s\S]*на проверке/);
  assert.deepEqual(sentTo(calls, 900).at(-1).body.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["mod:ok:1", "mod:no:1"]);

  // Отказ после оплаты: работодателю обещаем вернуть деньги, модераторам напоминаем
  await press(env, admin, "mod:no:1", 51);
  assert.match(sentTo(calls, 100).at(-1).body.text, /вернём на ваш Kaspi/);
  assert.match(calls.filter((c) => c.method === "editMessageText").at(-1).body.text, /заплатил 900 ₸ за размещение: верните перевод/);

  // Работодатель не может нажать «Без оплаты»: кнопки у него нет, а старая кнопка вакансию не отправит
  await say(env, boss, "/vacancy");
  await press(env, boss, "jobcity:astana", 15);
  for (const text of ["Официант", "250 000 ₸"]) await say(env, boss, text);
  for (const f of ["schedule", "address", "details"]) await press(env, boss, `skip:${f}`, 16);
  await say(env, boss, "Кафе");
  assert.ok(!calls.at(-1).body.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "jobfree"));
  await press(env, boss, "jobfree", 16);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE employer_chat = 100 ORDER BY id DESC").status, "draft");

  // Модератор видит тот же путь с оплатой, как работодатель, а без оплаты только отдельной кнопкой
  await say(env, admin, "/vacancy");
  assert.match(sentTo(calls, 900).at(-1).body.text, /Вакансия выйдет за 900 ₸/);
  await press(env, admin, "jobcity:almaty", 60);
  for (const text of ["Бариста", "200 000 ₸"]) await say(env, admin, text);
  for (const f of ["schedule", "address", "details"]) await press(env, admin, `skip:${f}`, 61);
  await say(env, admin, "Кофейня");
  const adminPreview = calls.at(-1).body.reply_markup.inline_keyboard.map((r) => r[0].callback_data);
  assert.deepEqual(adminPreview.slice(0, 2), ["jobsend", "jobpro"]);
  assert.ok(adminPreview.includes("jobfree"));
  await press(env, admin, "jobfree", 61);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE employer_chat = 900").status, "pending");
  assert.match(calls.at(-1).body.text, /Без оплаты, как модератор/);
});

test("Базовый днём: на проверку сразу после «Я оплатил», «Не пришли» снимает, «Деньги пришли» только записывает", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", EARLY_POST: "0-24" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const admin = user(900, "Мирас");
  await say(env, admin, "/admin");
  const vacancy = async (boss, title, msg) => {
    await say(env, boss, "/vacancy");
    await press(env, boss, "jobcity:astana", msg);
    await say(env, boss, title);
    await say(env, boss, "300 000 ₸");
    for (const f of ["schedule", "address", "details", "company"]) await press(env, boss, `skip:${f}`, msg + 1);
    await press(env, boss, "jobsend", msg + 1);
    return env.DB.get("SELECT id FROM jobs WHERE employer_chat = ? ORDER BY id DESC", boss.id).id;
  };
  const edits = () => calls.filter((c) => c.method === "editMessageText");

  // «Я оплатил»: вакансия сразу на проверке, модератору карточка вакансии и карточка оплаты с пометкой
  const dana = user(100, "Дана", "dana_cafe");
  const first = await vacancy(dana, "Повар", 10);
  await press(env, dana, `postpaid:${first}`, 12);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", first).status, "pending");
  assert.deepEqual(env.DB.get("SELECT kind, status, early FROM payments"), { kind: "post", status: "pending", early: 1 });
  assert.match(edits().at(-1).body.text, /уже на проверке[\s\S]*Перевод сверим позже/);
  const toAdmin = sentTo(calls, 900).slice(-2).map((c) => c.body);
  assert.match(toAdmin[0].text, /Оплата размещения №1[\s\S]*Вакансия уже на проверке, не дожидаясь сверки/);
  assert.match(toAdmin[1].text, /Перевод ещё сверяют/);
  assert.deepEqual(toAdmin[1].reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`mod:ok:${first}`, `mod:no:${first}`]);

  // Модератор опубликовал, потом перевод не нашёлся: вакансия снова ждёт оплаты и уходит с сайта
  await press(env, admin, `mod:ok:${first}`, 50);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", first).status, "approved");
  await press(env, admin, "pay:no:1", 51);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", first).status, "payment");
  assert.match(sentTo(calls, 100).at(-1).body.text, /не нашли перевод за размещение[\s\S]*снова ждёт оплаты/);

  // После «Не пришли» второй раз ждём сверки, как раньше; деньги пришли — обычный путь на проверку
  await press(env, dana, `postpaid:${first}`, 13);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", first).status, "payment");
  assert.equal(env.DB.get("SELECT early FROM payments WHERE id = 2").early, 0);
  assert.match(edits().at(-1).body.text, /Сверяем перевод/);
  await press(env, admin, "pay:ok:2", 52);
  assert.deepEqual(env.DB.get("SELECT status, post_paid FROM jobs WHERE id = ?", first), { status: "pending", post_paid: 1000 });

  // Перевод нашёлся: только записываем оплату и благодарим, статус не трогаем
  const aset = user(200, "Асет");
  const second = await vacancy(aset, "Официант", 20);
  await press(env, aset, `postpaid:${second}`, 22);
  await press(env, admin, `mod:ok:${second}`, 53);
  await press(env, admin, "pay:ok:3", 54);
  assert.deepEqual(env.DB.get("SELECT status, post_paid FROM jobs WHERE id = ?", second), { status: "approved", post_paid: 1000 });
  assert.match(sentTo(calls, 200).at(-1).body.text, /Перевод за размещение №\d+ «Официант» получили, спасибо/);

  // Вторую несверенную оплату тот же работодатель сразу на проверку не отправит
  const third = await vacancy(aset, "Бармен", 30);
  await press(env, aset, `postpaid:${third}`, 32);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", third).status, "pending");
  const fourth = await vacancy(aset, "Повар", 40);
  await press(env, aset, `postpaid:${fourth}`, 42);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", fourth).status, "payment");

  // Отклонили, а деньги потом пришли: работодателю обещаем вернуть, в карточке модератора «верните перевод»
  await press(env, admin, `mod:no:${third}`, 55);
  await press(env, admin, "pay:ok:4", 56);
  assert.match(sentTo(calls, 200).at(-1).body.text, /Её не опубликовали, поэтому деньги вернём/);
  assert.ok(edits().some((c) => /Бармен[\s\S]*заплатил 1 000 ₸ за размещение: верните перевод/.test(c.body.text)));

  // Ночью и без EARLY_POST — ждём сверки, как раньше
  const night = new Date("2026-12-14T16:30:00Z");  // 21:30 по Астане
  assert.equal(earlyHours({ EARLY_POST: "9-21" }, new Date("2026-12-14T03:59:00Z")), false);
  assert.equal(earlyHours({ EARLY_POST: "9-21" }, new Date("2026-12-14T04:00:00Z")), true);
  assert.equal(earlyHours({ EARLY_POST: "9-21" }, night), false);
  assert.equal(earlyHours({}, new Date("2026-12-14T06:00:00Z")), false);
});

test("тарифы: Про сразу при размещении, пакет Про, Про из пакета и итог по откликам", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14",
    PACKS: "3:10000:60,10:30000:90" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана", "dana_cafe");
  const admin = user(900, "Мирас");
  await say(env, admin, "/admin");
  const fill = async () => {
    await say(env, boss, "/vacancy");
    await press(env, boss, "jobcity:astana", 11);
    for (const text of ["Повар", "300 000 ₸"]) await say(env, boss, text);
    for (const f of ["schedule", "address", "details"]) await press(env, boss, `skip:${f}`, 12);
    await say(env, boss, "Кафе");
    return calls.at(-1).body;
  };

  // Про сразу: одна оплата 4 000 ₸, после подтверждения на проверке уже со сроком Про
  const preview = await fill();
  assert.deepEqual(preview.reply_markup.inline_keyboard.slice(0, 3).map((r) => r[0].callback_data), ["jobsend", "jobpro", "packs"]);
  await press(env, boss, "jobpro", 12);
  assert.deepEqual(env.DB.get("SELECT status, pro FROM jobs WHERE id = 1"), { status: "payment", pro: 1 });
  assert.match(calls.at(-1).body.text, /тарифу Про за 4 000 ₸[\s\S]*переведите <b>4 000 ₸<\/b>/);
  await press(env, boss, "postpaid:1", 13);
  assert.deepEqual(env.DB.get("SELECT kind, amount, days FROM payments"), { kind: "post", amount: 4000, days: 14 });
  assert.match(sentTo(calls, 900).at(-1).body.text, /Оплата размещения Про №1: <b>4 000 ₸<\/b> на 14 дней/);
  await press(env, admin, "pay:ok:1", 41);
  const pro = env.DB.get("SELECT status, post_paid, julianday(boost_until) - julianday('now') AS left FROM jobs WHERE id = 1");
  assert.equal(pro.status, "pending");
  assert.equal(pro.post_paid, 4000);
  assert.ok(pro.left > 13.99 && pro.left < 14.01);
  assert.match(sentTo(calls, 100).at(-1).body.text, /Тариф Про оплачен/);
  await press(env, admin, "mod:ok:1", 51);
  assert.match(sentTo(calls, 100).at(-1).body.text, /🔥 Тариф Про до \d\d\.\d\d\./);

  // Пакет: экран, оплата, модератор подтверждает, у работодателя 3 Про на 60 дней
  await press(env, boss, "packs");
  const packs = sentTo(calls, 100).at(-1).body;
  assert.match(packs.text, /3 вакансии Про за 10 000 ₸<\/b>: 3 333 ₸ за одну вместо 4 000 ₸/);
  assert.deepEqual(packs.reply_markup.inline_keyboard.map((r) => r[0].callback_data), ["pack:3", "pack:10"]);
  await press(env, boss, "pack:7", 61);  // такого пакета нет
  await press(env, boss, "pack:3", 61);
  assert.match(calls.at(-1).body.text, /«Пакет 3»/);
  await press(env, boss, "packpaid:3", 61);
  await press(env, boss, "packpaid:3", 61);  // второй раз: уже сверяем
  assert.deepEqual(env.DB.get("SELECT job_id, kind, amount, days, pack FROM payments WHERE id = 2"),
    { job_id: 0, kind: "pack", amount: 10000, days: 60, pack: 3 });
  assert.match(sentTo(calls, 900).at(-1).body.text, /Оплата пакета «3 Про» №2: <b>10 000 ₸<\/b> на 60 дней\nОт: Дана \(@dana_cafe\)[\s\S]*«Пакет 3»/);
  await press(env, admin, "pay:ok:2", 62);
  assert.equal(env.DB.get("SELECT left FROM credits").left, 3);
  assert.match(sentTo(calls, 100).at(-1).body.text, /Пакет включён: 3 вакансии Про/);
  assert.match(calls.filter((c) => c.method === "editMessageText").at(-1).body.text, /✅ Деньги пришли: Мирас/);

  // Новая вакансия: «Про из пакета» без оплаты, сразу на проверку со сроком Про
  const second = await fill();
  assert.equal(second.reply_markup.inline_keyboard[2][0].text, "🔥 Про из пакета, осталось 3");
  await press(env, boss, "jobcredit", 12);
  assert.deepEqual(env.DB.get("SELECT status, pro FROM jobs WHERE id = 2"), { status: "pending", pro: 1 });
  assert.ok(env.DB.get("SELECT boost_until FROM jobs WHERE id = 2").boost_until);
  assert.equal(env.DB.get("SELECT left FROM credits").left, 2);
  assert.match(sentTo(calls, 900).at(-1).body.reply_markup.inline_keyboard[0][0].callback_data, /^mod:ok:2$/);

  // Опубликованную поднять из пакета: кнопка в окне Про
  env.DB.prepare(`INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, approved_at)
     VALUES (100, 'Дана', 'approved', 'astana', 'Бариста', 'Кафе', '250 000 ₸', datetime('now'))`).run();
  await press(env, boss, "boost:3");
  assert.equal(sentTo(calls, 100).at(-1).body.reply_markup.inline_keyboard[1][0].callback_data, "usecredit:3");
  await press(env, user(555, "Хитрец"), "usecredit:3");
  assert.equal(env.DB.get("SELECT left FROM credits").left, 2);
  await press(env, boss, "usecredit:3", 71);
  assert.equal(env.DB.get("SELECT left FROM credits").left, 1);
  assert.match(calls.at(-1).body.text, /Тариф Про включён[\s\S]*Осталось Про в пакетах: 1/);

  // Срок кончился: итог по откликам один раз
  env.DB.prepare("UPDATE jobs SET boost_until = datetime('now', '-1 hour') WHERE id = 3").run();
  env.DB.prepare("INSERT INTO applications (job_id, chat_id) VALUES (3, 300), (3, 301)").run();
  const { proReports } = await import("../src/index.js");
  assert.equal(await proReports(env), 1);
  const report = sentTo(calls, 100).at(-1).body;
  assert.match(report.text, /Итог тарифа Про по «Бариста»: откликов 2/);
  assert.equal(report.reply_markup.inline_keyboard[0][0].callback_data, "boost:3");
  assert.equal(await proReports(env), 0);
});

test("«Про» кончается завтра: итог с откликами и нажатиями и кнопка «Продлить» один раз, только днём", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "Kaspi Gold 4400 0000 0000 0000" };
  const calls = [];
  const telegram = fakeFetch(calls);
  globalThis.fetch = async (url, init) =>
    String(url).endsWith("/internal/job-clicks") ? Response.json({ contacts: 55 }) : telegram(url, init);
  env.DB.prepare(`INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, approved_at, boost_until)
     VALUES (100, 'Дана', 'approved', 'astana', 'Официант', 'Кафе', '250 000 ₸', datetime('now'), datetime('now', '+20 hours'))`).run();
  env.DB.prepare("INSERT INTO applications (job_id, chat_id) VALUES (1, 300), (1, 301), (1, 302)").run();
  const { proEnding } = await import("../src/index.js");
  // Ночью по Казахстану (23:00) не пишем
  assert.equal(await proEnding(env, new Date("2026-12-14T18:00:00Z")), 0);
  assert.equal(await proEnding(env, new Date("2026-12-14T07:00:00Z")), 1);
  const m = sentTo(calls, 100).at(-1).body;
  assert.match(m.text, /^⏳ Тариф Про по «Официант» заканчивается \d\d\.\d\d\./);
  assert.match(m.text, /За это время: откликов в боте 3, нажали «Позвонить», WhatsApp или «Откликнуться» на сайте и в приложении 55 раз\./);
  assert.deepEqual(m.reply_markup.inline_keyboard[0][0], { text: "🔥 Продлить на 14 дней — 4 000 ₸", callback_data: "boost:1" });
  assert.equal(await proEnding(env, new Date("2026-12-14T08:00:00Z")), 0);
  // Продлили: новый срок — новое напоминание в свой день
  env.DB.prepare("UPDATE jobs SET boost_until = datetime('now', '+25 hours') WHERE id = 1").run();
  assert.equal(await proEnding(env, new Date("2026-12-14T08:00:00Z")), 1);
});

test("без реквизитов Kaspi кнопок «Поднять» нет", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана");
  env.DB.prepare(
    `INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, approved_at)
     VALUES (100, 'Дана', 'approved', 'astana', 'Повар', 'Кафе', '300 000 ₸', datetime('now'))`,
  ).run();
  await say(env, boss, "/myjobs");
  assert.deepEqual(sentTo(calls, 100).at(-1).body.reply_markup.inline_keyboard.map((r) => r[0].callback_data ?? "url"), ["close:1", "url"]);
  await press(env, boss, "paid:1");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM payments").n, 0);
});

test("номер из окна Telegram в приложении уходит серверу, остальное бот ведёт сам", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  let server = "handled";
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/") && server !== "mine") {
      calls.push({ method: "server", url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) });
      if (server === "down") throw new TypeError("fetch failed");
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const seeker = user(400, "Айгерим");
  const update = { message: { chat: { id: 400, type: "private" }, from: seeker, contact: { phone_number: "+77015556677", user_id: 400 } } };

  // Сервер положил номер в профиль и ответил сам: бот молчит
  await post(env, update);
  const relayed = calls.filter((c) => c.method === "server");
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].url, "https://api.vacante.kz/internal/telegram");
  // Ключ тот же, что считает сервер: HMAC-SHA256 от токена бота (server/src/telegram.ts)
  const key = createHmac("sha256", env.TELEGRAM_BOT_TOKEN).update("vacante-server-internal").digest("hex");
  assert.equal(relayed[0].auth, `Bearer ${key}`);
  assert.deepEqual(relayed[0].body, update);
  assert.equal(sentTo(calls, 400).length, 0);

  // Сервер недоступен или номер не ждал: бот отвечает, как раньше
  server = "down";
  await post(env, update);
  assert.match(sentTo(calls, 400).at(-1).body.text, /Я присылаю новые вакансии/);
  server = "mine";
  await post(env, update);
  assert.equal(sentTo(calls, 400).length, 2);

  // Без адреса сервера и для обычных сообщений бот к серверу не ходит
  const before = calls.filter((c) => c.method === "server").length;
  await post({ ...env, SERVER_URL: "" }, update);
  await say(env, seeker, "привет");
  assert.equal(calls.filter((c) => c.method === "server").length, before);
});

test("кружок, /start video и кнопки «v:» ведёт сервер, без него бот так и отвечает", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  let up = true;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", body: JSON.parse(init.body) });
      if (!up) throw new TypeError("fetch failed");
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const seeker = user(500, "Ерлан");
  const chat = { id: 500, type: "private" };
  const circle = { message: { chat, from: seeker, video_note: { file_id: "vn", file_unique_id: "AgAD", duration: 30 } } };
  const relayed = () => calls.filter((c) => c.method === "server");

  // Сервер принял: бот молчит, ответит сам сервер
  await post(env, circle);
  await say(env, seeker, "/start video");
  await press(env, seeker, "v:del:AgAD", 41);
  assert.equal(relayed().length, 3);
  assert.equal(relayed()[1].body.message.text, "/start video");
  assert.equal(relayed()[2].body.callback_query.data, "v:del:AgAD");
  assert.equal(sentTo(calls, 500).length, 0);
  assert.equal(calls.filter((c) => c.method === "answerCallbackQuery").length, 0);

  // Сервер недоступен: честно говорим, что профиль недоступен, а не показываем справку или приветствие
  up = false;
  await post(env, circle);
  assert.match(sentTo(calls, 500).at(-1).body.text, /Профиль сейчас недоступен/);
  await say(env, seeker, "/start video");
  assert.match(sentTo(calls, 500).at(-1).body.text, /Профиль сейчас недоступен/);
  await press(env, seeker, "v:del:AgAD", 42);
  assert.match(calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /Профиль сейчас недоступен/);

  // Обычный /start серверу не передаётся
  const before = relayed().length;
  await say(env, seeker, "/start");
  assert.equal(relayed().length, before);
  assert.match(sentTo(calls, 500).at(-1).body.text, /Привет! Это бот vacante.kz/);

  // Обычное видео: сервер берёт его, только если у человека есть профиль, иначе отвечает бот
  const plain = { message: { chat, from: seeker, video: { file_id: "v", duration: 20 } } };
  up = true;
  await post(env, plain);
  assert.equal(relayed().at(-1).body.message.video.file_id, "v");
  const quiet = sentTo(calls, 500).length;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", body: JSON.parse(init.body) });
      return Response.json({ ok: true, handled: false });
    }
    return telegram(url, init);
  };
  await post(env, plain);
  assert.equal(sentTo(calls, 500).length, quiet + 1);
  assert.doesNotMatch(sentTo(calls, 500).at(-1).body.text, /Профиль сейчас недоступен/);

  // /start video, как любая команда, прерывает анкету вакансии
  await say(env, seeker, "/vacancy");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 500").n, 1);
  await say(env, seeker, "/start video");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 500").n, 0);
});

test("/otkliki, /napominaniya и кнопки под напоминаниями отвечает сервер", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  let up = true;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", body: JSON.parse(init.body) });
      if (!up) throw new TypeError("fetch failed");
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const seeker = user(600, "Айгерим");
  const relayed = () => calls.filter((c) => c.method === "server");

  await say(env, seeker, "/vacancy");
  await say(env, seeker, "/otkliki");
  await say(env, seeker, "/napominaniya@vacantekz_bot");
  await press(env, seeker, "r:12:invited", 43);
  assert.deepEqual(
    relayed().map((c) => c.body.message?.text ?? c.body.callback_query.data),
    ["/otkliki", "/napominaniya@vacantekz_bot", "r:12:invited"],
  );
  // Команда прерывает анкету, а отвечает на неё сервер
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 600").n, 0);
  assert.equal(sentTo(calls, 600).length, 1); // только первый вопрос анкеты
  assert.equal(calls.filter((c) => c.method === "answerCallbackQuery").length, 0);

  // Сервер недоступен: так и говорим
  up = false;
  await say(env, seeker, "/otkliki");
  assert.match(sentTo(calls, 600).at(-1).body.text, /Профиль сейчас недоступен/);
  await press(env, seeker, "r:12:invited", 44);
  assert.match(calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /Профиль сейчас недоступен/);

  // Похожие команды остаются боту
  up = true;
  const before = relayed().length;
  await say(env, seeker, "/otkliki_all");
  assert.equal(relayed().length, before);
});


test("жалоба из приложения: только с ключом сервера, уходит всем модераторам", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  env.DB.prepare("INSERT INTO admins (chat_id) VALUES (?)").bind(900).run();
  const { serverKey } = await import("../src/server.js");
  const report = (key) =>
    worker.fetch(
      new Request("https://bot.example/internal/report", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({ vacancy_id: "x-1", title: "Бариста <b>", reason: "prepay", from: 7001 }),
      }),
      env,
      ctx,
    );
  assert.equal((await report("nope")).status, 403);
  const ok = await report(await serverKey(env.TELEGRAM_BOT_TOKEN));
  assert.equal(ok.status, 200);
  const msg = calls.find((c) => c.method === "sendMessage");
  assert.equal(msg.body.chat_id, 900);
  assert.match(msg.body.text, /просят предоплату/);
  assert.match(msg.body.text, /Бариста &lt;b&gt;/);
});

test("Про из кабинета на сайте: цена и реквизиты серверу, «Я оплатил», модератор подтверждает, срок и ответ серверу", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", BOOST_PRICE: "4000", BOOST_DAYS: "14", GH_DISPATCH_TOKEN: "gh" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  env.DB.prepare("INSERT INTO admins (chat_id) VALUES (?)").bind(900).run();
  const { serverKey } = await import("../src/server.js");
  const key = await serverKey(env.TELEGRAM_BOT_TOKEN);
  const api = async (body, auth = key) => {
    const res = await worker.fetch(
      new Request("https://bot.example/internal/xpro", { method: "POST", headers: { authorization: `Bearer ${auth}` }, body: JSON.stringify(body) }),
      env,
      ctx,
    );
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  assert.equal((await api({ action: "offer" }, "nope")).status, 403);
  assert.deepEqual((await api({ action: "offer" })).data, { offer: { price: 4000, days: 14, kaspi: "+7 700 000 00 00, Мирас Б." } });
  assert.equal((await api({ action: "claim", vacancy: "a b", order: 1 })).status, 400);
  const order = { action: "claim", order: 7, vacancy: "rabota4almaty-6919", title: "Упаковщик <b>", city: "almaty", employer: "ПалетКз",
    who: "Телефон · +7 701 111 22 33", comment: "Про 5" };
  const claimed = await api(order);
  assert.equal(claimed.status, 200);
  assert.deepEqual(claimed.data, { payment: 1, amount: 4000, days: 14 });
  assert.equal((await api(order)).status, 409, "второй «Я оплатил», пока первый ждёт, не создаёт оплату");
  const card = sentTo(calls, 900).at(-1);
  assert.match(card.body.text, /Оплата Про из кабинета №1: <b>4 000 ₸<\/b> на 14 дней/);
  assert.match(card.body.text, /«Упаковщик &lt;b&gt;», Алматы, ПалетКз/);
  assert.match(card.body.text, /vacante\.kz\/v\/rabota4almaty-6919\//);
  assert.match(card.body.text, /с комментарием «Про 5»/);
  assert.deepEqual(card.body.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["pay:ok:1", "pay:no:1"]);

  await press(env, user(900, "Мирас"), "pay:ok:1", card.body.message_id ?? 1);
  await Promise.all(ctx.tasks.splice(0));
  const boost = env.DB.get("SELECT * FROM ext_boosts WHERE vacancy_id = 'rabota4almaty-6919'");
  assert.equal(boost.payment_id, 1);
  const days = (Date.parse(boost.until.replace(" ", "T") + "Z") - Date.now()) / 86_400_000;
  assert.ok(days > 13.9 && days <= 14, "Про на 14 дней с подтверждения");
  const told = calls.filter((c) => c.method === "server" && c.url.endsWith("/internal/xpro"));
  assert.equal(told.length, 1);
  assert.equal(told[0].auth, `Bearer ${key}`);
  assert.deepEqual({ ...told[0].body, until: undefined }, { order: 7, payment: 1, vacancy: "rabota4almaty-6919", ok: true, until: undefined });
  assert.match(told[0].body.until, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(calls.some((c) => c.method === "github"), "сайт пересобирается сразу");
  const edited = calls.filter((c) => c.method === "editMessageText").at(-1);
  assert.match(edited.body.text, /✅ Деньги пришли: Мирас/);

  // Продление: ещё 14 дней от конца текущего срока; «Не пришли» срок не трогает
  assert.equal((await api(order)).data.payment, 2);
  await press(env, user(900, "Мирас"), "pay:ok:2", 2);
  const longer = env.DB.get("SELECT until FROM ext_boosts WHERE vacancy_id = 'rabota4almaty-6919'");
  const more = (Date.parse(longer.until.replace(" ", "T") + "Z") - Date.now()) / 86_400_000;
  assert.ok(more > 27.9 && more <= 28, "продление от конца срока");
  assert.equal((await api(order)).data.payment, 3);
  await press(env, user(900, "Мирас"), "pay:no:3", 3);
  assert.equal(env.DB.get("SELECT until FROM ext_boosts").until, longer.until);
  const last = calls.filter((c) => c.method === "server" && c.url.endsWith("/internal/xpro")).at(-1);
  assert.equal(last.body.ok, false);
  assert.equal(last.body.until, null);

  // Без реквизитов Kaspi Про не продаём
  const off = { ...fakeEnv() };
  const res = await worker.fetch(
    new Request("https://bot.example/internal/xpro", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(order) }),
    off,
    ctx,
  );
  assert.equal(res.status, 409);
});

test("смена: /smena, «Беру смену», подтверждение, набор, отмена, напоминание и «кто пришёл»", async () => {
  const { shiftCron } = await import("../src/index.js");
  const shift = await import("../src/shift.js");
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(100, "Дана", "dana_cafe");
  const admin = user(900, "Мирас");
  const seeker = user(300, "Ерлан");
  const other = user(301, "Асель");
  await say(env, admin, "/admin");
  await say(env, boss, "/smena");
  assert.match(sentTo(calls, 100).at(-1).body.text, /людей на смену/);
  await press(env, boss, "jobcity:almaty");
  await say(env, boss, "Официант");
  const tomorrow = shift.localDay(new Date(), 1);
  const dates = sentTo(calls, 100).at(-1).body.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(dates.includes(`jobdate:${tomorrow}`));
  await press(env, boss, "jobdate:2020-01-01"); // не из списка: ничего не меняет
  await press(env, boss, `jobdate:${tomorrow}`);
  await say(env, boss, "когда удобно");
  assert.match(sentTo(calls, 100).at(-1).body.text, /Не понял время/);
  await say(env, boss, "с 10 до 22");
  await say(env, boss, "12 000 ₸ за смену");
  await press(env, boss, "jobneed:1");
  await say(env, boss, "Абая, 10");
  await press(env, boss, "skip:details");
  await say(env, boss, "Кафе «Зерно»");
  const preview = sentTo(calls, 100).at(-1).body.text;
  assert.match(preview, /Проверьте смену/);
  assert.match(preview, /⚡ <b>Смена: Официант<\/b>/);
  assert.match(preview, /10:00–22:00/);
  assert.match(preview, /👥 Нужно: 1 человек/);
  await press(env, boss, "jobsend");
  const saved = env.DB.get("SELECT * FROM jobs");
  assert.equal(saved.kind, "shift");
  assert.equal(saved.schedule, `Смена ${tomorrow.slice(8, 10)}.${tomorrow.slice(5, 7)}, 10:00–22:00`);
  assert.deepEqual([saved.shift_date, saved.shift_start, saved.shift_end, saved.need], [tomorrow, "10:00", "22:00", 1]);
  await press(env, admin, `mod:ok:${saved.id}`);

  // Кандидат берёт смену: номер кнопкой, работодатель видит надёжность и подтверждает
  await say(env, seeker, `/start take_${saved.id}`);
  assert.equal(sentTo(calls, 300).at(-1).body.reply_markup.keyboard[0][0].request_contact, true);
  await post(env, { message: { chat: { id: 300, type: "private" }, from: seeker, contact: { phone_number: "+77010000000" } } });
  const ask = sentTo(calls, 100).at(-1).body;
  assert.match(ask.text, /Хочет выйти на смену «Официант»/);
  assert.match(ask.text, /Ерлан, 📱 \+77010000000/);
  assert.match(ask.text, /новичок на vacante/);
  const appId = env.DB.get("SELECT id FROM applications").id;
  assert.equal(env.DB.get("SELECT name FROM pragma_table_info('applications') WHERE name = 'phone'"), null); // номер не храним
  await say(env, other, `/start take_${saved.id}`);
  await say(env, other, "Асель, 20 лет, +77020000000");
  const otherId = env.DB.get("SELECT id FROM applications WHERE chat_id = 301").id;

  await press(env, seeker, `sh:ok:${appId}`); // кандидат не может подтвердить сам себя
  assert.equal(env.DB.get("SELECT status FROM applications WHERE id = ?", appId).status, "asked");
  await press(env, boss, `sh:ok:${appId}`);
  assert.match(sentTo(calls, 300).at(-1).body.text, /Вас ждут на смене/);
  assert.match(sentTo(calls, 300).at(-1).body.text, /start=take_/);
  assert.equal(env.DB.get("SELECT status, closed_full FROM jobs").status, "closed"); // набрали 1 из 1
  assert.match(sentTo(calls, 100).at(-1).body.text, /набрали всех/);
  await press(env, boss, `sh:ok:${otherId}`);
  assert.equal(env.DB.get("SELECT status FROM applications WHERE id = ?", otherId).status, "asked");
  await say(env, user(302, "Нурлан"), `/start take_${saved.id}`);
  assert.match(sentTo(calls, 302).at(-1).body.text, /закрыта или набрана/);

  // Кандидат отменяет: смена снова открыта, работодатель предупреждён; второй подтверждён
  await press(env, seeker, `sh:cancel:${appId}`);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "approved");
  assert.match(sentTo(calls, 100).at(-1).body.text, /не сможет прийти/);
  await press(env, boss, `sh:ok:${otherId}`);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "closed");

  // Будильник: напоминание за 3 часа, после смены вопрос «кто пришёл»
  const { start, end } = shift.shiftTimes(saved);
  await shiftCron(env, new Date(start.getTime() - 2 * 3600e3));
  assert.match(sentTo(calls, 301).at(-1).body.text, /скоро смена/);
  const reminders = sentTo(calls, 301).length;
  await shiftCron(env, new Date(start.getTime() - 1 * 3600e3));
  assert.equal(sentTo(calls, 301).length, reminders); // второй раз не напоминаем
  await shiftCron(env, new Date(end.getTime() + 60e3));
  const att = sentTo(calls, 100).at(-1).body;
  assert.match(att.text, /Отметьте, кто пришёл/);
  assert.deepEqual(att.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`att:1:${otherId}`, `att:0:${otherId}`]);
  await press(env, boss, `att:1:${otherId}`);
  assert.match(sentTo(calls, 301).at(-1).body.text, /засчитана! Ваша надёжность: вышел на 1 из 1 смены/);
  await shiftCron(env, new Date(end.getTime() + 2 * 3600e3));
  assert.equal(sentTo(calls, 100).filter((c) => /Отметьте, кто пришёл/.test(c.body.text)).length, 1);
});

test("профиль компании /company, ответы на вопросы о компании и кнопки «c:» ведёт сервер", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", body: JSON.parse(init.body) });
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const boss = user(600, "Айгерим");
  const chat = { id: 600, type: "private" };
  const relayed = () => calls.filter((c) => c.method === "server");
  await say(env, boss, "/company");
  await post(env, { message: { chat, from: boss, text: "Greenwich, пр. Достык 111", reply_to_message: { text: "🏠 Новое заведение · Алматы\n…" } } });
  await press(env, boss, "c:add:5", 43);
  assert.equal(relayed().length, 3);
  assert.equal(relayed()[1].body.message.reply_to_message.text.slice(0, 2), "🏠");
  assert.equal(relayed()[2].body.callback_query.data, "c:add:5");
  assert.equal(sentTo(calls, 600).length, 0);
  // Ответ на другое сообщение бота — не серверу
  await post(env, { message: { chat, from: boss, text: "привет", reply_to_message: { text: "Как вас зовут?" } } });
  assert.equal(relayed().length, 3);
  // Ответ своими словами на опрос (server/src/survey.ts) — серверу, на обоих языках
  await post(env, { message: { chat, from: boss, text: "Мало вакансий рядом", reply_to_message: { text: "✍️ Ответ на опрос: напишите…" } } });
  await post(env, { message: { chat, from: boss, text: "Жақын жерде аз", reply_to_message: { text: "✍️ Сауалнамаға жауап: оны…" } } });
  assert.equal(relayed().length, 5);
  assert.equal(relayed()[4].body.message.text, "Жақын жерде аз");
});

// initData, подписанные токеном бота, как их присылает Telegram в Mini App
function initData(token, user, authDate = Math.floor(Date.now() / 1000)) {
  const fields = { auth_date: String(authDate), query_id: "AAE", user: JSON.stringify(user) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

test("кабинет работодателя: вход по initData, вакансии, отклики, оплата и пакеты", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14",
    PACKS: "3:10000:60" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  await say(env, user(900, "Мирас"), "/admin");
  const call = (auth, method = "GET", body) => worker.fetch(new Request("https://bot.example/api/cabinet", {
    method, headers: { Authorization: `tma ${auth}`, Origin: "https://vacante.kz", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined }), env, ctx);
  const dana = initData(env.TELEGRAM_BOT_TOKEN, { id: 100, first_name: "Дана", username: "dana_cafe" });

  // Без подписи, с чужой подписью или старые данные: не пускаем
  assert.equal((await call("hash=0")).status, 401);
  assert.equal((await call(initData("2:other", { id: 100, first_name: "Дана" }))).status, 401);
  assert.equal((await call(initData(env.TELEGRAM_BOT_TOKEN, { id: 100, first_name: "Дана" }, 1000))).status, 401);
  const preflight = await worker.fetch(new Request("https://bot.example/api/cabinet", { method: "OPTIONS", headers: { Origin: "https://vacante.kz" } }), env, ctx);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "https://vacante.kz");

  env.DB.prepare(`INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, approved_at)
     VALUES (100, 'Дана', 'approved', 'almaty', 'Повар', 'Кафе', '300 000 ₸', datetime('now')),
            (100, 'Дана', 'payment', 'almaty', 'Бариста', 'Кафе', '250 000 ₸', NULL),
            (555, 'Чужой', 'approved', 'almaty', 'Курьер', 'Склад', '200 000 ₸', datetime('now'))`).run();
  env.DB.prepare("INSERT INTO applications (job_id, chat_id, notice_id) VALUES (1, 300, 77)").run();

  const res = await call(dana);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://vacante.kz");
  const state = await res.json();
  assert.deepEqual(state.jobs.map((j) => [j.id, j.status, j.applications]), [[2, "payment", 0], [1, "approved", 1]]);
  assert.deepEqual(state.jobs[0].pay, { amount: 1000, tariff: "basic", waiting: false, invoice: false });
  assert.equal(state.jobs[1].url, "https://vacante.kz/v/bot-1/");
  // Один кабинет: в Mini App ссылка на кабинет на сайте, где нажатия по каждой вакансии
  assert.deepEqual(state.site, [{ name: "Кофейня", url: "https://p.vacante.kz/e/7-0123456789abcdef0123" }]);
  assert.deepEqual(state.jobs[1].boost, { price: 4000, days: 14, shift: false, active: false, waiting: false });
  assert.deepEqual(state.tariffs, { post: 1000, pro: 4000, days: 14, shift_pro: 1000, packs: [{ count: 3, price: 10000, days: 60 }] });
  assert.equal(state.kaspi, "+7 700 000 00 00, Мирас Б.");
  // Заход в кабинет записан по человеку и дню; у кого нет ни одной анкеты, тех не пишем
  const visits = async () => (await env.DB.prepare("SELECT chat_id, opens, apps FROM cabinet_visits ORDER BY chat_id").all()).results;
  assert.deepEqual(await visits(), [{ chat_id: 100, opens: 1, apps: 0 }]);
  assert.equal((await call(initData(env.TELEGRAM_BOT_TOKEN, { id: 101, first_name: "Гость" }))).status, 200);
  assert.deepEqual(await visits(), [{ chat_id: 100, opens: 1, apps: 0 }]);

  // Отклики приходят в чат ещё раз
  let r = await (await call(dana, "POST", { action: "apps", id: 1 })).json();
  assert.equal(r.message, "Отклики отправили вам в чат с ботом");
  assert.deepEqual(await visits(), [{ chat_id: 100, opens: 1, apps: 1 }]);
  assert.deepEqual(calls.filter((c) => c.method !== "server").at(-1), { method: "copyMessage", body: { chat_id: 100, from_chat_id: 100, message_id: 77 } });
  // Чужую вакансию не трогаем
  r = await call(dana, "POST", { action: "close", id: 3 });
  assert.equal(r.status, 400);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 3").status, "approved");

  // «Я оплатил» за размещение и за Про: карточки модератору, сообщение в чат
  r = await (await call(dana, "POST", { action: "paid_post", id: 2 })).json();
  assert.match(r.message, /Сверяем перевод/);
  assert.equal(r.state.jobs[0].pay.waiting, true);
  assert.match(sentTo(calls, 900).at(-1).body.text, /Оплата размещения №1: <b>1 000 ₸<\/b>/);
  r = await (await call(dana, "POST", { action: "paid_boost", id: 1 })).json();
  assert.equal(r.state.jobs[1].boost.waiting, true);
  assert.match(sentTo(calls, 100).at(-1).body.text, /Сверяем перевод за вакансию №1/);
  assert.equal((await call(dana, "POST", { action: "paid_boost", id: 1 })).status, 400);  // второй раз: уже сверяем

  // Пакет: оплата, модератор подтверждает, Про из пакета
  r = await (await call(dana, "POST", { action: "paid_pack", count: 3 })).json();
  assert.equal(r.state.pack_waiting, true);
  const pack = env.DB.get("SELECT id FROM payments WHERE kind = 'pack'").id;
  await press(env, user(900, "Мирас"), `pay:ok:${pack}`, 5);
  env.DB.prepare("UPDATE payments SET status = 'rejected' WHERE job_id = 1").run();
  r = await (await call(dana, "POST", { action: "credit", id: 1 })).json();
  assert.match(r.message, /Тариф Про включён до \d\d\.\d\d/);
  assert.equal(r.state.credits, 2);
  assert.ok(r.state.jobs[1].pro_until);

  r = await (await call(dana, "POST", { action: "close", id: 1 })).json();
  assert.match(r.message, /закрыта/);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 1").status, "closed");
});

test("счёт на ТОО или ИП вместо перевода: в кабинете и в чате, реквизиты стираются после решения", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14",
    PACKS: "3:10000:60" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const miras = user(900, "Мирас");
  await say(env, miras, "/admin");
  const call = (auth, body) => worker.fetch(new Request("https://bot.example/api/cabinet", {
    method: "POST", headers: { Authorization: `tma ${auth}`, Origin: "https://vacante.kz", "Content-Type": "application/json" },
    body: JSON.stringify(body) }), env, ctx);
  env.DB.prepare(`INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, pro)
     VALUES (100, 'Дана', 'payment', 'almaty', 'Бариста', 'Кафе', '250 000 ₸', 0),
            (200, 'Ерлан', 'payment', 'astana', 'Грузчик', 'Склад', '300 000 ₸', 1)`).run();
  const dana = initData(env.TELEGRAM_BOT_TOKEN, { id: 100, first_name: "Дана", username: "dana_cafe" });

  // Без БИН или ИИН счёт не просим
  let res = await call(dana, { action: "invoice_post", id: 1, text: "ТОО Кафе, buh@cafe.kz" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /БИН или ИИН/);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM payments").n, 0);

  // Из кабинета: БИН с пробелами тоже БИН
  let r = await (await call(dana, { action: "invoice_post", id: 1, text: "БИН 123 456 789 012, ТОО «Кафе Дана», buh@cafe.kz" })).json();
  assert.match(r.message, /Счёт на 1 000 ₸ пришлём в рабочее время/);
  assert.deepEqual(r.state.jobs[0].pay, { amount: 1000, tariff: "basic", waiting: true, invoice: true });
  assert.equal(env.DB.get("SELECT invoice FROM payments").invoice, "БИН 123 456 789 012, ТОО «Кафе Дана», buh@cafe.kz");
  const card = sentTo(calls, 900).at(-1).body;
  assert.match(card.text, /🧾 Просят счёт на компанию:\nБИН 123 456 789 012, ТОО «Кафе Дана», buh@cafe.kz/);
  assert.match(card.text, /Выставьте счёт на 1 000 ₸, в назначении платежа «№1»/);
  assert.deepEqual(card.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["pay:ok:1", "pay:no:1"]);
  assert.match(sentTo(calls, 100).at(-1).body.text, /^🧾 Приняли\. Счёт на 1 000 ₸/);
  // Второй раз не просим: уже готовим
  assert.match((await (await call(dana, { action: "paid_post", id: 1 })).json()).error, /Счёт уже готовим/);

  // Деньги пришли: вакансия на проверку, реквизиты из базы стёрты, в карточке модератора остались
  await press(env, miras, "pay:ok:1", 5);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 1").status, "pending");
  assert.equal(env.DB.get("SELECT invoice FROM payments WHERE id = 1").invoice, "");
  const decided = calls.filter((c) => c.method === "editMessageText" && c.body.chat_id === 900).at(-1).body.text;
  assert.match(decided, /ТОО «Кафе Дана»/);
  assert.match(decided, /✅ Деньги пришли: Мирас/);

  // В чате: кнопка под реквизитами, бот ждёт реквизиты следующим сообщением
  const erlan = user(200, "Ерлан");
  await press(env, erlan, "postpay:2");
  const pay = sentTo(calls, 200).at(-1).body;
  assert.deepEqual(pay.reply_markup.inline_keyboard.map((row) => row[0].callback_data), ["postpaid:2", "postinv:2", "postedit:2", "postlater:2"]);
  await press(env, erlan, "postinv:2");
  assert.match(sentTo(calls, 200).at(-1).body.text, /Счёт на вакансию №2/);
  await say(env, erlan, "ТОО Склад, почта sklad@mail.kz");
  assert.match(sentTo(calls, 200).at(-1).body.text, /Не вижу БИН или ИИН/);
  await say(env, erlan, "ИИН 900101300123, ИП Ерланов, WhatsApp +7 701 111 22 33");
  assert.match(sentTo(calls, 200).at(-1).body.text, /Счёт на 4 000 ₸ пришлём .* вакансия уйдёт на проверку/);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 200").n, 0);
  const second = env.DB.get("SELECT id, amount, days, invoice FROM payments WHERE job_id = 2");
  assert.deepEqual({ ...second, id: undefined }, { id: undefined, amount: 4000, days: 14, invoice: "ИИН 900101300123, ИП Ерланов, WhatsApp +7 701 111 22 33" });
  // Не пришли: работодателю про счёт, а не про перевод
  await press(env, miras, `pay:no:${second.id}`, 6);
  assert.match(sentTo(calls, 200).at(-1).body.text, /^Оплата по счёту за №2 «Грузчик» к нам не поступила/);
  assert.equal(env.DB.get(`SELECT invoice FROM payments WHERE id = ${second.id}`).invoice, "");

  // Пакет по счёту из чата
  await press(env, erlan, "pack:3");
  const packScreen = calls.filter((c) => c.method === "editMessageText" && c.body.chat_id === 200).at(-1).body;
  assert.deepEqual(packScreen.reply_markup.inline_keyboard.map((row) => row[0].callback_data), ["packpaid:3", "packinv:3"]);
  await press(env, erlan, "packinv:3");
  assert.match(sentTo(calls, 200).at(-1).body.text, /Счёт на пакет «3 Про»/);
  await say(env, erlan, "БИН 123456789012 ТОО Склад sklad@mail.kz");
  assert.match(sentTo(calls, 200).at(-1).body.text, /Счёт на 10 000 ₸ .* включим пакет/);
  assert.deepEqual(env.DB.get("SELECT kind, pack, amount FROM payments WHERE invoice IS NOT NULL AND invoice != ''"), { kind: "pack", pack: 3, amount: 10000 });
});

test("вход на сайт через бота: код, подтверждение кнопкой, ключ для кабинета", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const api = (method, query = "") => worker.fetch(new Request(`https://bot.example/api/login${query}`,
    { method, headers: { Origin: "https://vacante.kz" } }), env, ctx);
  const cabinet = (auth) => worker.fetch(new Request("https://bot.example/api/cabinet",
    { headers: { Authorization: auth, Origin: "https://vacante.kz" } }), env, ctx);

  const start = await (await api("POST")).json();
  assert.match(start.code, /^[0-9a-f]{24}$/);
  assert.equal(start.link, `https://t.me/vacantekz_bot?start=login_${start.code}`);
  assert.deepEqual(await (await api("GET", `?code=${start.code}`)).json(), { pending: true });
  assert.equal((await api("GET", "?code=nope")).status, 410);

  // Бот спрашивает, человек подтверждает кнопкой
  const dana = user(100, "Дана");
  await say(env, dana, `/start login_${start.code}`);
  const ask = sentTo(calls, 100).at(-1).body;
  assert.match(ask.text, /Войти на сайт vacante.kz/);
  assert.deepEqual(ask.reply_markup.inline_keyboard[0][0], { text: "✅ Да, войти · Иә, кіру", callback_data: `login:${start.code}` });
  await press(env, dana, `login:${start.code}`, 9);
  assert.match(calls.at(-1).body.text, /Вход подтверждён/);
  // Второй раз тот же код не подтвердить, в том числе другому человеку
  await press(env, user(200, "Чужой"), `login:${start.code}`, 10);
  assert.match(calls.at(-1).body.text, /устарела/);

  const done = await (await api("GET", `?code=${start.code}`)).json();
  assert.deepEqual(done.user, { id: 100, first_name: "Дана" });
  assert.equal((await api("GET", `?code=${start.code}`)).status, 410);  // ключ выдаём один раз

  const ok = await cabinet(`session ${done.session}`);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).user.id, 100);
  const [body, mac] = done.session.split(".");
  assert.equal((await cabinet(`session ${body}.${"0".repeat(64)}`)).status, 401);
  assert.equal((await cabinet(`session ${mac}`)).status, 401);

  // Старый код не подтверждается
  const old = await (await api("POST")).json();
  await env.DB.prepare("UPDATE logins SET created_at = datetime('now', '-11 minutes') WHERE code = ?").bind(old.code).run();
  await say(env, dana, `/start login_${old.code}`);
  assert.match(sentTo(calls, 100).at(-1).body.text, /устарела/);
});

test("анкета работодателя: метка ссылки, должность кнопкой, «Я ищу работу» ведёт к вакансиям", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(120, "Асель");
  await say(env, boss, "/start post_site");
  const first = sentTo(calls, 120).at(-1).body;
  assert.ok(first.reply_markup.inline_keyboard.some((row) => row[0].callback_data === "jobseeker"));
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 120").came_from, "site");
  await say(env, user(122, "Ерлан"), "/start post_ch"); // пост для работодателей в канале
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 122").came_from, "channel");
  await press(env, boss, "jobcity:astana", 5);
  const ask = calls.at(-1).body;
  assert.match(ask.text, /Нажмите кнопку или напишите свою должность/);
  assert.deepEqual(ask.reply_markup.inline_keyboard[0][0], { text: "Официант", callback_data: "jobtitle:0" });
  await press(env, boss, "jobtitle:1", 5);
  assert.deepEqual(env.DB.get("SELECT title, step FROM jobs WHERE employer_chat = 120"), { title: "Повар", step: "salary" });
  await press(env, boss, "jobtitle:2", 5); // старая кнопка: должность уже выбрана
  assert.equal(env.DB.get("SELECT title FROM jobs WHERE employer_chat = 120").title, "Повар");

  // Соискатель по ссылке из канала о сменах: черновик убран, счётчик, кнопки к вакансиям и подписке
  const seeker = user(121, "Нурлан");
  await say(env, seeker, "/start smena_tg");
  assert.equal(env.DB.get("SELECT kind, came_from FROM jobs WHERE employer_chat = 121").kind, "shift");
  await press(env, seeker, "jobseeker", 6);
  const out = calls.at(-1).body;
  assert.match(out.text, /анкета для работодателей/);
  assert.equal(out.reply_markup.inline_keyboard[1][0].callback_data, "settings");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE employer_chat = 121").n, 0);
  assert.deepEqual(env.DB.get("SELECT came_from, n FROM role_switches"), { came_from: "tg", n: 1 });
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 121").n, 0);

  // Меню работодателя и старые ссылки тоже работают
  await say(env, user(122, "Ерлан"), "/start post_pf");
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 122").came_from, "profile");
  await say(env, user(123, "Дана"), "/start smena");
  assert.deepEqual(env.DB.get("SELECT kind, came_from FROM jobs WHERE employer_chat = 123"), { kind: "shift", came_from: "link" });
  await press(env, user(124, "Айдос"), "emp:vacancy");
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 124").came_from, "menu");
});

test("откуда пришёл работодатель: метка есть у каждой анкеты", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  let id = 200;
  // Каждый вход от нового человека: в базе остаётся его черновик с меткой
  const cameFrom = async (enter) => {
    const boss = user(++id, "Дана");
    await enter(boss);
    return env.DB.get("SELECT kind, came_from FROM jobs WHERE employer_chat = ?", boss.id);
  };
  const start = (text) => cameFrom((boss) => say(env, boss, text));

  // Команды и кнопки внутри бота
  assert.deepEqual(await start("/vacancy"), { kind: "vacancy", came_from: "cmd" });
  assert.deepEqual(await start("/smena@vacantekz_bot"), { kind: "shift", came_from: "cmd" });
  assert.deepEqual(await cameFrom((boss) => press(env, boss, "emp:shift")), { kind: "shift", came_from: "menu" });
  // Ссылки: без метки, с прежними метками и с новой, которой в коде нет
  assert.deepEqual(await start("/start post"), { kind: "vacancy", came_from: "link" });
  assert.deepEqual(await start("/start smena_land"), { kind: "shift", came_from: "land" });
  assert.deepEqual(await start("/start smena_app"), { kind: "shift", came_from: "app" });
  assert.deepEqual(await start("/start post_pf"), { kind: "vacancy", came_from: "profile" });
  assert.deepEqual(await start("/start post_insta"), { kind: "vacancy", came_from: "insta" });
  assert.deepEqual(await start("/start smena_constructor"), { kind: "shift", came_from: "constructor" });
  // Метка длиннее 12 букв и имена входов не по ссылке: просто ссылка
  assert.deepEqual(await start("/start post_abcdefghijklm"), { kind: "vacancy", came_from: "link" });
  for (const inner of ["cmd", "web", "menu"]) {
    assert.deepEqual(await start(`/start post_${inner}`), { kind: "vacancy", came_from: "link" });
  }
  // И ведёт себя ссылка с меткой menu как ссылка: перед первым вопросом рассказ о размещении, которого нет у кнопки меню
  assert.match(sentTo(calls, id).at(-1).body.text, /^<b>Пришлите объявление одним сообщением<\/b>.*\n\nВакансия выйдет/s);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE came_from IS NULL OR came_from = ''").n, 0);

  // «Я ищу работу» считается с той же меткой, что у черновика
  const seeker = user(299, "Нурлан");
  await say(env, seeker, "/vacancy");
  await press(env, seeker, "jobseeker", 3);
  assert.deepEqual(env.DB.get("SELECT came_from, n FROM role_switches"), { came_from: "cmd", n: 1 });
});

// Черновик или вакансия, ждущая оплаты, сразу в базе: время в UTC, как пишет SQLite (по Казахстану +5)
async function putJob(env, fields) {
  const row = { kind: "vacancy", status: "draft", step: "title", city: "almaty", came_from: "cmd",
    updated_at: "2026-11-20 05:00:00", created_at: "2026-11-20 05:00:00", ...fields };
  const keys = Object.keys(row);
  const { meta } = await env.DB.prepare(`INSERT INTO jobs (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .bind(...keys.map((k) => row[k])).run();
  return meta.last_row_id;
}
const utc = (s) => new Date(`${s}Z`);
const nudgeStats = (env) => env.DB.prepare("SELECT stage, touch, action, n FROM nudges ORDER BY day, stage, touch, action").all()
  .then((r) => r.results.map((x) => `${x.stage}:${x.touch}:${x.action}=${x.n}`).join(" "));

test("незаконченная вакансия: через час, через сутки, через 3 и 7 дней, только днём и потом всё", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(130, "Жанар");
  await say(env, boss, "/start post");
  await press(env, boss, "jobcity:almaty", 7);
  // Анкета брошена 20-го в 10:00 по Казахстану (05:00 UTC)
  env.DB.prepare("UPDATE jobs SET updated_at = '2026-11-20 05:00:00', created_at = '2026-11-20 05:00:00'").run();
  const id = env.DB.get("SELECT id FROM jobs WHERE employer_chat = 130").id;
  const text = () => sentTo(calls, 130).at(-1).body.text;
  const count = () => sentTo(calls, 130).length;
  const before = count();

  assert.equal(await nudgeDrafts(env, utc("2026-11-20T05:30:00")), 0); // меньше часа
  assert.equal(await nudgeDrafts(env, utc("2026-11-20T20:00:00")), 0); // ночь
  assert.equal(await nudgeDrafts(env, utc("2026-11-20T06:25:00")), 1);
  assert.equal(await nudgeDrafts(env, utc("2026-11-20T07:25:00")), 0); // в тот же день второго нет
  assert.match(text(), /^Вы начали размещать вакансию, но не закончили. Осталось 6 из 7 вопросов/);
  assert.deepEqual(sentTo(calls, 130).at(-1).body.reply_markup.inline_keyboard,
    [[{ text: "▶️ Продолжить", callback_data: `nudge:go:${id}:0` }, { text: "Не нужно", callback_data: `nudge:drop:${id}:0` }]]);

  // Второе — через сутки в тот же час
  assert.equal(await nudgeDrafts(env, utc("2026-11-21T04:25:00")), 0);
  assert.equal(await nudgeDrafts(env, utc("2026-11-21T05:25:00")), 1);
  assert.match(text(), /^Недавно вы начали.*Если есть готовый текст объявления, пришлите его целиком/s);
  // Третье — ещё через двое суток, с тем, где выйдет вакансия
  assert.equal(await nudgeDrafts(env, utc("2026-11-22T05:25:00")), 0);
  assert.equal(await nudgeDrafts(env, utc("2026-11-23T04:25:00")), 1);
  assert.match(text(), /Вакансия выйдет на vacante.kz.*Продолжим с того же места\?$/s);
  // Четвёртое и последнее — через неделю после первого
  assert.equal(await nudgeDrafts(env, utc("2026-11-26T05:25:00")), 0);
  assert.equal(await nudgeDrafts(env, utc("2026-11-27T03:25:00")), 0); // пора, но 8:25 по Казахстану — ждём девяти
  assert.equal(await nudgeDrafts(env, utc("2026-11-27T04:25:00")), 1);
  assert.match(text(), /Это последнее напоминание, дальше писать не буду.$/);
  assert.equal(await nudgeDrafts(env, utc("2026-11-29T06:25:00")), 0);
  assert.equal(count() - before, 4);
  assert.equal(await nudgeStats(env), "form:0:sent=1 form:1:sent=1 form:2:sent=1 form:3:sent=1");

  // «Продолжить» возвращает на тот же вопрос и считается
  await say(env, boss, "/myjobs");
  await press(env, boss, `nudge:go:${id}:3`, 8);
  assert.match(calls.at(-1).body.text, /Вопрос 2 из 7<\/i>\nКого ищете/);
  await say(env, boss, "Бариста");
  assert.equal(env.DB.get("SELECT title FROM jobs WHERE id = ?", id).title, "Бариста");
  await press(env, user(999, "Чужой"), `nudge:go:${id}:3`, 8);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 999").n, 0);
  await press(env, boss, `nudge:drop:${id}:3`, 8);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE id = ?", id).n, 0);
  assert.match(await nudgeStats(env), /form:3:sent=1 form:3:drop=1 form:3:go=1$/);
  // Кнопки прежнего напоминания тоже работают
  await press(env, boss, `jobresume:${id}`, 8);
  assert.equal(calls.at(-1).body.text, "Анкета уже закрыта. Новая вакансия: /vacancy");
});

test("незаконченная вакансия: ответил после напоминания — отсчёт заново, ничего не ответил — одно напоминание", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const busy = await putJob(env, { employer_chat: 140, title: "Повар", step: "company" });
  const empty = await putJob(env, { employer_chat: 141, step: "city", city: null });
  assert.equal(await nudgeDrafts(env, utc("2026-11-20T06:25:00")), 1); // пустой — только через три часа
  assert.equal(await nudgeDrafts(env, utc("2026-11-20T08:25:00")), 1);
  assert.match(sentTo(calls, 141)[0].body.text, /^Вы открыли размещение, но не начали. <b>Есть готовое объявление\?<\/b>.*PDF, Word или фото/);
  assert.equal(sentTo(calls, 141)[0].body.reply_markup.inline_keyboard[0][0].text, "▶️ Начать");
  assert.equal(await nudgeDrafts(env, utc("2026-11-23T08:25:00")), 1); // пустому больше не пишем, второму — по расписанию
  assert.equal(sentTo(calls, 141).length, 1);

  // После двух напоминаний ответил на вопрос в 12:00 24-го: третье — через двое суток после ответа, а не после напоминания
  env.DB.prepare("UPDATE jobs SET updated_at = '2026-11-24 07:00:00', step = 'salary', company = 'Арман' WHERE id = ?").bind(busy).run();
  assert.equal(await nudgeDrafts(env, utc("2026-11-25T08:25:00")), 0);
  assert.equal(await nudgeDrafts(env, utc("2026-11-26T05:25:00")), 0);
  assert.equal(await nudgeDrafts(env, utc("2026-11-26T06:25:00")), 1);
  assert.match(sentTo(calls, 140).at(-1).body.text, /«Повар», но не закончили. Осталось 5 из 7 вопросов.*Вакансия выйдет/s);
  assert.equal(env.DB.get("SELECT nudged FROM jobs WHERE id = ?", busy).nudged, 3);
  assert.equal(empty > 0, true);
});

test("незаконченная вакансия: заполнена, не оплачена, с сайта; модераторам, заблокировавшим и старым не пишем", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000" };
  const calls = [];
  const tgFetch = fakeFetch(calls);
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/sendMessage") && JSON.parse(init.body).chat_id === 155) {
      calls.push({ method: "blocked" });
      return Response.json({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }, { status: 403 });
    }
    return tgFetch(url, init);
  };
  const full = { title: "Повар", company: "Арман", salary: "15 000 ₸ за смену", schedule: "", address: "", details: "", step: null };
  const site = await putJob(env, { ...full, employer_chat: 150, came_from: "web_site_header" });
  const unpaid = await putJob(env, { ...full, employer_chat: 151, status: "payment" });
  const checking = await putJob(env, { ...full, employer_chat: 152, status: "payment" });
  env.DB.prepare("INSERT INTO payments (job_id, employer_chat, amount, days, kind) VALUES (?, 152, 1000, 0, 'post')").bind(checking).run();
  await putJob(env, { employer_chat: 153, title: "Тест" });
  env.DB.prepare("INSERT INTO admins (chat_id) VALUES (153)").run();
  await putJob(env, { employer_chat: 154, title: "Давно", updated_at: "2026-11-05 05:00:00" });
  await putJob(env, { employer_chat: 155, title: "Блок" });
  // У одного работодателя две вакансии ждут оплаты: напоминание одно
  await putJob(env, { ...full, employer_chat: 151, status: "payment", title: "Официант" });

  assert.equal(await nudgeDrafts(env, utc("2026-11-20T06:25:00")), 2);
  const card = sentTo(calls, 150)[0].body;
  assert.match(card.text, /^Вы заполнили вакансию «Повар», осталось проверить карточку и отправить/);
  const [[siteButton], [go, drop]] = card.reply_markup.inline_keyboard;
  assert.equal(siteButton.text, "🌐 Продолжить на сайте");
  assert.match(siteButton.url, /^https:\/\/vacante.kz\/app\/\?tab=post&from=nudge&utm_source=telegram&utm_medium=bot&utm_campaign=nudge&utm_content=almaty$/);
  assert.deepEqual([go.text, drop.callback_data], ["👀 Проверить и отправить", `nudge:drop:${site}:0`]);
  const pay = sentTo(calls, 151);
  assert.equal(pay.length, 1);
  assert.match(pay[0].body.text, /^Вы выбрали тариф для «Повар» №\d+, но оплата не пришла. 1 000 ₸ на Kaspi/);
  assert.equal(pay[0].body.reply_markup.inline_keyboard[0][0].text, "💳 Оплатить 1 000 ₸");
  for (const chat of [152, 153, 154]) assert.equal(sentTo(calls, chat).length, 0, `чат ${chat}`);
  // Заблокировал бота: больше не пробуем
  assert.equal(calls.filter((c) => c.method === "blocked").length, 1);
  assert.equal(env.DB.get("SELECT nudged FROM jobs WHERE employer_chat = 155").nudged, 4);
  assert.equal(await nudgeStats(env), "form:0:blocked=1 payment:0:sent=1 preview:0:sent=1");

  // Вторая вакансия того же работодателя — не раньше чем через сутки после первого напоминания
  assert.equal(await nudgeDrafts(env, utc("2026-11-20T09:25:00")), 0);
  // Кнопки: «Оплатить» показывает реквизиты, «Не нужно» закрывает вакансию
  await press(env, user(151, "Бек"), `nudge:go:${unpaid}:0`, 5);
  assert.match(calls.at(-1).body.text, /Как оплатить: переведите <b>1 000 ₸<\/b> на Kaspi/);
  await press(env, user(151, "Бек"), `nudge:drop:${unpaid}:0`, 5);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", unpaid).status, "closed");
  assert.match(calls.at(-1).body.text, /^Хорошо, закрыл вакансию №\d+/);
  // «Проверить и отправить» открывает карточку
  await press(env, user(150, "Асель"), `nudge:go:${site}:0`, 6);
  assert.match(calls.at(-1).body.text, /Проверьте вакансию/);
});

test("нажал «Отменить» в начатой анкете: черновик остаётся, одно сообщение часов через 12, «Продолжить» возвращает", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(160, "Пекарня");
  await say(env, boss, "/smena");
  await press(env, boss, "jobcity:almaty", 7);
  await say(env, boss, "Кассир");
  await press(env, boss, "jobcancel", 7);
  assert.equal(calls.at(-1).body.text, "Отменили. Разместить вакансию заново: /vacancy");
  const row = () => env.DB.get("SELECT id, status, step, title, cancelled_at, nudged FROM jobs WHERE employer_chat = 160");
  const { id } = row();
  assert.deepEqual([row().status, row().step, row().title, !!row().cancelled_at], ["draft", "shift_date", "Кассир", true]);
  // Диалог закрыт: текст больше не ответ на вопрос анкеты
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 160").n, 0);

  // Отменил в 23:20 по Казахстану: ночью и утром рано, в 11:25 (через 12 часов) — одно сообщение
  env.DB.prepare("UPDATE jobs SET updated_at = '2026-11-20 18:20:00', cancelled_at = '2026-11-20 18:20:00' WHERE id = ?").bind(id).run();
  assert.equal(await nudgeDrafts(env, utc("2026-11-21T04:25:00")), 0);
  assert.equal(await nudgeDrafts(env, utc("2026-11-21T06:25:00")), 1);
  const card = sentTo(calls, 160).at(-1).body;
  assert.match(card.text, /^Вы начали размещать смену «Кассир» и нажали «Отменить». Что-то не получилось.*ответит менеджер.*продолжим с того же места.$/s);
  assert.deepEqual(card.reply_markup.inline_keyboard,
    [[{ text: "▶️ Продолжить", callback_data: `nudge:go:${id}:0` }, { text: "Не нужно", callback_data: `nudge:drop:${id}:0` }]]);
  // Больше не пишем
  for (const at of ["2026-11-22T06:25:00", "2026-11-24T06:25:00", "2026-11-28T06:25:00"]) assert.equal(await nudgeDrafts(env, utc(at)), 0);

  // «Продолжить»: тот же вопрос, отметка снята, дальше обычный черновик
  await press(env, boss, `nudge:go:${id}:0`, 9);
  assert.match(calls.at(-1).body.text, /Вопрос 3 из \d+<\/i>\nКогда смена\?/);
  assert.equal(row().cancelled_at, null);
  const tomorrow = (await import("../src/shift.js")).localDay(new Date(), 1);
  await press(env, boss, `jobdate:${tomorrow}`, 9);
  assert.deepEqual(env.DB.get("SELECT shift_date, step FROM jobs WHERE id = ?", id), { shift_date: tomorrow, step: "shift_start" });
  assert.equal(await nudgeStats(env), "cancelled:0:sent=1 cancelled:0:go=1");

  // Пустую анкету «Отменить» по-прежнему удаляет; новая анкета убирает и отменённую
  await say(env, user(161, "Дана"), "/vacancy");
  await press(env, user(161, "Дана"), "jobcancel");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE employer_chat = 161").n, 0);
  await press(env, boss, "jobcancel", 9);
  await say(env, boss, "/vacancy");
  assert.deepEqual(env.DB.get("SELECT COUNT(*) AS n, kind, cancelled_at FROM jobs WHERE employer_chat = 160"), { n: 1, kind: "vacancy", cancelled_at: null });
});

test("анкета с одного шага: объявление одной строкой, вопросы по кнопке, приветствие и вопрос", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(150, "Ержан");
  await say(env, boss, "/vacancy");
  const first = sentTo(calls, 150).at(-1).body;
  assert.match(first.text, /^<b>Пришлите объявление одним сообщением<\/b>/);
  assert.deepEqual(first.reply_markup.inline_keyboard.map((row) => row[0].callback_data), ["jobask", "jobseeker", "jobcancel"]);

  // Одна строка без запятых: город, должность и оплата — в свои поля, дальше только недостающее
  await say(env, boss, "Нужен повар Астана 250 000 тг");
  assert.deepEqual(env.DB.get("SELECT city, title, salary, step, filled FROM jobs WHERE employer_chat = 150"),
    { city: "astana", title: "Повар", salary: "250 000 тг", step: "schedule", filled: "line" });
  assert.match(sentTo(calls, 150).at(-1).body.text, /^✍️ Взял из сообщения: город, должность, оплату\.[\s\S]*Какой график/);

  // Одна должность — тоже ответ: дальше спросит город
  const cook = user(151, "Айгуль");
  await say(env, cook, "/vacancy");
  await say(env, cook, "Здравствуйте!");
  assert.match(sentTo(calls, 151).at(-1).body.text, /^Не понял, кого вы ищете/);
  await say(env, cook, "Грузчик на склад");
  assert.deepEqual(env.DB.get("SELECT city, title, step FROM jobs WHERE employer_chat = 151"), { city: null, title: "Грузчик на склад", step: "city" });
  assert.match(sentTo(calls, 151).at(-1).body.text, /В каком городе работа/);

  // Соискатель в анкете работодателя
  const seeker = user(152, "Нурлан");
  await say(env, seeker, "/vacancy");
  await say(env, seeker, "Ищу работу грузчиком");
  assert.match(sentTo(calls, 152).at(-1).body.text, /Похоже, вы ищете работу/);
  assert.equal(env.DB.get("SELECT title FROM jobs WHERE employer_chat = 152").title, null);

  // «По вопросам»: первый экран меняется на вопрос о городе, дальше всё как раньше
  const hr = user(153, "Дина");
  await say(env, hr, "/vacancy");
  await press(env, hr, "jobask", 7);
  assert.equal(calls.at(-1).method, "editMessageText");
  assert.match(calls.at(-1).body.text, /Вопрос 1 из 7<\/i>\nВ каком городе работа/);
  await say(env, hr, "абв");
  assert.equal(sentTo(calls, 153).at(-1).body.text, "Выберите город кнопкой.");
  await say(env, hr, "в Шымкенте");
  assert.deepEqual(env.DB.get("SELECT city, step, filled FROM jobs WHERE employer_chat = 153"), { city: "shymkent", step: "title", filled: "ask" });
});

test("быстрое размещение: текст в чат, ссылка на hh, город словами и вставка из кабинета", async () => {
  const env = fakeEnv();
  const calls = [];
  const tgFetch = fakeFetch(calls);
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://api.hh.ru/vacancies/777") {
      calls.push({ method: "hh", headers: init.headers });
      return Response.json({ name: "Кассир", employer: { name: "Магнум" }, area: { name: "Шымкент" },
        salary: { from: 230000, currency: "KZT" }, description: "<p>Работа на кассе</p>" });
    }
    if (String(url).startsWith("https://api.hh.ru/")) return new Response("nope", { status: 404 });
    return tgFetch(url, init);
  };
  const boss = user(140, "Самал");
  await say(env, boss, "/start post_site");
  assert.match(sentTo(calls, 140).at(-1).body.text, /Пришлите объявление одним сообщением<\/b>.*ссылка на hh\.kz/s);
  await say(env, boss, "Требуется повар в кафе «Арман»\nЗарплата: 15 000 тг за смену\nАлматы, мкр Самал-2\nПитание");
  const after = sentTo(calls, 140).at(-1).body.text;
  assert.match(after, /Заполнил анкету из вашего текста/);
  assert.match(after, /Проверьте вакансию/); // всё нашлось: сразу предпросмотр
  assert.match(after, /✨ Поправили оформление: название, зарплата/);  // tidy.js сразу в черновике
  assert.deepEqual(env.DB.get("SELECT city, title, company, salary, schedule, step FROM jobs WHERE employer_chat = 140"),
    { city: "almaty", title: "Повар", company: "Кафе «Арман»", salary: "15 000 ₸ за смену", schedule: "", step: null });

  // Ссылка на hh: берём из официального API, спрашиваем только недостающее
  const hr = user(141, "Ерке");
  await say(env, hr, "/vacancy");
  await say(env, hr, "https://shymkent.hh.kz/vacancy/777");
  assert.equal(calls.find((c) => c.method === "hh").headers["HH-User-Agent"], "vacante.kz/1.0 (bot)");
  assert.deepEqual(env.DB.get("SELECT city, title, company, salary, details, step FROM jobs WHERE employer_chat = 141"),
    { city: "shymkent", title: "Кассир", company: "Магнум", salary: "от 230 000 ₸ в месяц", details: "Работа на кассе", step: null });
  await say(env, hr, "/vacancy");
  await say(env, hr, "https://hh.kz/vacancy/404");
  assert.match(sentTo(calls, 141).at(-1).body.text, /Не получилось открыть ссылку/);
  await say(env, hr, "https://www.olx.kz/d/obyavlenie/x");
  assert.match(sentTo(calls, 141).at(-1).body.text, /Эту ссылку открыть не могу/);
  await say(env, hr, "в Астане");
  assert.match(sentTo(calls, 141).at(-1).body.text, /Кого ищете/);
  // Длинная должность на вопросе «Кого ищете?» — обычный ответ
  await say(env, hr, "Продавец-консультант в магазин строительных материалов и инструментов");
  assert.deepEqual(env.DB.get("SELECT title, step FROM jobs WHERE employer_chat = 141"),
    { title: "Продавец-консультант в магазин строительных материалов и инструментов", step: "salary" });

  // Кабинет в приложении: вставка уходит в бот, недостающее спросит чат
  const call = (body) => worker.fetch(new Request("https://bot.example/api/cabinet", {
    method: "POST", headers: { Authorization: `tma ${initData(env.TELEGRAM_BOT_TOKEN, { id: 142, first_name: "Алия" })}`,
      Origin: "https://vacante.kz", "Content-Type": "application/json" }, body: JSON.stringify(body) }), env, ctx);
  const short = await (await call({ action: "paste", text: "повар" })).json();
  assert.match(short.error, /Вставьте текст вакансии/);
  // Неудачная вставка не трогает начатую в боте анкету
  await say(env, user(142, "Алия"), "/vacancy");
  await press(env, user(142, "Алия"), "jobcity:astana", 9);
  const bad = await (await call({ action: "paste", text: "https://www.olx.kz/d/obyavlenie/vakansiya" })).json();
  assert.match(bad.error, /Эту ссылку открыть не могу/);
  assert.deepEqual(env.DB.get("SELECT city, step FROM jobs WHERE employer_chat = 142"), { city: "astana", step: "title" });
  assert.equal(env.DB.get("SELECT mode FROM dialogs WHERE chat_id = 142").mode, "post");
  const ok = await (await call({ action: "paste", text: "Нужен грузчик на склад\nОплата 10 000 тг в день\nг. Караганда" })).json();
  assert.match(ok.message, /проверьте её в чате с ботом/);
  assert.deepEqual(env.DB.get("SELECT city, title, salary, came_from, step FROM jobs WHERE employer_chat = 142"),
    { city: "karaganda", title: "Грузчик на склад", salary: "10 000 тг в день", came_from: "app", step: "company" });
  assert.match(sentTo(calls, 142).at(-1).body.text, /Заполнил анкету[\s\S]*как называется заведение/);
  await say(env, user(142, "Алия"), "Склад «Восток»");
  assert.match(sentTo(calls, 142).at(-1).body.text, /Проверьте вакансию/);
});

test("объявление файлом или фото: сервер достаёт текст, бот заполняет анкету; чужой файл и сбой — подсказка", async () => {
  const env = fakeEnv();
  const calls = [];
  const tgFetch = fakeFetch(calls);
  const texts = {
    "photo-big": "ТРЕБУЕТСЯ ПОВАР!\nКафе «Достар», г. Алматы\nЗарплата: от 250 000 тг в месяц\nГрафик: 2/2 с 10:00 до 22:00\n" +
      "Адрес: ул. Сатпаева, 30\nБесплатное питание\nЗвоните: +7 701 123 45 67 t.me/dostar_cafe/15",
    "pdf-1": "Вакансия: бариста\nЗарплата 12 000 тг за смену",
  };
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://api.vacante.kz/internal/extract") {
      const body = JSON.parse(init.body);
      calls.push({ method: "extract", auth: init.headers.authorization, body });
      if (body.file_id === "broken") return Response.json({ error: "Не получилось прочитать текст на фото. Пришлите фото чётче или вставьте текст сообщением." }, { status: 422 });
      if (body.file_id === "down") return new Response("bad gateway", { status: 502 });
      return Response.json({ text: texts[body.file_id] ?? "" });
    }
    return tgFetch(url, init);
  };
  const send = (from, message) => post(env, { message: { chat: { id: from.id, type: "private" }, from, ...message } });
  const boss = user(150, "Ерлан");
  await say(env, boss, "/vacancy");
  // Фото: берём самый крупный размер, ссылку в распознанном тексте не открываем
  await send(boss, { photo: [{ file_id: "photo-small", file_size: 2000 }, { file_id: "photo-big", file_size: 90_000 }] });
  const ask = calls.find((c) => c.method === "extract");
  assert.deepEqual(ask.body, { file_id: "photo-big", mime: "image/jpeg", name: "" });
  assert.match(ask.auth, /^Bearer [0-9a-f]{64}$/);
  assert.ok(calls.some((c) => c.method === "sendChatAction" && c.body.chat_id === 150));
  const after = sentTo(calls, 150).at(-1).body.text;
  assert.match(after, /📄 Заполнил анкету из вашего файла/);
  assert.match(after, /Проверьте вакансию/);
  assert.deepEqual(env.DB.get("SELECT city, title, company, salary, schedule, address, step FROM jobs WHERE employer_chat = 150"),
    { city: "almaty", title: "Повар", company: "Кафе «Достар»", salary: "от 250 000 ₸ в месяц", schedule: "2/2 10:00–22:00",
      address: "ул. Сатпаева, 30", step: null });

  // PDF на середине анкеты: город уже выбран, дальше спросит только недостающее
  const hr = user(151, "Ая");
  await say(env, hr, "/vacancy");
  await press(env, hr, "jobcity:astana", 7);
  await send(hr, { document: { file_id: "pdf-1", file_name: "vakansiya.pdf", mime_type: "application/pdf", file_size: 50_000 } });
  assert.deepEqual(env.DB.get("SELECT city, title, salary, step FROM jobs WHERE employer_chat = 151"),
    { city: "astana", title: "Бариста", salary: "12 000 тг за смену", step: "company" });
  assert.match(sentTo(calls, 151).at(-1).body.text, /Заполнил анкету из вашего файла[\s\S]*как называется заведение/);

  // Старый .doc, слишком большой файл, ошибка распознавания и недоступный сервер: подсказка, анкета на месте
  const extracts = () => calls.filter((c) => c.method === "extract").length;
  const before = extracts();
  await send(hr, { document: { file_id: "doc-1", file_name: "вакансия.doc", mime_type: "application/msword", file_size: 30_000 } });
  assert.match(sentTo(calls, 151).at(-1).body.text, /Такой файл не прочитать\. Пришлите PDF, Word \(\.docx\)/);
  await send(hr, { document: { file_id: "big-1", file_name: "scan.pdf", mime_type: "application/pdf", file_size: 20_000_000 } });
  assert.match(sentTo(calls, 151).at(-1).body.text, /до 8 МБ/);
  assert.equal(extracts(), before);  // такие файлы на сервер не отправляем
  await send(hr, { photo: [{ file_id: "broken", file_size: 1000 }] });
  assert.match(sentTo(calls, 151).at(-1).body.text, /Пришлите фото чётче/);
  await send(hr, { photo: [{ file_id: "down", file_size: 1000 }] });
  assert.match(sentTo(calls, 151).at(-1).body.text, /Не получилось прочитать файл\. Вставьте текст/);
  await send(hr, { photo: [{ file_id: "empty", file_size: 1000 }] });
  assert.match(sentTo(calls, 151).at(-1).body.text, /Не получилось прочитать файл/);
  assert.equal(env.DB.get("SELECT step FROM jobs WHERE employer_chat = 151").step, "company");
  await say(env, hr, "Кофейня «Зерно»");
  assert.equal(env.DB.get("SELECT company, step FROM jobs WHERE employer_chat = 151").company, "Кофейня «Зерно»");

  // Фото без анкеты — обычная подсказка бота, на сервер не уходит
  const n = extracts();
  await send(user(152, "Гость"), { photo: [{ file_id: "photo-big", file_size: 1000 }] });
  assert.equal(extracts(), n);
});

test("форма на сайте: разбор текста, черновик, отправка только с оплатой, агент оформляет до оплаты", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14",
    PACKS: "3:10000:60" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  await say(env, user(900, "Мирас"), "/admin");
  const api = (path, auth, body) => worker.fetch(new Request(`https://bot.example${path}`, {
    method: body ? "POST" : "GET",
    headers: { Origin: "https://vacante.kz", ...(auth ? { Authorization: `tma ${auth}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined }), env, ctx).then(async (r) => ({ status: r.status, cors: r.headers.get("Access-Control-Allow-Origin"), ...(await r.json()) }));

  // Открытая часть: тарифы и разбор вставленного текста уже с поправленным оформлением
  const info = await api("/api/post");
  assert.equal(info.cors, "https://vacante.kz");
  assert.deepEqual(info.tariffs, { post: 1000, pro: 4000, days: 14, packs: [{ count: 3, price: 10000, days: 60 }] });
  assert.equal(info.cities[0][0], "almaty");
  const parsed = await api("/api/post", null, { action: "parse", text: "ТРЕБУЕТСЯ ОФИЦИАНТ\nКафе \"Зерно\"\nЗарплата: 250000тг\nГрафик: с 10 до 22\nАстана" });
  // Всё разобрано по полям: в «Подробнее» те же строки не повторяются
  assert.deepEqual(parsed.fields, { city: "astana", title: "Официант", company: "Кафе «Зерно»", salary: "250 000 ₸", schedule: "10:00–22:00" });
  const tidy = await api("/api/post", null, { action: "tidy", fields: { title: "повар!!!", salary: "200-300 тыс", city: "мимо" } });
  assert.deepEqual(tidy.fields, { title: "Повар", salary: "200 000–300 000 ₸" });
  assert.deepEqual(tidy.changed_names, ["должность", "зарплата"]);

  // Черновик: сохраняется по полям, без входа нельзя
  const dana = initData(env.TELEGRAM_BOT_TOKEN, { id: 100, first_name: "Дана", username: "dana_cafe" });
  assert.equal((await api("/api/cabinet", null, { action: "save", fields: {} })).status, 401);
  let r = await api("/api/cabinet", dana, { action: "save", fields: { city: "almaty", title: "Повар" }, from: "site_header" });
  assert.equal(r.state.draft.title, "Повар");
  assert.deepEqual(env.DB.get("SELECT status, step, came_from, employer_name FROM jobs"),
    { status: "draft", step: "salary", came_from: "web_site_header", employer_name: "Дана (@dana_cafe)" });
  // Не всё заполнено: не отправляем. Компания необязательна (с 14.12, «Частное лицо»)
  r = await api("/api/cabinet", dana, { action: "submit", fields: { city: "almaty", title: "Повар" }, tariff: "basic" });
  assert.equal(r.status, 400);
  assert.match(r.error, /Заполните: зарплата$/);
  // «Без оплаты» работодателю нельзя
  const full = { city: "almaty", title: "повар", company: "кафе \"Арман\"", salary: "300000 тг", schedule: "с 9 до 21", address: "", details: "" };
  r = await api("/api/cabinet", dana, { action: "submit", fields: full, tariff: "free" });
  assert.match(r.error, /только модераторы/);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "draft");
  // Соискатель в форме работодателя: до оплаты не доходит, вакансия остаётся черновиком
  r = await api("/api/cabinet", dana, { action: "submit", fields: { ...full, title: "Работу", details: "Минивэн, ИЩУ РАБОТУ" }, tariff: "basic" });
  assert.equal(r.status, 400);
  assert.match(r.error, /вы сами ищете работу[\s\S]*vacante\.kz\/app/);
  assert.equal(env.DB.get("SELECT status FROM jobs").status, "draft");
  // Базовый: ждёт оплаты, модераторам ничего, в чат реквизиты с «Я оплатил»
  const before = sentTo(calls, 900).length;
  r = await api("/api/cabinet", dana, { action: "submit", fields: full, tariff: "basic" });
  assert.equal(r.outcome, "payment");
  assert.deepEqual(env.DB.get("SELECT status, step, title, company, salary, schedule FROM jobs"),
    { status: "payment", step: null, title: "Повар", company: "Кафе «Арман»", salary: "300 000 ₸", schedule: "09:00–21:00" });
  assert.equal(sentTo(calls, 900).length, before);
  assert.match(sentTo(calls, 100).at(-1).body.text, /переведите <b>1 000 ₸<\/b>/);
  assert.equal(r.state.jobs[0].pay.amount, 1000);
  assert.equal(r.state.draft, null);

  // Агент-модератор оформляет, пока ждёт оплаты, но опубликовать не может
  let res = await (await moderateApi(env, [{ id: 1, verdict: "approve", fields: { title: "Повар" } }])).json();
  assert.match(res.results[0].result, /^skipped: ждёт оплаты/);
  res = await (await moderateApi(env, [{ id: 1, verdict: "edit", fields: { details: "Питание и развозка." } }])).json();
  assert.equal(res.results[0].result, "edited");
  assert.deepEqual(env.DB.get("SELECT status, details, reviewed_at IS NOT NULL AS r FROM jobs"), { status: "payment", details: "Питание и развозка.", r: 1 });
  // Деньги пришли: снова в очередь агента на решение
  await api("/api/cabinet", dana, { action: "paid_post", id: 1 });
  await press(env, user(900, "Мирас"), "pay:ok:1", 70);
  assert.deepEqual(env.DB.get("SELECT status, reviewed_at FROM jobs"), { status: "pending", reviewed_at: null });

  // Модератор с сайта: тарифы видит, без оплаты только отдельно
  const miras = initData(env.TELEGRAM_BOT_TOKEN, { id: 900, first_name: "Мирас" });
  r = await api("/api/cabinet", miras);
  assert.ok(r.admin && r.tariffs.post === 1000);
  r = await api("/api/cabinet", miras, { action: "submit", fields: { ...full, title: "Бариста" }, tariff: "free" });
  assert.equal(r.outcome, "pending");
});

test("та же вакансия дважды (№84 и №85, 11.12.2026): «Изменить» на оплате, вопрос о дубле, вторая оплата в карточке", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const admin = user(900, "Мирас");
  await say(env, admin, "/admin");
  const api = (auth, body) => worker.fetch(new Request("https://bot.example/api/cabinet", {
    method: "POST",
    headers: { Origin: "https://vacante.kz", Authorization: `tma ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify(body) }), env, ctx).then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const aliya = initData(env.TELEGRAM_BOT_TOKEN, { id: 160, first_name: "Алия" });

  // Подсказки к карточке: описание обрывается на «...», в «Компании» ФИО
  const tidy = await worker.fetch(new Request("https://bot.example/api/post", { method: "POST", headers: { Origin: "https://vacante.kz" },
    body: JSON.stringify({ action: "tidy", fields: { title: "Мастер ногтевого сервиса", company: "Ситкалиев А.К", details: "Маникюр и педикюр, работа с длиной..." } }) }), env, ctx)
    .then((r) => r.json());
  assert.deepEqual(tidy.hints, ["details_cut", "company_person"]);

  // Первая вакансия ушла на оплату
  const first = { city: "astana", title: "Мастер ногтевого сервиса", company: "Ситкалиев А.К", salary: "300000-500000", schedule: "2/2",
    address: "ул. Сыганак, 32", details: "" };
  let r = await api(aliya, { action: "submit", fields: first, tariff: "basic", from: "miniapp" });
  assert.equal(r.outcome, "payment");
  assert.equal(r.submitted, 1);
  // Вторая с того же адреса: бот не ставит её на оплату, а спрашивает, та же ли это
  const second = { ...first, title: "Нейл-мастер, лэшмейкер", company: "La Mama Beauty Spa", salary: "400000", schedule: "10:00–19:00" };
  r = await api(aliya, { action: "submit", fields: second, tariff: "basic", from: "miniapp" });
  assert.deepEqual(r.duplicate, { id: 1, title: "Мастер ногтевого сервиса", waiting: true, paid: false, replace: true });
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 2").status, "draft");
  // «Заменить №1 этой»: первая закрыта, платить только за вторую
  r = await api(aliya, { action: "submit", fields: second, tariff: "basic", dup: 1, from: "miniapp" });
  assert.equal(r.outcome, "payment");
  assert.deepEqual((await env.DB.prepare("SELECT id, status FROM jobs ORDER BY id").all()).results,
    [{ id: 1, status: "closed" }, { id: 2, status: "payment" }]);

  // «Изменить вакансию» после отправки: снова черновик под тем же номером, правка и отправка без вопроса о дубле
  r = await api(aliya, { action: "unsubmit", id: 2 });
  assert.equal(r.draft.id, 2);
  assert.equal(r.draft.company, "La Mama Beauty Spa");
  assert.deepEqual(env.DB.get("SELECT status, step, pro FROM jobs WHERE id = 2"), { status: "draft", step: null, pro: 0 });
  assert.match(sentTo(calls, 160).at(-1).body.text, /№2 снова в черновике, номер тот же/);
  r = await api(aliya, { action: "save", fields: { ...second, details: "Обучение за счёт салона." }, draft_id: 2, from: "miniapp" });
  assert.equal(env.DB.get("SELECT details FROM jobs WHERE id = 2").details, "Обучение за счёт салона.");
  r = await api(aliya, { action: "submit", fields: { ...second, details: "Обучение за счёт салона." }, tariff: "basic", draft_id: 2, from: "miniapp" });
  assert.equal(r.outcome, "payment");
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs").n, 2);

  // Правда другая вакансия: «Это другая вакансия» — обе ждут оплаты
  r = await api(aliya, { action: "submit", fields: { ...first, title: "Лэшмейкер", company: "La Mama Beauty Spa" }, tariff: "basic", from: "miniapp" });
  assert.equal(r.duplicate.id, 2);
  r = await api(aliya, { action: "submit", fields: { ...first, title: "Лэшмейкер", company: "La Mama Beauty Spa" }, tariff: "basic", dup: "new", from: "miniapp" });
  assert.equal(r.outcome, "payment");
  assert.equal(r.submitted, 3);

  // «Я оплатил» на обеих: в каждой карточке модератора видна вторая оплата этого работодателя
  await api(aliya, { action: "paid_post", id: 3 });
  const one = sentTo(calls, 900).at(-1).body.text;
  assert.doesNotMatch(one, /оплачивает ещё/);
  await api(aliya, { action: "paid_post", id: 2 });
  assert.match(sentTo(calls, 900).at(-1).body.text, /⚠️ Этот работодатель за сутки оплачивает ещё: №3 — 1 000 ₸, ждёт[\s\S]*или один на 2 000 ₸/);
  const refreshed = calls.filter((c) => c.method === "editMessageText" && c.body.chat_id === 900).at(-1).body.text;
  assert.match(refreshed, /Вакансия №3[\s\S]*оплачивает ещё: №2 — 1 000 ₸, ждёт/);
  // Изменить после «Я оплатил» нельзя: перевод уже сверяют
  r = await api(aliya, { action: "unsubmit", id: 2 });
  assert.match(r.error, /Уже сверяем ваш перевод/);
  // Одну подтвердили: в карточке второй это видно
  const notice = env.DB.get("SELECT message_id FROM payment_notices WHERE payment_id = 1");
  await press(env, admin, "pay:ok:1", notice.message_id);
  const after = calls.filter((c) => c.method === "editMessageText" && c.body.chat_id === 900 && /Вакансия №2/.test(c.body.text)).at(-1).body.text;
  assert.match(after, /№3 — 1 000 ₸, ✅ пришла/);
});

test("бот: «Изменить» под реквизитами и вопрос о той же вакансии в анкете", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const boss = user(170, "Дана");
  const fill = async (title, messageId) => {
    await say(env, boss, "/vacancy");
    await press(env, boss, "jobcity:astana", messageId);
    for (const text of [title, "300 000 ₸"]) await say(env, boss, text);
    for (const f of ["schedule", "address", "details"]) await press(env, boss, `skip:${f}`, messageId);
    await say(env, boss, "Кафе «Арман»");
  };
  await fill("Повар", 11);
  await press(env, boss, "jobsend", 11);
  const pay = calls.at(-1).body;
  assert.deepEqual(pay.reply_markup.inline_keyboard.map((row) => row[0].callback_data), ["postpaid:1", "postinv:1", "postedit:1", "postlater:1"]);

  // «Изменить или отменить»: та же №1 снова в предпросмотре с тарифами
  await press(env, boss, "postedit:1", 11);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 1").status, "draft");
  const back = sentTo(calls, 170).at(-1).body;
  assert.match(back.text, /№1 снова в черновике[\s\S]*Проверьте вакансию/);
  assert.equal(back.reply_markup.inline_keyboard[0][0].callback_data, "jobsend");
  await press(env, boss, "postedit:1", 11); // второй раз: уже черновик
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs").n, 1);
  await press(env, boss, "jobsend", 12);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 1").status, "payment");

  // Ещё одна с тем же названием заведения: вопрос, «Заменить №1 этой»
  await fill("Повар горячего цеха", 13);
  await press(env, boss, "jobsend", 13);
  const ask = calls.at(-1).body;
  assert.match(ask.text, /Похоже, это та же вакансия, что №1 «Повар»: она ещё ждёт оплаты/);
  assert.deepEqual(ask.reply_markup.inline_keyboard.map((row) => row[0].callback_data), ["jobrep:jobsend:1", "jobnew:jobsend", "jobcancel"]);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 2").status, "draft");
  await press(env, boss, "jobrep:jobsend:1", 13);
  assert.deepEqual((await env.DB.prepare("SELECT id, status FROM jobs ORDER BY id").all()).results,
    [{ id: 1, status: "closed" }, { id: 2, status: "payment" }]);
  assert.match(calls.at(-1).body.text, /переведите <b>1 000 ₸<\/b>[\s\S]*«№2»/);

  // По №2 уже нажали «Я оплатил»: заменить нельзя, только «другая» или написать, что поправить
  await press(env, boss, "postpaid:2", 13);
  await fill("Повар", 14);
  await press(env, boss, "jobsend", 14);
  assert.match(calls.at(-1).body.text, /По №2 вы уже нажали «Я оплатил»/);
  assert.deepEqual(calls.at(-1).body.reply_markup.inline_keyboard.map((row) => row[0].callback_data), ["jobnew:jobsend", "jobcancel"]);
  await press(env, boss, "jobnew:jobsend", 14);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = 3").status, "payment");
});

test("воронка формы размещения: шаги числами по меткам from и via, без меток открытая часть не считается", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  // Все запросы к базе за один запрос к воркеру: счётчик должен добавлять не больше одной записи
  let sql = [];
  const prepare = env.DB.prepare;
  env.DB.prepare = (text) => (sql.push(text), prepare(text));
  const api = async (path, auth, body) => {
    sql = [];
    const res = await worker.fetch(new Request(`https://bot.example${path}`, {
      method: body ? "POST" : "GET",
      headers: { Origin: "https://vacante.kz", ...(auth ? { Authorization: `tma ${auth}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined }), env, ctx);
    await Promise.all(ctx.tasks.splice(0));  // счётчик пишется в фоне, ответ его не ждёт
    return { status: res.status, ...(await res.json()) };
  };
  const counted = () => sql.filter((text) => /INSERT INTO form_events/.test(text)).length;
  const funnel = async () => (await prepare("SELECT came_from, via, step, n FROM form_events ORDER BY came_from, via, step").all()).results
    .map((r) => `${r.came_from} ${r.via || "—"} ${r.step} ${r.n}`);

  // Открытие формы: без меток (робот, старая сборка приложения) не считаем и базу не трогаем
  assert.equal((await api("/api/post")).cities[0][0], "almaty");
  assert.deepEqual(sql, []);
  await api("/api/post?from=site_header&via=google");
  assert.equal(sql.length, 1);  // одна запись и ничего больше
  await api("/api/post?from=site_header&via=google");
  await api("/api/post?via=chatgpt");
  await api("/api/post?from=land&via=Google%20Ads");  // незнакомый источник: other
  await api("/api/post?from=SITE");  // незнакомая кнопка: other
  assert.deepEqual(await funnel(), ["web chatgpt open 1", "web_land other open 1", "web_other — open 1", "web_site_header google open 2"]);
  // Выдуманные метки строк не прибавляют: всё незнакомое ложится в other
  for (let i = 0; i < 5; i++) await api(`/api/post?from=made_up_${i}&via=x${i}`);
  assert.deepEqual((await funnel()).filter((row) => /^web_other other/.test(row)), ["web_other other open 5"]);
  await prepare("DELETE FROM form_events WHERE came_from = 'web_other' AND via = 'other'").run();
  // Не со страниц сайта или приложения (нет разрешённого Origin): не считаем
  for (const origin of [null, "https://evil.example"]) {
    sql = [];
    const res = await worker.fetch(new Request("https://bot.example/api/post?from=land&via=google",
      { headers: origin ? { Origin: origin } : {} }), env, ctx);
    await Promise.all(ctx.tasks.splice(0));
    assert.equal(res.status, 200);
    assert.equal(counted(), 0, String(origin));
  }
  assert.deepEqual(env.DB.get("SELECT COUNT(DISTINCT day) AS days, MIN(day) = date('now', '+5 hours') AS today FROM form_events"), { days: 1, today: 1 });

  // Разбор текста считается, только когда получился; проверка оформления всегда. Без меток не считаем
  const labels = { from: "site_header", via: "google" };
  const text = "ТРЕБУЕТСЯ ОФИЦИАНТ\nКафе \"Зерно\"\nЗарплата: 250000тг\nГрафик: с 10 до 22\nАстана";
  assert.equal((await api("/api/post", null, { action: "parse", text, ...labels })).fields.title, "Официант");
  assert.equal(counted(), 1);
  assert.equal((await api("/api/post", null, { action: "parse", text: "https://www.olx.kz/d/obyavlenie/x", ...labels })).status, 400);
  assert.equal((await api("/api/post", null, { action: "parse", text })).status, 200);
  assert.equal((await api("/api/post", null, { action: "tidy", fields: { title: "повар!!!" }, ...labels })).fields.title, "Повар");
  assert.equal((await api("/api/post", null, { action: "tidy", fields: { title: "повар" } })).status, 200);
  assert.deepEqual(await funnel(), ["web chatgpt open 1", "web_land other open 1", "web_other — open 1",
    "web_site_header google open 2", "web_site_header google parse 1", "web_site_header google tidy 1"]);
  // «Я ищу работу» на форме и вход перед отправкой: шаги без данных, тоже только с метками
  assert.deepEqual((await api("/api/post", null, { action: "seeker", from: "site_header", via: "chatgpt" })), { status: 200, ok: true });
  await api("/api/post", null, { action: "login", ...labels });
  await api("/api/post", null, { action: "seeker" });
  assert.equal(counted(), 0);
  assert.deepEqual((await funnel()).filter((row) => /seeker|login/.test(row)),
    ["web_site_header chatgpt seeker 1", "web_site_header google login 1"]);
  await prepare("DELETE FROM form_events WHERE step IN ('seeker', 'login')").run();

  // Черновик считается один раз, когда форма его завела; неудачная отправка не считается
  const dana = initData(env.TELEGRAM_BOT_TOKEN, { id: 100, first_name: "Дана" });
  const full = { city: "almaty", title: "Повар", company: "Кафе", salary: "300 000 ₸", schedule: "", address: "", details: "" };
  await api("/api/cabinet", dana, { action: "save", fields: { city: "almaty" }, ...labels });
  assert.equal(counted(), 1);
  await api("/api/cabinet", dana, { action: "save", fields: { city: "almaty", title: "Повар" }, ...labels });
  assert.equal(counted(), 0);
  assert.equal((await api("/api/cabinet", dana, { action: "submit", fields: { city: "almaty", title: "Повар" }, tariff: "basic", ...labels })).status, 400);
  assert.equal((await api("/api/cabinet", dana, { action: "submit", fields: full, tariff: "basic", ...labels })).outcome, "pending");
  assert.deepEqual((await funnel()).filter((row) => /google (draft|submit)/.test(row)),
    ["web_site_header google draft 1", "web_site_header google submit 1"]);
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 100").came_from, "web_site_header");

  // Вошёл только перед отправкой: черновик и отправка в одном запросе, запись в воронку всё равно одна
  const erlan = initData(env.TELEGRAM_BOT_TOKEN, { id: 101, first_name: "Ерлан" });
  assert.equal((await api("/api/cabinet", erlan, { action: "submit", fields: full, tariff: "basic", from: "land", via: "tg" })).outcome, "pending");
  assert.equal(counted(), 1);
  assert.deepEqual((await funnel()).filter((row) => / tg /.test(row)), ["web_land tg draft 1", "web_land tg submit 1"]);

  // Анкету начали в боте, а дописали в форме: черновик не новый, метка вакансии прежняя, отправка считается форме
  await say(env, user(102, "Асель"), "/vacancy");
  const asel = initData(env.TELEGRAM_BOT_TOKEN, { id: 102, first_name: "Асель" });
  await api("/api/cabinet", asel, { action: "save", fields: full, from: "cabinet" });
  assert.equal(counted(), 0);
  await api("/api/cabinet", asel, { action: "submit", fields: full, tariff: "basic", from: "cabinet" });
  assert.deepEqual((await funnel()).filter((row) => /cabinet/.test(row)), ["web_cabinet — submit 1"]);
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE employer_chat = 102").came_from, "cmd");

  // Счётчик сломался (таблицы нет): форма работает как раньше, ошибка только в журнале
  await prepare("DROP TABLE form_events").run();
  const errors = [];
  const consoleError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    assert.equal((await api("/api/post?from=land")).status, 200);
    const timur = initData(env.TELEGRAM_BOT_TOKEN, { id: 103, first_name: "Тимур" });
    assert.equal((await api("/api/cabinet", timur, { action: "submit", fields: full, tariff: "basic", from: "land" })).outcome, "pending");
  } finally {
    console.error = consoleError;
  }
  assert.equal(errors.length, 2);
  assert.match(String(errors[0][0]), /no such table: form_events/);
});

test("воронка формы: с одного адреса в минуту пишется не больше 20 шагов открытой части", async () => {
  const env = fakeEnv();
  globalThis.fetch = fakeFetch([]);
  const ctx = { tasks: [], waitUntil(p) { this.tasks.push(p); } };
  const open = () => worker.fetch(new Request("https://bot.example/api/post?from=land&via=google",
    { headers: { Origin: "https://vacante.kz", "CF-Connecting-IP": "203.0.113.50" } }), env, ctx);
  for (let i = 0; i < OPEN_STEPS_PER_MINUTE + 10; i++) assert.equal((await open()).status, 200);
  await Promise.all(ctx.tasks.splice(0));
  assert.equal(env.DB.get("SELECT SUM(n) AS n FROM form_events").n, OPEN_STEPS_PER_MINUTE);
});

test("чаты @manager_vacante (Telegram Business) бот целиком передаёт серверу вместе с тарифами", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "Kaspi 8 700 000 00 00", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14", PACKS: "3:10000:60" };
  const calls = [];
  const telegram = fakeFetch(calls);
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", url: String(url), body: JSON.parse(init.body) });
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const message = {
    business_connection_id: "c1", message_id: 5, date: 1, from: user(77, "Ерлан"), chat: { id: 77, type: "private" }, text: "Сколько стоит?",
  };
  await post(env, { update_id: 1, business_message: message });
  await post(env, { update_id: 2, deleted_business_messages: { business_connection_id: "c1", chat: { id: 77, type: "private" }, message_ids: [5] } });
  const relayed = calls.filter((c) => c.method === "server");
  assert.equal(relayed.length, 2);
  assert.equal(relayed[0].url, "https://api.vacante.kz/internal/telegram");
  assert.deepEqual(relayed[0].body.business_message, message);
  assert.deepEqual(relayed[0].body.vacante.prices, { post: 1000, boost: 4000, boostDays: 14, packs: [{ count: 3, price: 10000, days: 60 }] });
  assert.deepEqual(relayed[1].body.deleted_business_messages.message_ids, [5]);
  // Сам бот в эти чаты ничего не пишет и в своей базе их не хранит
  assert.equal(calls.filter((c) => c.method !== "server").length, 0);

  // Без реквизитов Kaspi размещение бесплатное: тарифов нет
  calls.length = 0;
  await post(fakeEnv(), { update_id: 3, business_message: message });
  assert.equal(calls.find((c) => c.method === "server").body.vacante.prices, null);
});

test("«Разместить ещё раз»: закрытая или ушедшая с сайта вакансия копией, сразу карточка и тариф; в кабинете тоже", async () => {
  const env = { ...fakeEnv(), KASPI_DETAILS: "+7 700 000 00 00, Мирас Б.", POST_PRICE: "1000", BOOST_PRICE: "4000", BOOST_DAYS: "14" };
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const sql = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  const base = { employer_chat: 100, step: null, company: "Кафе «Арман»", salary: "250 000 ₸", schedule: "2/2",
    address: "ул. Абая, 10", details: "Опыт от года" };
  const cook = await putJob(env, { ...base, status: "closed", title: "Повар в цех", approved_at: "2026-10-01 05:00:00" });
  const cookAgain = await putJob(env, { ...base, status: "closed", title: "Повар в цех" });
  const old = await putJob(env, { ...base, status: "approved", title: "ОФИЦИАНТ", approved_at: sql(Date.now() - 40 * 86400e3) });
  const fresh = await putJob(env, { ...base, status: "approved", title: "Бариста", approved_at: sql(Date.now() - 5 * 86400e3) });
  await putJob(env, { ...base, status: "closed", kind: "shift", title: "Повар на смену" });

  // В /myjobs кнопки только у закрытой и у ушедшей с сайта по сроку; одинаковые — одной, смены — нет
  await say(env, user(100, "Дана"), "/myjobs");
  const buttons = sentTo(calls, 100).at(-1).body.reply_markup.inline_keyboard.flat().map((b) => b.callback_data ?? b.url);
  assert.deepEqual(buttons.filter((d) => d.startsWith("again:")), [`again:${old}`, `again:${cookAgain}`]);
  assert.ok(buttons.includes(`close:${fresh}`));

  // Чужую вакансию копировать нельзя
  await press(env, user(101, "Ерлан"), `again:${cook}`);
  assert.match(calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /нельзя разместить ещё раз/);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE status = 'draft'").n, 0);

  // Своя: черновик-копия, анкета уже заполнена, сразу карточка с тарифами
  await press(env, user(100, "Дана"), `again:${old}`);
  const shown = sentTo(calls, 100).at(-1).body;
  assert.match(shown.text, new RegExp(`^🔁 Скопировал вакансию №${old}\\. Проверьте карточку`));
  assert.match(shown.text, /Официант/);
  assert.deepEqual(shown.reply_markup.inline_keyboard.map((r) => r[0].callback_data).slice(0, 2), ["jobsend", "jobpro"]);
  const copy = env.DB.get("SELECT * FROM jobs WHERE status = 'draft'");
  assert.deepEqual([copy.step, copy.came_from, copy.title, copy.company, copy.salary, copy.schedule, copy.address, copy.details],
    [null, "again", "Официант", "Кафе «Арман»", "250 000 ₸", "2/2", "ул. Абая, 10", "Опыт от года"]);
  // Базовый: ждёт оплаты, как обычная новая вакансия
  await press(env, user(100, "Дана"), "jobsend", 50);
  assert.equal(env.DB.get("SELECT status FROM jobs WHERE id = ?", copy.id).status, "payment");

  // Кабинет: у таких вакансий again, копия становится черновиком формы
  const dana = initData(env.TELEGRAM_BOT_TOKEN, { id: 100, first_name: "Дана" });
  const call = (body) => worker.fetch(new Request("https://bot.example/api/cabinet", {
    method: body ? "POST" : "GET", headers: { Authorization: `tma ${dana}`, Origin: "https://vacante.kz", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined }), env, ctx).then((r) => r.json());
  const state = await call();
  const again = Object.fromEntries(state.jobs.map((j) => [j.id, j.again]));
  assert.deepEqual([again[cook], again[old], again[fresh]], [true, true, false]);
  assert.equal(state.jobs.find((j) => j.id === old).url, null);
  const r = await call({ action: "again", id: cook });
  assert.equal(r.state.draft.title, "Повар в цех");
  assert.equal(r.state.draft.address, "ул. Абая, 10");
  assert.equal(env.DB.get("SELECT came_from FROM jobs WHERE id = ?", r.again).came_from, "web_again");
  assert.match((await call({ action: "again", id: fresh })).error, /нельзя разместить ещё раз/);
});

test("отклик профилем одним касанием: сервер даёт текст со ссылкой, работодатель получает, повтор не уходит", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  // Сервер: у 300 есть профиль, у 301 нет; на записи (commit) у 302 сервер падает
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://api.vacante.kz/internal/apply-card") {
      const body = JSON.parse(init.body);
      calls.push({ method: "server", url: String(url), body });
      if (body.user_id === 301 || (body.user_id === 302 && body.commit)) return Response.json({ card: null });
      const card = "Здравствуйте! Пишу по вакансии «Официант». Меня зовут Ерлан. Опыт 1–3 года.";
      return Response.json({ card: body.commit ? `${card}\nМой профиль: https://p.vacante.kz/abc12345` : card, phone: "+77010000000", video: true });
    }
    return telegram(url, init);
  };
  env.DB.prepare(
    `INSERT INTO jobs (employer_chat, employer_name, status, city, title, company, salary, address, approved_at)
     VALUES (100, 'Дана', 'approved', 'almaty', 'Официант', 'Кафе «Зерно»', '300 000 ₸', 'Абая, 10', datetime('now'))`,
  ).run();
  const candidate = user(300, "Ерлан");

  await say(env, candidate, "/start apply_1");
  const ask = calls.find((c) => c.method === "server");
  assert.deepEqual(ask.body, {
    user_id: 300,
    commit: false,
    job: { id: 1, title: "Официант", employer: "Кафе «Зерно»", city: "almaty", address: "Абая, 10" },
  });
  const intro = sentTo(calls, 300).at(-1).body;
  assert.match(intro.text, /У вас есть профиль Vacante\. Работодатель получит сообщение:\n\n<i>Здравствуйте! Пишу по вакансии «Официант»/);
  assert.match(intro.text, /и ссылку на профиль с кружком и номер \+77010000000\.$/);
  assert.deepEqual(intro.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ["ap:1", "aw:1"]);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs").n, 0);

  await press(env, candidate, "ap:1", 77);
  assert.equal(calls.filter((c) => c.method === "server").at(-1).body.commit, true);
  const notice = sentTo(calls, 100).at(-1).body.text;
  assert.match(notice, /^📩 Отклик на «Официант»\n\nЗдравствуйте! Пишу по вакансии «Официант»\. Меня зовут Ерлан\. Опыт 1–3 года\.\nМой профиль: https:\/\/p\.vacante\.kz\/abc12345/);
  assert.match(notice, /Ерлан, 📱 \+77010000000/);
  const done = calls.filter((c) => c.method === "editMessageText").at(-1).body;
  assert.equal(done.message_id, 77);
  assert.match(done.text, /^✅ Профиль отправлен работодателю/);
  assert.deepEqual(env.DB.get("SELECT job_id, chat_id, notice_id IS NOT NULL AS notice FROM applications"), { job_id: 1, chat_id: 300, notice: 1 });

  // Второе нажатие и повторная ссылка: отклик уже есть, работодателю ничего не уходит
  const before = sentTo(calls, 100).length;
  await press(env, candidate, "ap:1", 77);
  assert.match(calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /уже откликнулись/);
  await say(env, candidate, "/start apply_1");
  assert.match(sentTo(calls, 300).at(-1).body.text, /уже откликнулись/);
  assert.equal(sentTo(calls, 100).length, before);

  // Без профиля — как раньше, текстом и номером
  await say(env, user(301, "Асель"), "/start apply_1");
  assert.equal(sentTo(calls, 301).at(-1).body.reply_markup.keyboard[0][0].request_contact, true);

  // «Написать о себе» и сбой сервера при записи: отклик текстом, строка отклика не остаётся
  const third = user(302, "Дана");
  await say(env, third, "/start apply_1");
  await press(env, third, "aw:1");
  assert.match(sentTo(calls, 302).at(-1).body.text, /Напишите одним сообщением о себе/);
  await press(env, third, "ap:1");
  assert.match(calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /Профиль сейчас не отправить/);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM applications WHERE chat_id = 302").n, 0);
  assert.equal(env.DB.get("SELECT mode FROM dialogs WHERE chat_id = 302").mode, "apply");

  // «Написать о себе», потом всё же «Отправить профиль»: следующее сообщение — не второй отклик
  const fourth = user(303, "Айгуль");
  await say(env, fourth, "/start apply_1");
  await press(env, fourth, "aw:1");
  await press(env, fourth, "ap:1", 78);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM dialogs WHERE chat_id = 303").n, 0);
  const toEmployer = sentTo(calls, 100).length;
  await say(env, fourth, "Спасибо!");
  assert.equal(sentTo(calls, 100).length, toEmployer);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM applications WHERE chat_id = 303").n, 1);

  // Работодателю не ушло (сеть упала): отклик не числится отправленным, второе нажатие отправляет
  const fifth = user(304, "Марат");
  await say(env, fifth, "/start apply_1");
  const working = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/sendMessage") && JSON.parse(init.body).chat_id === 100) throw new TypeError("fetch failed");
    return working(url, init);
  };
  await press(env, fifth, "ap:1", 79);
  globalThis.fetch = working;
  assert.match(calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /Не получилось отправить/);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM applications WHERE chat_id = 304").n, 0);
  await press(env, fifth, "ap:1", 79);
  assert.match(sentTo(calls, 100).at(-1).body.text, /^📩 Отклик на «Официант»/);
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM applications WHERE chat_id = 304 AND notice_id IS NOT NULL").n, 1);
});

// Переписка с работодателями (botlog.js): сервер в Казахстане принимает /internal/botlog и /internal/botforward
function chatsFetch(calls, reply = { forwarded: true, ack: true }) {
  const telegram = fakeFetch(calls);
  return async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/internal/bot")) {
      const body = JSON.parse(init.body);
      calls.push({ method: "server", url: String(url), auth: init.headers.authorization, body });
      return Response.json(String(url).endsWith("/botforward") ? reply : { chats: body.chats.length });
    }
    return telegram(url, init);
  };
}
const logged = (calls) => calls.filter((c) => c.method === "server" && c.url.endsWith("/internal/botlog")).flatMap((c) => c.body.chats);
const forwards = (calls) => calls.filter((c) => c.method === "server" && c.url.endsWith("/internal/botforward"));
async function settle() {
  while (ctx.tasks.length) await Promise.all(ctx.tasks.splice(0));
}

test("переписка работодателя с ботом уходит на сервер, чаты соискателей и модераторов — нет", async () => {
  const env = { ...fakeEnv(), EMPLOYER_CHATS: "on" };
  const calls = [];
  globalThis.fetch = chatsFetch(calls);
  const employer = user(5801, "Айгуль", "aigul_sad");
  await say(env, employer, "/vacancy");
  await settle();
  let chats = logged(calls);
  assert.equal(chats.length, 1);
  const [chat] = chats;
  assert.equal(chat.chat_id, 5801);
  assert.equal(chat.name, "Айгуль");
  assert.equal(chat.username, "aigul_sad");
  assert.deepEqual(chat.jobs.map((j) => [j.status, j.kind]), [["draft", "vacancy"]]);
  assert.deepEqual(chat.messages.map((m) => `${m.author}:${m.kind}`), ["employer:text", "bot:text"]);
  assert.equal(chat.messages[0].text, "/vacancy");
  assert.doesNotMatch(chat.messages[1].text, /<\/?(b|i|a)\b/); // без HTML-разметки
  assert.equal(calls.find((c) => c.method === "server").auth, `Bearer ${createHmac("sha256", "1:test").update("vacante-server-internal").digest("hex")}`);

  // Нажатая кнопка записывается её надписью
  const markup = { inline_keyboard: [[{ text: "🔔 Присылать вакансии", callback_data: "settings" }]] };
  await post(env, { callback_query: { id: "q", from: employer, data: "settings", message: { chat: { id: 5801 }, message_id: 5, reply_markup: markup } } });
  await settle();
  chats = logged(calls);
  assert.equal(chats.length, 2);
  assert.deepEqual(chats[1].messages[0], { ...chats[1].messages[0], author: "employer", kind: "button", text: "🔔 Присылать вакансии" });
  assert.match(chats[1].messages[1].text, /^Где ищете работу/);
  assert.ok(chats[1].messages[1].buttons);

  // Соискатель без вакансий и модератор с вакансией: на сервер не уходят
  await say(env, user(5802, "Аян"), "/start");
  env.DB.prepare("INSERT INTO admins (chat_id) VALUES (5803)").run();
  await say(env, user(5803, "Модератор"), "/vacancy");
  await settle();
  assert.equal(logged(calls).length, 2);

  // Выключено: ничего не пишем
  const off = fakeEnv();
  await say(off, employer, "/myjobs");
  await settle();
  assert.equal(logged(calls).length, 2);
});

test("отменил анкету или оказался соискателем: нажатие и итог доходят до сервера, хотя черновика уже нет", async () => {
  const env = { ...fakeEnv(), EMPLOYER_CHATS: "on" };
  const calls = [];
  globalThis.fetch = chatsFetch(calls);
  for (const [id, data, status, label] of [[5831, "jobcancel", "cancelled", "Отменить"], [5832, "jobseeker", "seeker", "🙋 Я ищу работу"]]) {
    const employer = user(id, "Айгуль");
    await say(env, employer, "/vacancy");
    const markup = { inline_keyboard: [[{ text: label, callback_data: data }]] };
    await post(env, { callback_query: { id: "q", from: employer, data, message: { chat: { id }, message_id: 5, reply_markup: markup } } });
    await settle();
    assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE employer_chat = ?", id).n, 0);
    const last = logged(calls).filter((c) => c.chat_id === id).at(-1);
    assert.deepEqual(last.jobs.map((j) => [j.status, j.step]), [[status, null]]);
    assert.equal(last.messages[0].text, label);
  }
  // Начатую анкету «Отменить» не удаляет, но в переписке она тоже «отменил анкету»
  const employer = user(5833, "Айгуль");
  await say(env, employer, "/vacancy");
  await press(env, employer, "jobcity:astana");
  await press(env, employer, "jobcancel");
  await settle();
  assert.equal(env.DB.get("SELECT COUNT(*) AS n FROM jobs WHERE employer_chat = 5833").n, 1);
  const last = logged(calls).filter((c) => c.chat_id === 5833).at(-1);
  assert.deepEqual(last.jobs.map((j) => [j.status, j.step]), [["cancelled", null]]);
});

test("сообщение своими словами: работодателя пересылаем менеджеру, остальным — подсказка", async () => {
  const env = { ...fakeEnv(), EMPLOYER_CHATS: "on" };
  const calls = [];
  globalThis.fetch = chatsFetch(calls);
  const employer = user(5811, "Айгуль");
  await say(env, employer, "/vacancy");
  // Анкета отправлена и ждёт оплаты, а диалог ещё открыт
  env.DB.prepare("UPDATE jobs SET status = 'payment', step = NULL, title = 'Воспитатель' WHERE employer_chat = 5811").run();
  await say(env, employer, "Я оплатил, когда выйдет?");
  await settle();
  const [f] = forwards(calls);
  assert.equal(f.body.chat_id, 5811);
  assert.equal(f.body.kind, "text");
  assert.equal(f.body.text, "Я оплатил, когда выйдет?");
  assert.deepEqual(f.body.jobs.map((j) => [j.title, j.status]), [["Воспитатель", "payment"]]);
  assert.equal(sentTo(calls, 5811).at(-1).body.text, FORWARDED);

  // Сразу второе: тоже пересылаем, но «Передал менеджеру» не повторяем
  globalThis.fetch = chatsFetch(calls, { forwarded: true, ack: false });
  const before = sentTo(calls, 5811).length;
  await say(env, employer, "Алло");
  assert.equal(forwards(calls).length, 2);
  assert.equal(sentTo(calls, 5811).length, before);

  // Менеджер не подключён: подсказка бота, как раньше
  globalThis.fetch = chatsFetch(calls, { forwarded: false });
  await say(env, employer, "Есть кто?");
  assert.match(sentTo(calls, 5811).at(-1).body.text, /^Я присылаю новые вакансии/);
  assert.notEqual(sentTo(calls, 5811).at(-1).body.text, FORWARDED);

  // Соискатель без вакансий: только подсказка, менеджеру не пересылаем
  const n = forwards(calls).length;
  await say(env, user(5812, "Аян"), "привет");
  assert.equal(forwards(calls).length, n);
  assert.equal(sentTo(calls, 5812).length, 1);
});

test("голосовое работодателя: менеджеру пересылаем, а серверу отдаём file_id на расшифровку", async () => {
  const env = { ...fakeEnv(), EMPLOYER_CHATS: "on" };
  const calls = [];
  globalThis.fetch = chatsFetch(calls);
  const employer = user(5813, "Айгуль");
  await say(env, employer, "/vacancy");
  env.DB.prepare("UPDATE jobs SET status = 'payment', step = NULL, title = 'Повар' WHERE employer_chat = 5813").run();
  await post(env, { message: { message_id: 40, chat: { id: 5813, type: "private" }, from: employer, date: 1, voice: { file_id: "voice-1", duration: 12 } } });
  await settle();
  const [f] = forwards(calls);
  assert.equal(f.body.kind, "voice");
  const voice = logged(calls).flatMap((c) => c.messages).find((m) => m.kind === "voice");
  assert.deepEqual(voice.file, { id: "voice-1", seconds: 12 });
  // Кружок тоже расшифровываем: в нём говорят
  await post(env, { message: { message_id: 41, chat: { id: 5813, type: "private" }, from: employer, date: 2, video_note: { file_id: "note-1", duration: 7, length: 240 } } });
  await settle();
  const note = logged(calls).flatMap((c) => c.messages).find((m) => m.kind === "video_note");
  assert.deepEqual(note.file, { id: "note-1", seconds: 7 });
  // У текста file нет
  assert.ok(logged(calls).flatMap((c) => c.messages).filter((m) => m.kind === "text").every((m) => !("file" in m)));
});

test("ответ @manager_vacante на пересланное сообщение бот передаёт серверу", async () => {
  const env = { ...fakeEnv(), EMPLOYER_CHATS: "on" };
  const calls = [];
  globalThis.fetch = chatsFetch(calls);
  const manager = user(500, "Vacante", "manager_vacante");
  await post(env, { message: { message_id: 9, chat: { id: 500, type: "private" }, from: manager, text: "Оплату видим",
    reply_to_message: { message_id: 7, text: "✉️ Работодатель написал боту\nАйгуль\n\nЯ оплатил" } } });
  const relayed = calls.filter((c) => c.method === "server" && c.url.endsWith("/internal/telegram"));
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].body.message.reply_to_message.message_id, 7);

  // Ответ на копию ответа ассистента под карточкой — тоже серверу (AGENT_MARK в server/src/botchats.ts)
  await post(env, { message: { message_id: 10, chat: { id: 500, type: "private" }, from: manager, text: "И ещё: счёт тоже можно",
    reply_to_message: { message_id: 8, text: "🤖 Ассистент ответил работодателю\nАйгуль\n\nОплатите, когда удобно" } } });
  const again = calls.filter((c) => c.method === "server" && c.url.endsWith("/internal/telegram"));
  assert.equal(again.length, 2);
  assert.equal(again[1].body.message.reply_to_message.message_id, 8);
});

test("что бот отправил сам (будильник), уходит с именем из вакансии и без разметки", async () => {
  const env = { ...fakeEnv(), EMPLOYER_CHATS: "on", botlog: [] };
  const calls = [];
  globalThis.fetch = chatsFetch(calls);
  env.DB.prepare("INSERT INTO jobs (employer_chat, employer_name, status, title) VALUES (5821, 'Ерлан Б (@erlan_kz)', 'draft', 'Повар')").run();
  const markup = { inline_keyboard: [[{ text: "Продолжить", callback_data: "x" }], [{ text: "Удалить", callback_data: "y" }]] };
  env.botlog.push({ sent: "sendMessage", body: { chat_id: 5821, text: "<b>Напоминание</b> &amp; ещё", parse_mode: "HTML", reply_markup: markup }, at: 2 });
  env.botlog.push({ sent: "answerCallbackQuery", body: { callback_query_id: "q" }, at: 1 });
  env.botlog.push({ sent: "sendMessage", body: { chat_id: -1001, text: "пост в канал" }, at: 3 });
  assert.equal(await flushLog(env), 1);
  const [chat] = logged(calls);
  assert.equal(chat.name, "Ерлан Б");
  assert.equal(chat.username, "erlan_kz");
  assert.deepEqual(chat.messages, [{ author: "bot", kind: "text", text: "Напоминание & ещё", buttons: "Продолжить · Удалить", at: new Date(2).toISOString() }]);
  assert.equal(env.botlog.length, 0);
});

test("большая переписка уходит серверу пачками до 64 КБ и 100 чатов", () => {
  const text = "Здравствуйте! ".repeat(50); // ~1,3 КБ в UTF-8
  const chats = Array.from({ length: 60 }, (_, i) => ({ chat_id: i + 1, name: "", jobs: [], messages: [{ author: "bot", kind: "text", text }] }));
  const out = batches(chats);
  assert.ok(out.length > 1);
  for (const b of out) {
    assert.ok(new TextEncoder().encode(JSON.stringify({ chats: b })).length < 64 * 1024);
    assert.ok(b.length <= 50);
  }
  assert.equal(out.flat().length, 60);
  // Один чат больше пачки делится по сообщениям, порядок сохраняется
  const long = { chat_id: 7, name: "", jobs: [], messages: Array.from({ length: 80 }, (_, i) => ({ author: "bot", kind: "text", text: `${i} ${text}` })) };
  const parts = batches([long]).flat();
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.chat_id === 7));
  assert.deepEqual(parts.flatMap((p) => p.messages).map((m) => m.text), long.messages.map((m) => m.text));
});

test("вход в кабинет работодателя (/start ecab_…) и кнопку «ec:» ведёт сервер, без него бот говорит, что вход недоступен", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  let up = true;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", body: JSON.parse(init.body) });
      if (!up) throw new TypeError("fetch failed");
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const boss = user(611, "Ерлан");
  const relayed = () => calls.filter((c) => c.method === "server");
  const link = `/start ecab_${"ab".repeat(12)}`;
  await say(env, boss, link);
  await press(env, boss, `ec:${"ab".repeat(12)}`, 52);
  assert.equal(relayed().length, 2);
  assert.equal(relayed()[0].body.message.text, link);
  assert.equal(relayed()[1].body.callback_query.data, `ec:${"ab".repeat(12)}`);
  assert.equal(sentTo(calls, 611).length, 0);

  up = false;
  await say(env, boss, link);
  assert.match(sentTo(calls, 611).at(-1).body.text, /Вход сейчас недоступен/);

  up = true;
  const before = relayed().length;
  await say(env, boss, "/start ecab_zz");
  assert.equal(relayed().length, before);
});

test("ссылку на сводку работодателя (/start otk_…) и кнопки «es:» ведёт сервер, без него бот говорит, что сводка недоступна", async () => {
  const env = fakeEnv();
  const calls = [];
  const telegram = fakeFetch(calls);
  let up = true;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.vacante.kz/")) {
      calls.push({ method: "server", body: JSON.parse(init.body) });
      if (!up) throw new TypeError("fetch failed");
      return Response.json({ ok: true, handled: true });
    }
    return telegram(url, init);
  };
  const boss = user(610, "Айдос");
  const relayed = () => calls.filter((c) => c.method === "server");
  const link = `/start otk_8779-${"a1".repeat(10)}`;
  await say(env, boss, link);
  await press(env, boss, "es:stop:8779", 51);
  assert.equal(relayed().length, 2);
  assert.equal(relayed()[0].body.message.text, link);
  assert.equal(relayed()[1].body.callback_query.data, "es:stop:8779");
  assert.equal(sentTo(calls, 610).length, 0);

  up = false;
  await say(env, boss, link);
  assert.match(sentTo(calls, 610).at(-1).body.text, /Сводка сейчас недоступна/);

  // Похожая, но не наша ссылка — обычный /start, серверу не уходит
  up = true;
  const before = relayed().length;
  await say(env, boss, "/start otk_8779-zz");
  assert.equal(relayed().length, before);
});

test("подписки своих каналов: вступил и вышел считаются числами по дню, смена роли и группы — нет", async () => {
  const env = fakeEnv();
  const calls = [];
  globalThis.fetch = fakeFetch(calls);
  const channel = { id: -1001, type: "channel", username: "VacanteAstana" };
  const member = (status, extra = {}) => ({ user: user(5, "Аян"), status, ...extra });
  // 7 декабря 18:59:59 UTC — 23:59:59 по Казахстану, последняя секунда 7-го; через секунду уже 8-е
  const late = Date.UTC(2026, 11, 7, 18, 59, 59) / 1000;
  const change = (chat, from, to, date = late) =>
    post(env, { chat_member: { chat, from: user(5, "Аян"), date, old_chat_member: from, new_chat_member: to } });
  await change(channel, member("left"), member("member"));
  await change(channel, member("left"), member("member"));
  await change(channel, member("member"), member("left"));
  await change(channel, member("member"), member("kicked"));
  await change(channel, member("member"), member("administrator"));  // повысили — не новый подписчик
  await change(channel, member("restricted", { is_member: false }), member("restricted", { is_member: true }));
  await change({ id: -1002, type: "channel" }, member("left"), member("member"));  // частный канал — по id
  await change({ id: -1003, type: "supergroup", username: "chat" }, member("left"), member("member"));  // не канал
  await change(channel, member("left"), member("member"), late + 1);  // уже 8 декабря по Казахстану
  const rows = env.DB.prepare("SELECT chat, day, joined, gone FROM channel_members ORDER BY chat, day").all();
  assert.deepEqual((await rows).results.map((r) => [r.chat, r.day, r.joined, r.gone]),
    [["-1002", "2026-12-07", 1, 0], ["@vacanteastana", "2026-12-07", 3, 2], ["@vacanteastana", "2026-12-08", 1, 0]]);
  assert.equal(calls.length, 0);  // никому ничего не пишем
});
