import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { newKeyPair, open } from "../src/seal.ts";
import { AUDIO_WAIT_MS, cleanTranscript, EXPIRE_MS, HOLD_MS, parseResult } from "../src/voice.ts";
import { waKey } from "../src/whatsapp.ts";
import { NOW, startServer, TOKEN, type TestServer } from "./helpers.ts";

const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const service = { authorization: `Bearer ${waKey(TOKEN)}` };
const admin = { authorization: `Bearer ${"cd".repeat(32)}` };
const OWNER = { id: 500, is_bot: false, first_name: "Vacante", username: "manager_vacante" };
const CLIENT = { id: 9101, is_bot: false, first_name: "Ерлан", username: "erlan_kz" };
const OGG = Buffer.from("OggS fake voice bytes");

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

interface Msg {
  from: string;
  kind?: string;
  text: string;
  transcript?: string;
}
interface Inbox {
  count: number;
  chats: { conv: number | string; lang: string; messages: Msg[] }[];
}

async function setup() {
  let clock = NOW;
  const s = await startServer({ now: () => clock }, { CRM_KEY: "cd".repeat(32) });
  started.push(s);
  const dir = s.config.voiceDir;
  const tg = async (update: unknown) => {
    const r = await s.call("POST", "/internal/telegram", { headers: internal, body: update });
    await s.idle();
    return r;
  };
  await tg({ business_connection: { id: "conn1", user: OWNER, user_chat_id: OWNER.id, date: NOW / 1000, rights: { can_reply: true }, is_enabled: true } });
  const agent = newKeyPair();
  return {
    s,
    tg,
    dir,
    move: (ms: number) => void (clock += ms),
    /** Задания в папке службы: номер → байты. */
    queued: () => (existsSync(join(dir, "in")) ? readdirSync(join(dir, "in")) : []).map(Number).sort((a, b) => a - b),
    /** Служба расшифровала запись: итог в out/, запись стёрта. */
    worker: (id: number, result: string, ext = "txt") => {
      rmSync(join(dir, "in", String(id)), { force: true });
      writeFileSync(join(dir, "out", `${id}.${ext}`), result);
    },
    tick: async () => {
      const n = await s.ctx().voice!.tick();
      await s.idle();
      return n;
    },
    inbox: async (): Promise<Inbox> => {
      const r = await s.call("POST", "/internal/business/inbox", { headers: internal, body: { key: agent.publicKey } });
      assert.equal(r.status, 200);
      return { count: r.json.count, chats: r.json.box ? open<{ chats: Inbox["chats"] }>(r.json.box, agent.privateKey).chats : [] };
    },
    job: (id: number) => s.db.prepare("SELECT * FROM voice_jobs WHERE id = ?").get(id) as Record<string, unknown>,
  };
}

const voiceMessage = (id: number, fileId: string, duration = 9, from = CLIENT) => ({
  business_message: { business_connection_id: "conn1", message_id: id, date: NOW / 1000, from, chat: { id: CLIENT.id, type: "private", first_name: "Ерлан" },
    voice: { file_id: fileId, duration, mime_type: "audio/ogg" } },
});

test("итог whisper: без титров-галлюцинаций и пометок, язык из первой строки", () => {
  assert.equal(cleanTranscript(" Здравствуйте, нужен повар.\n [Музыка]\n Сколько стоит?\n"), "Здравствуйте, нужен повар. Сколько стоит?");
  assert.equal(cleanTranscript("Субтитры сделал DimaTorzok\n"), "");
  assert.equal(cleanTranscript("Продолжение следует...\n"), "");
  assert.equal(cleanTranscript("Спасибо за просмотр!"), "");
  assert.equal(cleanTranscript("Спасибо за просмотр вакансии, я хочу разместить ещё одну"), "Спасибо за просмотр вакансии, я хочу разместить ещё одну");
  assert.equal(cleanTranscript("(музыка) ♪♪ Алло"), "Алло");
  assert.deepEqual(parseResult("kk\nСәлеметсіз бе\n"), { lang: "kk", text: "Сәлеметсіз бе" });
  assert.deepEqual(parseResult("\n Алло \n"), { lang: null, text: "Алло" });
  assert.deepEqual(parseResult(""), { lang: null, text: "" });
});

