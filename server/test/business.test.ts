import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import { faqReply, langOf, topicOf } from "../src/business-faq.ts";
import { redact } from "../src/business.ts";
import { newKeyPair, open, seal } from "../src/seal.ts";
import { Bot } from "../src/telegram.ts";
import { NOW, startServer, TOKEN, type Sent, type TestServer } from "./helpers.ts";

const KEY = "ab".repeat(32);
const admin = { authorization: `Bearer ${KEY}` };
const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const OWNER = { id: 500, is_bot: false, first_name: "Vacante", username: "manager_vacante" };
const CLIENT = { id: 9001, is_bot: false, first_name: "Ерлан", username: "erlan_kz", language_code: "ru" };
const PRICES = { post: 1000, boost: 4000, boostDays: 14, packs: [{ count: 3, price: 10000, days: 60 }, { count: 10, price: 30000, days: 90 }] };
const MIN = 60_000;

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

/** Сервер с часами, которые можно двигать, и Bot API, который знает о подключениях. */
async function setup(connections: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  let clock = NOW;
  let nextId = 1000;
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split("/").pop() ?? "";
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ method, body });
    if (method === "getBusinessConnection") {
      const c = connections[body.business_connection_id];
      return new Response(JSON.stringify(c ? { ok: true, result: c } : { ok: false, error_code: 400, description: "Bad Request" }));
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: nextId++, date: Math.floor(clock / 1000) } }));
  }) as typeof fetch;
  const s = await startServer({ bot: new Bot(TOKEN, fetchImpl), now: () => clock }, { CRM_KEY: KEY });
  started.push(s);
  let mid = 1;
  const tg = async (update: unknown) => {
    const r = await s.call("POST", "/internal/telegram", { headers: internal, body: update });
    await s.idle();
    return r;
  };
  const say = (text: string, from: { id: number; first_name: string } = CLIENT, extra: Record<string, unknown> = {}) =>
    tg({
      business_message: {
        business_connection_id: "conn1",
        message_id: mid++,
        date: Math.floor(clock / 1000),
        from,
        chat: { id: CLIENT.id, type: "private", first_name: CLIENT.first_name, username: CLIENT.username },
        text,
        ...extra,
      },
      vacante: { prices: PRICES },
    });
  const connect = (user: { id: number; first_name: string; username?: string } = OWNER, rights = { can_reply: true }, enabled = true, id = "conn1") =>
    tg({ business_connection: { id, user, user_chat_id: user.id, date: Math.floor(clock / 1000), rights, is_enabled: enabled } });
  return {
    s,
    sent,
    tg,
    say,
    connect,
    tick: (ms: number) => void (clock += ms),
    replies: () => sent.filter((x) => x.method === "sendMessage" && x.body.business_connection_id),
    chats: async () => (await s.call("GET", "/admin/chats", { headers: admin })).json,
  };
}

test("правила узнают частые вопросы на русском и казахском", () => {
  assert.equal(topicOf("Здравствуйте! Сколько стоит разместить вакансию?"), "employer");
  assert.equal(topicOf("Ищем повара в кафе, как подать объявление"), "employer");
  assert.equal(topicOf("ищу работу официантом в Астане"), "seeker");
  assert.equal(topicOf("Жұмыс керек, Алматы"), "seeker");
  assert.equal(topicOf("Я оплатил Про, когда опубликуют?"), "payment");
  assert.equal(topicOf("нужен счёт на ТОО"), "payment");
  assert.equal(topicOf("Как удалить мою вакансию?"), "close");
  assert.equal(topicOf("Это мошенники, не заплатили за смену"), "complaint");
  assert.equal(topicOf("Здравствуйте!"), "hello");
  assert.equal(topicOf("Сәлеметсіз бе"), "hello");
  assert.equal(topicOf("Добрый день, у вас есть партнёрская программа для агентств?"), null);
  assert.equal(topicOf("какая зарплата у курьера?"), null);
  assert.equal(langOf("Сәлеметсіз бе, жұмыс бар ма?"), "kk");
  assert.equal(langOf("Здравствуйте"), "ru");
  assert.equal(langOf("hi", "kk"), "kk");
});

