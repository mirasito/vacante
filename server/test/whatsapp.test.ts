import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import { cabinetKey } from "../src/employer-cabinet.ts";
import { newKeyPair, open, publicText, seal, serverKey } from "../src/seal.ts";
import { Bot } from "../src/telegram.ts";
import { DAILY, outreachForAgent, waKey, WaSendError, type WaService, type WaStatus } from "../src/whatsapp.ts";
import { startServer, TOKEN, type TestServer } from "./helpers.ts";

const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const service = { authorization: `Bearer ${waKey(TOKEN)}` };
const SERVER = publicText(serverKey(TOKEN));
const MIN = 60_000;
// 11:00 по Астане: рассылка открыта
const MORNING = Date.parse("2026-12-09T06:00:00Z");
const PHONE = "77011234567";
const OTHER = "77779998877";

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

interface Call {
  method: string;
  body: Record<string, unknown> | FormData;
}

/** Служба WhatsApp, которая ничего не отправляет: запоминает письма и отвечает заданной ошибкой. */
function fakeWa() {
  const sent: { phone: string; text: string; first: boolean }[] = [];
  const wa = {
    sent,
    fail: null as WaSendError | null,
    calls: [] as string[],
    status: { state: "open", me: "4567", restricted: { active: false }, quota: { total: 50, used: 3 } } as WaStatus,
  };
  const svc: WaService = {
    status: async () => wa.status,
    pair: async () => (wa.calls.push("pair"), { ...wa.status, state: "pairing" }),
    logout: async () => (wa.calls.push("logout"), { ...wa.status, state: "idle" }),
    limits: async () => (wa.calls.push("limits"), wa.status),
    send: async (phone, text, first) => {
      if (wa.fail) throw wa.fail;
      sent.push({ phone, text, first });
      return { id: `W${sent.length}` };
    },
  };
  return { wa, svc };
}

async function setup() {
  const calls: Call[] = [];
  let clock = MORNING;
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split("/").pop() ?? "";
    const body = init?.body instanceof FormData ? init.body : JSON.parse(String(init?.body ?? "{}"));
    calls.push({ method, body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 700 + calls.length } }));
  }) as typeof fetch;
  const { wa, svc } = fakeWa();
  const s = await startServer({ bot: new Bot(TOKEN, fetchImpl), now: () => clock, wa: svc });
  started.push(s);
  // Мирас: @manager_vacante подключил бота, его чат с ботом — 500
  s.db.prepare("INSERT INTO biz_connections (id, owner_id, owner_chat, owner_name, owner_username, can_reply, enabled, updated_at) VALUES ('c1', 500, 500, 'Vacante', 'manager_vacante', 1, 1, '2026-12-01T00:00:00Z')").run();
  const contact = s.db.prepare("INSERT INTO vacancy_contacts (vacancy_id, whatsapp, phone, found, checked_at) VALUES (?, ?, ?, 1, '2026-12-08T00:00:00Z')");
  contact.run("rabota4almaty-7141", `+${PHONE}`, null);
  contact.run("rabota4astana-7521", null, "8 777 999 88 77");
  contact.run("rabota4semey-1", null, null);
  const event = (ev: unknown, headers = service) => s.call("POST", "/internal/wa/event", { headers, body: ev });
  const queue = (data: unknown) => s.call("POST", "/internal/wa/queue", { headers: internal, body: { box: seal(data, SERVER) } });
  const manage = (action: string) => s.call("POST", "/internal/wa/manage", { headers: internal, body: { action } });
  const tick = () => s.ctx().whatsapp!.tick();
  const toMiras = () => calls.filter((c) => !(c.body instanceof FormData) && c.body.chat_id === 500 && c.method === "sendMessage")
    .map((c) => String((c.body as Record<string, unknown>).text));
  return { s, wa, calls, event, queue, manage, tick, toMiras, move: (ms: number) => void (clock += ms), at: (ms: number) => void (clock = ms) };
}

