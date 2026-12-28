import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, test } from "node:test";

import { googleClaims, makeCabinetSession, maskEmail, normalizeEmail, readCabinetSession } from "../src/cabinet-auth.ts";
import { mergeEmployers } from "../src/crm.ts";
import { cabinetKey, runDigests } from "../src/employer-cabinet.ts";
import { fakeBot, startServer, TOKEN, type Sent, type TestServer } from "./helpers.ts";

const internal = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("vacante-server-internal").digest("hex")}` };
const NOW = Date.parse("2026-12-07T06:00:00Z");
const KEY = cabinetKey(TOKEN, 5);
const GOOGLE = { GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };
const MAIL = { RESEND_API_KEY: "re_test", EMAIL_FROM: "vacante.kz <no-reply@vacante.kz>" };

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

interface Outgoing {
  url: string;
  body: string;
}

async function setup(env: Record<string, string> = {}, reply?: (url: string, body: string) => Response) {
  let clock = NOW;
  const out: Outgoing[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    out.push({ url: String(url), body });
    return reply ? reply(String(url), body) : Response.json({ id: "ok" });
  }) as typeof fetch;
  const s = await startServer({ now: () => clock, fetch: fetchImpl }, env);
  started.push(s);
  s.db.exec(`
    INSERT INTO seekers (id, first_name, consent_version, consent_at) VALUES (1, 'A', 'v', 't'), (2, 'B', 'v', 't');
    INSERT INTO profiles (seeker_id, name, city, roles, experience, employment, start, phone) VALUES
      (1, 'Айгуль', 'almaty', '["Упаковщица"]', '1to3', '[]', 'today', '+77011112233'),
      (2, 'Бек', 'almaty', '[]', 'none', '[]', 'today', '+77021112233');
    INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (5, 'палеткз', 'ПалетКз', 'a', 'b'), (6, 'другой', 'Другой', 'a', 'b');
    INSERT INTO venues (id, key, employer_id, name, city, first_seen, last_seen) VALUES
      (1, 'almaty:палеткз', 5, 'ПалетКз', 'almaty', 'a', 'b'), (2, 'almaty:другой', 6, 'Другой', 'almaty', 'a', 'b');
    INSERT INTO employer_vacancies (id, venue_id, title, source, posted_at, first_seen, last_seen, active) VALUES
      ('rabota4almaty-6919', 1, 'Упаковщик', 'telegram', '2026-11-26T05:00:00Z', '2026-11-26T05:00:00Z', '2026-12-07T05:00:00Z', 1),
      ('rabota4almaty-7000', 2, 'Повар', 'telegram', '2026-11-26T05:00:00Z', '2026-11-26T05:00:00Z', '2026-12-07T05:00:00Z', 1);
    INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at, sent_at, method, with_link, stage) VALUES
      (1, 1, 'rabota4almaty-6919', 'Упаковщик', 't', 't', '2026-12-06T05:00:00Z', 'whatsapp', 1, 'sent'),
      (2, 2, 'rabota4almaty-7000', 'Повар', 't', 't', '2026-12-06T05:00:00Z', 'whatsapp', 1, 'sent');
    INSERT INTO links (code, seeker_id, application_id, expires_at) VALUES ('aigul123', 1, 1, '2027-01-01T00:00:00Z');
  `);
  const tg = async (update: unknown) => {
    const r = await s.call("POST", "/internal/telegram", { headers: internal, body: update });
    await s.idle();
    return r;
  };
  /** Запрос к p.vacante.kz с куками браузера; новые куки браузер запоминает сам. */
  const browser = () => {
    const jar = new Map<string, string>();
    return {
      jar,
      async call(method: string, path: string, form?: Record<string, string>) {
        const headers: Record<string, string> = {};
        if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
        if (form) headers["content-type"] = "application/x-www-form-urlencoded";
        const r = await s.call(method, path, { host: "p.vacante.kz", headers, body: form ? new URLSearchParams(form).toString() : undefined });
        const set = r.headers["set-cookie"];
        for (const c of Array.isArray(set) ? set : set ? [set] : []) {
          const [pair] = c.split(";");
          const i = pair!.indexOf("=");
          const name = pair!.slice(0, i);
          const value = pair!.slice(i + 1);
          if (/Max-Age=0\b/.test(c)) jar.delete(name);
          else jar.set(name, value);
        }
        return r;
      },
    };
  };
  return { s, tg, out, browser, setClock: (ms: number) => (clock = ms) };
}

const press = (data: string, chat = 900, extra: Record<string, unknown> = {}) => ({
  callback_query: { id: "q1", from: { id: chat, first_name: "Ерлан", username: "erlan", ...extra }, data, message: { message_id: 7, chat: { id: chat, type: "private" } } },
});
const start = (text: string, chat = 900) => ({ message: { message_id: 1, chat: { id: chat, type: "private" }, from: { id: chat, first_name: "Ерлан" }, text } });

/** Ненастоящий id_token: подпись не проверяем, он приходит прямо от Google. */
const idToken = (claims: Record<string, unknown>) =>
  ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

test("ключ входа: подпись, срок и чужой токен", () => {
  const v = makeCabinetSession(TOKEN, 42, NOW);
  assert.equal(readCabinetSession(TOKEN, v, NOW), 42);
  assert.equal(readCabinetSession(TOKEN, v, NOW + 31 * 86_400_000), null, "30 дней");
  assert.equal(readCabinetSession("1:другой-токен-подлиннее-двадцати", v, NOW), null);
  assert.equal(readCabinetSession(TOKEN, v.replace(/^42\./, "43."), NOW), null);
  assert.equal(readCabinetSession(TOKEN, undefined, NOW), null);
});

test("почта и Google: разбор адреса и данных входа", () => {
  assert.equal(normalizeEmail(" Boss@Mail.RU "), "boss@mail.ru");
  assert.equal(normalizeEmail("не почта"), null);
  assert.equal(normalizeEmail("a@b"), null);
  assert.equal(normalizeEmail("a<b>@x.kz"), null);
  assert.equal(maskEmail("aigerim@gmail.com"), "ai•••@gmail.com");
  const id = "cid";
  const exp = NOW / 1000 + 600;
  assert.deepEqual(googleClaims(idToken({ iss: "https://accounts.google.com", aud: id, exp, sub: "1", email: "A@Gmail.com", email_verified: true, name: "А" }), id, NOW), {
    sub: "1",
    email: "a@gmail.com",
    name: "А",
  });
  assert.equal(googleClaims(idToken({ iss: "https://accounts.google.com", aud: "other", exp, sub: "1" }), id, NOW), null);
  assert.equal(googleClaims(idToken({ iss: "https://evil.example", aud: id, exp, sub: "1" }), id, NOW), null);
  assert.equal(googleClaims(idToken({ iss: "accounts.google.com", aud: id, exp: NOW / 1000 - 1, sub: "1" }), id, NOW), null);
  assert.equal(googleClaims(idToken({ iss: "accounts.google.com", aud: id, exp, sub: "1", email: "x@y.kz", email_verified: false }), id, NOW)?.email, null);
  assert.equal(googleClaims("мусор", id, NOW), null);
});

test("вход через Telegram: код, вопрос в боте, «Да, войти», кабинет с кандидатами и сводка в бот", async () => {
  const { s, tg, browser } = await setup();
  const b = browser();
  const begin = await b.call("POST", `/e/${KEY}/tg`, {});
  assert.equal(begin.status, 303);
  const wait = String(begin.headers.location);
  const code = new RegExp(`^/e/${KEY}/tg/([0-9a-f]{24})$`).exec(wait)![1]!;
  assert.ok(b.jar.get("vac_b"), "метка браузера");

  const page = await b.call("GET", wait);
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp(`https://t\\.me/vacantekz_bot\\?start=ecab_${code}`));
  assert.match(page.text, /http-equiv="refresh" content="3"/);

  // Чужой браузер с тем же адресом не войдёт
  const other = browser();
  assert.match(String((await other.call("GET", wait)).headers.location), /\?m=expired$/);

  // В боте: вопрос с названием работодателя и кнопка
  assert.equal((await tg(start(`/start ecab_${code}`))).json.handled, true);
  const ask = s.sent.find((m) => m.method === "sendMessage")!;
  assert.match(String(ask.body.text), /Войти в кабинет работодателя «ПалетКз»/);
  assert.deepEqual((ask.body.reply_markup as any).inline_keyboard[0][0].callback_data, `ec:${code}`);

  // Пока не подтвердил — страница ждёт
  assert.equal((await b.call("GET", wait)).status, 200);

  s.sent.length = 0;
  assert.equal((await tg(press(`ec:${code}`))).json.handled, true);
  const done = s.sent.find((m) => m.method === "editMessageText")!;
  assert.match(String(done.body.text), /Вход подтверждён/);
  assert.match(String(done.body.text), /каждый день после 10:00/);
  const digest = s.db.prepare("SELECT * FROM employer_digests").get() as Record<string, unknown>;
  assert.deepEqual([digest.employer_id, digest.tg_chat, digest.last_app], [5, 900, 1], "старые отклики в ежедневную сводку не попадут");

  // Второе нажатие той же кнопки ничего не меняет
  s.sent.length = 0;
  await tg(press(`ec:${code}`, 901));
  assert.match(String(s.sent.find((m) => m.method === "editMessageText")!.body.text), /устарела/);

  const back = await b.call("GET", wait);
  assert.equal(back.status, 303);
  assert.equal(back.headers.location, `/e/${KEY}`);
  assert.ok(b.jar.get("vac_e"));
  assert.match(String(back.headers["set-cookie"]), /Path=\/e; Secure; HttpOnly; SameSite=Lax/);

  const full = await b.call("GET", `/e/${KEY}`);
  assert.equal(full.status, 200);
  assert.match(full.text, /Telegram · Ерлан @erlan/);
  assert.match(full.text, /<b>Айгуль<\/b>/);
  assert.match(full.text, /href="tel:\+77011112233"/);
  assert.match(full.text, /https:\/\/wa\.me\/77011112233/);
  assert.match(full.text, /https:\/\/p\.vacante\.kz\/aigul123/);
  assert.match(full.text, /Упаковщица · опыт: 1–3 года · выйти может сегодня/);
  assert.doesNotMatch(full.text, /Войдите, чтобы увидеть/);
  assert.doesNotMatch(full.text, /Бек/, "чужой работодатель");

  // Код устарел после входа
  assert.match(String((await b.call("GET", wait)).headers.location), /\?m=expired$/);

  // /e без ключа ведёт в единственный кабинет: другого работодателя этот вход не видит, пока не откроет его ссылку
  assert.equal((await b.call("GET", "/e")).headers.location, `/e/${KEY}`);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM cabinet_access WHERE employer_id = 6").get()!.n, 0);

  // Выход
  const out = await b.call("POST", "/e/logout", { k: KEY });
  assert.equal(out.headers.location, `/e/${KEY}?m=out`);
  assert.equal(b.jar.has("vac_e"), false);
  const after = await b.call("GET", `/e/${KEY}?m=out`);
  assert.match(after.text, /Вы вышли из кабинета/);
  assert.doesNotMatch(after.text, /Айгуль/);
});

