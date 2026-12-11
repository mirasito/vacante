import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import { cabinetKey, digestText, employerSummary, linksFor, yesterday } from "../src/employer-cabinet.ts";
import type { WaService } from "../src/whatsapp.ts";
import { startServer, TOKEN, type TestServer } from "./helpers.ts";

const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const NOW = Date.parse("2026-12-11T09:00:00Z");
const KEY = cabinetKey(TOKEN, 5);
const BOT = "https://vacante-bot.vacante-kz.workers.dev/internal/xpro";

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

async function setup(botReply?: (body: Record<string, unknown>) => Response) {
  const toBot: Record<string, unknown>[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    if (String(url) !== BOT) return Response.json({});
    assert.equal((init?.headers as Record<string, string>).authorization, internal.authorization);
    const body = JSON.parse(String(init?.body ?? "{}"));
    toBot.push(body);
    if (botReply) return botReply(body);
    return body.action === "offer"
      ? Response.json({ offer: { price: 4000, days: 14, kaspi: "+7 700 000 00 00, Мирас Б." } })
      : Response.json({ payment: 31, amount: 4000, days: 14 });
  }) as typeof fetch;
  const wa: { phone: string; text: string; first: boolean }[] = [];
  const svc: WaService = {
    status: async () => ({ state: "open" }),
    pair: async () => ({ state: "pairing" }),
    logout: async () => ({ state: "idle" }),
    limits: async () => ({ state: "open" }),
    send: async (phone, text, first) => (wa.push({ phone, text, first }), { id: `W${wa.length}` }),
  };
  const s = await startServer({ now: () => NOW, fetch: fetchImpl, wa: svc });
  started.push(s);
  s.db.exec(`
    INSERT INTO seekers (id, first_name, consent_version, consent_at) VALUES (1, 'A', 'v', 't');
    INSERT INTO profiles (seeker_id, name, city, roles, experience, employment, start, phone) VALUES
      (1, 'Айгуль', 'almaty', '["Упаковщица"]', '1to3', '[]', 'today', '+77011112233');
    INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (5, 'палеткз', 'ПалетКз', 'a', 'b'), (6, 'другой', 'Другой', 'a', 'b');
    INSERT INTO venues (id, key, employer_id, name, city, first_seen, last_seen) VALUES
      (1, 'almaty:палеткз', 5, 'ПалетКз', 'almaty', 'a', 'b'), (2, 'almaty:другой', 6, 'Другой', 'almaty', 'a', 'b');
    INSERT INTO employer_vacancies (id, venue_id, title, source, posted_at, first_seen, last_seen, active) VALUES
      ('rabota4almaty-6919', 1, 'Упаковщик', 'telegram', '2026-12-05T05:00:00Z', '2026-12-05T05:00:00Z', '2026-12-11T05:00:00Z', 1),
      ('rabota4almaty-6000', 1, 'Грузчик', 'telegram', '2026-11-20T05:00:00Z', '2026-11-20T05:00:00Z', '2026-12-05T05:00:00Z', 0),
      ('rabota4almaty-7000', 2, 'Повар', 'telegram', '2026-12-05T05:00:00Z', '2026-12-05T05:00:00Z', '2026-12-11T05:00:00Z', 1);
    INSERT INTO vacancy_contacts (vacancy_id, whatsapp, phone, telegram, found, checked_at) VALUES
      ('rabota4almaty-6919', '+77051234567', '+77051234567', NULL, 1, 't'),
      ('rabota4almaty-7000', '+77770000000', NULL, NULL, 1, 't');
    INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at, sent_at, method, with_link, stage) VALUES
      (1, 1, 'rabota4almaty-6919', 'Упаковщик', 't', 't', '2026-12-10T05:00:00Z', 'whatsapp', 1, 'sent');
    INSERT INTO links (code, seeker_id, application_id, expires_at) VALUES ('aigul123', 1, 1, '2027-01-01T00:00:00Z');
  `);
  const browser = () => {
    const jar = new Map<string, string>();
    return {
      jar,
      async call(method: string, path: string, form?: Record<string, string>) {
        const headers: Record<string, string> = { "x-forwarded-for": "10.0.0.1" };
        if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
        if (form) headers["content-type"] = "application/x-www-form-urlencoded";
        const r = await s.call(method, path, { host: "p.vacante.kz", headers, body: form ? new URLSearchParams(form).toString() : undefined });
        const set = r.headers["set-cookie"];
        for (const c of Array.isArray(set) ? set : set ? [set] : []) {
          const [pair] = c.split(";");
          const i = pair!.indexOf("=");
          if (/Max-Age=0\b/.test(c)) jar.delete(pair!.slice(0, i));
          else jar.set(pair!.slice(0, i), pair!.slice(i + 1));
        }
        return r;
      },
    };
  };
  return { s, toBot, wa, browser };
}

