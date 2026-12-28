import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { publicNumbers, responsiveVacancies } from "../src/internal.ts";
import { roleKey } from "../src/digest.ts";
import { runReminders, type BotDeps } from "../src/reminder-bot.ts";
import { putVideo } from "../src/seekers.ts";
import { Bot, internalKey } from "../src/telegram.ts";
import { AIGERIM, count, fakeBot, initDataFor, NOW, startServer, TOKEN, type Sent, type TestServer } from "./helpers.ts";

// Время в тестах: NOW — среда 4 ноября, 11:00 в Алматы (06:00 UTC). Казахстан живёт по UTC+5
const local = (day: string, time: string) => Date.parse(`${day}T${time}:00+05:00`);
const utc = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");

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
const vacancy = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `almatyrabota1-${21258 + n}`,
  title: `Бариста ${n}`,
  employer: "Кафе «Зерно»",
  city: "almaty",
  address: "ул. Сыганак, 2",
  map: "https://2gis.kz/almaty/search/sygnak",
  url: `https://vacante.kz/v/almatyrabota1-${21258 + n}/`,
  source_url: "https://t.me/almatyrabota1/21258",
  contact: ["whatsapp", "phone"],
  ...extra,
});

/** Пост с номером, как его отдаёт t.me/…?embed=1. */
const POST_HTML =
  `<div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="almatyrabota1/21258" data-view="x">` +
  `<div class="tgme_widget_message_text js-message_text" dir="auto">Требуется бариста<br/>WhatsApp: 8 701 123 45 67</div>` +
  `<div class="tgme_widget_message_footer compact js-message_footer"></div></div>`;
const fakeFetch = (async (url: string | URL) =>
  new Response(String(url) === "https://t.me/almatyrabota1/21258?embed=1&mode=tme" ? POST_HTML : "<html></html>")) as typeof fetch;

let clock = NOW;
let s: TestServer;
let deps: BotDeps;
afterEach(() => s?.close());

async function setup(bot?: Bot, fetcher: typeof fetch = fakeFetch) {
  clock = NOW;
  s = await startServer({ now: () => clock, fetch: fetcher });
  deps = { db: s.db, bot: bot ?? fakeBot(s.sent), config: s.config, fetch: fetcher, now: () => clock };
}

