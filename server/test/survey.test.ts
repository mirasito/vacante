import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { runReminders, type BotDeps } from "../src/reminder-bot.ts";
import { internalKey } from "../src/telegram.ts";
import { AIGERIM, count, fakeBot, initDataFor, NOW, startServer, TOKEN, type Sent, type TestServer } from "./helpers.ts";

// Опрос соискателей (survey.ts): волна 3–16 декабря, время по Казахстану (UTC+5)
const local = (day: string, time: string) => Date.parse(`${day}T${time}:00+05:00`);
const KEY = "cd".repeat(32);
const admin = { authorization: `Bearer ${KEY}` };

const ANKETA = {
  name: "Айгерим",
  city: "almaty",
  district: null,
  roles: ["Бариста"],
  phone: "+77011112233",
  experience: "1to3",
  employment: ["shifts"],
  pay_from: null,
  pay_period: null,
  start: "week",
  languages: ["ru"],
};
const CONSENT = { version: "2026-11-04.2", adult: true, base: false };
const vacancy = (n: number) => ({
  id: `almatyrabota1-${21258 + n}`,
  title: `Бариста ${n}`,
  employer: "Кафе «Зерно»",
  city: "almaty",
  address: null,
  map: null,
  url: `https://vacante.kz/v/almatyrabota1-${21258 + n}/`,
  source_url: "https://t.me/almatyrabota1/21258",
  contact: ["whatsapp"],
});
// Подборка и посты в тестах не нужны: лента пустая
const noFeed = (async () => new Response("", { status: 404 })) as typeof fetch;

let clock = NOW;
let s: TestServer;
let deps: BotDeps;
afterEach(() => s?.close());

async function setup() {
  clock = NOW;
  s = await startServer({ now: () => clock, fetch: noFeed }, { CRM_KEY: KEY });
  deps = { db: s.db, bot: fakeBot(s.sent), config: s.config, fetch: noFeed, now: () => clock };
}