test("автоответ работодателю называет тарифы из бота, без реквизитов — бесплатно", () => {
  const links = { site: "https://vacante.kz", bot: "https://t.me/vacantekz_bot" };
  const paid = faqReply("employer", "ru", PRICES, links);
  assert.match(paid.text, /Базовый 1 000 ₸/);
  assert.match(paid.text, /Про 4 000 ₸ на 14 дней/);
  assert.match(paid.text, /3 вакансии за 10 000 ₸, 10 вакансий за 30 000 ₸/);
  assert.match(paid.text, /Это автоответ/);
  assert.match(faqReply("employer", "ru", null, links).text, /бесплатное/);
  assert.match(faqReply("employer", "kk", PRICES, links).text, /https:\/\/vacante\.kz\/kk\/rabotodatelyam\//);
  assert.equal(faqReply("payment", "ru", PRICES, links).resolves, false);
});

test("из текста для ассистента уходят телефоны, почта, ИИН и карты", () => {
  assert.equal(
    redact("Звоните +7 (701) 234-56-78 или 87012345678, почта a.b@mail.kz, ИИН 900101300123, карта 4400 4301 2345 6789"),
    "Звоните [телефон] или [телефон], почта [почта], ИИН [ИИН/БИН], карта [карта]",
  );
});

test("подключение @manager_vacante: бот пишет владельцу, чат с автоответом сохраняется", async () => {
  const t = await setup();
  assert.equal((await t.connect()).json.handled, true);
  const hello = t.sent.find((x) => x.method === "sendMessage" && x.body.chat_id === OWNER.id);
  assert.match(String(hello?.body.text), /Бот подключён к аккаунту @manager_vacante/);

  await t.say("Здравствуйте, сколько стоит разместить вакансию повара?");
  const [reply] = t.replies();
  assert.ok(reply, "автоответ ушёл");
  assert.equal(reply.body.chat_id, CLIENT.id);
  assert.equal(reply.body.business_connection_id, "conn1");
  assert.match(String(reply.body.text), /Базовый 1 000 ₸/);

  const list = await t.chats();
  assert.equal(list.connections[0].owner, "@manager_vacante");
  assert.equal(list.chats.length, 1);
  assert.equal(list.chats[0].name, "Ерлан");
  assert.equal(list.chats[0].username, "erlan_kz");
  assert.equal(list.chats[0].waiting, false, "автоответ закрыл вопрос");
  const one = (await t.s.call("GET", `/admin/chats/${list.chats[0].id}`, { headers: admin })).json;
  assert.deepEqual(one.messages.map((m: { author: string }) => m.author), ["client", "auto"]);

  // Тот же вопрос ещё раз в течение суток: второй автоответ не нужен
  t.tick(30 * MIN);
  await t.say("А сколько стоит Про?");
  assert.equal(t.replies().length, 1);
  assert.equal((await t.chats()).chats[0].waiting, true);

  // Без пароля админки чатов не видно
  assert.equal((await t.s.call("GET", "/admin/chats")).status, 403);
});

test("владелец ответил сам: автоответ не вмешивается два часа, его ответ закрывает вопрос", async () => {
  const t = await setup();
  await t.connect();
  await t.say("Добрый день, есть вопрос");
  assert.equal((await t.chats()).chats[0].waiting, true);
  await t.say("Отвечу сейчас", OWNER);
  assert.equal((await t.chats()).chats[0].waiting, false);
  t.tick(10 * MIN);
  await t.say("ищу работу курьером");
  assert.equal(t.replies().length, 0, "владелец в разговоре");
  t.tick(2 * 60 * MIN);
  await t.say("ищу работу бариста");
  assert.equal(t.replies().length, 1);
});

test("чужой аккаунт: чаты не хранятся, бот просит его отключить", async () => {
  const stranger = { id: 777, is_bot: false, first_name: "Кто-то", username: "someone" };
  const t = await setup({ conn9: { id: "conn9", user: stranger, user_chat_id: 777, date: 1, is_enabled: true, rights: { can_reply: true } } });
  await t.connect(stranger, { can_reply: true }, true, "conn9");
  assert.match(String(t.sent.find((x) => x.body.chat_id === 777)?.body.text), /только у аккаунтов vacante/);
  await t.tg({
    business_message: { business_connection_id: "conn9", message_id: 1, date: 1, from: CLIENT, chat: { id: CLIENT.id, type: "private" }, text: "сколько стоит?" },
  });
  assert.equal(t.replies().length, 0);
  assert.equal((await t.chats()).chats.length, 0);
});

test("подключение, о котором сервер не слышал, бот узнаёт у Telegram", async () => {
  const t = await setup({ conn1: { id: "conn1", user: OWNER, user_chat_id: OWNER.id, date: 1, is_enabled: true, rights: { can_reply: false } } });
  await t.say("ищу работу");
  assert.ok(t.sent.some((x) => x.method === "getBusinessConnection"));
  assert.equal((await t.chats()).chats.length, 1);
  assert.equal(t.replies().length, 0, "права отвечать нет");
});

test("удалённое сообщение остаётся в истории без текста, правка обновляет текст", async () => {
  const t = await setup();
  await t.connect();
  await t.say("Мой номер 87011112233, перезвоните");
  await t.tg({
    edited_business_message: {
      business_connection_id: "conn1", message_id: 1, date: Math.floor(NOW / 1000), edit_date: Math.floor(NOW / 1000) + 60,
      from: CLIENT, chat: { id: CLIENT.id, type: "private" }, text: "Перезвоните, пожалуйста",
    },
  });
  const id = (await t.chats()).chats[0].id;
  let msgs = (await t.s.call("GET", `/admin/chats/${id}`, { headers: admin })).json.messages;
  assert.equal(msgs[0].text, "Перезвоните, пожалуйста");
  assert.ok(msgs[0].edited_at);
  await t.tg({ deleted_business_messages: { business_connection_id: "conn1", chat: { id: CLIENT.id, type: "private" }, message_ids: [1] } });
  msgs = (await t.s.call("GET", `/admin/chats/${id}`, { headers: admin })).json.messages;
  assert.equal(msgs[0].text, "");
  assert.ok(msgs[0].deleted_at);
});

test("ассистент получает ждущие разговоры запечатанными и отвечает через сервер", async () => {
  const t = await setup();
  await t.connect();
  await t.say("Добрый день! Вы работаете с агентствами? Мой номер +77015556677");
  await t.say("Голосовое", CLIENT, { text: undefined, voice: { duration: 7 } });
  assert.equal(t.replies().length, 0, "правила вопрос не узнали");

  assert.equal((await t.s.call("POST", "/internal/business/inbox", { body: { key: "x" } })).status, 403);
  const agent = newKeyPair();
  const r = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.count, 1);
  assert.doesNotMatch(r.text, /Ерлан|erlan|9001|5556677/, "в открытом ответе нет ни имени, ни id, ни номера");
  const inbox = open<{ chats: { conv: number; lang: string; messages: { from: string; text: string; kind?: string }[] }[] }>(r.json.box, agent.privateKey);
  const [conv] = inbox.chats;
  assert.equal(conv!.messages[0]!.from, "client");
  assert.match(conv!.messages[0]!.text, /\[телефон\]/);
  assert.equal(conv!.messages[1]!.kind, "voice");
  assert.doesNotMatch(JSON.stringify(inbox), /Ерлан|erlan_kz|5556677/);

  // Ключ не того формата
  assert.equal((await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: "short" } })).status, 400);

  const box = seal({ replies: [{ conv: conv!.conv, text: "Да, агентства могут размещать вакансии на общих условиях." }, { conv: 999, text: "?" }] }, r.json.server_key);
  const out = await t.s.call("POST", "/internal/business/replies", { headers: internal, body: { box } });
  assert.equal(out.status, 200, out.text);
  assert.deepEqual(out.json.results.map((x: { status: string }) => x.status), ["sent", "skipped"]);
  const [reply] = t.replies();
  assert.match(String(reply!.body.text), /агентства могут[\s\S]*🤖 Ответ ассистента vacante\.kz/);
  assert.equal((await t.chats()).chats[0].waiting, false);

  // Второй раз тот же разговор не уходит, пока собеседник не напишет снова
  const again = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  assert.equal(again.json.count, 0);
  const dup = await t.s.call("POST", "/internal/business/replies", { headers: internal, body: { box: seal({ replies: [{ conv: conv!.conv, text: "ещё" }] }, r.json.server_key) } });
  assert.equal(dup.json.results[0].reason, "уже ответили");

  // Письмо, запечатанное не тем ключом, не открывается
  const wrong = await t.s.call("POST", "/internal/business/replies", { headers: internal, body: { box: seal({ replies: [] }, agent.publicKey) } });
  assert.equal(wrong.status, 400);
});

test("ассистент может отложить разговор: до нового сообщения он не возвращается", async () => {
  const t = await setup();
  await t.connect();
  await t.say("Можно с вами сотрудничать?");
  const agent = newKeyPair();
  const first = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  const conv = open<{ chats: { conv: number }[] }>(first.json.box, agent.privateKey).chats[0]!.conv;
  const out = await t.s.call("POST", "/internal/business/replies", { headers: internal, body: { box: seal({ replies: [{ conv, skip: true }] }, first.json.server_key) } });
  assert.equal(out.json.results[0].status, "seen");
  t.tick(MIN);
  assert.equal((await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } })).json.count, 0);
  await t.say("Ау?");
  assert.equal((await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } })).json.count, 1);
  // Через сутки отвечать уже нельзя: разговор из ящика пропадает
  t.tick(24 * 60 * MIN);
  assert.equal((await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } })).json.count, 0);
});
