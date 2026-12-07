// Вход работодателя в кабинет по ссылке (Мирас 07.12: «посмотреть полностью все отклики с профилями… переходит
// на регистрацию/авторизацию через телеграм/google/apple/… by email, а после уже показывает все отклики»).
//
// Без входа кабинет p.vacante.kz/e/<ключ> показывает вакансии, нажатия и сколько человек откликнулось, но не
// имена, телефоны и профили. Войти можно:
//  - через Telegram — тот же вход через бота, что на сайте (bot/src/login.js). Код и ключ входа у воркера бота
//    берёт сам сервер, браузер видит только ссылку t.me/<бот>?start=login_<код>, ключ до него не доходит;
//  - через Google — кнопка Google Identity Services, сервер проверяет подпись ID-токена открытыми ключами Google.
//    Включается, когда в окружении есть GOOGLE_CLIENT_ID (идентификатор клиента OAuth, он не секретный);
//  - по почте — шесть цифр в письме. Включается, когда есть SMTP_PASSWORD: письмо уходит по SMTP (по умолчанию
//    smtp.gmail.com:465 с паролем приложения Gmail, подойдёт и любой другой почтовый сервер).
// Apple не подключён: «Вход через Apple» требует платного аккаунта разработчика Apple (99 $ в год).
//
// После входа в браузере кука vac_emp на 90 дней: способ входа, номер или почта и подпись ключом из токена бота,
// поэтому нового секрета не нужно. Кто входил в какой кабинет — таблица employer_logins (миграция 0035).
import { createHmac, createPublicKey, randomInt, timingSafeEqual, verify, type KeyObject } from "node:crypto";
import { connect } from "node:tls";

import type { Db } from "./db.ts";
import type { Request } from "./http.ts";
import { verifySession } from "./telegram.ts";

export type Provider = "tg" | "google" | "email";

/** Кто вошёл: способ, номер в Telegram / sub из Google / адрес почты, имя и почта, если есть. */
export interface Who {
  p: Provider;
  s: string;
  n: string;
  e?: string;
}

export const COOKIE = "vac_emp";
export const LOGIN_DAYS = 90;
/** Ссылка «Открыть кабинет» под сводкой в боте сразу входит через Telegram этого чата: живёт столько дней. */
export const LINK_LOGIN_DAYS = 30;

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const mac = (botToken: string, body: string) =>
  createHmac("sha256", `vacante-employer-login:${botToken}`).update(body).digest("hex");

/** Подписанный ключ входа работодателя (в куке и в ссылке из бота). */
export function signLogin(botToken: string, who: Who, nowMs: number, days = LOGIN_DAYS): string {
  const body = b64(JSON.stringify({ ...who, exp: Math.floor(nowMs / 1000) + days * 86_400 }));
  return `${body}.${mac(botToken, body)}`;
}

export function verifyLogin(botToken: string, raw: string | undefined, nowMs: number): Who | null {
  const [body, sig, extra] = String(raw ?? "").split(".");
  if (!body || !sig || extra !== undefined || !/^[0-9a-f]{64}$/.test(sig)) return null;
  if (!timingSafeEqual(Buffer.from(mac(botToken, body), "hex"), Buffer.from(sig, "hex"))) return null;
  try {
    const w = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Who & { exp?: unknown };
    if (!["tg", "google", "email"].includes(w.p) || typeof w.s !== "string" || !w.s) return null;
    if (!(typeof w.exp === "number" && w.exp > nowMs / 1000)) return null;
    return { p: w.p, s: w.s, n: typeof w.n === "string" ? w.n : "", ...(typeof w.e === "string" ? { e: w.e } : {}) };
  } catch {
    return null;
  }
}

