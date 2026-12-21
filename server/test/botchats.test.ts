import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import { ACK_EVERY_MS, AGENT_MARK, BOT_REPLY_WINDOW_MS, FORWARD_MARK, jobLine } from "../src/botchats.ts";
import { newKeyPair, open, seal } from "../src/seal.ts";
import { NOW, startServer, TOKEN, type TestServer } from "./helpers.ts";

const KEY = "cd".repeat(32);
const admin = { authorization: `Bearer ${KEY}` };
const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const OWNER = { id: 500, is_bot: false, first_name: "Vacante", username: "manager_vacante" };
const EMPLOYER = 7058;
const JOBS = [
  { id: 59, title: "Воспитатель", status: "draft", step: "address", pro: 0, kind: "vacancy" },
  { id: 58, title: "Воспитатель", status: "payment", step: null, pro: 0, kind: "vacancy" },
];

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

async function setup({ connected = true } = {}) {
  let clock = NOW;
  const s = await startServer({ now: () => clock }, { CRM_KEY: KEY });
  started.push(s);
  const tg = async (update: unknown) => {
    const r = await s.call("POST", "/internal/telegram", { headers: internal, body: update });
    await s.idle();
    return r;
  };
  if (connected) {
    await tg({ business_connection: { id: "conn1", user: OWNER, user_chat_id: OWNER.id, date: NOW / 1000, rights: { can_reply: true }, is_enabled: true } });
  }
  return {
    s,
    tg,
    tick: (ms: number) => void (clock += ms),
    log: (body: unknown) => s.call("POST", "/internal/botlog", { headers: internal, body }),
    forward: (body: Record<string, unknown>) =>
      s.call("POST", "/internal/botforward", { headers: internal, body: { chat_id: EMPLOYER, name: "Айгуль", jobs: JOBS, ...body } }),
    list: async () => (await s.call("GET", "/admin/botchats", { headers: admin })).json,
    chat: async (id: number) => (await s.call("GET", `/admin/botchats/${id}`, { headers: admin })).json,
    sentTo: (chatId: number) => s.sent.filter((x) => x.method === "sendMessage" && x.body.chat_id === chatId),
  };
}