type User = { id: number; first_name: string; language_code?: string };
const auth = (user: User = AIGERIM) => ({ authorization: `tma ${initDataFor(user, clock / 1000 - 60)}` });
const api = async (method: string, path: string, body?: unknown, user: User = AIGERIM) => {
  const r = await s.call(method, path, { headers: auth(user), body });
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${r.text}`);
  return r.json;
};

async function createProfile(user: User = AIGERIM, lang = "ru") {
  const r = await s.call("PUT", "/me/profile", {
    headers: { ...auth(user), "x-vacante-beta": "1" },
    body: { consent: CONSENT, profile: { ...ANKETA, name: user.first_name }, lang },
  });
  assert.equal(r.status, 201, r.text);
}

/** Отклик с нужной стадией и полями. */
async function application(n: number, patch: Record<string, unknown>, user: User = AIGERIM, extra: Record<string, unknown> = {}) {
  const { application } = await api("POST", "/me/applications", { vacancy: vacancy(n, extra) }, user);
  await api("PATCH", `/me/applications/${application.id}`, patch, user);
  return application.id as number;
}

type View = { id: number; kind: string; due_at: string; status: string; active: boolean; application: { id: number } | null };
const reminders = async (user: User = AIGERIM) => (await api("GET", "/me/reminders", undefined, user)) as {
  reminders: View[];
  due: number;
  settings: { off: string[]; bot: boolean };
};
const active = async (user: User = AIGERIM) =>
  (await reminders(user)).reminders.filter((r) => r.active).map((r) => `${r.kind} ${r.due_at}`);

/** Что ушло в бот: сообщения с напоминаниями. */
const messages = (from = 0) => s.sent.slice(from).filter((m) => m.method === "sendMessage");
const buttons = (m: Sent) =>
  ((m.body.reply_markup as { inline_keyboard?: { text: string; callback_data?: string; url?: string; web_app?: { url: string } }[][] })
    ?.inline_keyboard ?? []).flat();
const run = async (when: number) => {
  clock = when;
  const before = s.sent.length;
  await runReminders(deps);
  return messages(before);
};

const relay = (update: unknown) =>
  s.call("POST", "/internal/telegram", { headers: { authorization: `Bearer ${internalKey(TOKEN)}` }, body: update });
/** Нажать кнопку под сообщением бота. */
async function press(m: Sent, data: string, user: User = AIGERIM) {
  const before = s.sent.length;
  const r = await relay({
    callback_query: {
      id: `cq-${data}`,
      from: user,
      data,
      message: { message_id: 500, chat: { id: user.id, type: "private" }, text: String(m.body.text) },
    },
  });
  assert.equal(r.json.handled, true);
  await s.idle();
  return s.sent.slice(before);
}
const say = async (text: string, user: User = AIGERIM) => {
  const before = s.sent.length;
  const r = await relay({ message: { message_id: 10, from: user, chat: { id: user.id, type: "private" }, text } });
  return { handled: r.json.handled as boolean, sent: s.sent.slice(before) };
};
/** Первый знак сообщения: эмодзи в начале. */
const first = (m: Sent) => Array.from(String(m.body.text))[0];
const callbackOf = (m: Sent, action: string) => {
  const b = buttons(m).find((x) => x.callback_data?.endsWith(`:${action}`));
  assert.ok(b, `нет кнопки ${action} в ${JSON.stringify(buttons(m))}`);
  return b.callback_data!;
};

test("напоминания по откликам и профилю: когда какие", async () => {
  await setup();
  await createProfile();
  await application(1, { stage: "sent", method: "whatsapp" });
  await application(2, { stage: "sent", method: "call" });
  assert.deepEqual(await active(), [
    `profile ${utc(local("2026-11-05", "11:00"))}`,
    `write_again ${utc(local("2026-11-06", "11:00"))}`,
    `status_check ${utc(local("2026-11-11", "11:00"))}`,
    `status_check ${utc(local("2026-11-11", "11:00"))}`,
  ]);
  // «Написать ещё раз» только для WhatsApp и Telegram: позвонить можно и без напоминания
  const { reminders: list, due } = await reminders();
  assert.equal(list.filter((r) => r.kind === "write_again").length, 1);
  assert.equal(due, 0);

  // Собеседование в четверг в 15:00: накануне в 19:00, за два часа и «Как прошло?» в пятницу утром
  const id = await application(3, { interview_at: utc(local("2026-11-05", "15:00")) });
  const interview = (await active()).filter((r) => /^(interview|how)/.test(r));
  assert.deepEqual(interview, [
    `interview_eve ${utc(local("2026-11-04", "19:00"))}`,
    `interview_soon ${utc(local("2026-11-05", "13:00"))}`,
    `how_was_it ${utc(local("2026-11-06", "10:00"))}`,
  ]);
  assert.equal((await reminders()).due, 1); // сегодня в 19:00

  // Перенесли на пятницу 8:00: прежние отменены, за два часа — не раньше 7:00
  await api("PATCH", `/me/applications/${id}`, { interview_at: utc(local("2026-11-06", "08:00")) });
  const moved = await reminders();
  assert.deepEqual(
    moved.reminders.filter((r) => r.active && r.application?.id === id).map((r) => `${r.kind} ${r.due_at}`),
    [
      `interview_eve ${utc(local("2026-11-05", "19:00"))}`,
      `interview_soon ${utc(local("2026-11-06", "07:00"))}`,
      `how_was_it ${utc(local("2026-11-07", "10:00"))}`,
    ],
  );
  // Отменённое системой в историю не попадает
  assert.equal(moved.reminders.filter((r) => r.application?.id === id).length, 3);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE status = 'dismissed' AND closed_by = 'system'"), 3);

  // Предложили работу с выходом в понедельник: накануне вечером адрес и что взять
  await api("PATCH", `/me/applications/${id}`, { stage: "offer", start_at: "2026-11-09" });
  assert.ok((await active()).includes(`start_eve ${utc(local("2026-11-08", "19:00"))}`));
  assert.equal((await active()).filter((r) => r.startsWith("interview")).length, 0);
});

test("итог недели в понедельник, если на прошлой неделе были отклики", async () => {
  await setup();
  await createProfile();
  await application(1, { stage: "sent", method: "hh" });
  clock = local("2026-11-09", "08:00");
  assert.ok((await active()).includes(`week ${utc(local("2026-11-09", "10:00"))}`));
  const [week] = await run(local("2026-11-09", "10:00"));
  assert.ok(week);
  assert.match(String(week.body.text), /Итог прошлой недели: 1 отклик, 0 посмотрели, 0 приглашений/);
  assert.deepEqual(
    buttons(week).map((b) => b.text),
    ["📋 Мои отклики", "🃏 Листать вакансии", "🔕 Не присылать такие"],
  );
  assert.match(buttons(week)[0]!.web_app!.url, /\/app\/\?tab=applications&city=almaty$/);
  // Через неделю без откликов итога нет
  clock = local("2026-11-16", "09:00");
  assert.equal((await active()).filter((r) => r.startsWith("week")).length, 0);
});

test("в бот: с 9 до 21, не больше двух в день, за два часа до собеседования — с 7:00", async () => {
  await setup();
  await createProfile();
  await application(1, { stage: "sent", method: "whatsapp" });
  await application(2, { stage: "sent", method: "telegram" });
  await application(3, { stage: "interview", interview_at: utc(local("2026-11-06", "08:00")) });
  await api("POST", "/me/reminders", { text: "Позвонить в кафе", at: utc(local("2026-11-06", "14:00")) });

  // Четверг: утром «Работодатель ответил?» по первому отклику (кружок ждёт: подсказка в день одна), собеседование вечером
  assert.deepEqual(await run(local("2026-11-05", "08:59")), []);
  const [day1, ...more] = await run(local("2026-11-05", "11:00"));
  assert.deepEqual(more, []);
  assert.equal(day1?.body.text, "❓ Работодатель ответил на отклик «Бариста 1» (Кафе «Зерно»)? Пригласили — отметьте, и Vacante напомнит о собеседовании.");
  assert.deepEqual(buttons(day1!).map((b) => b.text).slice(0, 3), ["🎉 Пригласили", "Отказали", "Пока нет"]);
  const [eve] = await run(local("2026-11-05", "19:00"));
  assert.ok(eve);
  assert.match(String(eve.body.text), /^📅 Завтра в 08:00 собеседование: «Бариста 3» \(Кафе «Зерно»\)\.\nАдрес: ул\. Сыганак, 2\.$/);
  assert.deepEqual(
    buttons(eve).map((b) => b.text),
    ["🗺 Адрес на карте", "⏰ Опаздываю", "🔁 Перенести", "🔕 Не присылать такие"],
  );
  assert.match(buttons(eve)[2]!.web_app!.url, /\/app\/\?tab=applications&app=\d+&city=almaty$/);

  // Пятница: за два часа до собеседования в 7:00, хотя окно с 9:00
  assert.deepEqual(await run(local("2026-11-06", "06:55")), []);
  const [soon] = await run(local("2026-11-06", "07:00"));
  assert.match(String(soon?.body.text), /^⏰ Сегодня в 08:00 собеседование/);

  // Две подсказки «Написать ещё раз» — в день только одна, второе место остаётся своему напоминанию
  const [again, ...rest] = await run(local("2026-11-06", "11:00"));
  assert.deepEqual(rest, []);
  assert.match(String(again?.body.text), /пока тихо: профиль не открывали/);
  const [mine] = await run(local("2026-11-06", "14:00"));
  assert.equal(mine?.body.text, "🔔 Позвонить в кафе");
  assert.deepEqual(await run(local("2026-11-06", "14:05")), []); // лимит

  // «Через час»: отложенное приходит, хотя лимит дня исчерпан
  const pressed = await press(mine!, callbackOf(mine!, "snooze"));
  assert.match(String(pressed.find((m) => m.method === "editMessageText")?.body.text), /⏰ Напомню в 15:05\.$/);
  assert.deepEqual(await run(local("2026-11-06", "15:00")), []);
  assert.equal((await run(local("2026-11-06", "15:05")))[0]?.body.text, "🔔 Позвонить в кафе");
  assert.deepEqual(await run(local("2026-11-06", "21:00")), []);

  // Суббота: «Как прошло?» и вторая подсказка
  const saturday = await run(local("2026-11-07", "11:00"));
  assert.deepEqual(
    saturday.map((m) => String(m.body.text).slice(0, 2)),
    ["🤝", "✉️"],
  );
  // Подборка тоже подсказка: место дня занято «Написать ещё раз», она ждёт до 20:00 и закроется.
  // Ждёт и кружок: он придёт в воскресенье утром, до конца своего срока (4 дня после первого отклика)
  assert.deepEqual(
    count(s, "SELECT COUNT(*) AS n FROM reminders WHERE status = 'waiting' AND due_at <= ? AND kind != 'digest' AND kind != 'profile'", utc(clock)),
    0,
  );
  assert.deepEqual((await run(local("2026-11-08", "09:00"))).map((m) => buttons(m)[0]?.text), ["🎥 Записать кружок"]);
});

test("«Написать ещё раз»: WhatsApp с вежливым текстом и ссылкой на профиль, номер нигде не записан", async () => {
  await setup();
  await createProfile();
  await application(1, { stage: "sent", method: "whatsapp" });
  const [m] = await run(local("2026-11-06", "11:00"));
  assert.ok(m);
  const wa = buttons(m)[0]!;
  assert.equal(wa.text, "💬 Написать в WhatsApp");
  const text = decodeURIComponent(new URL(wa.url!).searchParams.get("text")!);
  assert.match(wa.url!, /^https:\/\/wa\.me\/77011234567\?text=/);
  assert.match(text, /^Здравствуйте! Напоминаю о своём отклике на вакансию «Бариста 1»\. Вакансия ещё актуальна\?\nМой профиль: https:\/\/p\.vacante\.kz\/\w{8}$/);
  assert.deepEqual(buttons(m).slice(1).map((b) => b.text), ["Не надо", "🔕 Не присылать такие"]);
  assert.equal(m.body.chat_id, AIGERIM.id);

  // «Не надо» убирает напоминание и кнопки
  const pressed = await press(m, callbackOf(m, "no"));
  const edit = pressed.find((x) => x.method === "editMessageText");
  assert.match(String(edit?.body.text), /\n\nХорошо, не будем\.$/);
  assert.equal(edit?.body.reply_markup, undefined);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'write_again' AND status = 'dismissed' AND closed_by = 'seeker'"), 1);

  // Повторное нажатие: напоминание уже закрыто
  const again = await press(m, callbackOf(m, "no"));
  assert.equal(again.find((x) => x.method === "answerCallbackQuery")?.body.text, "Это напоминание уже неактуально.");

  const tables = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  for (const { name } of tables) {
    const rows = s.db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[];
    assert.equal(JSON.stringify(rows).includes("7011234567"), false, `номер в таблице ${name}`);
  }
});

test("кнопки «Пригласили», «Не присылать такие», «Опаздываю» и «Записать кружок»", async () => {
  await setup();
  await createProfile();
  const id = await application(1, { stage: "sent", method: "call" });
  const [check] = await run(local("2026-11-11", "11:00"));
  assert.match(String(check?.body.text), /^❓ Что с откликом на «Бариста 1» \(Кафе «Зерно»\)\? Прошла неделя/);
  assert.deepEqual(buttons(check!).map((b) => b.text), ["🎉 Пригласили", "Отказали", "Тишина", "🔕 Не присылать такие"]);

  // Чужое напоминание не нажмётся
  const other = { id: 7002, first_name: "Ерлан", language_code: "kk" };
  const foreign = await press(check!, callbackOf(check!, "invited"), other);
  assert.equal(foreign.find((x) => x.method === "answerCallbackQuery")?.body.text, "Бұл еске салғыш енді өзекті емес.");

  // «Пригласили» меняет стадию отклика, приложение открывать не нужно
  const pressed = await press(check!, callbackOf(check!, "invited"));
  assert.match(String(pressed.find((x) => x.method === "editMessageText")?.body.text), /✓ Отмечено: Пригласили\.$/);
  const view = await api("GET", `/me/applications/${id}`);
  assert.equal(view.stage, "invited");
  assert.equal(view.events.at(-1).by, "seeker");

  // Собеседование: «Опаздываю» присылает готовый текст с кнопкой WhatsApp
  await api("PATCH", `/me/applications/${id}`, { interview_at: utc(local("2026-11-12", "15:00")) });
  const [soon] = await run(local("2026-11-12", "13:00"));
  assert.ok(soon);
  const late = await press(soon, callbackOf(soon, "late"));
  const text = late.find((x) => x.method === "sendMessage");
  assert.match(String(text?.body.text), /^Текст для работодателя, его можно скопировать:\n\nЗдравствуйте! Это Айгерим, у меня в 15:00 собеседование по вакансии «Бариста 1»\. Немного опаздываю/);
  assert.match(buttons(text!)[0]!.url!, /^https:\/\/wa\.me\/77011234567\?text=/);
  // Под напоминанием кнопки остаются: может, ещё понадобится карта
  assert.equal(late.some((x) => x.method === "editMessageText"), false);

  // «Не присылать такие»: группа выключается, в профиле это видно
  const off = await press(soon, callbackOf(soon, "off"));
  assert.match(String(off.find((x) => x.method === "editMessageText")?.body.text), /больше не придут/);
  const after = await reminders();
  assert.deepEqual(after.settings, { off: ["interviews"], bot: true });
  assert.equal(after.reminders.filter((r) => r.active && r.kind.startsWith("interview")).length, 0);
  assert.equal(after.reminders.filter((r) => r.active && r.kind === "how_was_it").length, 0);

});

test("«Записать кружок» на следующий день после первого отклика, пока кружка нет", async () => {
  await setup();
  await createProfile();
  // Без отправленного отклика кружок не просим: его некому смотреть
  assert.equal((await active()).filter((r) => r.startsWith("profile")).length, 0);
  await application(1, { stage: "sent", method: "call" });
  const [video] = await run(local("2026-11-05", "11:00"));
  assert.ok(video);
  assert.match(String(video.body.text), /^🎥 Профиль с кружком открывают охотнее/);
  const prompt = await press(video, callbackOf(video, "video"));
  assert.match(String(prompt.find((x) => x.method === "sendMessage")?.body.text), /^🎥 Запишите кружок для профиля/);
  assert.match(String(prompt.find((x) => x.method === "editMessageText")?.body.text), /\n\n✅ Готово\.$/);

  // Кружок записали раньше: напоминание отменяется и не приходит
  const other = { id: 7002, first_name: "Ерлан" };
  clock = NOW;
  await createProfile(other);
  await application(1, { stage: "sent", method: "call" }, other);
  assert.equal((await active(other)).filter((r) => r.startsWith("profile")).length, 1);
  putVideo(s.db, other.id, { file_id: "f", file_unique_id: "u", file: "f.mp4", poster: null, duration: 30, size: 100, recorded_at: utc(clock) });
  assert.equal((await active(other)).filter((r) => r.startsWith("profile")).length, 0);
  assert.deepEqual(await run(local("2026-11-05", "11:00")), []);
});

test("свои напоминания и настройки в приложении", async () => {
  await setup();
  await createProfile();
  const bad = [
    { text: "", at: utc(NOW + 3_600_000) },
    { text: "Позвонить", at: "завтра" },
    { text: "Позвонить", at: utc(NOW - 86_400_000) },
    { text: "Позвонить", at: utc(NOW + 200 * 86_400_000) },
  ];
  for (const body of bad) assert.equal((await s.call("POST", "/me/reminders", { headers: auth(), body })).status, 400);

  const created = await api("POST", "/me/reminders", { text: "  Позвонить   в кафе\nв среду ", at: utc(local("2026-11-04", "15:00")) });
  const mine = created.reminders.find((r: View) => r.id === created.id);
  assert.equal(mine.text, "Позвонить в кафе в среду");
  assert.equal(mine.kind, "custom");
  assert.equal(created.due, 1);

  // «Отложить» из приложения: на час, но в окне с 9 до 21
  clock = local("2026-11-04", "20:30");
  const snoozed = await api("PATCH", `/me/reminders/${created.id}`, { action: "snooze" });
  assert.equal(snoozed.reminders.find((r: View) => r.id === created.id).due_at, utc(local("2026-11-05", "09:00")));
  const done = await api("PATCH", `/me/reminders/${created.id}`, { action: "done" });
  const closed = done.reminders.find((r: View) => r.id === created.id);
  assert.deepEqual([closed.status, closed.active], ["done", false]); // в истории
  assert.equal((await s.call("PATCH", `/me/reminders/${created.id}`, { headers: auth(), body: { action: "done" } })).status, 404);
  assert.equal((await s.call("PATCH", "/me/reminders/abc", { headers: auth(), body: { action: "done" } })).status, 404);
  assert.equal((await s.call("PATCH", `/me/reminders/${created.id}`, { headers: auth(), body: { action: "sleep" } })).status, 400);

  // Чужое не трогается
  const other = { id: 7002, first_name: "Ерлан" };
  await createProfile(other, "kk");
  const theirs = await api("POST", "/me/reminders", { text: "Менікі", at: utc(clock + 3_600_000) }, other);
  assert.equal((await s.call("PATCH", `/me/reminders/${theirs.id}`, { headers: auth(), body: { action: "dismiss" } })).status, 404);
  await api("PATCH", `/me/reminders/${theirs.id}`, { action: "dismiss" }, other);

  // Настройки: какие группы выключены и присылать ли в бот
  assert.equal((await s.call("PUT", "/me/reminders/settings", { headers: auth(), body: { off: ["nope"], bot: true } })).status, 400);
  assert.equal((await s.call("PUT", "/me/reminders/settings", { headers: auth(), body: { off: [] } })).status, 400);
  await application(1, { stage: "sent", method: "whatsapp" });
  assert.equal((await active()).filter((r) => r.startsWith("write_again")).length, 1);
  const saved = await api("PUT", "/me/reminders/settings", { off: ["applications", "profile"], bot: false });
  assert.deepEqual(saved.settings, { off: ["applications", "profile"], bot: false });
  assert.deepEqual(await active(), []);

  // Бот выключен: в приложении напоминание есть, в чат не приходит
  await api("POST", "/me/reminders", { text: "Купить санкнижку", at: utc(local("2026-11-05", "10:00")) });
  assert.deepEqual(await run(local("2026-11-05", "10:00")), []);
  assert.equal((await reminders()).due, 1);
  await api("PUT", "/me/reminders/settings", { off: [], bot: true });
  assert.equal((await run(local("2026-11-05", "10:05")))[0]?.body.text, "🔔 Купить санкнижку");

  // Удаление профиля стирает и напоминания
  await api("DELETE", "/me");
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE seeker_id = ?", AIGERIM.id), 0);
  assert.equal((await s.call("GET", "/me/reminders", { headers: auth() })).status, 404);
});

test("человек заблокировал бота: напоминание не повторяется, в приложении оно есть", async () => {
  const sent: Sent[] = [];
  const blocked = new Bot(TOKEN, (async (url: string | URL, init?: RequestInit) => {
    sent.push({ method: String(url).split("/").pop() ?? "", body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }));
  }) as typeof fetch);
  await setup(blocked);
  await createProfile();
  await api("POST", "/me/reminders", { text: "Позвонить", at: utc(local("2026-11-04", "12:00")) });
  clock = local("2026-11-04", "12:00");
  await runReminders(deps);
  await runReminders(deps);
  assert.equal(sent.filter((m) => m.method === "sendMessage").length, 1);
  const [r] = (await reminders()).reminders;
  assert.deepEqual([r?.status, r?.active], ["sent", true]);
});

test("/otkliki и /napominaniya в боте", async () => {
  await setup();
  // Без профиля: предложение его создать
  const none = await say("/otkliki");
  assert.equal(none.handled, true);
  assert.match(String(none.sent[0]?.body.text), /^Отклики и напоминания хранятся в профиле/);
  assert.match(buttons(none.sent[0]!)[0]!.web_app!.url, /\/app\/\?tab=profile$/);

  // Профиль без откликов: напоминаний нет (кружок — после первого отклика, подборка в список не входит)
  await createProfile();
  const fresh = await say("/napominaniya@vacantekz_bot");
  assert.match(String(fresh.sent[0]?.body.text), /^Напоминаний пока нет/);

  await application(1, { stage: "interview", interview_at: utc(local("2026-11-05", "15:00")) });
  await application(2, { stage: "sent", method: "whatsapp" });
  await application(3, { stage: "offer", start_at: "2026-11-09" });
  await api("POST", "/me/applications", { vacancy: vacancy(4) });

  const apps = await say("/otkliki");
  assert.equal(
    apps.sent[0]?.body.text,
    "📋 Ваши отклики\n\nСобеседования\n• Бариста 1, Кафе «Зерно»: собеседование завтра в 15:00\n\n" +
      "Работа\n• Бариста 3, Кафе «Зерно»: выход 9 ноября\n\nЖдут ответа\n• Бариста 2, Кафе «Зерно»: отправлен\n\nНравится: 1",
  );
  assert.match(buttons(apps.sent[0]!)[0]!.web_app!.url, /\/app\/\?tab=applications&city=almaty$/);

  const list = await say("/napominaniya");
  assert.equal(
    list.sent[0]?.body.text,
    "🔔 Напоминания\n\nСегодня\n• 19:00 Собеседование: «Бариста 1»\n\n" +
      "Завтра\n• 11:00 Записать кружок для профиля\n• 13:00 Собеседование: «Бариста 1»\n\n" +
      "Позже\n• 6 ноября в 10:00 Как прошло собеседование?: «Бариста 1»\n• 6 ноября в 11:00 Написать ещё раз: «Бариста 2»\n" +
      "• 8 ноября в 19:00 Выход на работу: «Бариста 3»\n• 11 ноября в 11:00 Что с откликом?: «Бариста 2»",
  );
  assert.match(buttons(list.sent[0]!)[0]!.web_app!.url, /\/app\/\?tab=reminders&city=almaty$/);

  // Обычный текст сервер не трогает
  assert.equal((await say("/otkliki_list")).handled, false);
});

test("«Удалось связаться?»: через час после попытки, «Да» отмечает отклик отправленным тем же способом", async () => {
  await setup();
  await createProfile();
  // 11:00: человек открыл WhatsApp из окна отклика, а «Да, отправлено» не нажал
  const id = await application(1, { tried: "whatsapp" });
  const tried = await api("GET", `/me/applications/${id}`);
  assert.equal(tried.stage, "liked");
  assert.equal(tried.tried_method, "whatsapp");
  assert.equal(tried.tried_at, utc(NOW));
  // Через полчаса рано
  assert.equal((await run(local("2026-11-04", "11:30"))).length, 0);
  const [m] = await run(local("2026-11-04", "12:05"));
  assert.equal(
    m?.body.text,
    "📨 Вы открывали WhatsApp по вакансии «Бариста 1» (Кафе «Зерно»). Удалось связаться с работодателем?",
  );
  assert.deepEqual(buttons(m!).map((b) => b.text), ["✅ Да, отклик отправлен", "Ещё нет", "📋 Открыть отклик", "🔕 Не присылать такие"]);
  assert.match(buttons(m!)[2]!.web_app!.url, new RegExp(`tab=applications&app=${id}&city=almaty$`));

  const pressed = await press(m!, callbackOf(m!, "sent"));
  assert.match(String(pressed.find((x) => x.method === "editMessageText")?.body.text), /\n\n✓ Отмечено: Отправлен\.$/);
  const view = await api("GET", `/me/applications/${id}`);
  assert.equal(view.stage, "sent");
  assert.equal(view.method, "whatsapp", "способ — тот, которым пробовали");
  assert.ok(view.sent_at);
  assert.equal((await active()).some((x) => x.startsWith("contact_check")), false);
});

test("«Ещё нет» снимает попытку; отмеченный в приложении отклик вопрос отменяет; вечером — утром", async () => {
  await setup();
  await createProfile();
  const a = await application(1, { tried: "call" });
  const b = await application(2, { tried: "whatsapp" });
  // Во втором отклике человек вернулся в приложение и сам нажал «Да, отправлено»
  await api("PATCH", `/me/applications/${b}`, { stage: "sent", method: "whatsapp" });
  const sent = (await run(local("2026-11-04", "12:05"))).filter((m) => String(m.body.text).startsWith("📨"));
  assert.equal(sent.length, 1);
  assert.match(String(sent[0]!.body.text), /^📨 Вы звонили по вакансии «Бариста 1»/);

  const pressed = await press(sent[0]!, callbackOf(sent[0]!, "notyet"));
  assert.match(String(pressed.find((x) => x.method === "editMessageText")?.body.text), /Вакансия осталась в «Мои»/);
  const view = await api("GET", `/me/applications/${a}`);
  assert.equal(view.stage, "liked");
  assert.equal(view.tried_at, null);
  assert.equal(view.tried_method, null);

  // Попытка в 20:30: в 21:30 бот уже молчит, вопрос приходит утром в 9:00
  clock = local("2026-11-04", "20:30");
  const c = await application(3, { tried: "telegram" });
  assert.equal((await run(local("2026-11-04", "21:35"))).length, 0);
  const [morning] = (await run(local("2026-11-05", "09:00"))).filter((m) => String(m.body.text).startsWith("📨"));
  assert.match(String(morning?.body.text), /^📨 Вы открывали чат в Telegram по вакансии «Бариста 3»/);
  assert.ok(c);
});

test("«Удалось связаться?» по-казахски", async () => {
  await setup();
  const kk = { id: 7002, first_name: "Ерлан", language_code: "kk" };
  await createProfile(kk, "kk");
  await application(1, { tried: "hh" }, kk, { source_url: "https://hh.kz/vacancy/1", contact: [] });
  const [m] = (await run(local("2026-11-04", "12:05"))).filter((x) => String(x.body.text).startsWith("📨"));
  assert.equal(m?.body.text, "📨 «Бариста 1» (Кафе «Зерно») бос орны бойынша hh.kz-тегі өтінімді аштыңыз. Жұмыс берушімен байланыса алдыңыз ба?");
  assert.deepEqual(buttons(m!).slice(0, 3).map((b) => b.text), ["✅ Иә, өтінім жіберілді", "Әлі жоқ", "📋 Өтінімді ашу"]);
});

test("«Работодатель ответил?» через сутки после отклика: только в боте, «Пока нет» стадию не меняет", async () => {
  await setup();
  await createProfile();
  const a = await application(1, { stage: "sent", method: "whatsapp" });
  await application(2, { stage: "sent", method: "call" });
  // Во вкладке «Напоминания» его нет: там только недельные «Что с откликом?» по обоим откликам
  assert.equal((await reminders()).reminders.filter((r: View) => r.kind === "status_check").length, 2);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE key LIKE 'answer_day1:%'"), 1);
  const [ask, ...rest] = await run(local("2026-11-05", "11:00"));
  assert.deepEqual(rest, []); // после звонка не спрашиваем
  assert.match(String(ask?.body.text), /^❓ Работодатель ответил на отклик «Бариста 1»/);
  const pressed = await press(ask!, callbackOf(ask!, "wait"));
  assert.match(String(pressed.find((m) => m.method === "editMessageText")?.body.text), /✓ Хорошо, ждём ответа\.$/);
  assert.equal((await api("GET", `/me/applications/${a}`)).stage, "sent");
  // Недельный вопрос остался
  assert.equal((await active()).filter((r) => r.startsWith("status_check")).length, 2);

  // По-казахски и «Пригласили»
  const kk = { id: 7003, first_name: "Ерлан", language_code: "kk" };
  clock = NOW;
  await createProfile(kk, "kk");
  const b = await application(3, { stage: "sent", method: "telegram" }, kk);
  const [kkAsk] = (await run(local("2026-11-05", "12:00"))).filter((m) => String(m.body.text).startsWith("❓"));
  assert.match(String(kkAsk?.body.text), /жұмыс беруші жауап берді ме\?/);
  assert.deepEqual(buttons(kkAsk!).slice(0, 3).map((x) => x.text), ["🎉 Шақырды", "Бас тартты", "Әзірге жоқ"]);
  await press(kkAsk!, callbackOf(kkAsk!, "invited"), kk);
  assert.equal((await api("GET", `/me/applications/${b}`, undefined, kk)).stage, "invited");
});

test("«Работодатель молчит»: через сутки три похожие вакансии с номером в объявлении вместо вопроса", async () => {
  const at = (day: string, time: string) => new Date(local(day, time)).toISOString();
  const wa = { contact: ["whatsapp", "phone"] };
  const city = [
    // Тот же работодатель, что молчит, без номера (hh.kz), старше недели и уже в откликах — мимо
    { id: "almatyrabota1-11", title: "Бариста", employer: "Кафе «Зерно»", posted_at: at("2026-11-04", "08:00"), ...wa },
    { id: "hh-12", title: "Бариста", employer: "Кофе Хаус", posted_at: at("2026-11-04", "09:00") },
    { id: "almatyrabota1-13", title: "Бариста", employer: "Старая", posted_at: at("2026-10-20", "09:00"), ...wa },
    { id: "almatyrabota1-14", title: "Бариста", employer: "Уже есть", posted_at: at("2026-11-04", "10:00"), ...wa },
    { id: "almatyrabota1-15", title: "Бариста, Официант", employer: "Кафе Б", pay: "8 000 ₸/смена", posted_at: at("2026-11-04", "12:00"), ...wa },
    { id: "almatyrabota1-16", title: "Бариста", employer: "Кофейня А", posted_at: at("2026-11-04", "15:00"), contact: ["phone"] },
    { id: "almatyrabota1-17", title: "Повар", employer: "Столовая", posted_at: at("2026-11-04", "16:00"), ...wa },
    { id: "almatyrabota1-18", title: "Бариста", employer: "Кофейня В", posted_at: at("2026-11-04", "11:00"), ...wa },
    { id: "almatyrabota1-19", title: "Бариста", employer: "Кофейня Г", posted_at: at("2026-11-04", "07:00"), ...wa },
  ];
  const fetcher = (async (url: string | URL) =>
    String(url) === "https://vacante.kz/app/data/almaty.json"
      ? Response.json({ city: "almaty", vacancies: city })
      : new Response("not found", { status: 404 })) as typeof fetch;
  await setup(undefined, fetcher);
  await createProfile();
  const a = await application(1, { stage: "sent", method: "whatsapp" }, AIGERIM, { title: "Бариста" });
  await api("POST", "/me/applications", { vacancy: vacancy(2, { id: "almatyrabota1-14", title: "Бариста" }) });

  const [msg, digest, ...rest] = await run(local("2026-11-05", "11:00"));
  assert.deepEqual(rest, []);
  // Подборка в тот же час их не повторяет: новых, кроме них, нет, остаётся «В «Мои» ждёт отклика»
  assert.equal(digest?.body.text, "📋 В «Мои» 1 вакансия ждёт отклика: откликнуться можно в два касания.");
  assert.equal(
    msg?.body.text,
    "⏳ По отклику «Бариста» (Кафе «Зерно») пока тишина? Многие отвечают через день-два. Чтобы не ждать впустую, вот " +
      "3 похожие вакансии с номером прямо в объявлении: нажмите, и окно отклика откроется сразу.\n\n" +
      "• Бариста · Кофейня А\n• Бариста, Официант · Кафе Б · 8 000 ₸/смена\n• Бариста · Кофейня В",
  );
  assert.deepEqual(
    buttons(msg!).map((b) => b.text),
    ["Бариста · Кофейня А", "Бариста, Официант · Кафе Б", "Бариста · Кофейня В", "🎉 Меня уже пригласили", "🔕 Не присылать такие"],
  );
  // Кнопка сразу на окно отклика, с меткой «sim»
  assert.equal(buttons(msg!)[0]!.web_app!.url, "https://vacante.kz/app/?tgWebAppStartParam=ssim_a_almaty_almatyrabota1-16");
  // Какие вакансии ушли, записано: по ним статистика считает отклики
  assert.equal(
    (s.db.prepare("SELECT text FROM reminders WHERE key LIKE 'answer_day1:%'").get() as { text: string }).text,
    "similar:almatyrabota1-16,almatyrabota1-15,almatyrabota1-18",
  );
  await press(msg!, callbackOf(msg!, "invited"));
  assert.equal((await api("GET", `/me/applications/${a}`)).stage, "invited");

  // Похожих нет (лента без номеров) — прежний вопрос
  for (const v of city) delete (v as { contact?: string[] }).contact;
  const kk = { id: 7003, first_name: "Ерлан", language_code: "kk" };
  clock = NOW;
  await createProfile(kk, "kk");
  await application(3, { stage: "sent", method: "telegram" }, kk, { title: "Бариста" });
  const [ask] = await run(local("2026-11-05", "12:00"));
  assert.match(String(ask?.body.text), /^❓ .*жұмыс беруші жауап берді ме\?/);
});

/**
 * Лента приложения vacante.kz/app/data: город и файл профессии «Бариста», остальное 404. В ленте только то,
 * что уже вышло к часу теста, как на сайте. hh-5 — вакансия с Про (top), если не сказано иначе.
 */
function feedFetch(o: { top?: boolean } = {}): { fetcher: typeof fetch; asked: string[]; city: Record<string, unknown>[] } {
  const at = (day: string, time: string) => new Date(local(day, time)).toISOString();
  const item = (id: string, title: string, posted: string, extra: Record<string, unknown> = {}) => ({ id, title, posted_at: posted, ...extra });
  const city = [
    item("almatyrabota1-1", "Бариста", at("2026-11-05", "08:00"), { employer: "Кофейня А", pay: "250 000 ₸/мес", lat: 43.245, lon: 76.95 }),
    item("almatyrabota1-2", "Бариста, Официант", at("2026-11-04", "20:00"), { employer: "Кафе Б", lat: 43.33, lon: 76.945 }),
    item("almatyrabota1-3", "Повар", at("2026-11-05", "09:00")),
    item("almatyrabota1-4", "Бариста", at("2026-11-03", "09:00")),
    item("hh-5", "Бариста", at("2026-11-05", "07:00"), { employer: "Кофе Хаус", top: o.top !== false }),
    item(vacancy(9).id, "Бариста", at("2026-11-05", "10:00")),
  ];
  const role = [item("hh-7", "Бариста", at("2026-11-05", "06:00"), { employer: "Сеть В", lat: 43.24, lon: 76.946, approx: true })];
  const asked: string[] = [];
  const out = (list: Record<string, unknown>[]) => list.filter((v) => Date.parse(String(v.posted_at)) <= clock);
  const fetcher = (async (url: string | URL) => {
    asked.push(String(url));
    if (String(url) === "https://vacante.kz/app/data/almaty.json") return Response.json({ city: "almaty", vacancies: out(city) });
    if (String(url) === `https://vacante.kz/app/data/almaty/${roleKey("Бариста")}.json`) return Response.json({ role: "Бариста", vacancies: out(role) });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetcher, asked, city };
}