test("@manager_vacante: голосовое скачивается, ждёт расшифровку, ассистент получает текст без телефонов", async () => {
  const t = await setup();
  t.s.files.set("voice-1", OGG);
  await t.tg(voiceMessage(1, "voice-1"));
  const [id] = t.queued();
  assert.ok(id, "запись в папке службы");
  assert.deepEqual(readFileSync(join(t.dir, "in", String(id))), OGG);
  assert.equal(t.job(id!).status, "queued");
  assert.equal(t.job(id!).file_id, null);

  // Пока расшифровка идёт, разговор ассистенту не отдаём: он ответил бы «напишите текстом»
  assert.equal((await t.inbox()).count, 0);

  t.worker(id!, "ru\nЗдравствуйте, сколько стоит разместить вакансию повара? Мой номер 8 701 123 45 67\n");
  assert.equal(await t.tick(), 1);
  assert.equal(t.job(id!).status, "done");
  assert.equal(t.job(id!).lang, "ru");
  assert.deepEqual(readdirSync(join(t.dir, "out")), []);
  const inbox = await t.inbox();
  assert.equal(inbox.count, 1);
  const [voice] = inbox.chats[0]!.messages;
  assert.equal(voice!.kind, "voice");
  assert.equal(voice!.text, "");
  assert.match(voice!.transcript!, /разместить вакансию повара/);
  assert.match(voice!.transcript!, /\[телефон\]/);
  assert.doesNotMatch(JSON.stringify(inbox), /701 123|erlan_kz|Ерлан/);

  // Админка видит расшифровку целиком
  const chatId = t.s.db.prepare("SELECT id FROM biz_chats").get()!.id as number;
  const r = await t.s.call("GET", `/admin/chats/${chatId}`, { headers: admin });
  assert.equal(r.status, 200);
  assert.match(r.json.messages[0].transcript, /8 701 123 45 67/);
});

test("@manager_vacante: служба молчит — через полчаса разговор уходит ассистенту без расшифровки; повтор и удаление", async () => {
  const t = await setup();
  t.s.files.set("voice-2", OGG);
  await t.tg(voiceMessage(2, "voice-2"));
  // Повтор того же обновления не заводит второе задание
  await t.tg(voiceMessage(2, "voice-2"));
  assert.equal(t.queued().length, 1);
  assert.equal((await t.inbox()).count, 0);
  t.move(HOLD_MS + 1000);
  const inbox = await t.inbox();
  assert.equal(inbox.count, 1);
  assert.equal(inbox.chats[0]!.messages[0]!.transcript, undefined);

  // Голосовое удалили, а расшифровка пришла позже: текст не сохраняем
  const [id] = t.queued();
  await t.tg({ deleted_business_messages: { business_connection_id: "conn1", chat: { id: CLIENT.id, type: "private" }, message_ids: [2] } });
  t.worker(id!, "ru\nсекретный текст");
  await t.tick();
  assert.equal(t.s.db.prepare("SELECT transcript FROM biz_messages WHERE message_id = 2").get()!.transcript, null);

  // Своё голосовое владелец аккаунта не расшифровывает
  t.s.files.set("voice-3", OGG);
  await t.tg(voiceMessage(3, "voice-3", 5, OWNER));
  assert.equal(t.s.db.prepare("SELECT COUNT(*) AS n FROM voice_jobs").get()!.n, 1);
});

test("слишком длинное, ошибка службы, Telegram не отдаёт файл и забытые задания", async () => {
  const t = await setup();
  // Длиннее пяти минут: не качаем
  t.s.files.set("long", OGG);
  await t.tg(voiceMessage(10, "long", 301));
  const long = t.s.db.prepare("SELECT * FROM voice_jobs").get()!;
  assert.equal(long.status, "skipped");
  assert.deepEqual(t.queued(), []);
  assert.ok(!t.s.sent.some((x) => x.method === "getFile"));

  // Служба не справилась
  t.s.files.set("bad", OGG);
  await t.tg(voiceMessage(11, "bad"));
  const [bad] = t.queued();
  t.worker(bad!, "запись не читается", "err");
  await t.tick();
  assert.equal(t.job(bad!).status, "failed");
  assert.equal(t.job(bad!).error, "запись не читается");

  // Telegram не отдаёт файл: три попытки с паузой в минуту, потом задание неудачное
  await t.tg(voiceMessage(12, "missing"));
  const missing = t.s.db.prepare("SELECT id FROM voice_jobs WHERE message_ref = (SELECT id FROM biz_messages WHERE message_id = 12)").get()!.id as number;
  assert.equal(t.job(missing).status, "new");
  assert.equal(t.job(missing).tries, 1);
  await t.tick();
  assert.equal(t.job(missing).tries, 1); // минута ещё не прошла
  t.move(61_000);
  await t.tick();
  t.move(61_000);
  await t.tick();
  assert.equal(t.job(missing).status, "failed");
  assert.equal(t.job(missing).tries, 3);
  assert.match(String(t.job(missing).error), /не скачать из Telegram/);

  // Служба так и не ответила: через два часа запись стираем, задание неудачное
  t.s.files.set("slow", OGG);
  await t.tg(voiceMessage(13, "slow"));
  const [slow] = t.queued();
  t.move(EXPIRE_MS + 1000);
  await t.tick();
  assert.equal(t.job(slow!).status, "failed");
  assert.deepEqual(t.queued(), []);
});