test("переписка бота с работодателем сохраняется и видна в админке по порядку", async () => {
  const t = await setup();
  const at = (sec: number) => new Date(NOW - 60_000 + sec * 1000).toISOString();
  const r = await t.log({
    chats: [
      {
        chat_id: EMPLOYER,
        name: "Айгуль",
        username: "aigul_sad",
        jobs: JOBS,
        messages: [
          { author: "employer", kind: "button", text: "💳 Оплатить 1 000 ₸", at: at(1) },
          { author: "bot", kind: "text", text: "Переведите 1 000 ₸ на Kaspi", buttons: "Я оплатил · Назад", at: at(2) },
          { author: "employer", kind: "text", text: "а можно счёт?", at: at(3) },
          { author: "nobody", text: "не пишем" },
        ],
      },
      { chat_id: -100123, messages: [{ author: "bot", text: "канал не пишем" }] },
    ],
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { chats: 1, messages: 3 });
  // Второй раз без имени и вакансий: старые не затираются
  await t.log({ chats: [{ chat_id: EMPLOYER, messages: [{ author: "bot", kind: "edit", text: "Ждём оплату", at: at(4) }] }] });

  const list = await t.list();
  assert.equal(list.connected, true);
  assert.equal(list.chats.length, 1);
  const row = list.chats[0];
  assert.equal(row.name, "Айгуль");
  assert.equal(row.username, "aigul_sad");
  assert.equal(row.count, 4);
  assert.deepEqual(row.jobs.map((j: { id: number }) => j.id), [59, 58]);
  assert.deepEqual(row.last, { author: "bot", kind: "edit", text: "Ждём оплату" });
  assert.equal(row.last_in_at, at(3));
  assert.equal(row.waiting, false);

  const { messages } = await t.chat(row.id);
  assert.deepEqual(messages.map((m: { author: string; kind: string }) => `${m.author}:${m.kind}`), [
    "employer:button", "bot:text", "employer:text", "bot:edit",
  ]);
  assert.equal(messages[1].buttons, "Я оплатил · Назад");

  // Без пароля админки и без ключа бота — нельзя
  assert.equal((await t.s.call("GET", "/admin/botchats")).status, 403);
  assert.equal((await t.s.call("POST", "/internal/botlog", { body: { chats: [] } })).status, 403);
});

test("сообщение работодателя своими словами уходит в @manager_vacante, ответ менеджера — работодателю", async () => {
  const t = await setup();
  const r = await t.forward({ kind: "text", text: "Я оплатил, когда выйдет?", message_id: 41 });
  assert.deepEqual(r.json, { forwarded: true, ack: true });
  const card = t.sentTo(OWNER.id).at(-1)!;
  const text = String(card.body.text);
  assert.ok(text.startsWith(FORWARD_MARK));
  assert.match(text, /Айгуль/);
  assert.match(text, /№59 «Воспитатель», черновик, остановился на вопросе «адрес»/);
  assert.match(text, /№58 «Воспитатель», ждёт оплаты/);
  assert.match(text, /Я оплатил, когда выйдет\?/);
  const cardId = t.s.sent.indexOf(card) + 1; // поддельный Telegram выдаёт message_id по порядку вызовов

  // Второе сообщение подряд тоже пересылается, но «Передал менеджеру» работодателю повторно не нужно
  assert.deepEqual((await t.forward({ kind: "text", text: "Алло" })).json, { forwarded: true, ack: false });
  t.tick(ACK_EVERY_MS);
  assert.deepEqual((await t.forward({ kind: "text", text: "Ау" })).json, { forwarded: true, ack: true });

  let row = (await t.list()).chats[0];
  assert.equal(row.waiting, true);

  // Чужой отвечает на пересланное — не передаём
  await t.tg({ message: { message_id: 900, from: { id: 777, first_name: "Кто-то" }, chat: { id: 777, type: "private" }, text: "привет", reply_to_message: { message_id: cardId, text } } });
  assert.equal(t.sentTo(EMPLOYER).length, 0);
  assert.match(String(t.sentTo(777).at(-1)!.body.text), /только аккаунт @manager_vacante/);

  // Менеджер отвечает: работодателю приходит от бота, в админке — ответ менеджера
  const res = await t.tg({
    message: { message_id: 901, from: { id: OWNER.id, first_name: "Vacante" }, chat: { id: OWNER.id, type: "private" }, text: "Здравствуйте! Оплату видим, выйдет сегодня.", reply_to_message: { message_id: cardId, text } },
  });
  assert.equal(res.json.handled, true);
  const delivered = t.sentTo(EMPLOYER);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]!.body.text, "💬 Менеджер vacante.kz:\n\nЗдравствуйте! Оплату видим, выйдет сегодня.");
  assert.match(String(t.sentTo(OWNER.id).at(-1)!.body.text), /^✅ Отправил: Айгуль/);
  row = (await t.list()).chats[0];
  assert.equal(row.waiting, false);
  assert.deepEqual(row.last, { author: "manager", kind: "text", text: "Здравствуйте! Оплату видим, выйдет сегодня." });

  // Ответ не на пересланное и без карточки — не наш
  const other = await t.tg({ message: { message_id: 902, from: { id: OWNER.id, first_name: "Vacante" }, chat: { id: OWNER.id, type: "private" }, text: "просто текст" } });
  assert.equal(other.json.handled, false);
});

test("фото от работодателя: карточка и копия под ней", async () => {
  const t = await setup();
  await t.forward({ kind: "photo", text: "чек", message_id: 55 });
  const copy = t.s.sent.find((x) => x.method === "copyMessage")!;
  assert.equal(copy.body.chat_id, OWNER.id);
  assert.equal(copy.body.from_chat_id, EMPLOYER);
  assert.equal(copy.body.message_id, 55);
  assert.match(String(t.sentTo(OWNER.id).at(-1)!.body.text), /\[photo\] чек \(ниже\)/);
});

test("без подключённого @manager_vacante бот отвечает сам, как раньше", async () => {
  const t = await setup({ connected: false });
  assert.deepEqual((await t.forward({ kind: "text", text: "здравствуйте" })).json, { forwarded: false });
  assert.equal(t.s.sent.length, 0);
});