test("подборка: новые вакансии по профессиям раз в день, ближние к дому первыми, и что ждёт отклика в «Мои»", async () => {
  const feed = feedFetch({ top: false });
  await setup(undefined, feed.fetcher);
  const r = await s.call("PUT", "/me/profile", {
    headers: { ...auth(), "x-vacante-beta": "1" },
    body: { consent: CONSENT, profile: { ...ANKETA, home: { lat: 43.2401, lon: 76.9449, source: "phone" } }, lang: "ru" },
  });
  assert.equal(r.status, 201, r.text);
  // Сохранённая в «Мои» вакансия в подборку не попадает, зато о ней напомнят
  await api("POST", "/me/applications", { vacancy: vacancy(9) });

  // Подборка раз в день, в 10:00; первая — не раньше чем через три часа после профиля (профиль в 11:00): назавтра
  assert.deepEqual(await run(local("2026-11-04", "11:00")), []);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'digest'"), 0);
  assert.deepEqual(await run(local("2026-11-05", "09:00")), []);
  const [digest, ...rest] = await run(local("2026-11-05", "10:00"));
  assert.deepEqual(rest, []);
  assert.ok(digest);
  assert.equal(
    digest.body.text,
    "🆕 4 новые вакансии по вашим профессиям: Бариста.\n📍 1 из них ближе 5 км от дома.\n\n" +
      "• Бариста · Кофейня А · 250 000 ₸/мес · 700 м от дома\n• Бариста · Кофе Хаус\n• Бариста · Сеть В\n" +
      "• Бариста, Официант · Кафе Б · 10 км от дома\n\n" +
      "📋 В «Мои» 1 вакансия ждёт отклика: откликнуться можно в два касания.",
  );
  assert.deepEqual(buttons(digest).map((b) => b.text), [
    "Бариста · Кофейня А",
    "Бариста · Кофе Хаус",
    "Бариста · Сеть В",
    "Бариста, Официант · Кафе Б",
    "📋 Откликнуться из «Мои»",
    "🔕 Не присылать подборку",
  ]);
  assert.equal(buttons(digest)[0]!.web_app!.url, "https://vacante.kz/app/?tgWebAppStartParam=sdg_v_almaty_almatyrabota1-1");
  assert.match(buttons(digest)[4]!.web_app!.url, /\/app\/\?tab=applications&city=almaty$/);
  // Профиль и дом никуда не ушли: только общие файлы ленты, один на город и профессию
  assert.ok(feed.asked.every((u) => u.startsWith("https://vacante.kz/app/data/almaty")), feed.asked.join("\n"));
  // Во вкладке «Напоминания» подборки нет
  assert.equal((await reminders()).reminders.some((x) => x.kind === "digest"), false);
  // Первая подборка: «Присылать чаще» нет, человек ещё не открывал приложение после подборки
  assert.ok(!buttons(digest).some((b) => b.text === "🔔 Присылать чаще"));
  // Больше в этот день не приходит. Назавтра новых нет, а про «Мои» уже писали: молчим
  assert.deepEqual(await run(local("2026-11-05", "12:00")), []);
  assert.deepEqual(await run(local("2026-11-05", "18:00")), []);
  assert.deepEqual(await run(local("2026-11-06", "10:00")), []);

  // «Не присылать подборку» работает и вечером, когда подборка уже закрылась
  clock = local("2026-11-05", "21:30");
  const off = await press(digest, callbackOf(digest, "off"));
  assert.match(String(off.find((m) => m.method === "editMessageText")?.body.text), /больше не придут/);
  assert.deepEqual((await reminders()).settings, { off: ["digest"], bot: true });
  assert.deepEqual(await run(local("2026-11-09", "09:00")), []);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'digest' AND due_at > ?", utc(local("2026-11-07", "00:00"))), 0);
});