test("вход через Telegram открывает только кабинет из этой ссылки, даже если тот же Telegram получает сводку другого", async () => {
  const { s, tg, browser } = await setup();
  await tg(start(`/start otk_${KEY}`));
  // Подтвердить чужой вход (ссылку на бота прислали в переписке) не значит отдать свои кабинеты
  const b = browser();
  const wait = String((await b.call("POST", `/e/${cabinetKey(TOKEN, 6)}/tg`, {})).headers.location);
  const code = wait.split("/").pop()!;
  await tg(start(`/start ecab_${code}`));
  await tg(press(`ec:${code}`));
  await b.call("GET", wait);
  assert.equal((await b.call("GET", "/e")).headers.location, `/e/${cabinetKey(TOKEN, 6)}`);
  assert.deepEqual(s.db.prepare("SELECT employer_id FROM cabinet_access").all().map((r) => r.employer_id), [6]);
  // А открыть ссылку ПалетКз из сводки он может как обычно
  assert.match((await b.call("GET", `/e/${KEY}`)).text, /Айгуль/);
});

test("вход через Google: выбор аккаунта, обмен кода с PKCE, второй вход по той же ссылке и «Убрать»", async () => {
  let sub = "g-owner";
  const { s, out, browser } = await setup(GOOGLE, (url) =>
    url === "https://oauth2.googleapis.com/token"
      ? Response.json({
          id_token: idToken({ iss: "https://accounts.google.com", aud: GOOGLE.GOOGLE_CLIENT_ID, exp: NOW / 1000 + 3600, sub, email: `${sub}@gmail.com`, email_verified: true, name: "Владелец" }),
        })
      : Response.json({}),
  );
  const login = async () => {
    const b = browser();
    const teaser = await b.call("GET", `/e/${KEY}`);
    assert.match(teaser.text, new RegExp(`href="/e/${KEY}/google"`));
    const go = await b.call("GET", `/e/${KEY}/google`);
    assert.equal(go.status, 302);
    const url = new URL(String(go.headers.location));
    assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(url.searchParams.get("client_id"), GOOGLE.GOOGLE_CLIENT_ID);
    assert.equal(url.searchParams.get("redirect_uri"), "https://p.vacante.kz/e/google");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    const state = url.searchParams.get("state")!;
    const back = await b.call("GET", `/e/google?state=${state}&code=c-${sub}`);
    assert.equal(back.status, 303);
    assert.equal(back.headers.location, `/e/${KEY}`);
    assert.equal(b.jar.has("vac_g"), false);
    const sent = new URLSearchParams(out.at(-1)!.body);
    assert.equal(sent.get("code"), `c-${sub}`);
    assert.equal(sent.get("client_secret"), "secret");
    assert.match(sent.get("code_verifier") ?? "", /^[\w-]{43}$/);
    return b;
  };
  const owner = await login();
  const page = await owner.call("GET", `/e/${KEY}`);
  assert.match(page.text, /Google · g-owner@gmail\.com/);
  assert.match(page.text, /Айгуль/);

  sub = "g-stranger";
  const stranger = await login();
  assert.match((await stranger.call("GET", `/e/${KEY}`)).text, /Айгуль/, "ссылку переслали — второй вход тоже видит");

  const list = await owner.call("GET", `/e/${KEY}`);
  assert.match(list.text, /Кто видит этот кабинет/);
  assert.match(list.text, /g-•••@gmail\.com/);
  const strangerId = (s.db.prepare("SELECT id FROM cabinet_accounts WHERE subject = 'g-stranger'").get() as { id: number }).id;
  // Не владелец убрать не может
  await stranger.call("POST", `/e/${KEY}/remove`, { a: "1" });
  assert.match((await owner.call("GET", `/e/${KEY}`)).text, /Айгуль/);
  const removed = await owner.call("POST", `/e/${KEY}/remove`, { a: String(strangerId) });
  assert.equal(removed.headers.location, `/e/${KEY}?m=removed`);
  const closed = await stranger.call("GET", `/e/${KEY}`);
  assert.match(closed.text, /Владелец кабинета закрыл доступ/);
  assert.doesNotMatch(closed.text, /Айгуль/);
  // И повторный вход по той же ссылке доступ не возвращает
  await login();
  assert.doesNotMatch((await stranger.call("GET", `/e/${KEY}`)).text, /Айгуль/);

  // Отказ на странице Google и подменённое состояние
  const b = browser();
  await b.call("GET", `/e/${KEY}/google`);
  assert.equal((await b.call("GET", "/e/google?error=access_denied")).headers.location, `/e/${KEY}?m=cancel`);
  await b.call("GET", `/e/${KEY}/google`);
  assert.equal((await b.call("GET", "/e/google?state=0000&code=x")).headers.location, `/e/${KEY}?m=fail`);
  assert.equal((await browser().call("GET", "/e/google?state=1&code=x")).status, 400);
});