/** Значение куки vac_emp из запроса. */
export function cookieOf(req: Request): string | undefined {
  for (const part of (req.header("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return undefined;
}

export const loginCookie = (token: string) =>
  `${COOKIE}=${token}; Path=/; Max-Age=${LOGIN_DAYS * 86_400}; HttpOnly; Secure; SameSite=Lax`;
export const logoutCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/** Запомнить вход в кабинет работодателя (или ещё один заход того же человека). */
export function recordLogin(db: Db, employerId: number, who: Who, nowMs: number) {
  const at = new Date(nowMs).toISOString();
  db.prepare(
    `INSERT INTO employer_logins (employer_id, provider, subject, name, email, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (employer_id, provider, subject) DO UPDATE SET
       name = CASE WHEN excluded.name != '' THEN excluded.name ELSE name END,
       email = coalesce(excluded.email, email), last_at = excluded.last_at, visits = visits + 1`,
  ).run(employerId, who.p, who.s, who.n, who.e ?? null, at, at);
}

/** Кто входил в кабинет: для админки и сводок. */
export function loginsOf(db: Db, employerId: number) {
  return db
    .prepare(`SELECT provider, subject, name, email, first_at, last_at, visits FROM employer_logins WHERE employer_id = ? ORDER BY last_at DESC`)
    .all(employerId) as { provider: Provider; subject: string; name: string; email: string | null; first_at: string; last_at: string; visits: number }[];
}

// ---------- Telegram: вход через бота ----------

export type TgCheck = { pending: true } | { who: Who } | { error: string };

/** Новый код входа у воркера бота: ссылка t.me/<бот>?start=login_<код>. */
export async function tgStart(fetchFn: typeof fetch, botUrl: string): Promise<{ code: string; link: string }> {
  const res = await fetchFn(`${botUrl}/api/login`, { method: "POST", signal: AbortSignal.timeout(8000) });
  const data = (await res.json()) as { code?: unknown; link?: unknown };
  if (!res.ok || typeof data.code !== "string" || typeof data.link !== "string" || !/^https:\/\/t\.me\//.test(data.link)) {
    throw new Error(`бот не выдал код входа: ${res.status}`);
  }
  return { code: data.code, link: data.link };
}

/** Подтвердил ли человек вход в боте. Ключ входа проверяем подписью токена бота, как в Mini App. */
export async function tgCheck(fetchFn: typeof fetch, botUrl: string, botToken: string, code: string, nowMs: number): Promise<TgCheck> {
  if (!/^[0-9a-f]{24}$/.test(code)) return { error: "Ссылка для входа устарела, нажмите «Войти через Telegram» ещё раз" };
  const res = await fetchFn(`${botUrl}/api/login?code=${code}`, { signal: AbortSignal.timeout(8000) });
  const data = (await res.json().catch(() => ({}))) as { pending?: boolean; session?: unknown; error?: unknown };
  if (data.pending) return { pending: true };
  const user = typeof data.session === "string" ? verifySession(data.session, botToken, nowMs) : null;
  if (user) return { who: { p: "tg", s: String(user.id), n: user.first_name } };
  return { error: typeof data.error === "string" ? data.error : "Не получилось войти через Telegram, попробуйте ещё раз" };
}

// ---------- Google: ID-токен из кнопки Google ----------

const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}

/** Открытые ключи Google по kid; держим их столько, сколько разрешает Cache-Control, но не дольше суток. */
export function googleKeys(fetchFn: typeof fetch, now: () => number = Date.now) {
  let cache: { keys: Map<string, KeyObject>; until: number } | null = null;
  return async (kid: string): Promise<KeyObject | null> => {
    if (!cache || cache.until < now() || !cache.keys.has(kid)) {
      const res = await fetchFn(GOOGLE_CERTS, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`ключи Google: ${res.status}`);
      const { keys } = (await res.json()) as { keys: Jwk[] };
      const age = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
      cache = {
        keys: new Map(keys.filter((k) => k.kty === "RSA").map((k) => [k.kid, createPublicKey({ key: { kty: "RSA", n: k.n, e: k.e }, format: "jwk" })])),
        until: now() + Math.min(age, 86_400) * 1000,
      };
    }
    return cache.keys.get(kid) ?? null;
  };
}

/** Проверка ID-токена Google: подпись RS256, издатель, наш клиент, срок и подтверждённая почта. */
export async function verifyGoogle(
  idToken: string,
  clientId: string,
  keyOf: (kid: string) => Promise<KeyObject | null>,
  nowMs: number,
): Promise<Who | null> {
  const parts = String(idToken).split(".");
  if (parts.length !== 3 || !clientId) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || !header.kid) return null;
    const key = await keyOf(header.kid);
    if (!key || !verify("RSA-SHA256", Buffer.from(`${h}.${p}`), key, Buffer.from(s, "base64url"))) return null;
    const c = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;
    const now = nowMs / 1000;
    if (!GOOGLE_ISSUERS.includes(String(c.iss)) || c.aud !== clientId) return null;
    if (!(typeof c.exp === "number" && c.exp > now) || (typeof c.iat === "number" && c.iat > now + 300)) return null;
    if (typeof c.sub !== "string" || !c.sub) return null;
    const email = typeof c.email === "string" && c.email_verified === true ? c.email.toLowerCase() : undefined;
    const name = typeof c.name === "string" ? c.name : typeof c.given_name === "string" ? c.given_name : "";
    return { p: "google", s: c.sub, n: name.slice(0, 80), ...(email ? { e: email } : {}) };
  } catch {
    return null;
  }
}