test("подборка: вакансия, попавшая в ленту уже после подборки, приходит в следующей", async () => {
  const feed = feedFetch({ top: false });
  await setup(undefined, feed.fetcher);
  const r = await s.call("PUT", "/me/profile", { headers: { ...auth(), "x-vacante-beta": "1" }, body: { consent: CONSENT, profile: ANKETA, lang: "ru" } });
  assert.equal(r.status, 201, r.text);
  // Подборка «чаще»: в 9, 12, 15 и 18
  s.db.prepare("UPDATE seekers SET digest_often = 1").run();
  assert.equal((await run(local("2026-11-05", "09:00"))).length, 1);
  const [noon, ...more] = await run(local("2026-11-05", "12:00"));
  assert.deepEqual(more, []);
  assert.match(String(noon?.body.text), /^🆕 1 новая вакансия по вашим профессиям: Бариста\.\n\n• Бариста$/);
  // Вышла в 11:50, а в ленту попала со сборкой после 12:00
  feed.city.push({ id: "almatyrabota1-50", title: "Бариста", posted_at: new Date(local("2026-11-05", "11:50")).toISOString(), employer: "Кофейня Г" });
  const [next, ...rest] = await run(local("2026-11-05", "15:00"));
  assert.deepEqual(rest, []);
  assert.match(String(next?.body.text), /^🆕 1 новая вакансия по вашим профессиям: Бариста\.\n\n• Бариста · Кофейня Г$/);
  // И больше не повторяется
  assert.deepEqual(await run(local("2026-11-05", "18:00")), []);
  assert.deepEqual(await run(local("2026-11-06", "09:00")), []);
});