test("убранный из кабинета Telegram перестаёт получать сводку и не может включить её снова", async () => {
  const { s, tg, out, browser, setClock } = await setup(MAIL);
  // Владелец входит по почте первым
  const owner = browser();
  const path = String((await owner.call("POST", `/e/${KEY}/email`, { email: "boss@mail.ru" })).headers.location);
  const digits = /^(\d{6})/.exec(JSON.parse(out.at(-1)!.body).subject)![1]!;
  assert.equal((await owner.call("POST", path, { code: digits })).status, 303);

  // Ссылку переслали: чужой входит через Telegram, сводка ему включилась
  const stranger = browser();
  const wait = String((await stranger.call("POST", `/e/${KEY}/tg`, {})).headers.location);
  const code = wait.split("/").pop()!;
  await tg(start(`/start ecab_${code}`, 777));
  await tg(press(`ec:${code}`, 777));
  await stranger.call("GET", wait);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM employer_digests WHERE tg_chat = 777 AND stopped_at IS NULL").get()!.n, 1);

  const id = (s.db.prepare("SELECT id FROM cabinet_accounts WHERE kind = 'tg'").get() as { id: number }).id;
  await owner.call("POST", `/e/${KEY}/remove`, { a: String(id) });
  assert.ok((s.db.prepare("SELECT stopped_at FROM employer_digests WHERE tg_chat = 777").get() as { stopped_at: string | null }).stopped_at);

  // Новый отклик: сводка ему не уходит, даже если бы её кто-то снова включил в базе
  s.db.exec(`UPDATE employer_digests SET stopped_at = NULL WHERE tg_chat = 777;
    INSERT INTO vacancy_clicks (day, vacancy_id, source, kind, n, via) VALUES ('2026-12-07', 'rabota4almaty-6919', 'web', 'wa', 2, 'direct');`);
  const sent: Sent[] = [];
  const deps = { db: s.db, bot: fakeBot(sent), botToken: TOKEN, profileOrigin: "https://p.vacante.kz", botUsername: "vacantekz_bot" };
  assert.equal(await runDigests({ ...deps, now: () => Date.parse("2026-12-08T06:00:00Z") }), 0);
  s.db.exec(`UPDATE employer_digests SET stopped_at = 't' WHERE tg_chat = 777`);

  // Ни ссылка otk_, ни кнопка «Присылать сводку» её не возвращают
  s.sent.length = 0;
  await tg(start(`/start otk_${KEY}`, 777));
  assert.match(String(s.sent.at(-1)!.body.text), /закрыл доступ/);
  await tg(press("es:on:5", 777));
  assert.match(String(s.sent.find((m) => m.method === "answerCallbackQuery")!.body.text), /закрыл доступ/);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM employer_digests WHERE tg_chat = 777 AND stopped_at IS NULL").get()!.n, 0);
  setClock(NOW);
});

