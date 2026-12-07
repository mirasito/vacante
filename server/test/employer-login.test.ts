import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { after, test } from "node:test";

// @ts-expect-error: у кода бота нет типов, ключ входа он считает сам (как в session.test.ts)
import { makeSession as botSession } from "../../bot/src/login.js";
import { cabinetKey } from "../src/employer-cabinet.ts";
import { checkCode, cleanEmail, issueCode, signLogin, verifyLogin } from "../src/employer-login.ts";
import { startServer, TOKEN, type TestServer } from "./helpers.ts";

const makeSession = botSession as (token: string, user: { id: number; first_name: string }, nowMs: number) => Promise<string>;
const NOW = Date.parse("2026-12-07T06:00:00Z");
const PROFILE = { host: "p.vacante.kz" };
const KEY = cabinetKey(TOKEN, 5);
const CLIENT = "123-abc.apps.googleusercontent.com";

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

interface Outside {
  calls: string[];
  /** Что отвечает воркер бота на GET /api/login?code=. */
  tg: () => unknown;
  certs: () => unknown;
}

async function setup(env: Record<string, string> = {}, letters?: { to: string; text: string }[]) {
  const outside: Outside = { calls: [], tg: () => ({ pending: true }), certs: () => ({ keys: [] }) };
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    outside.calls.push(`${init?.method ?? "GET"} ${href}`);
    if (href.endsWith("/api/login") && init?.method === "POST") {
      return Response.json({ code: "a".repeat(24), link: `https://t.me/vacantekz_bot?start=login_${"a".repeat(24)}`, minutes: 10 });
    }
    if (href.includes("/api/login?code=")) {
      const body = outside.tg();
      return Response.json(body, { status: (body as { error?: string }).error ? 410 : 200 });
    }
    if (href.startsWith("https://www.googleapis.com/oauth2/v3/certs")) {
      return Response.json(outside.certs(), { headers: { "cache-control": "public, max-age=3600" } });
    }
    return new Response("нет", { status: 404 });
  }) as typeof fetch;
  const s = await startServer(
    { now: () => NOW, fetch: fetchFn, ...(letters ? { mailer: async (to: string, _subject: string, text: string) => void letters.push({ to, text }) } : {}) },
    env,
  );
  started.push(s);
  s.db.exec(`
    INSERT INTO seekers (id, first_name, consent_version, consent_at) VALUES (1, 'A', 'v', 't');
    INSERT INTO profiles (seeker_id, name, city, roles, experience, employment, start, phone, jobs, trial, looking_at) VALUES
      (1, 'Айгуль', 'almaty', '["Упаковщик"]', 'lt1', '[]', 'today', '+77011112233',
       '[{"place":"Магнум","role":"Упаковщица","term":"1to3"}]', 1, '2026-12-05T00:00:00Z');
    INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (5, 'палеткз', 'ПалетКз', 'a', 'b');
    INSERT INTO venues (id, key, employer_id, name, city, first_seen, last_seen) VALUES (1, 'almaty:палеткз', 5, 'ПалетКз', 'almaty', 'a', 'b');
    INSERT INTO employer_vacancies (id, venue_id, title, source, posted_at, first_seen, last_seen, active) VALUES
      ('rabota4almaty-6919', 1, 'Упаковщик', 'telegram', '2026-11-26T05:00:00Z', '2026-11-26T05:00:00Z', '2026-12-07T05:00:00Z', 1);
    INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at, sent_at, method, with_link, stage) VALUES
      (1, 1, 'rabota4almaty-6919', 'Упаковщик', 't', 't', '2026-12-06T05:00:00Z', 'whatsapp', 1, 'sent');
    INSERT INTO links (code, seeker_id, application_id, expires_at) VALUES ('aigul123', 1, 1, '2027-01-01T00:00:00Z');
  `);
  return { s, outside, letters };
}

const cookie = (r: { headers: Record<string, string | string[] | undefined> }) => {
  const raw = [r.headers["set-cookie"] ?? []].flat()[0] ?? "";
  assert.match(raw, /^vac_emp=[^;]+; Path=\/; Max-Age=7776000; HttpOnly; Secure; SameSite=Lax$/);
  return raw.split(";")[0]!;
};

async function fullPage(s: TestServer, c: string) {
  const r = await s.call("GET", `/e/${KEY}`, { ...PROFILE, headers: { cookie: `other=1; ${c}` } });
  assert.equal(r.status, 200);
  return r.text;
}

test("ключ входа работодателя: подпись, срок, чужая подпись не подходит", () => {
  const t = signLogin(TOKEN, { p: "google", s: "sub1", n: "Ерлан", e: "e@x.kz" }, NOW);
  assert.deepEqual(verifyLogin(TOKEN, t, NOW), { p: "google", s: "sub1", n: "Ерлан", e: "e@x.kz" });
  assert.equal(verifyLogin(TOKEN, t, NOW + 91 * 86_400_000), null);
  assert.equal(verifyLogin("другой:токен", t, NOW), null);
  assert.equal(verifyLogin(TOKEN, `${t.split(".")[0]}x.${t.split(".")[1]}`, NOW), null);
  assert.equal(verifyLogin(TOKEN, undefined, NOW), null);
});