// ---------- почта: код из шести цифр ----------

/** Адрес почты без пробелов, переводов строк и угловых скобок: он уходит в заголовки письма. */
const EMAIL = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
export const CODE_MINUTES = 15;
const MAX_TRIES = 5;
const PER_HOUR = 5;
const RESEND_AFTER_MS = 60_000;

export const cleanEmail = (raw: unknown) => {
  const email = String(raw ?? "").trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
};

const codeHash = (botToken: string, email: string, code: string) =>
  createHmac("sha256", `vacante-employer-email:${botToken}`).update(`${email}:${code}`).digest("hex");

export type CodeIssue = { code: string } | { wait: string };

/** Новый код на адрес: не чаще раза в минуту и не больше PER_HOUR писем в час на адрес. */
export function issueCode(db: Db, botToken: string, email: string, nowMs: number): CodeIssue {
  const row = db.prepare("SELECT created_at, sent, window_at FROM employer_login_codes WHERE email = ?").get(email) as
    | { created_at: string; sent: number; window_at: string }
    | undefined;
  if (row && nowMs - Date.parse(row.created_at) < RESEND_AFTER_MS) return { wait: "Письмо уже ушло. Новый код можно запросить через минуту" };
  const fresh = !row || nowMs - Date.parse(row.window_at) >= 3_600_000;
  if (!fresh && row.sent >= PER_HOUR) return { wait: "Слишком много писем на этот адрес. Попробуйте через час или войдите через Telegram" };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const at = new Date(nowMs).toISOString();
  db.prepare(
    `INSERT INTO employer_login_codes (email, hash, created_at, tries, sent, window_at) VALUES (?, ?, ?, 0, 1, ?)
     ON CONFLICT (email) DO UPDATE SET hash = excluded.hash, created_at = excluded.created_at, tries = 0,
       sent = CASE WHEN ? THEN 1 ELSE sent + 1 END, window_at = CASE WHEN ? THEN excluded.window_at ELSE window_at END`,
  ).run(email, codeHash(botToken, email, code), at, at, fresh ? 1 : 0, fresh ? 1 : 0);
  return { code };
}