test("подборка не занимает место подсказки по отклику, по-казахски", async () => {
  const feed = feedFetch({ top: false });
  await setup(undefined, feed.fetcher);
  const kk = { id: 7003, first_name: "Ерлан", language_code: "kk" };
  await createProfile(kk, "kk");
  // «Работодатель ответил?» через сутки после отклика и подборка в 12:00 уходят обе
  await application(1, { stage: "sent", method: "whatsapp" }, kk);
  const sent = await run(local("2026-11-05", "12:00"));
  assert.deepEqual(sent.map((m) => first(m)), ["❓", "🆕"]);
  const digest = sent[1]!;
  assert.match(String(digest.body.text), /^🆕 Мамандықтарыңыз бойынша 5 жаңа бос орын: Бариста\./);
  assert.doesNotMatch(String(digest.body.text), /үйден/); // дома в профиле нет: и расстояний нет
  assert.equal(buttons(digest).at(-1)?.text, "🔕 Іріктемені жібермеу");
  // Пустая не уходит: новых нет (кружок назавтра после отклика уходит своим чередом)
  assert.ok(!(await run(local("2026-11-06", "10:00"))).some((m) => first(m) === "🆕"));
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE key = 'digest:2026-11-06:10' AND status = 'dismissed'"), 1);
});