test("вход через Telegram: код у бота, ожидание, ключ входа от бота → кука и полный список с профилями", async () => {
  const { s, outside } = await setup();
  const page = await s.call("GET", `/e/${KEY}/vhod`, PROFILE);
  assert.equal(page.status, 200);
  assert.match(page.text, /Войдите, чтобы увидеть все отклики/);
  assert.match(page.text, /1 человек откликнулся на вакансии «ПалетКз»/);
  assert.match(page.text, /Войти через Telegram/);
  assert.doesNotMatch(page.text, /g_id_signin|id="mail"/, "Google и почта не настроены — их кнопок нет");

  const start = await s.call("POST", `/e/${KEY}/login/tg`, { ...PROFILE, body: {} });
  assert.equal(start.json.link, `https://t.me/vacantekz_bot?start=login_${"a".repeat(24)}`);
  assert.ok(outside.calls.includes("POST https://vacante-bot.vacante-kz.workers.dev/api/login"));

  const wait = await s.call("GET", `/e/${KEY}/login/tg?code=${"a".repeat(24)}`, PROFILE);
  assert.deepEqual(wait.json, { pending: true });
  assert.equal(wait.headers["set-cookie"], undefined);

  const session = await makeSession(TOKEN, { id: 900, first_name: "Ерлан" }, NOW);
  outside.tg = () => ({ session, user: { id: 900, first_name: "Ерлан" } });
  const done = await s.call("GET", `/e/${KEY}/login/tg?code=${"a".repeat(24)}`, PROFILE);
  assert.deepEqual(done.json, { ok: true });
  const c = cookie(done);

  const text = await fullPage(s, c);
  assert.match(text, /Вы вошли через Telegram \(Ерлан\)/);
  assert.match(text, /Айгуль/);
  assert.match(text, /href="tel:\+77011112233"/);
  assert.match(text, /https:\/\/wa\.me\/77011112233/);
  assert.match(text, /href="https:\/\/p\.vacante\.kz\/aigul123"/);
  assert.match(text, /Ищет работу сейчас/);
  assert.match(text, /Готов\(а\) на пробную смену/);
  assert.match(text, /<b>Упаковщица<\/b> — Магнум/);
  assert.doesNotMatch(text, /Смотреть все отклики/);

  const rows = s.db.prepare("SELECT employer_id, provider, subject, name, visits FROM employer_logins").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ employer_id: 5, provider: "tg", subject: "900", name: "Ерлан", visits: 2 }]);

  // Вошедшего страница входа сразу возвращает в кабинет
  const again = await s.call("GET", `/e/${KEY}/vhod`, { ...PROFILE, headers: { cookie: c } });
  assert.equal(again.status, 303);

  // Устаревший код
  outside.tg = () => ({ error: "Ссылка для входа устарела, нажмите «Войти» ещё раз" });
  const old = await s.call("GET", `/e/${KEY}/login/tg?code=${"a".repeat(24)}`, PROFILE);
  assert.match(old.json.error, /устарела/);

  // Выход
  const out = await s.call("POST", `/e/${KEY}/logout`, { ...PROFILE, headers: { cookie: c } });
  assert.equal(out.status, 303);
  assert.match(String([out.headers["set-cookie"]].flat()[0]), /^vac_emp=; Path=\/; Max-Age=0/);
});

test("кнопка «Открыть кабинет» из бота входит через Telegram этого чата", async () => {
  const { s } = await setup();
  const token = signLogin(TOKEN, { p: "tg", s: "900", n: "" }, NOW, 30);
  const r = await s.call("GET", `/e/${KEY}?s=${token}`, PROFILE);
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, `/e/${KEY}`);
  assert.match(await fullPage(s, cookie(r)), /Айгуль/);
  // Подделанная ссылка не входит, но и не ломает кабинет
  const bad = await s.call("GET", `/e/${KEY}?s=x.${"0".repeat(64)}`, PROFILE);
  assert.equal(bad.status, 303);
  assert.equal(bad.headers["set-cookie"], undefined);
});

test("вход через Google: подпись ключом Google, наш клиент и подтверждённая почта", async () => {
  const { s, outside } = await setup({ GOOGLE_CLIENT_ID: CLIENT });
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  outside.certs = () => ({ keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] });
  const sign = (claims: Record<string, unknown>, kid = "k1") => {
    const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const body = `${part({ alg: "RS256", kid, typ: "JWT" })}.${part(claims)}`;
    return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
  };
  const claims = {
    iss: "https://accounts.google.com",
    aud: CLIENT,
    sub: "1098",
    email: "HR@Company.kz",
    email_verified: true,
    name: "Дана HR",
    iat: NOW / 1000 - 10,
    exp: NOW / 1000 + 3600,
  };
  const page = await s.call("GET", `/e/${KEY}/vhod`, PROFILE);
  assert.match(page.text, new RegExp(`data-client_id="${CLIENT}"`));
  assert.match(page.text, /accounts\.google\.com\/gsi\/client/);

  for (const wrong of [{ ...claims, aud: "чужой" }, { ...claims, exp: NOW / 1000 - 1 }, { ...claims, iss: "evil" }]) {
    const r = await s.call("POST", `/e/${KEY}/login/google`, { ...PROFILE, body: { credential: sign(wrong) } });
    assert.equal(r.status, 401);
  }
  assert.equal((await s.call("POST", `/e/${KEY}/login/google`, { ...PROFILE, body: { credential: sign(claims, "k2") } })).status, 401);
  const ok = await s.call("POST", `/e/${KEY}/login/google`, { ...PROFILE, body: { credential: sign(claims) } });
  assert.deepEqual(ok.json, { ok: true });
  assert.match(await fullPage(s, cookie(ok)), /Вы вошли через Google \(Дана HR\)/);
  const row = s.db.prepare("SELECT provider, subject, email FROM employer_logins").get();
  assert.deepEqual({ ...row }, { provider: "google", subject: "1098", email: "hr@company.kz" });
});