test("вход по номеру из объявления: чужой номер не пускает, свой — сразу кабинет с откликами", async () => {
  const { s, browser } = await setup();
  const b = browser();
  const page = await b.call("GET", `/e/${KEY}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /action="\/e\/[^"]+\/phone"/, "вход по номеру первым");
  assert.match(page.text, /Введите номер, на который пришло наше сообщение/);
  assert.doesNotMatch(page.text, /Айгуль/);

  const bad = await b.call("POST", `/e/${KEY}/phone`, { phone: "+7 777 000 00 00" }); // номер другого работодателя
  assert.equal(bad.status, 403);
  assert.match(bad.text, /Этот номер не указан в ваших вакансиях/);
  assert.equal((await b.call("POST", `/e/${KEY}/phone`, { phone: "12" })).status, 400);
  assert.ok(!b.jar.has("vac_e"));

  const ok = await b.call("POST", `/e/${KEY}/phone`, { phone: "8 (705) 123-45-67" });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.location, `/e/${KEY}`);
  const full = await b.call("GET", `/e/${KEY}`);
  assert.match(full.text, /Айгуль/);
  assert.match(full.text, /\+7 701 111 22 33/);
  assert.match(full.text, /Телефон · \+7 705 123 45 67/);
  // Кнопка «Поднять в топ» только у вакансии на сайте
  assert.match(full.text, new RegExp(`href="/e/${KEY}/pro/rabota4almaty-6919"`));
  assert.doesNotMatch(full.text, /pro\/rabota4almaty-6000/);
  const access = s.db.prepare("SELECT a.kind, a.subject, c.via FROM cabinet_access c JOIN cabinet_accounts a ON a.id = c.account_id").all();
  assert.deepEqual(access.map((r) => ({ ...r })), [{ kind: "phone", subject: "77051234567", via: "phone" }]);
});

test("вход по номеру: после восьми неверных номеров кабинет закрыт для входа на час", async () => {
  const { browser } = await setup();
  const b = browser();
  for (let i = 0; i < 8; i++) {
    const r = await browser().call("POST", `/e/${KEY}/phone`, { phone: `+7 701 000 00 0${i}` });
    assert.equal(r.status, 403);
  }
  const locked = await b.call("POST", `/e/${KEY}/phone`, { phone: "+7 705 123 45 67" });
  assert.equal(locked.status, 429, "и верный номер ждёт");
  assert.match(locked.text, /Слишком много попыток/);
});

test("ссылка «в топ» из письма: вход по номеру, реквизиты, «Я оплатил», решение модератора и сообщение работодателю", async () => {
  const { s, toBot, wa, browser } = await setup();
  // Мы уже писали этому работодателю в WhatsApp: туда и придёт ответ о Про
  s.db.exec(`INSERT INTO wa_chats (id, phone, employer_id, label, created_at, last_at) VALUES (3, '77051234567', 5, 'ПалетКз', 't', 't');
    INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES (3, 'X1', 'outreach', 'text', 'Здравствуйте!', 't');
    INSERT INTO employer_digests (employer_id, tg_chat, created_at) VALUES (5, 900, 't');`);
  const b = browser();
  const link = `/e/${KEY}/pro/rabota4almaty-6919`;
  const login = await b.call("GET", link);
  assert.equal(login.status, 200);
  assert.match(login.text, /Поднять вакансию в топ/);
  assert.match(login.text, /Упаковщик/);
  assert.match(login.text, /Тариф «Про» на 14 дней — <b>4 000 ₸<\/b>/);
  assert.match(login.text, /name="next" value="pro:rabota4almaty-6919"/);
  assert.doesNotMatch(login.text, /Kaspi:/, "реквизиты только после входа");

  const signed = await b.call("POST", `/e/${KEY}/phone`, { phone: "+77051234567", next: "pro:rabota4almaty-6919" });
  assert.equal(signed.headers.location, link, "после входа сразу к оплате");
  const pay = await b.call("GET", link);
  assert.match(pay.text, /\+7 700 000 00 00, Мирас Б\./);
  assert.match(pay.text, /«Про 5»/);
  assert.match(pay.text, /Я оплатил 4 000 ₸/);
  assert.match(pay.text, /публичной оферты/);
  assert.equal(toBot.filter((c) => c.action === "offer").length, 1, "цена и реквизиты от бота, потом из памяти");

  const paid = await b.call("POST", link);
  assert.equal(paid.headers.location, `/e/${KEY}?m=paid`);
  const claim = toBot.find((c) => c.action === "claim")!;
  assert.deepEqual(claim, {
    action: "claim",
    order: 1,
    vacancy: "rabota4almaty-6919",
    title: "Упаковщик",
    city: "almaty",
    employer: "ПалетКз",
    who: "Телефон · +7 705 123 45 67",
    comment: "Про 5",
  });
  const order = { ...(s.db.prepare("SELECT status, payment_id, amount, days FROM cabinet_pro WHERE id = 1").get() as object) };
  assert.deepEqual(order, { status: "pending", payment_id: 31, amount: 4000, days: 14 });
  const cabinet = await b.call("GET", `/e/${KEY}?m=paid`);
  assert.match(cabinet.text, /Сверяем перевод: как только найдём/);
  assert.match(cabinet.text, /⏳ Сверяем перевод за Про/);
  const again = await b.call("POST", link);
  assert.equal(again.status, 409);
  assert.match(again.text, /уже сверяем перевод/);
  assert.equal(toBot.filter((c) => c.action === "claim").length, 1);

  // Модератор нажал «Деньги пришли»: бот сообщает серверу
  assert.equal((await s.call("POST", "/internal/xpro", { body: { order: 1, ok: true, until: "2026-12-25T09:00:00Z" } })).status, 403);
  const decided = await s.call("POST", "/internal/xpro", { headers: internal, body: { order: 1, payment: 31, ok: true, until: "2026-12-25T09:00:00Z" } });
  assert.deepEqual(decided.json, { ok: true, changed: true });
  await s.idle();
  assert.equal(wa.length, 1);
  assert.equal(wa[0]!.phone, "77051234567");
  assert.equal(wa[0]!.first, false, "в уже начатый чат, не первым письмом");
  assert.match(wa[0]!.text, /🔥 Про включён: «Упаковщик» \(Алматы\) до 25 декабря/);
  assert.match(wa[0]!.text, new RegExp(`p\\.vacante\\.kz/e/${KEY}`));
  const tg = s.sent.filter((m) => m.method === "sendMessage" && m.body.chat_id === 900);
  assert.equal(tg.length, 1, "и в Telegram, где включена сводка");
  // Повтор решения ничего не шлёт
  assert.deepEqual((await s.call("POST", "/internal/xpro", { headers: internal, body: { order: 1, ok: true, until: "2026-12-25T09:00:00Z" } })).json, {
    ok: true,
    changed: false,
  });
  await s.idle();
  assert.equal(wa.length, 1);
  const shown = await b.call("GET", `/e/${KEY}`);
  assert.match(shown.text, /Про до 25 декабря/);
  assert.match(shown.text, /Продлить/);
  const extend = await b.call("GET", link);
  assert.match(extend.text, /Про уже включён до 25 декабря/);
});

test("перевод не нашли: работодателю ссылка, чтобы нажать «Я оплатил» снова; бот недоступен — понятная ошибка", async () => {
  let down = false;
  const { s, wa, browser } = await setup((body) =>
    down
      ? new Response("oops", { status: 502 })
      : body.action === "offer"
        ? Response.json({ offer: { price: 4000, days: 14, kaspi: "Kaspi" } })
        : Response.json({ payment: 40, amount: 4000, days: 14 }),
  );
  s.db.exec(`INSERT INTO wa_chats (id, phone, employer_id, label, created_at, last_at) VALUES (3, '77051234567', 5, 'ПалетКз', 't', 't');
    INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES (3, 'X1', 'outreach', 'text', 'Здравствуйте!', 't');`);
  const b = browser();
  await b.call("POST", `/e/${KEY}/phone`, { phone: "+77051234567" });
  await b.call("GET", `/e/${KEY}/pro/rabota4almaty-6919`);
  await b.call("POST", `/e/${KEY}/pro/rabota4almaty-6919`);
  await s.call("POST", "/internal/xpro", { headers: internal, body: { order: 1, ok: false, until: null } });
  await s.idle();
  assert.match(wa[0]!.text, /Мы не нашли перевод 4 000 ₸ за Про для «Упаковщик»/);
  assert.match(wa[0]!.text, /«Про 5»/);
  assert.match(wa[0]!.text, new RegExp(`/e/${KEY}/pro/rabota4almaty-6919`));
  // Бот не принял «Я оплатил»: заказа нет, человек видит, что делать
  down = true;
  const r = await b.call("POST", `/e/${KEY}/pro/rabota4almaty-6919`);
  assert.equal(r.status, 409);
  assert.match(r.text, /Не получилось передать оплату/);
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM cabinet_pro WHERE status = 'pending'").get() as { n: number }).n, 0);
});

test("Про: снятая вакансия и чужая вакансия ведут в кабинет, без входа «Я оплатил» не принимается", async () => {
  const { s, toBot, browser } = await setup();
  const b = browser();
  assert.equal((await b.call("GET", `/e/${KEY}/pro/rabota4almaty-7000`)).headers.location, `/e/${KEY}?m=gone`, "вакансия другого работодателя");
  assert.equal((await b.call("POST", `/e/${KEY}/pro/rabota4almaty-6919`)).headers.location, `/e/${KEY}/pro/rabota4almaty-6919`);
  assert.equal(toBot.filter((c) => c.action === "claim").length, 0);
  await b.call("POST", `/e/${KEY}/phone`, { phone: "+77051234567" });
  assert.equal((await b.call("POST", `/e/${KEY}/pro/rabota4almaty-6000`)).headers.location, `/e/${KEY}?m=gone`);
  assert.match((await b.call("GET", `/e/${KEY}/pro/rabota4almaty-6000`)).text, /уже снята с сайта/);
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM cabinet_pro").get() as { n: number }).n, 0);
});

test("сводка в бот ведёт сразу к оплате Про, если вакансия одна", async () => {
  const { s } = await setup();
  const links = linksFor({ botToken: TOKEN, profileOrigin: "https://p.vacante.kz", botUsername: "vacantekz_bot" }, 5);
  const summary = employerSummary(s.db, 5, yesterday(NOW), NOW)!;
  assert.match(digestText(summary, yesterday(NOW), links, false), new RegExp(`Подключить: https://p\\.vacante\\.kz/e/${KEY}/pro/rabota4almaty-6919$`));
  s.db.exec("UPDATE employer_vacancies SET active = 1 WHERE id = 'rabota4almaty-6000'");
  const two = employerSummary(s.db, 5, yesterday(NOW), NOW)!;
  assert.match(digestText(two, yesterday(NOW), links, false), new RegExp(`Подключить: https://p\\.vacante\\.kz/e/${KEY}$`));
});