test("ответ работодателю из админки", async () => {
  const t = await setup();
  await t.log({ chats: [{ chat_id: EMPLOYER, name: "Айгуль", jobs: JOBS, messages: [{ author: "employer", text: "вопрос", at: new Date(NOW).toISOString() }] }] });
  const id = (await t.list()).chats[0].id;
  const r = await t.s.call("POST", `/admin/botchats/${id}/reply`, { headers: admin, body: { text: "Ответ из админки" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.messages.at(-1).author, "manager");
  assert.equal(t.sentTo(EMPLOYER).at(-1)!.body.text, "💬 Менеджер vacante.kz:\n\nОтвет из админки");
  assert.equal((await t.s.call("POST", `/admin/botchats/${id}/reply`, { headers: admin, body: { text: " " } })).status, 400);
  assert.equal((await t.s.call("POST", `/admin/botchats/${id}/reply`, { body: { text: "x" } })).status, 403);
});

test("строка вакансии в пересланном сообщении", () => {
  assert.equal(jobLine({ id: 3, title: "Повар", status: "approved", step: null, pro: 1, kind: "vacancy" }), "№3 «Повар», опубликована, Про");
  assert.equal(jobLine({ id: 4, title: null, status: "draft", step: "date", pro: 0, kind: "shift" }), "№4 (смена), черновик, остановился на вопросе «дата»");
});

test("ассистент отвечает работодателю в боте, если менеджер не ответил; Мирасу — копия под карточкой", async () => {
  const t = await setup();
  const agent = newKeyPair();
  const inbox = () => t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  const replies = (body: unknown, serverKey: string) =>
    t.s.call("POST", "/internal/business/replies", { headers: internal, body: { box: seal(body, serverKey) } });
  type Inbox = { chats: { conv: string; source: string; lang: string; jobs: string[]; messages: { from: string; kind?: string; text: string; buttons?: string }[] }[] };

  // Анкета ушла на оплату, потом вопрос своими словами
  const at = (sec: number) => new Date(NOW - 60_000 + sec * 1000).toISOString();
  await t.log({
    chats: [{
      chat_id: EMPLOYER, name: "Айгуль", username: "aigul_sad", jobs: JOBS,
      messages: [
        { author: "employer", kind: "button", text: "💳 Оплатить 1 000 ₸", at: at(1) },
        { author: "bot", kind: "text", text: "Переведите 1 000 ₸ на Kaspi +7 701 111 22 33", buttons: "✅ Я оплатил · 🧾 Нужен счёт на ТОО или ИП", at: at(2) },
        { author: "employer", kind: "text", text: "А можно оплатить завтра? Мой номер 87015556677", at: at(3) },
      ],
    }],
  });
  await t.forward({ kind: "text", text: "А можно оплатить завтра? Мой номер 87015556677", message_id: 41 });
  const card = t.sentTo(OWNER.id).at(-1)!;
  assert.match(String(card.body.text), /ответит ассистент/);
  const cardId = t.s.sent.indexOf(card) + 1;

  const r = await inbox();
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.count, 1);
  assert.equal(r.json.bot, 1);
  assert.equal(r.json.whatsapp, 0);
  assert.doesNotMatch(r.text, /Айгуль|aigul|7058|5556677/);
  const letter = open<Inbox>(r.json.box, agent.privateKey);
  const [conv] = letter.chats;
  assert.match(conv!.conv, /^bot-\d+$/);
  assert.equal(conv!.source, "bot");
  assert.equal(conv!.lang, "ru");
  assert.deepEqual(conv!.jobs, ["№59 «Воспитатель», черновик, остановился на вопросе «адрес»", "№58 «Воспитатель», ждёт оплаты"]);
  assert.deepEqual(conv!.messages.map((m) => `${m.from}:${m.kind ?? "text"}`), ["client:button", "bot:text", "client:text"]);
  assert.match(conv!.messages[1]!.text, /\[телефон\]/);
  assert.equal(conv!.messages[1]!.buttons, "✅ Я оплатил · 🧾 Нужен счёт на ТОО или ИП");
  assert.match(conv!.messages[2]!.text, /\[телефон\]/);
  assert.doesNotMatch(JSON.stringify(letter), /Айгуль|aigul|5556677|701 111/);

  const out = await replies({ replies: [{ conv: conv!.conv, text: "Да, вакансия подождёт: оплатите, когда удобно, и нажмите «Я оплатил»." }, { conv: "bot-999", text: "?" }] }, r.json.server_key);
  assert.equal(out.status, 200, out.text);
  assert.deepEqual(out.json.results.map((x: { status: string }) => x.status), ["sent", "skipped"]);
  const delivered = t.sentTo(EMPLOYER).at(-1)!;
  assert.equal(delivered.body.text, "Да, вакансия подождёт: оплатите, когда удобно, и нажмите «Я оплатил».\n\n🤖 Ответ ассистента vacante.kz");
  // Мирасу копия ответом на карточку, и на копию тоже можно ответить
  const copy = t.sentTo(OWNER.id).at(-1)!;
  assert.ok(String(copy.body.text).startsWith(AGENT_MARK));
  assert.match(String(copy.body.text), /Айгуль @aigul_sad[\s\S]*Да, вакансия подождёт/);
  assert.equal((copy.body.reply_parameters as { message_id: number }).message_id, cardId);
  const row = (await t.list()).chats[0];
  assert.equal(row.waiting, false);
  assert.equal(row.last.author, "assistant");
  assert.equal((await inbox()).json.count, 0, "отвеченный разговор больше не приходит");
  const dup = await replies({ replies: [{ conv: conv!.conv, text: "ещё" }] }, r.json.server_key);
  assert.equal(dup.json.results[0].reason, "уже ответили");

  const copyId = t.s.sent.indexOf(copy) + 1;
  await t.tg({
    message: { message_id: 950, from: { id: OWNER.id, first_name: "Vacante" }, chat: { id: OWNER.id, type: "private" }, text: "И ещё: счёт на ТОО тоже можно.", reply_to_message: { message_id: copyId, text: String(copy.body.text) } },
  });
  assert.equal(t.sentTo(EMPLOYER).at(-1)!.body.text, "💬 Менеджер vacante.kz:\n\nИ ещё: счёт на ТОО тоже можно.");

  // Новое сообщение — снова в ящике; на казахском и ответ подписан по-казахски
  t.tick(60_000);
  await t.log({ chats: [{ chat_id: EMPLOYER, messages: [{ author: "employer", kind: "text", text: "Рахмет, ертең төлеймін", at: new Date(NOW + 60_000).toISOString() }] }] });
  await t.forward({ kind: "text", text: "Рахмет, ертең төлеймін" });
  const next = await inbox();
  const conv2 = open<Inbox>(next.json.box, agent.privateKey).chats[0]!;
  assert.equal(conv2.lang, "kk");
  // Оставить Мирасу: до следующего сообщения не возвращается
  assert.equal((await replies({ replies: [{ conv: conv2.conv, skip: true }] }, next.json.server_key)).json.results[0].status, "seen");
  assert.equal((await inbox()).json.count, 0);
  t.tick(60_000);
  await t.forward({ kind: "text", text: "Сәлеметсіз бе?" });
  const third = await inbox();
  assert.equal(third.json.count, 1);
  const conv3 = open<Inbox>(third.json.box, agent.privateKey).chats[0]!;
  // Менеджер успел ответить раньше ассистента — ассистент не дублирует
  await t.s.call("POST", `/admin/botchats/${row.id}/reply`, { headers: admin, body: { text: "Жауап" } });
  assert.equal((await replies({ replies: [{ conv: conv3.conv, text: "Жауап 2" }] }, third.json.server_key)).json.results[0].reason, "уже ответили");

  // Через трое суток без ответа разговор из ящика пропадает
  await t.forward({ kind: "text", text: "Ау" });
  assert.equal((await inbox()).json.count, 1);
  t.tick(BOT_REPLY_WINDOW_MS + 60_000);
  assert.equal((await inbox()).json.count, 0);
});

test("работодатель написал ещё, пока уходил ответ ассистента: новое сообщение остаётся в ящике", async () => {
  const t = await setup();
  const agent = newKeyPair();
  const inbox = () => t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  await t.forward({ kind: "text", text: "Как оплатить?" });
  const r = await inbox();
  const conv = open<{ chats: { conv: string }[] }>(r.json.box, agent.privateKey).chats[0]!.conv;
  // Пока Telegram принимает ответ, бот пересылает новое сообщение работодателя
  const bot = t.s.ctx().bot;
  const call = bot.call.bind(bot);
  bot.call = (async (method: string, body: Record<string, unknown>) => {
    if (method === "sendMessage" && body.chat_id === EMPLOYER) {
      bot.call = call;
      t.tick(60_000);
      await t.forward({ kind: "text", text: "И ещё вопрос" });
    }
    return call(method, body);
  }) as typeof bot.call;
  const out = await t.s.call("POST", "/internal/business/replies", { headers: internal, body: { box: seal({ replies: [{ conv, text: "По реквизитам на экране оплаты." }] }, r.json.server_key) } });
  assert.equal(out.json.results[0].status, "sent");
  assert.equal((await t.list()).chats[0].waiting, true);
  assert.equal((await inbox()).json.count, 1);
});