test("вход по почте: код в письме, неверный код, повтор не чаще раза в минуту", async () => {
  const letters: { to: string; text: string }[] = [];
  const { s } = await setup({}, letters);
  const page = await s.call("GET", `/e/${KEY}/vhod`, PROFILE);
  assert.match(page.text, /id="mail"/);
  assert.equal((await s.call("POST", `/e/${KEY}/login/email`, { ...PROFILE, body: { email: "не почта" } })).status, 400);
  assert.equal((await s.call("POST", `/e/${KEY}/login/email`, { ...PROFILE, body: { email: "a@b.kz\r\nBcc: x@y.z" } })).status, 400);
  const sent = await s.call("POST", `/e/${KEY}/login/email`, { ...PROFILE, body: { email: " HR@Company.kz " } });
  assert.deepEqual(sent.json, { sent: true });
  assert.equal(letters[0]!.to, "hr@company.kz");
  const code = /: (\d{6})\n/.exec(letters[0]!.text)![1]!;
  assert.equal((await s.call("POST", `/e/${KEY}/login/email`, { ...PROFILE, body: { email: "hr@company.kz" } })).status, 429);
  const wrong = await s.call("POST", `/e/${KEY}/login/email/check`, { ...PROFILE, body: { email: "hr@company.kz", code: code === "000000" ? "111111" : "000000" } });
  assert.equal(wrong.status, 400);
  const ok = await s.call("POST", `/e/${KEY}/login/email/check`, { ...PROFILE, body: { email: "hr@company.kz", code } });
  assert.deepEqual(ok.json, { ok: true });
  assert.match(await fullPage(s, cookie(ok)), /Вы вошли через почту \(hr@company\.kz\)/);
  // Код одноразовый
  assert.equal((await s.call("POST", `/e/${KEY}/login/email/check`, { ...PROFILE, body: { email: "hr@company.kz", code } })).status, 400);
});

test("код из письма: пять попыток, срок 15 минут, не больше пяти писем в час", async () => {
  const { s } = await setup();
  const db = s.db;
  const email = cleanEmail("a@b.kz")!;
  const first = issueCode(db, TOKEN, email, NOW);
  assert.ok("code" in first);
  for (let i = 0; i < 5; i++) assert.ok("error" in checkCode(db, TOKEN, email, "abcdef", NOW));
  assert.match((checkCode(db, TOKEN, email, first.code, NOW) as { error: string }).error, /Слишком много попыток/);
  const second = issueCode(db, TOKEN, email, NOW + 61_000);
  assert.ok("code" in second);
  assert.match((checkCode(db, TOKEN, email, second.code, NOW + 61_000 + 16 * 60_000) as { error: string }).error, /устарел/);
  for (let i = 2; i <= 4; i++) assert.ok("code" in issueCode(db, TOKEN, email, NOW + i * 61_000));
  assert.ok("wait" in issueCode(db, TOKEN, email, NOW + 5 * 61_000), "шестое письмо за час не уходит");
  assert.ok("code" in issueCode(db, TOKEN, email, NOW + 3_700_000), "через час снова можно");
});

test("шрифт Manrope со своего адреса и строгая политика CSP у кабинета и страницы входа", async () => {
  const { s } = await setup();
  const font = await s.call("GET", "/fonts/manrope-cyrillic-wght-normal.woff2", PROFILE);
  assert.equal(font.status, 200);
  assert.equal(font.headers["content-type"], "font/woff2");
  assert.equal(font.body.subarray(0, 4).toString("latin1"), "wOF2");
  assert.equal((await s.call("GET", "/fonts/..%2Fsrc%2Fapp.ts", PROFILE)).status, 404);
  const cab = await s.call("GET", `/e/${KEY}`, PROFILE);
  assert.match(String(cab.headers["content-security-policy"]), /^default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'/);
  assert.doesNotMatch(cab.text, /<script/);
  const login = await s.call("GET", `/e/${KEY}/vhod`, PROFILE);
  const nonce = /script-src 'nonce-([^']+)'/.exec(String(login.headers["content-security-policy"]))![1]!;
  assert.match(login.text, new RegExp(`<script nonce="${nonce.replace(/[+/]/g, "\\$&")}">`));
});