test("служба: только со своим ключом; написал кто угодно — чат с именем из профиля ждёт ассистента", async () => {
  const t = await setup();
  assert.equal((await t.event({ type: "state", state: "open" }, internal)).status, 403);
  assert.equal((await t.event({ type: "message", phone: OTHER, id: "X0", text: "Здравствуйте" }, internal)).status, 403);
  // Человек сам написал на номер: заводим чат, имя из профиля WhatsApp
  await t.event({ type: "message", phone: OTHER, id: "X1", name: "  Айдана\n Кафе ", text: "Здравствуйте, есть работа официанткой?" });
  let chat = t.s.db.prepare("SELECT * FROM wa_chats WHERE phone = ?").get(OTHER)!;
  assert.equal(chat.label, "Айдана Кафе");
  assert.equal(chat.waiting, 1);
  // «Нет» в чате, который начали не мы, — обычный ответ, а не отказ от наших писем
  await t.event({ type: "message", phone: OTHER, id: "X2", text: "нет" });
  chat = t.s.db.prepare("SELECT * FROM wa_chats WHERE phone = ?").get(OTHER)!;
  assert.equal(chat.stopped_at, null);
  assert.equal(chat.waiting, 1);
  const agent = newKeyPair();
  const r = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  const [conv] = open<{ chats: { employer: string; we_wrote_first: boolean; messages: { from: string }[] }[] }>(r.json.box, agent.privateKey).chats;
  assert.equal(conv!.employer, "Айдана Кафе");
  assert.equal(conv!.we_wrote_first, false);
  assert.deepEqual(conv!.messages.map((m) => m.from), ["client", "client"]);
  // Правка и удаление в незнакомом чате новый чат не заводят
  await t.event({ type: "edit", phone: "77050000000", id: "Y1", text: "x" });
  assert.equal(t.s.db.prepare("SELECT COUNT(*) AS n FROM wa_chats").get()!.n, 1);
});

test("очередь: номер только из объявления этой вакансии и один раз", async () => {
  const t = await setup();
  const r = await t.queue({
    messages: [
      { vacancy: "rabota4almaty-7141", phone: "+7 701 123 45 67", text: "Здравствуйте! Пишем из vacante.kz" },
      { vacancy: "rabota4almaty-7141", phone: PHONE, text: "второй раз" },
      { vacancy: "rabota4almaty-7141", phone: OTHER, text: "чужой номер" },
      { vacancy: "rabota4semey-1", phone: OTHER, text: "нет контактов" },
    ],
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x: { status: string }) => x.status), ["queued", "skipped", "skipped", "skipped"]);
  assert.match(r.json.results[1].reason, /уже писали/);
  assert.match(r.json.results[2].reason, /не из объявления/);
  assert.equal(r.json.queued, 1);
  // Письмо, запечатанное не тем ключом, не открывается
  const wrong = await t.s.call("POST", "/internal/wa/queue", { headers: internal, body: { box: seal({}, newKeyPair().publicKey) } });
  assert.equal(wrong.status, 400);
  assert.equal((await t.s.call("POST", "/internal/wa/queue", { body: { box: seal({}, SERVER) } })).status, 403);
});

