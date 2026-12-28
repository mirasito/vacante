import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import { cabinetKey, digestText, employerOfKey, employerSummary, runDigests } from "../src/employer-cabinet.ts";
import { fakeBot, startServer, TOKEN, type Sent, type TestServer } from "./helpers.ts";

const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const T = (iso: string) => Date.parse(iso);
const DAY1 = T("2026-12-07T06:00:00Z"); // 11:00 по Казахстану, вчера — 06.12
const DAY2 = T("2026-12-08T06:00:00Z");
const DAY3 = T("2026-12-09T06:00:00Z");
const PROFILE = { host: "p.vacante.kz" };

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

async function setup() {
  let clock = DAY1;
  const s = await startServer({ now: () => clock });
  started.push(s);
  const db = s.db;
  db.exec(`
    INSERT INTO seekers (id, first_name, consent_version, consent_at) VALUES
      (1, 'A', 'v', 't'), (2, 'B', 'v', 't'), (4, 'C', 'v', 't'), (5, 'D', 'v', 't'), (6, 'E', 'v', 't');
    INSERT INTO profiles (seeker_id, name, city, roles, experience, employment, start, phone) VALUES
      (1, 'Айгуль', 'almaty', '[]', 'none', '[]', 'today', '+77011112233'),
      (2, 'Бек', 'almaty', '[]', 'none', '[]', 'today', '+77021112233'),
      (4, 'Звонил', 'almaty', '[]', 'none', '[]', 'today', '+77031112233'),
      (5, 'Дана', 'almaty', '[]', 'none', '[]', 'today', '+77051112233'),
      (6, 'Чужой', 'almaty', '[]', 'none', '[]', 'today', '+77061112233');
    INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (5, 'палеткз', 'ПалетКз', 'a', 'b'), (6, 'другой', 'Другой', 'a', 'b');
    INSERT INTO venues (id, key, employer_id, name, city, first_seen, last_seen) VALUES
      (1, 'almaty:палеткз', 5, 'ПалетКз', 'almaty', 'a', 'b'), (2, 'almaty:другой', 6, 'Другой', 'almaty', 'a', 'b');
    INSERT INTO employer_vacancies (id, venue_id, title, source, posted_at, first_seen, last_seen, active) VALUES
      ('rabota4almaty-6919', 1, 'Упаковщик', 'telegram', '2026-11-26T05:00:00Z', '2026-11-26T05:00:00Z', '2026-12-07T05:00:00Z', 1),
      ('rabota4almaty-7000', 2, 'Повар', 'telegram', '2026-11-26T05:00:00Z', '2026-11-26T05:00:00Z', '2026-12-07T05:00:00Z', 1);
    INSERT INTO vacancy_clicks (day, vacancy_id, source, kind, n, via) VALUES
      ('2026-11-30', 'rabota4almaty-6919', 'web', 'call', 9, 'direct'),
      ('2026-12-06', 'rabota4almaty-6919', 'web', 'call', 3, 'direct'),
      ('2026-12-06', 'rabota4almaty-6919', 'tg', 'wa', 1, 'direct'),
      ('2026-12-06', 'rabota4almaty-6919', 'web', 'miss', 4, 'direct'),
      ('2026-12-06', 'rabota4almaty-7000', 'web', 'wa', 5, 'direct');
    INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at, sent_at, method, with_link, stage) VALUES
      (1, 1, 'rabota4almaty-6919', 'Упаковщик', 't', 't', '2026-12-06T05:00:00Z', 'whatsapp', 1, 'sent'),
      (2, 2, 'rabota4almaty-6919', 'Упаковщик', 't', 't', NULL, NULL, 0, 'liked'),
      (4, 4, 'rabota4almaty-6919', 'Упаковщик', 't', 't', '2026-11-30T05:00:00Z', 'call', 0, 'sent'),
      (6, 6, 'rabota4almaty-7000', 'Повар', 't', 't', '2026-12-06T05:00:00Z', 'whatsapp', 1, 'sent');
    INSERT INTO links (code, seeker_id, application_id, expires_at) VALUES ('aigul123', 1, 1, '2027-01-01T00:00:00Z');
  `);
  const tg = async (update: unknown) => {
    const r = await s.call("POST", "/internal/telegram", { headers: internal, body: update });
    await s.idle();
    return r;
  };
  return { s, tg, setClock: (ms: number) => (clock = ms) };
}

const start = (text: string, chat = 900) => ({ message: { message_id: 1, chat: { id: chat, type: "private" }, from: { id: chat, first_name: "Работодатель" }, text } });