test("вакансия с Про приходит сразу отдельным сообщением, в подборке не повторяется, не больше трёх в день", async () => {
  const feed = feedFetch();
  await setup(undefined, feed.fetcher);
  await createProfile();
  // Ночью не пишем
  assert.deepEqual(await run(local("2026-11-05", "08:00")), []);
  const [hot, ...rest] = await run(local("2026-11-05", "09:00"));
  assert.deepEqual(rest, []);
  assert.equal(hot?.body.text, "🔥 Новая вакансия по вашей профессии:\n\n• Бариста · Кофе Хаус");
  assert.deepEqual(buttons(hot!).map((b) => b.text), ["Посмотреть и откликнуться", "🔕 Не присылать подборку"]);
  assert.equal(buttons(hot!)[0]!.web_app!.url, "https://vacante.kz/app/?tgWebAppStartParam=shot_v_almaty_hh-5");
  // Во вкладке «Напоминания» её нет, и она не повторяется
  assert.equal((await reminders()).reminders.some((x) => x.kind === "hot"), false);
  assert.deepEqual(await run(local("2026-11-05", "09:05")), []);

  // Ещё четыре с Про: в день не больше трёх, остальные — на следующее утро. Две ждущие своей очереди в подборку
  // в 10:00 не попадают: в ней только то, что вышло без Про
  for (const n of [1, 2, 3, 4]) {
    feed.city.push({ id: `bot-${n}`, title: "Бариста", posted_at: new Date(local("2026-11-05", "09:30")).toISOString(), employer: `Кофейня ${n}`, top: true });
  }
  const ten = await run(local("2026-11-05", "10:00"));
  assert.deepEqual(ten.map((m) => first(m)), ["🔥", "🔥", "🆕"]);
  const digest = ten[2]!;
  assert.match(String(digest.body.text), /^🆕 4 новые вакансии/);
  assert.doesNotMatch(String(digest.body.text), /Кофе Хаус|Кофейня \d/);
  assert.deepEqual(await run(local("2026-11-05", "10:30")), []);
  assert.deepEqual(await run(local("2026-11-05", "12:00")), []);
  // Утром — две оставшиеся
  const morning = await run(local("2026-11-06", "09:00"));
  assert.deepEqual(morning.map((m) => first(m)), ["🔥", "🔥"]);

  // «Не присылать подборку» под ней выключает и такие сообщения
  const off = await press(hot!, callbackOf(hot!, "off"));
  assert.match(String(off.find((m) => m.method === "editMessageText")?.body.text), /больше не придут/);
  feed.city.push({ id: "bot-9", title: "Бариста", posted_at: new Date(local("2026-11-06", "09:10")).toISOString(), employer: "Кофейня 9", top: true });
  assert.deepEqual(await run(local("2026-11-06", "09:30")), []);
});