test("без ключей Google и почты их кнопок и адресов нет", async () => {
  const { browser } = await setup();
  const b = browser();
  assert.equal((await b.call("GET", `/e/${KEY}/google`)).status, 404);
  assert.equal((await b.call("POST", `/e/${KEY}/email`, { email: "a@b.kz" })).status, 404);
});

test("вход по коду на почту: письмо, неверный код, верный код, пять ошибок", async () => {
  const { out, browser } = await setup(MAIL);
  const b = browser();
  const teaser = await b.call("GET", `/e/${KEY}`);
  assert.match(teaser.text, /name="email"/);
  assert.equal((await b.call("POST", `/e/${KEY}/email`, { email: "не почта" })).status, 400);
  const sent = await b.call("POST", `/e/${KEY}/email`, { email: "Boss@Mail.ru" });
  assert.equal(sent.status, 303);
  const path = String(sent.headers.location);
  assert.match(path, new RegExp(`^/e/${KEY}/email/[0-9a-f]{24}$`));
  const mail = out.find((o) => o.url === "https://api.resend.com/emails")!;
  const letter = JSON.parse(mail.body);
  assert.deepEqual(letter.to, ["boss@mail.ru"]);
  assert.equal(letter.from, MAIL.EMAIL_FROM);
  const digits = /^(\d{6}) — код входа/.exec(letter.subject)![1]!;
  assert.match(letter.text, /«ПалетКз»/);

  const form = await b.call("GET", path);
  assert.match(form.text, /boss@mail\.ru/);
  const wrong = await b.call("POST", path, { code: digits === "000000" ? "111111" : "000000" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.text, /Код не подошёл/);
  // Другой браузер с верным кодом не войдёт
  assert.match(String((await browser().call("POST", path, { code: digits })).headers.location), /m=expired/);
  const ok = await b.call("POST", path, { code: `${digits.slice(0, 3)} ${digits.slice(3)}` });
  assert.equal(ok.status, 303);
  assert.match((await b.call("GET", `/e/${KEY}`)).text, /Почта · boss@mail\.ru[\s\S]*Айгуль/);

  // Пять неверных кодов — код сгорает
  const c = browser();
  const path2 = String((await c.call("POST", `/e/${KEY}/email`, { email: "second@mail.ru" })).headers.location);
  const right = /^(\d{6})/.exec(JSON.parse(out.at(-1)!.body).subject)![1]!;
  const bad = right === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await c.call("POST", path2, { code: bad })).status, 400);
  assert.match(String((await c.call("POST", path2, { code: right })).headers.location), /m=expired/);
});