test("письма не по объявлению: брошенная вакансия и список на обзвон — один раз на номер; второе письмо — только без ответа", async () => {
  const t = await setup();
  const NEW = "77015550011";
  const r = await t.queue({
    direct: [
      { ref: "bot-58", phone: "+7 (701) 555-00-11", label: "Детский сад (№58 в боте)", text: "Здравствуйте! Вы начали размещать вакансию" },
      { ref: "bot-58-again", phone: NEW, label: "Детский сад", text: "второй раз" },
      { ref: "call-x", phone: "", label: "X", text: "без номера" },
      { ref: "call-y", phone: OTHER, label: "", text: "без названия" },
      // Второе письмо — только в чат, где мы уже писали первыми
      { ref: "call-z", vacancy: "rabota4astana-7521", followup: true, label: "Z", text: "Напоминаю" },
    ],
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x: { status: string }) => x.status), ["queued", "skipped", "skipped", "skipped", "skipped"]);
  assert.match(r.json.results[1].reason, /уже писали/);
  assert.match(r.json.results[4].reason, /ещё не писали/);
  assert.equal(t.s.db.prepare("SELECT label FROM wa_chats WHERE phone = ?").get(NEW)!.label, "Детский сад (№58 в боте)");
  assert.equal(await t.tick(), "sent");
  assert.deepEqual(t.wa.sent[0], { phone: NEW, text: "Здравствуйте! Вы начали размещать вакансию", first: true });
  // Ответ «нет» на такое письмо закрывает чат, как после обычной рассылки
  await t.event({ type: "message", phone: NEW, id: "D1", text: "нет" });
  assert.ok(t.s.db.prepare("SELECT stopped_at FROM wa_chats WHERE phone = ?").get(NEW)!.stopped_at);

  // Второе письмо по вакансии из списка на обзвон: первое ушло 07.12 — рано; ушло 05.12 и ответа нет — можно
  await t.queue({ contacted: [{ vacancy: "rabota4almaty-7141", at: "2026-12-07T13:10:00Z" }] });
  const early = await t.queue({ direct: [{ ref: "call-a", vacancy: "rabota4almaty-7141", followup: true, label: "A", text: "Ещё ищете?" }] });
  assert.match(early.json.results[0].reason, /меньше трёх дней/);
  t.s.db.prepare("UPDATE wa_messages SET at = '2026-12-05T13:10:00Z' WHERE author = 'note'").run();
  const first = await t.queue({ direct: [{ ref: "call-a", vacancy: "rabota4almaty-7141", followup: true, label: "A", text: "Ещё ищете?" }] });
  assert.equal(first.json.results[0].status, "queued");
  const twice = await t.queue({ direct: [{ ref: "call-a", vacancy: "rabota4almaty-7141", followup: true, label: "A", text: "Ещё ищете?" }] });
  assert.match(twice.json.results[0].reason, /уже в очереди/);
  t.move(41 * MIN);
  assert.equal(await t.tick(), "sent");
  assert.deepEqual(t.wa.sent[1], { phone: PHONE, text: "Ещё ищете?", first: false });
  // Сразу третье — нет: наше письмо было меньше трёх дней назад
  const soon = await t.queue({ direct: [{ ref: "call-a", vacancy: "rabota4almaty-7141", followup: true, label: "A", text: "Ну что?" }] });
  assert.match(soon.json.results[0].reason, /меньше трёх дней/);
  // Ответили, пока второе письмо ждало в очереди: не отправляем
  t.move(4 * 24 * 60 * MIN);
  t.at(Date.parse("2026-12-14T06:00:00Z"));
  const later = await t.queue({ direct: [{ ref: "call-a", vacancy: "rabota4almaty-7141", followup: true, label: "A", text: "Ну что?" }] });
  assert.equal(later.json.results[0].status, "queued");
  await t.event({ type: "message", phone: PHONE, id: "A1", text: "Да, ищем" });
  assert.equal(await t.tick(), "cancelled");
  assert.equal(t.s.db.prepare("SELECT error FROM wa_outbox ORDER BY id DESC LIMIT 1").get()!.error, "уже ответили");
  assert.equal(t.wa.sent.length, 2);
  const replied = await t.queue({ direct: [{ ref: "call-a", vacancy: "rabota4almaty-7141", followup: true, label: "A", text: "Ну что?" }] });
  assert.match(replied.json.results[0].reason, /уже ответили/);
});