test("вышел на работу: ждущие «🔥 Новая вакансия» не приходят", async () => {
  const feed = feedFetch();
  await setup(undefined, feed.fetcher);
  await createProfile();
  assert.deepEqual((await run(local("2026-11-05", "09:00"))).map((m) => first(m)), ["🔥"]);
  for (const n of [1, 2, 3, 4]) {
    feed.city.push({ id: `bot-${n}`, title: "Бариста", posted_at: new Date(local("2026-11-05", "09:30")).toISOString(), employer: `Кофейня ${n}`, top: true });
  }
  assert.deepEqual((await run(local("2026-11-05", "10:00"))).map((m) => first(m)), ["🔥", "🔥", "🆕"]);
  await application(1, { stage: "hired" });
  assert.deepEqual(await run(local("2026-11-06", "09:00")), []);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'hot' AND status = 'dismissed'"), 2);
});

test("отклик профилем в боте: что увидит работодатель, запись в «Мои» отправленным через бота", async () => {
  await setup();
  const card = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${internalKey(TOKEN)}` }) =>
    s.call("POST", "/internal/apply-card", { headers, body });
  const job = { id: 12, title: "Официант", employer: "Кафе «Зерно»", city: "almaty", address: "Абая, 10" };
  assert.equal((await card({ user_id: AIGERIM.id, job }, {})).status, 403);
  assert.equal((await card({ user_id: AIGERIM.id, job: { id: "x" } })).status, 400);
  // Профиля нет — бот ведёт отклик текстом, как раньше
  assert.deepEqual((await card({ user_id: AIGERIM.id, job })).json, { card: null });

  await createProfile();
  const preview = await card({ user_id: AIGERIM.id, job, commit: false });
  assert.deepEqual(preview.json, {
    card: "Здравствуйте! Пишу по вакансии «Официант». Меня зовут Айгерим. Опыт 1–3 года. Могу выйти на этой неделе.",
    phone: "+77011112233",
    video: false,
  });
  // Пока человек не нажал «Отправить профиль», отклика нет
  assert.equal((await api("GET", "/me/applications")).applications.length, 0);

  const sent = await card({ user_id: AIGERIM.id, job, commit: true });
  assert.match(sent.json.card, /^Здравствуйте! Пишу по вакансии «Официант»\. Меня зовут Айгерим\..*\nМой профиль: https:\/\/p\.vacante\.kz\/\w{8}$/);
  const [application, ...rest] = (await api("GET", "/me/applications")).applications;
  assert.deepEqual(rest, []);
  assert.equal(application.id, sent.json.application_id);
  assert.deepEqual(
    [application.vacancy.id, application.vacancy.employer, application.vacancy.source_url, application.stage, application.method],
    ["bot-12", "Кафе «Зерно»", "https://t.me/vacantekz_bot?start=apply_12", "sent", "bot"],
  );
  // Повтор не заводит второй отклик
  await card({ user_id: AIGERIM.id, job, commit: true });
  assert.equal((await api("GET", "/me/applications")).applications.length, 1);
});

test("итог «Про» для бота: нажатия на вакансию bot-<id> с даты, только по ключу", async () => {
  await setup();
  const clicks = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${internalKey(TOKEN)}` }) =>
    s.call("POST", "/internal/job-clicks", { headers, body });
  const add = s.db.prepare("INSERT INTO vacancy_clicks (day, vacancy_id, kind, via, source, n) VALUES (?, ?, ?, 'direct', 'web', ?)");
  add.run("2026-12-01", "bot-57", "wa", 5); // до начала «Про»
  add.run("2026-12-02", "bot-57", "wa", 3);
  add.run("2026-12-03", "bot-57", "call", 2);
  add.run("2026-12-03", "bot-57", "bot", 4);
  add.run("2026-12-03", "bot-57", "hh", 9); // не контакт с работодателем
  add.run("2026-12-03", "bot-58", "wa", 7); // чужая вакансия
  assert.equal((await clicks({ job_id: 57, since: "2026-12-02" }, {})).status, 403);
  assert.equal((await clicks({ job_id: 57 })).status, 400);
  assert.deepEqual((await clicks({ job_id: 57, since: "2026-12-02" })).json, { contacts: 9 });
});

test("цифры для «Работодателям»: переходы и прямые контакты за 7 полных дней, только по ключу", async () => {
  await setup();
  const add = s.db.prepare("INSERT INTO vacancy_clicks (day, vacancy_id, kind, via, source, n) VALUES (?, ?, ?, 'direct', 'web', ?)");
  add.run("2026-11-26", "a-1", "wa", 50); // раньше недели
  add.run("2026-11-27", "a-1", "wa", 3);
  add.run("2026-12-02", "a-2", "call", 2);
  add.run("2026-12-03", "a-2", "hh", 4);
  add.run("2026-12-03", "a-3", "app", 9); // открыли в приложении — не переход к работодателю
  add.run("2026-12-04", "a-4", "wa", 8); // сегодня, день не закончился
  assert.deepEqual(publicNumbers(s.db, Date.parse("2026-12-04T06:00:00Z")), {
    from: "2026-11-27", to: "2026-12-03", clicks: 9, direct: 5, reached: 2, profiles: 0,
  });
  assert.equal((await s.call("GET", "/internal/numbers", {})).status, 403);
  const ok = await s.call("GET", "/internal/numbers", { headers: { authorization: `Bearer ${internalKey(TOKEN)}` } });
  assert.equal(ok.status, 200);
  assert.equal(typeof ok.json.clicks, "number");
});

test("недельная подборка замолчавшим: через неделю после вопроса три лучшие с оплатой и номером, тишина только после «Нет»", async () => {
  const feed = feedFetch({ top: false });
  await setup(undefined, feed.fetcher);
  await createProfile();
  const at = (day: string, time = "09:00") => new Date(local(day, time)).toISOString();
  // Пять неоткрытых подборок подряд (приложение не открывали), шестая — вопрос «Присылать дальше?»
  const days = ["2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10"];
  for (const day of days) {
    feed.city.push({ id: `b-${day}`, title: "Бариста", posted_at: at(day), employer: `Кофейня ${day}` });
    const sent = await run(local(day, "10:00"));
    assert.equal(sent.length, 1, day);
  }
  const ask = s.db.prepare("SELECT text FROM reminders WHERE kind = 'digest' AND key = 'digest:2026-11-10:10'").get() as { text: string };
  assert.equal(ask.text, "pause");
  // Неделя после вопроса — тишина каждый день
  for (const day of ["2026-11-11", "2026-11-14", "2026-11-16"]) assert.deepEqual(await run(local(day, "10:00")), [], day);
  // Через неделю: три лучшие за неделю — с оплатой и номером в посте; без оплаты, без номера и чужая профессия не идут
  const post = (id: string, extra: Record<string, unknown>) =>
    feed.city.push({ id, title: "Бариста", posted_at: at("2026-11-16"), contact: ["whatsapp"], pay: "250 000 ₸", ...extra });
  post("w-1", { pay: "300 000 ₸", pay_month: 300_000, employer: "Зерно" });
  post("w-2", { pay_month: 250_000, employer: "Арман" });
  post("w-3", { pay: "200 000 ₸", pay_month: 200_000 });
  post("w-4", { pay_month: 400_000, contact: [] }); // без номера в посте
  post("w-5", { pay: undefined }); // без оплаты
  post("w-6", { title: "Охранник", pay_month: 500_000 }); // не его профессия
  post("w-7", { pay: "180 000 ₸", pay_month: 180_000 }); // четвёртая по оплате
  const week = (await run(local("2026-11-17", "10:00"))).filter((m) => first(m) === "📬");
  assert.equal(week.length, 1);
  const text = String(week[0]!.body.text);
  assert.match(text, /^📬 Раз в неделю: 3 лучшие вакансии с оплатой по вашим профессиям \(Бариста\)/);
  assert.ok(text.indexOf("Зерно") < text.indexOf("Арман"), "с большей оплатой выше");
  for (const id of ["w-4", "w-5", "w-6", "w-7"]) assert.ok(!buttons(week[0]!).some((b) => String(b.web_app?.url ?? "").includes(id)), id);
  assert.ok(buttons(week[0]!).some((b) => String(b.web_app?.url ?? "").includes("swk_v_almaty_w-1")));
  assert.deepEqual(buttons(week[0]!).slice(-2).map((b) => b.text), ["🔔 Присылать каждый день", "🔕 Не присылать подборку"]);
  // Следующие дни недели — снова тишина
  assert.deepEqual(await run(local("2026-11-18", "10:00")), []);
  // «Не присылать подборку» — полная тишина, и через неделю тоже
  await press(week[0]!, callbackOf(week[0]!, "off"));
  feed.city.push({ id: "w-8", title: "Бариста", posted_at: at("2026-11-23"), contact: ["phone"], pay: "260 000 ₸" });
  assert.deepEqual(await run(local("2026-11-24", "10:00")), []);
});