type User = { id: number; first_name: string; language_code?: string };
const auth = (user: User) => ({ authorization: `tma ${initDataFor(user, clock / 1000 - 60)}` });
const api = async (method: string, path: string, body: unknown, user: User) => {
  const r = await s.call(method, path, { headers: auth(user), body });
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${r.text}`);
  return r.json;
};
async function createProfile(user: User, at: number, lang = "ru") {
  clock = at;
  const r = await s.call("PUT", "/me/profile", {
    headers: { ...auth(user), "x-vacante-beta": "1" },
    body: { consent: CONSENT, profile: { ...ANKETA, name: user.first_name }, lang },
  });
  assert.equal(r.status, 201, r.text);
}
async function application(n: number, stage: string, user: User) {
  const { application } = await api("POST", "/me/applications", { vacancy: vacancy(n) }, user);
  await api("PATCH", `/me/applications/${application.id}`, { stage, method: "whatsapp" }, user);
}

const buttons = (m: Sent) =>
  ((m.body.reply_markup as { inline_keyboard?: { text: string; callback_data?: string }[][] })?.inline_keyboard ?? []).flat();
/** Вопросы опроса, ушедшие в бот за этот проход. */
const run = async (when: number) => {
  clock = when;
  const before = s.sent.length;
  await runReminders(deps);
  return s.sent.slice(before).filter((m) => m.method === "sendMessage" && /^👋/.test(String(m.body.text)));
};
const relay = (update: unknown) =>
  s.call("POST", "/internal/telegram", { headers: { authorization: `Bearer ${internalKey(TOKEN)}` }, body: update });
async function press(text: string, data: string, user: User) {
  const before = s.sent.length;
  const r = await relay({
    callback_query: { id: `cq-${data}`, from: user, data, message: { message_id: 500, chat: { id: user.id, type: "private" }, text } },
  });
  assert.equal(r.json.handled, true);
  await s.idle();
  return s.sent.slice(before);
}
const callbackOf = (m: Sent, action: string) => {
  const b = buttons(m).find((x) => x.callback_data?.endsWith(`:${action}`));
  assert.ok(b, `нет кнопки ${action} в ${JSON.stringify(buttons(m))}`);
  return b.callback_data!;
};

test("опрос в боте: один вопрос за волну с 3 декабря, ответ кнопкой и своими словами, в админке без имён", async () => {
  await setup();
  await createProfile(AIGERIM, local("2026-11-30", "12:00"));
  assert.deepEqual(await run(local("2026-12-03", "09:30")), []); // волна с 10:00
  const [q, ...rest] = await run(local("2026-12-03", "10:05"));
  assert.deepEqual(rest, []);
  assert.equal(q!.body.text, "👋 Один короткий вопрос, ответ поможет сделать Vacante удобнее.\n\nВы сделали профиль, но пока не откликались. Что мешает?");
  assert.deepEqual(
    buttons(q!).map((b) => b.text),
    ["Нет подходящих вакансий", "Далеко от дома", "Мало платят", "Непонятно, как откликнуться", "Неловко писать первым", "Пока просто смотрю", "✍️ Своими словами", "🔕 Не спрашивать"],
  );
  // Во вкладке «Напоминания» приложения вопроса нет
  const list = await api("GET", "/me/reminders", undefined, AIGERIM);
  assert.equal(list.reminders.filter((r: { kind: string }) => r.kind === "survey").length, 0);

  // Ответ кнопкой: под вопросом остаётся ответ и «Рассказать подробнее», хотя напоминание уже закрыто
  const edited = (await press(String(q!.body.text), callbackOf(q!, "qn_far"), AIGERIM)).find((m) => m.method === "editMessageText")!;
  assert.match(String(edited.body.text), /\n\n✓ Далеко от дома\. Спасибо!$/);
  assert.deepEqual(buttons(edited).map((b) => b.text), ["✍️ Рассказать подробнее"]);
  const asked = (await press(String(edited.body.text), buttons(edited)[0]!.callback_data!, AIGERIM)).find((m) => m.method === "sendMessage")!;
  assert.match(String(asked.body.text), /^✍️ Ответ на опрос: /);
  assert.deepEqual(asked.body.reply_markup, { force_reply: true, input_field_placeholder: "Ваш ответ" });

  const before = s.sent.length;
  const r = await relay({
    message: {
      message_id: 11,
      from: AIGERIM,
      chat: { id: AIGERIM.id, type: "private" },
      text: "Вакансии  только в центре,\nа я живу в Алатау",
      reply_to_message: { text: String(asked.body.text) },
    },
  });
  assert.equal(r.json.handled, true);
  assert.equal(s.sent.slice(before).find((m) => m.method === "sendMessage")?.body.text, "🙏 Спасибо, прочитаем!");
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM survey_answers WHERE answer = 'far' AND segment = 'not_applied' AND text IS NOT NULL"), 1);

  // Второй раз за волну не спрашиваем, даже после отклика
  await application(1, "sent", AIGERIM);
  assert.deepEqual(await run(local("2026-12-05", "12:00")), []);

  assert.equal((await s.call("GET", "/admin/survey")).status, 403);
  const a = await s.call("GET", "/admin/survey", { headers: admin });
  assert.equal(a.status, 200);
  assert.equal(a.json.sent, 1);
  assert.deepEqual(a.json.bot, [{ segment: "not_applied", answer: "far", n: 1 }]);
  assert.deepEqual(a.json.texts.map((t: Record<string, unknown>) => Object.keys(t).sort()), [["answer", "at", "segment", "text"]]);
  assert.equal(a.json.texts[0].text, "Вакансии только в центре, а я живу в Алатау");
});

test("опрос: вопрос по этапу, по-казахски, «Не спрашивать», свежий профиль и конец волны", async () => {
  await setup();
  // Пригласили на собеседование: «Вакансия совпала…?», у кода pay другая подпись
  const invited = { id: 7101, first_name: "Дана" };
  await createProfile(invited, local("2026-11-20", "12:00"));
  await application(1, "invited", invited);
  // Вышел на работу
  const hired = { id: 7102, first_name: "Арман" };
  await createProfile(hired, local("2026-11-20", "12:00"));
  await application(2, "hired", hired);
  // Казахский, только отклик
  const kk = { id: 7103, first_name: "Ерлан", language_code: "kk" };
  await createProfile(kk, local("2026-11-20", "12:00"), "kk");
  await application(3, "sent", kk);
  // Профиль за день до волны: спросим 4-го в 15:00, через два дня после профиля
  const fresh = { id: 7104, first_name: "Мадина" };
  await createProfile(fresh, local("2026-12-02", "15:00"));
  // Профиль 15-го: два дня не спрашиваем, а 17-го волна уже закончилась
  const late = { id: 7105, first_name: "Олжас" };
  await createProfile(late, local("2026-12-15", "09:00"));

  // Ерлану в этот день ушёл вопрос «Что с откликом?»: подсказка в день одна, опрос ждёт до завтра
  const first = [...(await run(local("2026-12-03", "12:00"))), ...(await run(local("2026-12-04", "16:00")))];
  const by = (id: number) => first.find((m) => m.body.chat_id === id)!;
  assert.deepEqual(first.map((m) => m.body.chat_id), [7101, 7102, 7103, 7104]);
  assert.match(String(by(7101).body.text), /Вакансия совпала с тем, что сказали на собеседовании\?$/);
  assert.ok(buttons(by(7101)).some((b) => b.text === "Зарплата другая" && b.callback_data!.endsWith(":qi_pay")));
  assert.match(String(by(7102).body.text), /Поздравляем с работой! Что больше всего помогло\?$/);
  assert.match(String(by(7103).body.text), /Шақыруды тезірек алуға не көмектесер еді\?$/);

  // Ответ кнопкой на вопрос, которого у этапа нет, не сохраняется
  await press(String(by(7101).body.text), callbackOf(by(7101), "qi_pay").replace("qi_pay", "qi_far"), invited);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM survey_answers"), 0);
  await press(String(by(7101).body.text), callbackOf(by(7101), "qi_pay"), invited);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM survey_answers WHERE segment = 'invited' AND answer = 'pay'"), 1);

  const off = await press(String(by(7103).body.text), callbackOf(by(7103), "off"), kk);
  assert.match(String(off.find((m) => m.method === "editMessageText")?.body.text), /🔕 Жарайды, енді сұрамаймыз\.$/);
  const settings = await api("GET", "/me/reminders", undefined, kk);
  assert.ok(settings.settings.off.includes("survey"));

  assert.deepEqual(await run(local("2026-12-16", "20:00")), []);
  assert.deepEqual(await run(local("2026-12-17", "12:00")), []);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'survey' AND seeker_id = 7105"), 0);

  // Ответ своими словами без вопроса — не сохраняется
  const r = await relay({
    message: { message_id: 12, from: late, chat: { id: late.id, type: "private" }, text: "привет", reply_to_message: { text: "✍️ Ответ на опрос: …" } },
  });
  assert.equal(r.json.handled, true);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM survey_answers WHERE text IS NOT NULL"), 0);
});

test("карточка в приложении: ответ без входа, только числа за день, не больше пяти в день с одного адреса", async () => {
  await setup();
  clock = local("2026-12-04", "13:00");
  const post = (body: unknown, ip = "10.0.0.1") => s.call("POST", "/me/survey", { headers: { "x-forwarded-for": ip }, body });
  assert.equal((await post({ segment: "sheet_close", answer: "no_whatsapp" })).status, 204);
  assert.equal((await post({ segment: "sheet_close", answer: "far" })).status, 400);
  assert.equal((await post({ segment: "nope", answer: "later" })).status, 400);
  for (let i = 0; i < 6; i++) await post({ segment: "sheet_close", answer: "later" });
  await post({ segment: "sheet_close", answer: "later" }, "10.0.0.2");
  const r = await s.call("POST", "/me/survey", { headers: auth(AIGERIM), body: { segment: "sheet_close", answer: "not_fit" } });
  assert.equal(r.status, 204);
  const a = await s.call("GET", "/admin/survey", { headers: admin });
  assert.deepEqual(a.json.app, [
    { segment: "sheet_close", answer: "later", n: 5 },
    { segment: "sheet_close", answer: "no_whatsapp", n: 1 },
    { segment: "sheet_close", answer: "not_fit", n: 1 },
  ]);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM survey_counts WHERE day = '2026-12-04'"), 3);
});