test("WhatsApp: служба присылает запись после сообщения, расшифровка меняет язык чата", async () => {
  const t = await setup();
  const event = (ev: unknown) => t.s.call("POST", "/internal/wa/event", { headers: service, body: ev });
  const PHONE = "77011234567";
  await event({ type: "message", phone: PHONE, id: "A1", name: "Кафе Достар", kind: "voice", text: "", seconds: 14 });
  // Запись ещё качается: разговор ассистенту не отдаём уже сейчас, до события «audio»
  assert.equal((await t.inbox()).count, 0);
  // Запись в base64 больше обычного предела запроса в 64 КБ
  const big = Buffer.alloc(200 * 1024, 7);
  assert.equal((await event({ type: "audio", phone: PHONE, id: "A1", seconds: 14, data: big.toString("base64") })).status, 200);
  const [id] = t.queued();
  assert.deepEqual(readFileSync(join(t.dir, "in", String(id))), big);
  assert.equal(t.job(id!).seconds, 14);
  // Своё голосовое Мирас знает: его запись не расшифровываем
  await event({ type: "message", phone: "77779998877", id: "A2", name: "Друг", text: "Привет" });
  await event({ type: "message", phone: "77779998877", id: "A3", from_me: true, kind: "voice", text: "" });
  await event({ type: "audio", phone: "77779998877", id: "A3", data: OGG.toString("base64") });
  assert.equal(t.queued().length, 1);

  assert.equal((await t.inbox()).count, 0);
  t.worker(id!, "kk\nСәлеметсіз бе, аспаз керек, вакансияны қалай орналастырамын?\n");
  await t.tick();
  const inbox = await t.inbox();
  const wa = inbox.chats.find((c) => String(c.conv).startsWith("wa-"))!;
  assert.equal(wa.lang, "kk");
  assert.match(wa.messages[0]!.transcript!, /аспаз керек/);
  const chat = t.s.db.prepare("SELECT id FROM wa_chats").get()!.id as number;
  const r = await t.s.call("GET", `/admin/whatsapp/${chat}`, { headers: admin });
  assert.match(r.json.messages[0].transcript, /аспаз керек/);
});

test("WhatsApp: запись не пришла — разговор отпускаем через 10 минут, длинное помечаем сразу", async () => {
  const t = await setup();
  const event = (ev: unknown) => t.s.call("POST", "/internal/wa/event", { headers: service, body: ev });
  await event({ type: "message", phone: "77015550001", id: "B1", name: "Салон", kind: "voice", text: "", seconds: 20 });
  assert.equal((await t.inbox()).count, 0);
  t.move(AUDIO_WAIT_MS + 1000);
  await t.tick();
  const lost = t.s.db.prepare("SELECT status, error FROM voice_jobs").get()!;
  assert.deepEqual({ ...lost }, { status: "failed", error: "запись не пришла" });
  const inbox = await t.inbox();
  assert.equal(inbox.count, 1);
  assert.equal(inbox.chats[0]!.messages[0]!.transcript, undefined);
  // Запись опоздала: задание уже закрыто, новое не заводим
  await event({ type: "audio", phone: "77015550001", id: "B1", seconds: 20, data: OGG.toString("base64") });
  assert.deepEqual(t.queued(), []);

  // Длиннее пяти минут: служба запись не качает, сервер помечает сразу и разговор не держит
  await event({ type: "message", phone: "77015550002", id: "B2", name: "Кафе", kind: "audio", text: "", seconds: 900 });
  const long = t.s.db.prepare("SELECT status FROM voice_jobs WHERE seconds = 900").get()!;
  assert.equal(long.status, "skipped");
  assert.equal((await t.inbox()).chats.filter((c) => String(c.conv).startsWith("wa-")).length, 2);
});

test("бот: голосовое работодателя скачивается по file_id из переписки, ассистент получает текст", async () => {
  const t = await setup();
  t.s.files.set("bot-voice", OGG);
  const jobs = [{ id: 58, title: "Повар", status: "payment", step: null, pro: 0, kind: "vacancy" }];
  const body = { chat_id: 7058, name: "Айгуль", jobs, kind: "voice", text: "", message_id: 40 };
  assert.equal((await t.s.call("POST", "/internal/botforward", { headers: internal, body })).status, 200);
  const log = await t.s.call("POST", "/internal/botlog", { headers: internal, body: { chats: [{ chat_id: 7058, name: "Айгуль", jobs, messages: [
    { author: "employer", kind: "voice", text: "", file: { id: "bot-voice", seconds: 20 }, at: new Date(NOW).toISOString() },
    { author: "employer", kind: "voice", text: "", file: { id: "bot-long", seconds: 600 }, at: new Date(NOW).toISOString() },
    { author: "bot", kind: "voice", text: "", file: { id: "bot-own" }, at: new Date(NOW).toISOString() },
  ] }] } });
  assert.equal(log.status, 200);
  await t.s.idle();
  const [id] = t.queued();
  assert.equal(t.queued().length, 1);
  assert.deepEqual(readFileSync(join(t.dir, "in", String(id))), OGG);
  assert.equal(t.s.db.prepare("SELECT COUNT(*) AS n FROM voice_jobs WHERE status = 'skipped'").get()!.n, 1);

  assert.equal((await t.inbox()).count, 0);
  t.worker(id!, "ru\nЯ оплатила, когда выйдет вакансия?");
  await t.tick();
  const bot = (await t.inbox()).chats.find((c) => String(c.conv).startsWith("bot-"))!;
  const voice = bot.messages.find((m) => m.transcript)!;
  assert.equal(voice.from, "client");
  assert.equal(voice.transcript, "Я оплатила, когда выйдет вакансия?");
});