test("отвечающие работодатели: открыли профиль из отклика или пригласили — выше в списках все их открытые вакансии", async () => {
  await setup();
  const db = s.db;
  const T = "2026-12-01T05:00:00Z";
  db.prepare("INSERT INTO seekers (id, first_name, lang, consent_version, consent_at, created_at, seen_at) VALUES (?, ?, 'ru', 'v', ?, ?, ?)")
    .run(501, "Ержан", T, T, T);
  db.prepare("INSERT INTO seekers (id, first_name, lang, consent_version, consent_at, created_at, seen_at) VALUES (?, ?, 'ru', 'v', ?, ?, ?)")
    .run(502, "Тест", T, T, T);
  const app = db.prepare(
    "INSERT INTO applications (seeker_id, vacancy_id, title, city, stage, created_at, updated_at, sent_at) VALUES (?, ?, 'Повар', 'almaty', ?, ?, ?, ?)",
  );
  const viewed = Number(app.run(501, "chan-1", "sent", T, T, T).lastInsertRowid); // открыли профиль
  app.run(501, "chan-5", "interview", T, T, T); // человек отметил собеседование
  app.run(501, "chan-7", "sent", T, T, T); // молчат
  const old = Number(app.run(501, "chan-8", "sent", "2026-09-01T05:00:00Z", "2026-09-01T05:00:00Z", "2026-09-01T05:00:00Z").lastInsertRowid);
  const tester = Number(app.run(502, "chan-9", "sent", T, T, T).lastInsertRowid);
  const view = db.prepare("INSERT INTO views (seeker_id, link_code, application_id, at) VALUES (?, 'x', ?, ?)");
  view.run(501, viewed, "2026-12-02T05:00:00Z");
  view.run(501, old, "2026-09-02T05:00:00Z"); // давно
  view.run(502, tester, "2026-12-02T05:00:00Z"); // проверка выкладки
  // CRM: у работодателя «Арман» две открытые вакансии и одна снятая, у «Зерна» одна
  db.prepare("INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (1, 'арман', 'Арман', ?, ?), (2, 'зерно', 'Зерно', ?, ?)").run(T, T, T, T);
  db.prepare("INSERT INTO venues (id, key, employer_id, name, first_seen, last_seen) VALUES (10, 'almaty:арман', 1, 'Арман', ?, ?), (20, 'almaty:зерно', 2, 'Зерно', ?, ?)").run(T, T, T, T);
  const ev = db.prepare("INSERT INTO employer_vacancies (id, venue_id, title, source, posted_at, first_seen, last_seen, active) VALUES (?, ?, 'Повар', 'telegram', ?, ?, ?, ?)");
  ev.run("chan-1", 10, T, T, T, 1);
  ev.run("chan-2", 10, T, T, T, 1);
  ev.run("chan-3", 10, T, T, T, 0);
  ev.run("chan-7", 20, T, T, T, 1);
  assert.deepEqual(responsiveVacancies(db, Date.parse("2026-12-04T06:00:00Z")), { vacancies: ["chan-1", "chan-2", "chan-5"], employers: 1 });
  assert.equal((await s.call("GET", "/internal/responsive", {})).status, 403);
  const ok = await s.call("GET", "/internal/responsive", { headers: { authorization: `Bearer ${internalKey(TOKEN)}` } });
  assert.equal(ok.status, 200);
});

test("«Где вы живёте?» бот больше не спрашивает: ни в день профиля, ни потом", async () => {
  const feed = feedFetch({ top: false });
  await setup(undefined, feed.fetcher);
  await createProfile();
  for (const day of ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"]) {
    assert.ok(!(await run(local(day, "13:00"))).some((m) => first(m) === "📍"), day);
  }
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'home'"), 0);
});

test("подборка: «Присылать чаще» тем, кто открывал приложение, «Раз в день», после пяти неоткрытых — вопрос, потом раз в неделю", async () => {
  const feed = feedFetch({ top: false });
  await setup(undefined, feed.fetcher);
  await createProfile();
  // Каждый день по новой вакансии в 9:00, чтобы подборке было что прислать
  const fresh = (day: string, time = "09:00") =>
    feed.city.push({ id: `new-${day}-${time}`, title: "Бариста", posted_at: new Date(local(day, time)).toISOString(), employer: `Кофейня ${day} ${time}` });
  const digestAt = async (day: string, time = "10:00") => {
    const sent = (await run(local(day, time))).filter((m) => first(m) === "🆕" || first(m) === "⏸");
    assert.equal(sent.length, 1, `${day} ${time}`);
    return sent[0]!;
  };
  const day1 = await digestAt("2026-11-05");
  assert.ok(!buttons(day1).some((b) => b.text === "🔔 Присылать чаще"));
  // Открыла приложение после подборки: в следующей есть «Присылать чаще»
  clock = local("2026-11-05", "14:00");
  await api("GET", "/me");
  fresh("2026-11-06");
  const day2 = await digestAt("2026-11-06");
  assert.deepEqual(buttons(day2).slice(-2).map((b) => b.text), ["🔔 Присылать чаще", "🔕 Не присылать подборку"]);
  const often = await press(day2, callbackOf(day2, "often"));
  assert.match(String(often.find((m) => m.method === "answerCallbackQuery")?.body.text), /4 раза в день/);
  assert.ok(!often.some((m) => m.method === "editMessageText"), "подборка с кнопками вакансий остаётся как была");
  assert.deepEqual(
    (s.db.prepare("SELECT key FROM reminders WHERE kind = 'digest' AND status = 'waiting' ORDER BY key").all() as { key: string }[]).map((x) => x.key),
    ["digest:2026-11-06:12", "digest:2026-11-06:15", "digest:2026-11-06:18"],
  );
  fresh("2026-11-06", "11:30");
  const noon = await digestAt("2026-11-06", "12:00");
  assert.deepEqual(buttons(noon).slice(-2).map((b) => b.text), ["Присылать раз в день", "🔕 Не присылать подборку"]);
  const rare = await press(noon, callbackOf(noon, "rare"));
  assert.match(String(rare.find((m) => m.method === "answerCallbackQuery")?.body.text), /раз в день/);
  assert.equal(count(s, "SELECT COUNT(*) AS n FROM reminders WHERE kind = 'digest' AND status = 'waiting'"), 0);
  fresh("2026-11-06", "14:00");
  assert.deepEqual(await run(local("2026-11-06", "15:00")), []);

  // С 14:00 05.11 приложение не открывали: подборки 06.11 в 10 и 12 и ещё три — пять неоткрытых
  for (const day of ["2026-11-07", "2026-11-08", "2026-11-09"]) {
    fresh(day);
    assert.equal(first(await digestAt(day)), "🆕");
  }
  fresh("2026-11-10");
  const ask = await digestAt("2026-11-10");
  assert.equal(
    ask.body.text,
    "⏸ Вы не открывали последние 5 подборок вакансий. Присылать их дальше?\n\n" +
      "Если не ответите, будем присылать раз в неделю три лучшие вакансии с оплатой, пока вы сами не откроете приложение.",
  );
  assert.deepEqual(buttons(ask).map((b) => b.text), ["✅ Да, присылать", "🔕 Не присылать подборку"]);
  // Не ответила: каждый день тишина
  fresh("2026-11-11");
  assert.deepEqual(await run(local("2026-11-11", "10:00")), []);
  // «Да, присылать» и через день работает: подборка снова приходит
  const keep = await press(ask, callbackOf(ask, "keep"));
  assert.match(String(keep.find((m) => m.method === "editMessageText")?.body.text), /будет приходить дальше/);
  fresh("2026-11-12");
  assert.equal(first(await digestAt("2026-11-12")), "🆕");
});