/** Проверить код из письма: пять попыток и CODE_MINUTES минут; верный код гасится. */
export function checkCode(db: Db, botToken: string, email: string, code: string, nowMs: number): Who | { error: string } {
  const row = db.prepare("SELECT hash, created_at, tries FROM employer_login_codes WHERE email = ?").get(email) as
    | { hash: string; created_at: string; tries: number }
    | undefined;
  const expired = { error: "Код устарел. Запросите новый" };
  if (!row || nowMs - Date.parse(row.created_at) > CODE_MINUTES * 60_000) return expired;
  if (row.tries >= MAX_TRIES) return { error: "Слишком много попыток. Запросите новый код" };
  const want = Buffer.from(row.hash, "hex");
  const got = Buffer.from(codeHash(botToken, email, String(code).replace(/\D/g, "")), "hex");
  if (!timingSafeEqual(want, got)) {
    db.prepare("UPDATE employer_login_codes SET tries = tries + 1 WHERE email = ?").run(email);
    return { error: "Код не подошёл. Проверьте цифры в письме" };
  }
  db.prepare("UPDATE employer_login_codes SET hash = '', tries = ? WHERE email = ?").run(MAX_TRIES, email);
  return { p: "email", s: email, n: "", e: email };
}

export interface Smtp {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
}

export type Mailer = (to: string, subject: string, text: string) => Promise<void>;

const encodeHeader = (s: string) => `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;

/**
 * Письмо по SMTP поверх TLS (порт 465): без сторонних библиотек, только то, что нужно для кода входа.
 * Адрес получателя уже проверен cleanEmail, поэтому в заголовки не попадут переводы строк.
 */
export function smtpMailer(cfg: Smtp, timeoutMs = 20_000): Mailer {
  return (to, subject, text) =>
    new Promise<void>((resolve, reject) => {
      const socket = connect({ host: cfg.host, port: cfg.port, servername: cfg.host });
      socket.setTimeout(timeoutMs, () => socket.destroy(new Error("SMTP: сервер не ответил вовремя")));
      const domain = cfg.from.split("@")[1] ?? "vacante.kz";
      const body = Buffer.from(text, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
      const message = [
        `From: ${encodeHeader("vacante.kz")} <${cfg.from}>`,
        `To: <${to}>`,
        `Subject: ${encodeHeader(subject)}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${Date.now().toString(36)}.${randomInt(0, 2 ** 40).toString(36)}@${domain}>`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: base64",
        "",
        body,
      ].join("\r\n");
      const steps: [string | null, number][] = [
        [null, 220],
        [`EHLO ${domain}`, 250],
        [`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.password}`).toString("base64")}`, 235],
        [`MAIL FROM:<${cfg.from}>`, 250],
        [`RCPT TO:<${to}>`, 250],
        ["DATA", 354],
        [`${message}\r\n.`, 250],
        ["QUIT", 221],
      ];
      let buffer = "";
      let step = 0;
      const next = () => {
        const command = steps[step]?.[0];
        if (command) socket.write(`${command}\r\n`);
      };
      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        // Ответ из нескольких строк «250-…» кончается строкой «250 …»
        const lines = buffer.split("\r\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!/^\d{3} /.test(line) && line !== String(Number(line.slice(0, 3)))) continue;
          const code = Number(line.slice(0, 3));
          const want = steps[step]?.[1];
          if (code !== want) {
            socket.destroy();
            // Пароль в текст ошибки не попадает: только номер шага и ответ сервера
            return reject(new Error(`SMTP: шаг ${step}, ответ «${line.slice(0, 120)}»`));
          }
          step++;
          if (step >= steps.length) {
            socket.end();
            return resolve();
          }
          next();
        }
      });
      socket.on("error", (err) => reject(err));
      socket.on("close", () => {
        if (step < steps.length) reject(new Error("SMTP: соединение закрылось раньше времени"));
      });
    });
}

/** Текст письма с кодом. */
export const codeLetter = (code: string) => ({
  subject: `Код для входа в кабинет vacante.kz: ${code}`,
  text:
    `Ваш код для входа в кабинет работодателя vacante.kz: ${code}\n\n` +
    `Код действует ${CODE_MINUTES} минут. Если вы не входили на vacante.kz, просто не отвечайте на это письмо.\n\n` +
    `vacante.kz — вакансии для рабочих профессий в Казахстане`,
});