test("письмо не ушло: код не остаётся, работодателю подсказка", async () => {
  const { s, browser } = await setup(MAIL, () => new Response("nope", { status: 500 }));
  const r = await browser().call("POST", `/e/${KEY}/email`, { email: "a@mail.ru" });
  assert.equal(r.status, 502);
  assert.match(r.text, /Не получилось отправить письмо/);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM cabinet_codes").get()!.n, 0);
});

test("склейка работодателей переносит вход и сводку", async () => {
  const { s } = await setup();
  s.db.exec(`
    INSERT INTO cabinet_accounts (id, kind, subject, created_at, last_login_at) VALUES (1, 'email', 'a@b.kz', 't', 't');
    INSERT INTO cabinet_access (account_id, employer_id, via, created_at) VALUES (1, 6, 'link', 't');
    INSERT INTO employer_digests (employer_id, tg_chat, created_at) VALUES (6, 900, 't');
  `);
  mergeEmployers(s.db, 6, 5, "2026-12-07T06:00:00Z");
  assert.deepEqual(s.db.prepare("SELECT account_id, employer_id FROM cabinet_access").all().map((r) => ({ ...r })), [{ account_id: 1, employer_id: 5 }]);
  assert.deepEqual(s.db.prepare("SELECT employer_id, tg_chat FROM employer_digests").all().map((r) => ({ ...r })), [{ employer_id: 5, tg_chat: 900 }]);
});