test("рассылка: по одному письму с паузой, днём и не больше 20 в день", async () => {
  const t = await setup();
  const messages = [];
  for (let i = 0; i < DAILY + 2; i++) {
    const id = `chan-${i}`;
    const phone = `7701000${String(i).padStart(4, "0")}`;
    t.s.db.prepare("INSERT INTO vacancy_contacts (vacancy_id, whatsapp, phone, found, checked_at) VALUES (?, ?, NULL, 1, 'x')").run(id, phone);
    messages.push({ vacancy: id, phone, text: `Письмо ${i}` });
  }
  await t.queue({ messages });
  assert.equal(await t.tick(), "sent");
  assert.deepEqual(t.wa.sent[0], { phone: "77010000000", text: "Письмо 0", first: true });
  assert.equal(await t.tick(), "wait");
  t.move(19 * MIN);
  assert.equal(await t.tick(), "wait");
  t.move(22 * MIN);
  assert.equal(await t.tick(), "sent");
  // Вечером после 20:00 и ночью не пишем
  t.at(Date.parse("2026-12-09T15:01:00Z"));
  assert.equal(await t.tick(), "night");
  t.at(Date.parse("2026-12-09T23:00:00Z"));
  assert.equal(await t.tick(), "night");
  // Следующий день по минутам с 10:00 до 20:00: паузы случайные, не короче 20 минут, писем не больше 20
  t.at(Date.parse("2026-12-10T05:00:00Z"));
  const times: number[] = [];
  for (let i = 0; i < 600; i++) {
    if ((await t.tick()) === "sent") times.push(i);
    t.move(MIN);
  }
  assert.ok(times.length >= 15 && times.length <= DAILY, `писем за день: ${times.length}`);
  assert.ok(times.every((m, i) => i === 0 || m - times[i - 1]! >= 20), `паузы: ${times.join(",")}`);
  assert.ok(new Set(times.slice(1).map((m, i) => m - times[i]!)).size > 1, `паузы одинаковые: ${times.join(",")}`);
  // Двадцать уже ушло — больше в этот день не пишем
  t.at(Date.parse("2026-12-11T05:00:00Z"));
  t.s.db.prepare("UPDATE wa_outbox SET sent_at = ? WHERE status = 'sent'").run("2026-12-11T05:00:00Z");
  t.s.db.prepare("INSERT INTO wa_state (key, value) VALUES ('next_at', '2026-12-11T05:00:00Z') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
  const sentRows = t.s.db.prepare("SELECT COUNT(*) AS n FROM wa_outbox WHERE status = 'sent'").get()!.n as number;
  for (let i = sentRows; i < DAILY; i++) {
    t.s.db.prepare("INSERT INTO wa_outbox (chat_ref, text, created_at, status, sent_at) VALUES (1, 'x', 'x', 'sent', '2026-12-11T05:00:00Z')").run();
  }
  assert.equal(await t.tick(), "daily");
  const row = t.s.db.prepare("SELECT author, text FROM wa_messages WHERE wa_id = 'W1'").get()!;
  assert.deepEqual({ ...row }, { author: "outreach", text: "Письмо 0" });
});

test("ограничение WhatsApp: рассылка на паузе, Мирасу сообщение, снять может только человек", async () => {
  const t = await setup();
  await t.queue({ messages: [{ vacancy: "rabota4almaty-7141", phone: PHONE, text: "Письмо" }] });
  await t.event({ type: "limits", restricted: { active: true, ends: "2026-12-10T05:00:00.000Z" }, quota: { total: 50, used: 50 } });
  assert.equal(await t.tick(), "paused");
  assert.equal(t.wa.sent.length, 0);
  const [msg] = t.toMiras();
  assert.match(msg!, /ограничил номер до 2026-12-10 10:00 по Астане/);
  // Ограничение сняли — пауза остаётся, пока человек не скажет resume
  await t.event({ type: "limits", restricted: { active: false } });
  assert.equal(await t.tick(), "paused");
  const st = await t.manage("resume");
  assert.equal(st.json.paused, false);
  assert.equal(await t.tick(), "sent");
});

test("письмо не ушло: ограничение при отправке ставит паузу, номера без WhatsApp пропускаем", async () => {
  const t = await setup();
  await t.queue({
    messages: [
      { vacancy: "rabota4almaty-7141", phone: PHONE, text: "Первое" },
      { vacancy: "rabota4astana-7521", phone: OTHER, text: "Второе" },
    ],
  });
  t.wa.fail = new WaSendError("not_on_whatsapp", "номера нет в WhatsApp");
  assert.equal(await t.tick(), "not_on_whatsapp");
  t.wa.fail = new WaSendError("not_connected", "служба WhatsApp не отвечает");
  assert.equal(await t.tick(), "offline");
  t.wa.fail = new WaSendError("restricted", "WhatsApp ограничил номер");
  assert.equal(await t.tick(), "restricted");
  assert.equal(await t.tick(), "paused");
  assert.match(t.toMiras().at(-1)!, /Рассылку остановил/);
  const st = (await t.manage("status")).json;
  assert.equal(st.queued, 1);
  assert.equal(st.pause_reason, "WhatsApp ограничил номер");
  // Непонятная ошибка тоже останавливает рассылку
  await t.manage("resume");
  t.wa.fail = new WaSendError("failed", "сбой");
  assert.equal(await t.tick(), "failed");
  assert.equal((await t.manage("status")).json.paused, true);
});

test("ответы работодателя: ждут ассистента; «нет» — больше не пишем; Мирас ответил сам — не ждут", async () => {
  const t = await setup();
  await t.queue({ messages: [{ vacancy: "rabota4almaty-7141", phone: PHONE, text: "Здравствуйте!\n• Айгерим, +7 702 111 22 33, профиль: https://p.vacante.kz/abc" }] });
  await t.tick();
  t.move(30 * MIN);
  // Служба присылает и наше же письмо: запись не дублируется
  await t.event({ type: "message", phone: PHONE, id: "W1", from_me: true, text: "Здравствуйте!" });
  await t.event({ type: "message", phone: PHONE, id: "M1", text: "А сколько стоит Про? мой номер 8 701 555 44 33" });
  let chat = t.s.db.prepare("SELECT * FROM wa_chats WHERE phone = ?").get(PHONE)!;
  assert.equal(chat.waiting, 1);
  assert.equal(t.s.db.prepare("SELECT COUNT(*) AS n FROM wa_messages").get()!.n, 2);

  // Ассистент получает разговор вместе с чатами @manager_vacante: без номеров и без кандидатов из нашего письма
  const agent = newKeyPair();
  const r = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  assert.equal(r.json.count, 1);
  assert.equal(r.json.whatsapp, 1);
  const inbox = open<{ chats: { conv: string; source: string; messages: { from: string; text: string }[] }[] }>(r.json.box, agent.privateKey);
  const [conv] = inbox.chats;
  assert.equal(conv!.conv, `wa-${chat.id}`);
  assert.equal(conv!.source, "whatsapp");
  assert.deepEqual(conv!.messages.map((m) => m.from), ["vacante", "client"]);
  assert.doesNotMatch(JSON.stringify(inbox), /Айгерим|702|555|77011234567/);

  const out = await t.s.call("POST", "/internal/business/replies", {
    headers: internal,
    body: { box: seal({ replies: [{ conv: conv!.conv, text: "Про стоит 4 000 ₸ на 14 дней." }] }, r.json.server_key) },
  });
  assert.deepEqual(out.json.results, [{ conv: conv!.conv, status: "sent" }]);
  assert.match(t.wa.sent.at(-1)!.text, /4 000 ₸ на 14 дней\.\n\n🤖 Ответ ассистента vacante\.kz$/);
  assert.equal(t.wa.sent.at(-1)!.first, false);
  chat = t.s.db.prepare("SELECT * FROM wa_chats WHERE phone = ?").get(PHONE)!;
  assert.equal(chat.waiting, 0);

  // Мирас ответил с телефона: разговор не ждёт ассистента
  await t.event({ type: "message", phone: PHONE, id: "M2", text: "А как оплатить?" });
  await t.event({ type: "message", phone: PHONE, id: "M3", from_me: true, text: "Сейчас пришлю" });
  assert.equal(t.s.db.prepare("SELECT waiting FROM wa_chats WHERE phone = ?").get(PHONE)!.waiting, 0);

  // «Нет» — больше не пишем и не отвечаем; правка и удаление сообщения
  await t.event({ type: "message", phone: PHONE, id: "M4", text: "Нет." });
  chat = t.s.db.prepare("SELECT * FROM wa_chats WHERE phone = ?").get(PHONE)!;
  assert.ok(chat.stopped_at);
  assert.equal(chat.waiting, 0);
  await t.event({ type: "edit", phone: PHONE, id: "M1", text: "Сколько стоит?" });
  await t.event({ type: "delete", phone: PHONE, id: "M2" });
  const rows = t.s.db.prepare("SELECT wa_id, text, edited_at IS NOT NULL AS edited, deleted_at IS NOT NULL AS deleted FROM wa_messages WHERE wa_id IN ('M1', 'M2') ORDER BY wa_id").all();
  assert.deepEqual(rows.map((x) => ({ ...x })), [
    { wa_id: "M1", text: "Сколько стоит?", edited: 1, deleted: 0 },
    { wa_id: "M2", text: "", edited: 0, deleted: 1 },
  ]);
  // Второй раз этому номеру не пишем
  const again = await t.queue({ messages: [{ vacancy: "rabota4almaty-7141", phone: PHONE, text: "Ещё раз" }] });
  assert.match(again.json.results[0].reason, /просил не писать/);
});

test("ответ на наше короткое письмо: ассистент получает ссылки на кабинет и «Про» этого работодателя", async () => {
  const t = await setup();
  t.s.db.exec(`
    INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (5, 'палеткз', 'ПалетКз', 'a', 'b');
    INSERT INTO venues (id, key, employer_id, name, city, first_seen, last_seen) VALUES (1, 'almaty:палеткз', 5, 'ПалетКз', 'almaty', 'a', 'b');
    INSERT INTO employer_vacancies (id, venue_id, title, source, posted_at, first_seen, last_seen, active) VALUES
      ('rabota4almaty-7141', 1, 'Грузчик', 'telegram', '2026-12-08T05:00:00Z', '2026-12-08T05:00:00Z', '2026-12-08T05:00:00Z', 1);
  `);
  await t.queue({ messages: [{ vacancy: "rabota4almaty-7141", phone: PHONE, text: "Здравствуйте! Вы ещё ищете людей на вакансию «Грузчик» в Алматы?" }] });
  await t.tick();
  t.move(30 * MIN);
  await t.event({ type: "message", phone: PHONE, id: "L1", text: "Да, ищем. Как поднять?" });
  // Человек, который написал сам, ссылок на чужой кабинет не получает
  await t.event({ type: "message", phone: OTHER, id: "L2", text: "Здравствуйте" });
  const agent = newKeyPair();
  const r = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  type Conv = { we_wrote_first: boolean; links?: { cabinet: string; pro: { vacancy: string; title: string | null; url: string }[] } };
  const chats = open<{ chats: Conv[] }>(r.json.box, agent.privateKey).chats;
  const ours = chats.find((c) => c.we_wrote_first)!;
  const key = cabinetKey(TOKEN, 5);
  assert.equal(ours.links!.cabinet, `https://p.vacante.kz/e/${key}`);
  assert.deepEqual(ours.links!.pro, [{ vacancy: "rabota4almaty-7141", title: "Грузчик", url: `https://p.vacante.kz/e/${key}/pro/rabota4almaty-7141` }]);
  assert.equal(chats.find((c) => !c.we_wrote_first)!.links, undefined);
});

test("чаты, начатые раньше из WhatsApp Web: номер по вакансии, без номеров во входящем письме", async () => {
  const t = await setup();
  const r = await t.queue({
    contacted: [
      { vacancy: "rabota4almaty-7141", at: "2026-12-07T13:10:00Z" },
      { vacancy: "rabota4astana-7521", at: "2026-12-07T13:20:00Z", stop: true },
      { vacancy: "rabota4semey-1" },
    ],
  });
  assert.deepEqual(r.json.results.map((x: { status: string }) => x.status), ["known", "stopped", "skipped"]);
  assert.equal(t.s.db.prepare("SELECT COUNT(*) AS n FROM wa_chats").get()!.n, 2);
  // Им первое письмо больше не уходит
  const q = await t.queue({ messages: [{ vacancy: "rabota4almaty-7141", phone: PHONE, text: "Письмо" }] });
  assert.match(q.json.results[0].reason, /уже писали/);
  // А их ответы видит ассистент
  await t.event({ type: "message", phone: PHONE, id: "A1", text: "Здравствуйте, а это бесплатно?" });
  const agent = newKeyPair();
  const inbox = await t.s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
  const data = open<{ chats: { messages: { from: string }[] }[] }>(inbox.json.box, agent.privateKey);
  assert.deepEqual(data.chats[0]!.messages.map((m) => m.from), ["vacante", "client"]);
});

test("привязка: QR-код картинкой Мирасу, следующий заменяет его; после подключения — сообщение", async () => {
  const t = await setup();
  const st = await t.manage("pair");
  assert.equal(st.status, 200);
  assert.deepEqual(t.wa.calls, ["pair"]);
  const png = Buffer.alloc(500, 1).toString("base64");
  await t.event({ type: "state", state: "pairing" });
  await t.event({ type: "qr", png, n: 1 });
  await t.event({ type: "qr", png, n: 2 });
  const photos = t.calls.filter((c) => c.body instanceof FormData);
  assert.deepEqual(photos.map((c) => c.method), ["sendPhoto", "editMessageMedia"]);
  const first = photos[0]!.body as FormData;
  assert.equal(first.get("chat_id"), "500");
  assert.match(String(first.get("caption")), /Связанные устройства/);
  assert.equal((photos[1]!.body as FormData).get("message_id"), String(700 + t.calls.indexOf(photos[0]!) + 1));
  await t.event({ type: "state", state: "connecting" });
  await t.event({ type: "state", state: "open", me: "4567" });
  assert.ok(t.calls.some((c) => c.method === "deleteMessage"));
  assert.match(t.toMiras().at(-1)!, /WhatsApp подключён .*…4567/);
  // Переподключение после выкладки: Мирасу второй раз не пишем
  const before = t.toMiras().length;
  await t.event({ type: "state", state: "connecting", reason: "обрыв 428" });
  await t.event({ type: "state", state: "open", me: "4567" });
  assert.equal(t.toMiras().length, before);
  // Отвязали на телефоне
  await t.event({ type: "state", state: "idle", reason: "устройство отвязано в WhatsApp" });
  assert.match(t.toMiras().at(-1)!, /отключился от сервера/);
});

test("наше первое письмо для ассистента — без строк с кандидатами", () => {
  assert.equal(outreachForAgent("Вакансия\n• Айгерим, +7 702\nКабинет"), "Вакансия\n• [кандидат]\nКабинет");
});