test("ключ кабинета: подпись номера работодателя, чужой номер и неверный код не подходят", () => {
  const key = cabinetKey(TOKEN, 5);
  assert.match(key, /^5-[0-9a-f]{20}$/);
  assert.equal(employerOfKey(TOKEN, key), 5);
  assert.equal(employerOfKey(TOKEN, key.replace(/^5-/, "6-")), null);
  assert.equal(employerOfKey(TOKEN, `${key.slice(0, -1)}${key.endsWith("0") ? "1" : "0"}`), null);
  assert.equal(employerOfKey("другой:токен", key), null);
  assert.equal(employerOfKey(TOKEN, "5"), null);
});

test("сводка: нажатия по вакансии и только те, кто сам отправил отклик с профилем этому работодателю", async () => {
  const { s } = await setup();
  const sum = employerSummary(s.db, 5, "2026-12-06", DAY1)!;
  assert.equal(sum.name, "ПалетКз");
  const v = sum.vacancies[0]!;
  // Звонки: 9 + 3 нажатия и отклик звонком; WhatsApp: нажатие и отклик с профилем; «не нашли контакт» не считаем
  assert.deepEqual(v.total, { wa: 2, call: 13, tg: 0, post: 0, profile: 1, bot: 0 });
  assert.deepEqual(v.day, { wa: 2, call: 3, tg: 0, post: 0, profile: 1, bot: 0 });
  assert.equal(v.since, "2026-11-26");
  assert.deepEqual(sum.applicants.map((a) => [a.name, a.code]), [["Айгуль", "aigul123"]]);
  const text = digestText(sum, "2026-12-06", { cabinet: "https://p.vacante.kz/e/k", profile: (c) => `https://p.vacante.kz/${c}` }, true);
  assert.match(text, /Сводка vacante\.kz за 6 декабря/);
  assert.match(text, /Упаковщик · Алматы/);
  assert.match(text, /за день: 💬 WhatsApp 2 · 📞 Позвонить 3 · 👤 с профилем 1/);
  assert.match(text, /всего с 26 ноября: 💬 WhatsApp 2 · 📞 Позвонить 13/);
  assert.match(text, /Айгуль, \+7 701 111 22 33 — Упаковщик\n  https:\/\/p\.vacante\.kz\/aigul123/);
  assert.doesNotMatch(text, /Бек|Звонил|Чужой/);
});

test("вместо точки или одной буквы в имени — «Кандидат (имя не указал)»", async () => {
  const { nameOf } = await import("../src/employer-cabinet.ts");
  assert.equal(nameOf({ name: "." }), "Кандидат (имя не указал)");
  assert.equal(nameOf({ name: "А" }), "Кандидат (имя не указал)");
  assert.equal(nameOf({ name: " Ай " }), "Ай");
});

test("кабинет по ссылке без входа: вакансии и нажатия видны, имён, телефонов и профилей нет; без верного ключа — 404", async () => {
  const { s } = await setup();
  const ok = await s.call("GET", `/e/${cabinetKey(TOKEN, 5)}`, PROFILE);
  assert.equal(ok.status, 200);
  assert.match(String(ok.headers["content-type"]), /text\/html/);
  assert.equal(ok.headers["x-robots-tag"], "noindex, nofollow, noarchive");
  assert.match(String(ok.headers["content-security-policy"]), /default-src 'none'/);
  assert.match(ok.text, /<h1>ПалетКз<\/h1>/);
  assert.match(ok.text, /<\/svg>Позвонить: <b>13<\/b>/);
  assert.match(ok.text, /Откликнулись с профилем \(1\)/);
  assert.match(ok.text, /Войдите, чтобы увидеть 1 кандидата/);
  assert.match(ok.text, /Отклик на «Упаковщик»/);
  assert.match(ok.text, new RegExp(`action="/e/${cabinetKey(TOKEN, 5)}/tg"`));
  assert.doesNotMatch(ok.text, /Войти через Google|код на почту/, "Google и почта выключены, пока нет ключей");
  assert.doesNotMatch(ok.text, /Айгуль|7011112233|aigul123/);
  assert.match(ok.text, new RegExp(`start=otk_${cabinetKey(TOKEN, 5)}`));
  assert.doesNotMatch(ok.text, /Бек|Звонил|Чужой|Повар/);
  const bad = await s.call("GET", `/e/5-${"0".repeat(20)}`, PROFILE);
  assert.equal(bad.status, 404);
  const api = await s.call("GET", `/e/${cabinetKey(TOKEN, 5)}`);
  assert.equal(api.status, 404);
});

test("открытия кабинета по дням для воронки писем: люди считаются, превью ссылок в WhatsApp — нет", async () => {
  const { s } = await setup();
  const open = (ua: string) => s.call("GET", `/e/${cabinetKey(TOKEN, 5)}`, { ...PROFILE, headers: { "user-agent": ua } });
  assert.equal((await open("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).status, 200);
  await open("Mozilla/5.0 (Linux; Android 14)");
  await open("WhatsApp/2.24.1 A");
  assert.deepEqual(s.db.prepare("SELECT employer_id, page, n FROM cabinet_hits").all().map((r) => ({ ...r })), [
    { employer_id: 5, page: "cabinet", n: 2 },
  ]);
});

test("подписка по ссылке из письма, ежедневная сводка за вчера, только при нажатиях, и кнопка «Не присылать»", async () => {
  const { s, tg, setClock } = await setup();
  const r = await tg(start(`/start otk_${cabinetKey(TOKEN, 5)}`));
  assert.equal(r.json.handled, true);
  const first = s.sent.find((m) => m.method === "sendMessage")!;
  assert.equal(first.body.chat_id, 900);
  assert.match(String(first.body.text), /✅ Готово/);
  assert.match(String(first.body.text), /Айгуль/);
  const row = s.db.prepare("SELECT * FROM employer_digests").get() as Record<string, unknown>;
  assert.deepEqual([row.employer_id, row.tg_chat, row.last_day, row.last_app], [5, 900, "2026-12-06", 1]);

  // Неверная ссылка: просим написать менеджеру
  s.sent.length = 0;
  assert.equal((await tg(start(`/start otk_5-${"0".repeat(20)}`, 901))).json.handled, true);
  assert.match(String(s.sent[0]!.body.text), /Ссылка не подошла/);

  // 07.12: новое нажатие и новый отклик с профилем — сводка 08.12 после 10:00
  s.db.exec(`
    INSERT INTO vacancy_clicks (day, vacancy_id, source, kind, n, via) VALUES ('2026-12-07', 'rabota4almaty-6919', 'web', 'wa', 2, 'direct');
    INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at, sent_at, method, with_link, stage) VALUES
      (5, 5, 'rabota4almaty-6919', 'Упаковщик', 't', 't', '2026-12-07T09:00:00Z', 'whatsapp', 1, 'sent');
  `);
  const sent: Sent[] = [];
  const deps = { db: s.db, bot: fakeBot(sent), botToken: TOKEN, profileOrigin: "https://p.vacante.kz", botUsername: "vacantekz_bot" };
  assert.equal(await runDigests({ ...deps, now: () => T("2026-12-08T04:00:00Z") }), 0, "до 10:00 не шлём");
  assert.equal(await runDigests({ ...deps, now: () => DAY2 }), 1);
  const text = String(sent[0]!.body.text);
  assert.match(text, /за 7 декабря/);
  assert.match(text, /за день: 💬 WhatsApp 3 · 👤 с профилем 1/);
  assert.match(text, /Новые отклики с профилем:\n• Дана, \+7 705 111 22 33 — Упаковщик/);
  assert.doesNotMatch(text, /Айгуль/, "в ежедневной сводке только новые");
  assert.equal(await runDigests({ ...deps, now: () => DAY2 + 3_600_000 }), 0, "второй раз за день не шлём");

  // 08.12 ничего не было — 09.12 молчим, но день отмечаем
  assert.equal(await runDigests({ ...deps, now: () => DAY3 }), 0);
  assert.equal((s.db.prepare("SELECT last_day FROM employer_digests WHERE tg_chat = 900").get() as { last_day: string }).last_day, "2026-12-08");

  // «Не присылать»
  setClock(DAY3);
  const stop = await tg({ callback_query: { id: "q1", from: { id: 900, first_name: "Р" }, data: "es:stop:5", message: { message_id: 7, chat: { id: 900, type: "private" } } } });
  assert.equal(stop.json.handled, true);
  assert.ok((s.db.prepare("SELECT stopped_at FROM employer_digests WHERE tg_chat = 900").get() as { stopped_at: string | null }).stopped_at);
  s.db.exec(`INSERT INTO vacancy_clicks (day, vacancy_id, source, kind, n, via) VALUES ('2026-12-09', 'rabota4almaty-6919', 'web', 'call', 2, 'direct')`);
  assert.equal(await runDigests({ ...deps, now: () => T("2026-12-10T06:00:00Z") }), 0);
});
