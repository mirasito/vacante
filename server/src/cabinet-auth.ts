// Вход в кабинет работодателя (Мирас 07.12: «в этих ссылках посмотреть полностью все отклики с профилями и людьми,
// которая переходит на регистрацию/авторизацию через телеграм/google/… by email, а после уже показывает все отклики»).
//
// Ссылка p.vacante.kz/e/<ключ> из нашего письма работодателю — приглашение. Без входа на странице видны вакансии,
// нажатия и сколько человек откликнулось; имена, телефоны и профили кандидатов — только после входа. Кто вошёл,
// открыв эту ссылку, получает доступ к работодателю (cabinet_access): ссылку мы отправили на номер из его же
// объявления, она и подтверждает, что это он. Первый вошедший — владелец: видит, кто ещё вошёл по ссылке, и может
// убрать доступ, если ссылку переслали не тому.
//
// Способы входа (Мирас выбрал на карточке 07.12 Telegram, Google и почту; Apple платный — $99 в год, не делаем):
//   Telegram — POST /e/<ключ>/tg → страница ожидания /e/<ключ>/tg/<код>, в боте /start ecab_<код> и «✅ Да, войти»
//     (бот на Cloudflare передаёт их серверу, bot/src/index.js). Заодно включается ежедневная сводка в бот.
//   Google — GET /e/<ключ>/google → accounts.google.com → GET /e/google (OAuth с PKCE), если заданы
//     GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET.
//   Почта — POST /e/<ключ>/email → письмо с кодом через Resend → /e/<ключ>/email/<id>, если задан RESEND_API_KEY.
//   Номер телефона (Мирас 11.12: «по входу верному номера, чтобы сразу видно было кабинет, все отклики») —
//     POST /e/<ключ>/phone: номер, на который пришло наше письмо, стоит в его же объявлении (vacancy_contacts) или в
//     чате WhatsApp, куда мы писали. Совпал — сразу в кабинет. Ссылка из письма и так доказывает, что это он (см. выше),
//     номер — вторая проверка вместо аккаунта Telegram, Google или почты, которого у работодателя может не быть.
// Вход живёт 30 дней в куке vac_e (путь /e), подписанной ключом из токена бота. Скриптов на страницах нет:
// страница ожидания Telegram обновляется сама (meta refresh), начатый вход войдёт только в том браузере, где его начали.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

import type { Ctx } from "./app.ts";
import { getEmployer, employerView } from "./crm.ts";
import type { Db } from "./db.ts";
import {
  applicantDetails,
  botProLink,
  loginBox,
  cabinetKey,
  cabinetPage,
  digestKeyboard,
  employerOfKey,
  employerSummary,
  ensureDigest,
  icon,
  isBotVacancy,
  linksFor,
  MANAGER,
  plural,
  smallPage,
  yesterday,
  type CabinetView,
} from "./employer-cabinet.ts";
import {
  benefits,
  claimPro,
  decide,
  decisionText,
  money,
  offerSource,
  payBody,
  phoneAccountLabel,
  proStates,
  vacancyLine,
  vacancyOf,
  type ProVacancy,
} from "./cabinet-pro.ts";
import { internalGuard } from "./auth.ts";
import { html } from "./html.ts";
import { isPreviewBot } from "./page.ts";
import { localDay } from "./time.ts";
import { HttpError, route, type Reply, type Request, type Route } from "./http.ts";
import { RateLimit } from "./limits.ts";
import type { Bot } from "./telegram.ts";
import { waPhone } from "./whatsapp.ts";

export const SESSION_DAYS = 30;
/** Сколько ждём «Да, войти» в боте и код из письма. */
export const TG_MINUTES = 10;
export const EMAIL_MINUTES = 15;
const EMAIL_TRIES = 5;
const SESSION_COOKIE = "vac_e";
const BROWSER_COOKIE = "vac_b";
const GOOGLE_COOKIE = "vac_g";
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const RESEND = "https://api.resend.com/emails";

/** /start ecab_<код> со страницы ожидания входа через Telegram. */
export const CABINET_START = /^\/start(?:@\w+)?\s+ecab_([0-9a-f]{24})$/;
/** Кнопка «✅ Да, войти» под вопросом бота. */
export const CABINET_BUTTON = /^ec:([0-9a-f]{24})$/;

// Шрифт Onest — с сайта vacante.kz (design-system/vacante), поэтому font-src
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src https://vacante.kz; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const iso = (ms: number) => new Date(ms).toISOString();

// ---------- ключ входа в куке ----------

const sessionMac = (token: string, body: string) =>
  createHmac("sha256", `vacante-employer-cabinet-session:${token}`).update(body).digest("hex").slice(0, 40);

export function makeCabinetSession(token: string, accountId: number, nowMs: number): string {
  const body = `${accountId}.${Math.floor(nowMs / 1000) + SESSION_DAYS * 86_400}`;
  return `${body}.${sessionMac(token, body)}`;
}

/** Номер входа из куки или null, если подпись не сошлась или срок вышел. */
export function readCabinetSession(token: string, value: string | undefined, nowMs: number): number | null {
  const m = /^(\d{1,12})\.(\d{1,12})\.([0-9a-f]{40})$/.exec(value ?? "");
  if (!m) return null;
  const want = Buffer.from(sessionMac(token, `${m[1]}.${m[2]}`));
  if (!timingSafeEqual(want, Buffer.from(m[3]!)) || Number(m[2]) <= nowMs / 1000) return null;
  return Number(m[1]);
}

export function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.header("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

const setCookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Max-Age=${maxAge}; Path=/e; Secure; HttpOnly; SameSite=Lax`;

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// ---------- входы и доступ ----------

export type Kind = "tg" | "google" | "email" | "phone";

export interface Account {
  id: number;
  kind: Kind;
  subject: string;
  name: string | null;
  email: string | null;
}

export function upsertAccount(db: Db, kind: Kind, subject: string, name: string | null, email: string | null, nowMs: number): number {
  db.prepare(
    `INSERT INTO cabinet_accounts (kind, subject, name, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (kind, subject) DO UPDATE SET name = coalesce(excluded.name, name), email = coalesce(excluded.email, email),
       last_login_at = excluded.last_login_at`,
  ).run(kind, subject, name, email, iso(nowMs), iso(nowMs));
  return (db.prepare("SELECT id FROM cabinet_accounts WHERE kind = ? AND subject = ?").get(kind, subject) as { id: number }).id;
}

const getAccount = (db: Db, id: number) => db.prepare("SELECT * FROM cabinet_accounts WHERE id = ?").get(id) as Account | undefined;

/** ai•••@gmail.com: чужие почты в списке доступа не показываем целиком. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? `${email.slice(0, Math.min(2, at))}•••${email.slice(at)}` : "•••";
}

/** «Telegram · Айгерим», «Google · ai•••@gmail.com»; mine — свой вход, почту показываем целиком. */
export function accountLabel(a: Account, mine: boolean): string {
  const mail = (e: string) => (mine ? e : maskEmail(e));
  if (a.kind === "tg") return `Telegram · ${a.name || "без имени"}`;
  if (a.kind === "google") return `Google · ${a.email ? mail(a.email) : a.name || "без имени"}`;
  if (a.kind === "phone") return `Телефон · ${phoneAccountLabel(a.subject, mine)}`;
  return `Почта · ${mail(a.subject)}`;
}

/**
 * Номера работодателя, по которым можно войти: из его объявлений на сайте (vacancy_contacts — номер для звонка
 * и WhatsApp) и из чатов WhatsApp, куда мы ему писали. Только цифры: 77011234567.
 */
export function employerPhones(db: Db, employerId: number): Set<string> {
  const out = new Set<string>();
  for (const r of db
    .prepare(
      `SELECT c.whatsapp, c.phone FROM vacancy_contacts c JOIN employer_vacancies v ON v.id = c.vacancy_id
       JOIN venues p ON p.id = v.venue_id WHERE p.employer_id = ?`,
    )
    .all(employerId) as { whatsapp: string | null; phone: string | null }[]) {
    for (const n of [waPhone(r.whatsapp), waPhone(r.phone)]) if (n) out.add(n);
  }
  for (const r of db.prepare("SELECT phone FROM wa_chats WHERE employer_id = ?").all(employerId) as { phone: string }[]) {
    const n = waPhone(r.phone);
    if (n) out.add(n);
  }
  return out;
}

export type AccessState = "ok" | "removed" | "none";

export function accessOf(db: Db, accountId: number, employerId: number): AccessState {
  const row = db.prepare("SELECT removed_at FROM cabinet_access WHERE account_id = ? AND employer_id = ?").get(accountId, employerId) as
    | { removed_at: string | null }
    | undefined;
  return !row ? "none" : row.removed_at ? "removed" : "ok";
}

/** Дать доступ (если его не убирали) и вернуть, что вышло. */
export function grantAccess(db: Db, accountId: number, employerId: number, via: string, nowMs: number): AccessState {
  db.prepare("INSERT OR IGNORE INTO cabinet_access (account_id, employer_id, via, created_at) VALUES (?, ?, ?, ?)").run(
    accountId,
    employerId,
    via,
    iso(nowMs),
  );
  return accessOf(db, accountId, employerId);
}

/** Владелец кабинета: кто первым получил доступ и его не убрали. */
export function ownerOf(db: Db, employerId: number): number | null {
  const row = db
    .prepare("SELECT account_id FROM cabinet_access WHERE employer_id = ? AND removed_at IS NULL ORDER BY created_at, account_id LIMIT 1")
    .get(employerId) as { account_id: number } | undefined;
  return row?.account_id ?? null;
}

function accessList(db: Db, employerId: number): Account[] {
  return db
    .prepare(
      `SELECT a.* FROM cabinet_access c JOIN cabinet_accounts a ON a.id = c.account_id
       WHERE c.employer_id = ? AND c.removed_at IS NULL ORDER BY c.created_at, c.account_id`,
    )
    .all(employerId) as unknown as Account[];
}

/** Кабинеты, которые видит вход: для страницы /e. */
function employersOf(db: Db, accountId: number): { id: number; name: string }[] {
  const rows = db
    .prepare("SELECT employer_id FROM cabinet_access WHERE account_id = ? AND removed_at IS NULL ORDER BY created_at")
    .all(accountId) as { employer_id: number }[];
  return rows.flatMap((r) => {
    const e = getEmployer(db, r.employer_id);
    return e ? [{ id: r.employer_id, name: employerView(e as Record<string, unknown>).name }] : [];
  });
}

// ---------- начатые входы ----------

interface CodeRow {
  id: string;
  kind: "tg" | "email";
  employer_id: number;
  browser: string;
  email: string | null;
  secret: string | null;
  tries: number;
  account_id: number | null;
  created_at: string;
}

function freshCode(db: Db, id: string, kind: CodeRow["kind"], nowMs: number): CodeRow | undefined {
  const row = db.prepare("SELECT * FROM cabinet_codes WHERE id = ? AND kind = ?").get(id, kind) as CodeRow | undefined;
  const minutes = kind === "tg" ? TG_MINUTES : EMAIL_MINUTES;
  return row && Date.parse(row.created_at) > nowMs - minutes * 60_000 ? row : undefined;
}

function newCode(db: Db, kind: CodeRow["kind"], employerId: number, browser: string, nowMs: number, id = randomBytes(12).toString("hex")) {
  db.prepare("DELETE FROM cabinet_codes WHERE created_at < ?").run(iso(nowMs - 86_400_000));
  db.prepare("INSERT INTO cabinet_codes (id, kind, employer_id, browser, created_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    kind,
    employerId,
    browser,
    iso(nowMs),
  );
  return id;
}

const hashBrowser = (v: string) => createHash("sha256").update(v).digest("hex");
const codeMac = (token: string, id: string, digits: string) =>
  createHmac("sha256", `vacante-employer-cabinet-email:${token}`).update(`${id}:${digits}`).digest("hex");

/** Начатый вход принадлежит этому браузеру (у него та же метка в куке vac_b). */
const sameBrowser = (req: Request, row: CodeRow) => {
  const b = cookie(req, BROWSER_COOKIE);
  return !!b && /^[0-9a-f]{32}$/.test(b) && sameText(hashBrowser(b), row.browser);
};

function employerName(db: Db, employerId: number): string | null {
  const e = getEmployer(db, employerId);
  return e ? employerView(e as Record<string, unknown>).name : null;
}

// ---------- Telegram: вопрос и кнопка в боте ----------

export interface LoginDeps {
  db: Db;
  bot: Bot;
  botToken: string;
  profileOrigin: string;
  botUsername: string;
  now: () => number;
}

const STALE = "Ссылка для входа устарела. Нажмите «Войти через Telegram» на странице кабинета ещё раз.";

/** /start ecab_<код>: спросить, точно ли человек входит в кабинет. */
export async function startTelegramLogin(d: LoginDeps, chat: number, code: string): Promise<void> {
  const row = freshCode(d.db, code, "tg", d.now());
  const name = row && !row.account_id ? employerName(d.db, row.employer_id) : null;
  if (!row || !name) {
    await d.bot.call("sendMessage", { chat_id: chat, text: STALE });
    return;
  }
  await d.bot.call("sendMessage", {
    chat_id: chat,
    text:
      `Войти в кабинет работодателя «${name}» на vacante.kz под этим Telegram?\n\n` +
      "Подтверждайте, только если вы сами сейчас нажали «Войти через Telegram» на странице кабинета.",
    reply_markup: { inline_keyboard: [[{ text: "✅ Да, войти", callback_data: `ec:${code}` }]] },
  });
}

interface Callback {
  id: string;
  from: { id: number; first_name: string; last_name?: string; username?: string };
  data?: string;
  message?: { message_id: number; chat: { id: number } };
}

/** Кнопка «✅ Да, войти»: вход подтверждён, доступ к кабинету и ежедневная сводка в этот чат. */
export async function confirmTelegramLogin(d: LoginDeps, q: Callback): Promise<boolean> {
  const m = CABINET_BUTTON.exec(q.data ?? "");
  if (!m) return false;
  const now = d.now();
  const row = freshCode(d.db, m[1]!, "tg", now);
  const edit = (text: string, keyboard?: unknown[][]) =>
    q.message
      ? d.bot
          .call("editMessageText", {
            chat_id: q.message.chat.id,
            message_id: q.message.message_id,
            text,
            ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
            link_preview_options: { is_disabled: true },
          })
          .catch(() => undefined)
      : Promise.resolve();
  if (!row || row.account_id) {
    await d.bot.call("answerCallbackQuery", { callback_query_id: q.id, text: "Ссылка устарела" });
    await edit(STALE);
    return true;
  }
  const chat = q.message?.chat.id ?? q.from.id;
  const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(" ").trim() + (q.from.username ? ` @${q.from.username}` : "");
  const account = upsertAccount(d.db, "tg", String(q.from.id), name.trim() || null, null, now);
  d.db.prepare("UPDATE cabinet_codes SET account_id = ? WHERE id = ? AND account_id IS NULL").run(account, row.id);
  const state = grantAccess(d.db, account, row.employer_id, "link", now);
  await d.bot.call("answerCallbackQuery", { callback_query_id: q.id, text: "Готово" });
  if (state !== "ok") {
    await edit(`Вход подтверждён, но владелец кабинета закрыл доступ для этого Telegram. Если это ошибка, напишите @manager_vacante.`);
    return true;
  }
  ensureDigest(d.db, row.employer_id, chat, now);
  const sub = d.db
    .prepare("SELECT stopped_at FROM employer_digests WHERE employer_id = ? AND tg_chat = ?")
    .get(row.employer_id, chat) as { stopped_at: string | null } | undefined;
  const on = !!sub && !sub.stopped_at;
  const links = linksFor(d, row.employer_id);
  await edit(
    "✅ Вход подтверждён. Вернитесь на страницу vacante.kz в браузере: кабинет откроется сам." +
      (on ? `\n\n📊 Сводку по вашим вакансиям и новым откликам пришлю сюда каждый день после 10:00, если были нажатия или отклики.` : ""),
    digestKeyboard(links.cabinet, row.employer_id, on),
  );
  return true;
}

// ---------- Google ----------

/** Данные из id_token Google. Токен пришёл прямо от Google по HTTPS в обмен на секрет клиента, поэтому подпись не проверяем. */
export function googleClaims(idToken: string, clientId: string, nowMs: number): { sub: string; email: string | null; name: string | null } | null {
  const part = idToken.split(".")[1];
  if (!part) return null;
  try {
    const c = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
    const issuer = c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com";
    const audience = c.aud === clientId || (Array.isArray(c.aud) && c.aud.includes(clientId));
    if (!issuer || !audience || !(Number(c.exp) > nowMs / 1000) || typeof c.sub !== "string" || !c.sub) return null;
    return {
      sub: c.sub,
      email: c.email_verified === true && typeof c.email === "string" ? c.email.toLowerCase() : null,
      name: typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 100) : null,
    };
  } catch {
    return null;
  }
}

// ---------- почта ----------

/** Адрес почты в нижнем регистре или null. */
export function normalizeEmail(value: unknown): string | null {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && /^[^\s@<>()[\]",;:\\]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(email) ? email : null;
}

async function sendCodeEmail(ctx: Ctx, to: string, digits: string, employer: string) {
  const res = await ctx.fetch(RESEND, {
    method: "POST",
    headers: { Authorization: `Bearer ${ctx.config.resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: ctx.config.emailFrom,
      to: [to],
      subject: `${digits} — код входа в кабинет vacante.kz`,
      text:
        `Код для входа в кабинет работодателя «${employer}» на vacante.kz: ${digits}\n\n` +
        `Код действует ${EMAIL_MINUTES} минут. Если вы не входили на vacante.kz, просто удалите это письмо.\n\n` +
        "vacante.kz — вакансии для рабочих профессий в Казахстане",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

// ---------- страницы ----------

/** Сообщения сверху страницы кабинета по ?m=: только свои тексты, адрес их не подставляет. */
const NOTICES: Record<string, string> = {
  out: "Вы вышли из кабинета.",
  cancel: "Вход через Google отменён.",
  fail: "Не получилось войти. Попробуйте ещё раз или другим способом.",
  expired: "Ссылка для входа устарела. Попробуйте ещё раз.",
  removed: "Доступ убран.",
  email: "Проверьте адрес почты.",
  busy: "Слишком много попыток. Попробуйте через час или войдите через Telegram.",
  unsent: "Не получилось отправить письмо. Попробуйте ещё раз или войдите через Telegram.",
  phone: "Этот номер не указан в ваших вакансиях на vacante.kz. Введите номер, на который пришло наше сообщение, или войдите через Telegram.",
  phonebad: "Введите номер полностью, например +7 701 123 45 67.",
  paid: "Спасибо! Сверяем перевод: как только найдём, включим Про и напишем вам. Обычно это до пары часов с 8:00 до 22:00.",
  gone: "Эта вакансия уже снята с сайта.",
};

/** Куда после входа по номеру: «pro:<вакансия>» — к оплате Про, иначе в кабинет. */
const NEXT = /^pro:([\w.-]{1,80})$/;
const afterLogin = (key: string, next: string | null | undefined) => {
  const m = NEXT.exec(next ?? "");
  return m ? `/e/${key}/pro/${m[1]}` : `/e/${key}`;
};

export function cabinetRoutes(ctx: Ctx): Route[] {
  const pages = new RateLimit(30, 60_000);
  const polls = new RateLimit(60, 60_000);
  const starts = new RateLimit(10, 10 * 60_000);
  const mailTo = new RateLimit(3, 60 * 60_000);
  const token = ctx.config.botToken;
  const deps = (): LoginDeps => ({
    db: ctx.db,
    bot: ctx.bot,
    botToken: token,
    profileOrigin: ctx.config.profileOrigin,
    botUsername: ctx.config.botUsername,
    now: ctx.now,
  });
  const methods = (employerId: number) => ({
    google: !!(ctx.config.googleClientId && ctx.config.googleClientSecret),
    email: !!ctx.config.resendApiKey,
    phone: employerPhones(ctx.db, employerId).size > 0,
  });
  // Неверные номера на один кабинет: подбирать номер по ссылке нельзя. Восемь неверных за час — и вход по номеру
  // закрыт до конца часа (проверка «take(…, 0)» пропускает, пока набрано не больше семи)
  const phoneTries = new RateLimit(7, 60 * 60_000);
  const offer = offerSource(ctx);
  const clientOf = (req: Request) => (req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || "local";
  const page = (body: string, status = 200, cookies: string[] = []): Reply => ({
    status,
    html: body,
    headers: { "Content-Security-Policy": CSP, ...(cookies.length ? { "Set-Cookie": cookies } : {}) },
  });
  const redirect = (location: string, cookies: string[] = []): Reply => ({
    status: 303,
    headers: { Location: location, ...(cookies.length ? { "Set-Cookie": cookies } : {}) },
  });
  /** Работодатель по ключу из адреса, иначе 404 (и неудачная попытка стоит дороже). */
  const employerFrom = (req: Request, limit = pages): { id: number; key: string } => {
    const now = ctx.now();
    const client = clientOf(req);
    if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
    const key = req.params.key ?? "";
    const id = employerOfKey(token, key);
    if (!id || !getEmployer(ctx.db, id)) {
      limit.take(client, now, 5);
      throw new HttpError(404, "Не найдено");
    }
    return { id, key };
  };
  const accountFrom = (req: Request): Account | null => {
    const id = readCabinetSession(token, cookie(req, SESSION_COOKIE), ctx.now());
    return id ? (getAccount(ctx.db, id) ?? null) : null;
  };
  const browserOf = (req: Request) => {
    const v = cookie(req, BROWSER_COOKIE);
    return v && /^[0-9a-f]{32}$/.test(v) ? v : randomBytes(16).toString("hex");
  };
  /** Вошёл: кука входа на 30 дней и сразу в кабинет (или куда шёл, next). */
  const signedIn = (key: string, accountId: number, extra: string[] = [], next?: string | null) =>
    redirect(afterLogin(key, next), [setCookie(SESSION_COOKIE, makeCabinetSession(token, accountId, ctx.now()), SESSION_DAYS * 86_400), ...extra]);

  /** Вошёл и есть доступ к этому работодателю (по ссылке из письма доступ даётся сразу, как в render). */
  const accessFor = (req: Request, employerId: number): { account: Account | null; state: AccessState } => {
    const account = accountFrom(req);
    if (!account) return { account, state: "none" };
    let state = accessOf(ctx.db, account.id, employerId);
    if (state === "none") state = grantAccess(ctx.db, account.id, employerId, "link", ctx.now());
    return { account, state };
  };

  // Открыл кабинет или «Поднять в топ»: число в день на работодателя для воронки писем (migrations/0040_cabinet_hits.sql)
  const hit = (req: Request, employerId: number, page: "cabinet" | "pro") => {
    if (isPreviewBot(req.header("user-agent"))) return;
    ctx.db
      .prepare(
        `INSERT INTO cabinet_hits (day, employer_id, page, n) VALUES (?, ?, ?, 1)
         ON CONFLICT (day, employer_id, page) DO UPDATE SET n = n + 1`,
      )
      .run(localDay(ctx.now()), employerId, page);
  };

  const render = (req: Request, employerId: number, key: string, notice?: string, status = 200): Reply => {
    const now = ctx.now();
    const day = yesterday(now);
    const s = employerSummary(ctx.db, employerId, day, now);
    if (!s) throw new HttpError(404, "Не найдено");
    const account = accountFrom(req);
    let state: AccessState = "none";
    if (account) {
      state = accessOf(ctx.db, account.id, employerId);
      // Вошёл и открыл ссылку из письма: она и есть подтверждение, что это работодатель
      if (state === "none") state = grantAccess(ctx.db, account.id, employerId, "link", now);
    }
    const full = state === "ok";
    const owner = full ? ownerOf(ctx.db, employerId) : null;
    const view: CabinetView = {
      key,
      account: account ? { id: account.id, label: accountLabel(account, true) } : null,
      full,
      removed: state === "removed",
      methods: methods(employerId),
      pro: proStates(ctx.db, employerId, now),
      access: full
        ? accessList(ctx.db, employerId).map((a) => ({
            id: a.id,
            label: accountLabel(a, a.id === account!.id),
            owner: a.id === owner,
            self: a.id === account!.id,
          }))
        : [],
      canRemove: full && owner === account!.id,
      details: full ? applicantDetails(ctx.db, s.applicants) : new Map(),
      notice,
    };
    return page(cabinetPage(s, day, linksFor(deps(), employerId), view), status);
  };

  const internal = internalGuard(ctx);
  const REMOVED = "Владелец кабинета закрыл доступ для этого входа. Если это ошибка, напишите @manager_vacante.";

  /** Про без входа: что даёт, цена и вход (по номеру первым), после входа — сразу к оплате. */
  const proLogin = async (_req: Request, employerId: number, key: string, v: ProVacancy, notice?: string, status = 200) => {
    const o = await offer();
    const price = o ? html`<p class="price">Тариф «Про» на ${o.days} ${plural(o.days, "день", "дня", "дней")} — <b>${money(o.price)}</b></p>` : "";
    const box = loginBox(key, methods(employerId), "Войдите, чтобы подключить Про", "Войдите, чтобы подключить Про и видеть отклики.", `pro:${v.id}`);
    return page(
      smallPage("Поднять вакансию в топ", html`${vacancyLine(v)}${notice ? html`<div class="note">${notice}</div>` : ""}${price}${benefits(o)}${box}<p><a href="/e/${key}">Посмотреть нажатия и отклики</a></p>`),
      status,
    );
  };

  /** Работодателю о решении: в WhatsApp, если вошёл по номеру и мы ему уже писали, и в Telegram (вход и сводка). */
  const tellEmployer = async (orderId: number, ok: boolean) => {
    const o = ctx.db.prepare("SELECT * FROM cabinet_pro WHERE id = ?").get(orderId) as
      | { employer_id: number; vacancy_id: string; title: string; city: string | null; account_id: number | null; amount: number; until: string | null }
      | undefined;
    if (!o) return;
    const links = linksFor(deps(), o.employer_id);
    const text = decisionText(o as Parameters<typeof decisionText>[0], ok, { cabinet: links.cabinet, pro: links.pro(o.vacancy_id) }, o.employer_id);
    const who = o.account_id ? getAccount(ctx.db, o.account_id) : undefined;
    const chats = new Set<number>(
      (ctx.db.prepare("SELECT tg_chat FROM employer_digests WHERE employer_id = ? AND stopped_at IS NULL").all(o.employer_id) as { tg_chat: number }[]).map(
        (r) => Number(r.tg_chat),
      ),
    );
    if (who?.kind === "tg" && Number(who.subject)) chats.add(Number(who.subject));
    for (const chat of chats) {
      await ctx.bot
        .call("sendMessage", { chat_id: chat, text, link_preview_options: { is_disabled: true } })
        .catch((err) => console.warn(`Про из кабинета: Telegram: ${err instanceof Error ? err.message : err}`));
    }
    if (who?.kind === "phone" && ctx.whatsapp) {
      const sent = await ctx.whatsapp.notice(who.subject, text);
      if (!sent) console.warn(`Про из кабинета: WhatsApp заказу ${orderId} не ушло`);
    }
  };

  return [
    // Без ключа: кабинеты, которые видит этот вход, или подсказка открыть ссылку из нашего сообщения
    route("GET", "profile", "/e", (req) => {
      if (!pages.take(clientOf(req), ctx.now())) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const account = accountFrom(req);
      const mine = account ? employersOf(ctx.db, account.id) : [];
      if (mine.length === 1) return redirect(`/e/${cabinetKey(token, mine[0]!.id)}`);
      const body = mine.length
        ? html`<p class="quiet">${accountLabel(account!, true)}</p>${mine.map(
            (e) => html`<p><a class="btn ghost" href="/e/${cabinetKey(token, e.id)}">${e.name}</a></p>`,
          )}`
        : html`<p>Кабинет открывается по ссылке из нашего сообщения в WhatsApp или Telegram. Если ссылки нет, напишите <a href="${MANAGER}">@manager_vacante</a> — пришлём.</p>`;
      return page(smallPage("Кабинет работодателя", body));
    }),

    route("POST", "profile", "/e/logout", async (req) => {
      const key = (await req.form()).get("k") ?? "";
      const back = employerOfKey(token, key) ? `/e/${key}?m=out` : "/e";
      return redirect(back, [setCookie(SESSION_COOKIE, "", 0)]);
    }),

    // Возврат из Google: обменять код на id_token и войти
    route("GET", "profile", "/e/google", async (req) => {
      const [state = "", verifier = "", key = ""] = (cookie(req, GOOGLE_COOKIE) ?? "").split(".");
      const clear = setCookie(GOOGLE_COOKIE, "", 0);
      const employerId = employerOfKey(token, key);
      if (!state || !verifier || !employerId || !methods(employerId).google) {
        return page(
          smallPage("Вход не получился", html`<p>Откройте ссылку на кабинет из нашего сообщения ещё раз и нажмите «Войти через Google».</p>`),
          400,
          [clear],
        );
      }
      if (req.query.get("error")) return redirect(`/e/${key}?m=cancel`, [clear]);
      const code = req.query.get("code") ?? "";
      if (!code || !sameText(state, req.query.get("state") ?? "")) return redirect(`/e/${key}?m=fail`, [clear]);
      let claims: ReturnType<typeof googleClaims> = null;
      try {
        const res = await ctx.fetch(GOOGLE_TOKEN, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: ctx.config.googleClientId,
            client_secret: ctx.config.googleClientSecret,
            redirect_uri: `${ctx.config.profileOrigin}/e/google`,
            grant_type: "authorization_code",
            code_verifier: verifier,
          }).toString(),
          signal: AbortSignal.timeout(15_000),
        });
        const data = (await res.json().catch(() => ({}))) as { id_token?: unknown; error?: unknown };
        if (typeof data.id_token === "string") claims = googleClaims(data.id_token, ctx.config.googleClientId, ctx.now());
        else console.warn(`вход через Google: ${res.status} ${String(data.error ?? "")}`);
      } catch (err) {
        console.warn(`вход через Google: ${err instanceof Error ? err.message : err}`);
      }
      if (!claims) return redirect(`/e/${key}?m=fail`, [clear]);
      const now = ctx.now();
      const account = upsertAccount(ctx.db, "google", claims.sub, claims.name, claims.email, now);
      grantAccess(ctx.db, account, employerId, "link", now);
      return signedIn(key, account, [clear]);
    }),

    // Telegram: новый код и страница ожидания
    route("POST", "profile", "/e/:key/tg", (req) => {
      const { id, key } = employerFrom(req);
      if (!starts.take(clientOf(req), ctx.now())) return render(req, id, key, NOTICES.busy, 429);
      const browser = browserOf(req);
      const code = newCode(ctx.db, "tg", id, hashBrowser(browser), ctx.now());
      return redirect(`/e/${key}/tg/${code}`, [setCookie(BROWSER_COOKIE, browser, 3600)]);
    }),
    route("GET", "profile", "/e/:key/tg/:code", (req) => {
      const { id, key } = employerFrom(req, polls);
      const row = freshCode(ctx.db, req.params.code ?? "", "tg", ctx.now());
      if (!row || row.employer_id !== id || !sameBrowser(req, row)) return redirect(`/e/${key}?m=expired`);
      if (row.account_id) {
        ctx.db.prepare("DELETE FROM cabinet_codes WHERE id = ?").run(row.id);
        return signedIn(key, row.account_id);
      }
      const link = `https://t.me/${ctx.config.botUsername}?start=ecab_${row.id}`;
      return page(
        smallPage(
          "Вход через Telegram",
          html`<p>1. Нажмите кнопку ниже — откроется наш бот @${ctx.config.botUsername}.<br>2. В боте нажмите «✅ Да, войти». Если Telegram сначала покажет кнопку «Запустить», нажмите её.<br>3. Вернитесь на эту страницу: кабинет откроется сам.</p>
<a class="btn tg" href="${link}">${icon("send")}Открыть Telegram</a>
<p class="quiet">Ссылка действует ${TG_MINUTES} минут. <a href="/e/${key}">Назад к кабинету</a></p>`,
          3,
        ),
      );
    }),

    // Google: на страницу выбора аккаунта, состояние и PKCE в куке на 10 минут
    route("GET", "profile", "/e/:key/google", (req) => {
      const { id, key } = employerFrom(req);
      if (!methods(id).google) throw new HttpError(404, "Не найдено");
      const state = randomBytes(16).toString("hex");
      const verifier = randomBytes(32).toString("base64url");
      const url = new URL(GOOGLE_AUTH);
      url.search = new URLSearchParams({
        client_id: ctx.config.googleClientId,
        redirect_uri: `${ctx.config.profileOrigin}/e/google`,
        response_type: "code",
        scope: "openid email profile",
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        prompt: "select_account",
      }).toString();
      return { status: 302, headers: { Location: url.toString(), "Set-Cookie": [setCookie(GOOGLE_COOKIE, `${state}.${verifier}.${key}`, 600)] } };
    }),

    // Почта: отправить код
    route("POST", "profile", "/e/:key/email", async (req) => {
      const { id, key } = employerFrom(req);
      if (!methods(id).email) throw new HttpError(404, "Не найдено");
      const email = normalizeEmail((await req.form()).get("email"));
      if (!email) return render(req, id, key, NOTICES.email, 400);
      const now = ctx.now();
      if (!starts.take(clientOf(req), now) || !mailTo.take(email, now)) return render(req, id, key, NOTICES.busy, 429);
      const browser = browserOf(req);
      const code = newCode(ctx.db, "email", id, hashBrowser(browser), now);
      const digits = String(randomInt(0, 1_000_000)).padStart(6, "0");
      ctx.db.prepare("UPDATE cabinet_codes SET email = ?, secret = ? WHERE id = ?").run(email, codeMac(token, code, digits), code);
      try {
        await sendCodeEmail(ctx, email, digits, employerName(ctx.db, id) ?? "vacante.kz");
      } catch (err) {
        console.warn(`код на почту: ${err instanceof Error ? err.message : err}`);
        ctx.db.prepare("DELETE FROM cabinet_codes WHERE id = ?").run(code);
        return render(req, id, key, NOTICES.unsent, 502);
      }
      return redirect(`/e/${key}/email/${code}`, [setCookie(BROWSER_COOKIE, browser, 3600)]);
    }),
    route("GET", "profile", "/e/:key/email/:code", (req) => {
      const { id, key } = employerFrom(req);
      const row = freshCode(ctx.db, req.params.code ?? "", "email", ctx.now());
      if (!row || row.employer_id !== id || !sameBrowser(req, row)) return redirect(`/e/${key}?m=expired`);
      return page(emailPage(key, row));
    }),
    route("POST", "profile", "/e/:key/email/:code", async (req) => {
      const { id, key } = employerFrom(req);
      const row = freshCode(ctx.db, req.params.code ?? "", "email", ctx.now());
      if (!row || row.employer_id !== id || !sameBrowser(req, row) || !row.email || !row.secret) return redirect(`/e/${key}?m=expired`);
      if (row.tries >= EMAIL_TRIES) {
        ctx.db.prepare("DELETE FROM cabinet_codes WHERE id = ?").run(row.id);
        return redirect(`/e/${key}?m=expired`);
      }
      const digits = ((await req.form()).get("code") ?? "").replace(/\D/g, "");
      if (digits.length !== 6 || !sameText(codeMac(token, row.id, digits), row.secret)) {
        ctx.db.prepare("UPDATE cabinet_codes SET tries = tries + 1 WHERE id = ?").run(row.id);
        return page(emailPage(key, row, "Код не подошёл. Проверьте и введите ещё раз."), 400);
      }
      const now = ctx.now();
      const account = upsertAccount(ctx.db, "email", row.email, null, row.email, now);
      grantAccess(ctx.db, account, id, "link", now);
      ctx.db.prepare("DELETE FROM cabinet_codes WHERE id = ?").run(row.id);
      return signedIn(key, account);
    }),

    // Владелец убирает чужой вход из своего кабинета
    route("POST", "profile", "/e/:key/remove", async (req) => {
      const { id, key } = employerFrom(req);
      const account = accountFrom(req);
      const target = Number((await req.form()).get("a"));
      if (!account || accessOf(ctx.db, account.id, id) !== "ok" || ownerOf(ctx.db, id) !== account.id || target === account.id) {
        return redirect(`/e/${key}`);
      }
      const at = iso(ctx.now());
      ctx.db.prepare("UPDATE cabinet_access SET removed_at = ? WHERE account_id = ? AND employer_id = ? AND removed_at IS NULL").run(at, target, id);
      // Убранный Telegram не получает и сводку: в ней те же имена и телефоны (снова её не включить, employer-cabinet.ts)
      const removed = getAccount(ctx.db, target);
      if (removed?.kind === "tg") {
        ctx.db
          .prepare("UPDATE employer_digests SET stopped_at = coalesce(stopped_at, ?) WHERE employer_id = ? AND tg_chat = ?")
          .run(at, id, Number(removed.subject));
      }
      return redirect(`/e/${key}?m=removed`);
    }),

    // Вход по номеру: номер, на который пришло наше письмо, — из объявления работодателя
    route("POST", "profile", "/e/:key/phone", async (req) => {
      const { id, key } = employerFrom(req);
      const form = await req.form();
      const next = form.get("next");
      const again = (notice: string, status: number) => {
        const m = NEXT.exec(next ?? "");
        const v = m ? vacancyOf(ctx.db, id, m[1]!) : null;
        return v ? proLogin(req, id, key, v, notice, status) : render(req, id, key, notice, status);
      };
      const now = ctx.now();
      if (!starts.take(clientOf(req), now)) return again(NOTICES.busy!, 429);
      const phone = waPhone(form.get("phone"));
      if (!phone || !/^7\d{10}$/.test(phone)) return again(NOTICES.phonebad!, 400);
      if (!phoneTries.take(`e${id}`, now, 0)) return again(NOTICES.busy!, 429);
      if (!employerPhones(ctx.db, id).has(phone)) {
        phoneTries.take(`e${id}`, now);
        return again(NOTICES.phone!, 403);
      }
      const account = upsertAccount(ctx.db, "phone", phone, null, null, now);
      grantAccess(ctx.db, account, id, "phone", now);
      return signedIn(key, account, [], next);
    }),

    // Про для вакансии: ссылка из нашего письма p.vacante.kz/e/<ключ>/pro/<вакансия> и кнопка «Поднять в топ»
    route("GET", "profile", "/e/:key/pro/:vacancy", async (req) => {
      const { id, key } = employerFrom(req);
      if (isBotVacancy(req.params.vacancy ?? "")) return redirect(botProLink(ctx.config.botUsername));
      hit(req, id, "pro");
      const v = vacancyOf(ctx.db, id, req.params.vacancy ?? "");
      if (!v) return redirect(`/e/${key}?m=gone`);
      const { state } = accessFor(req, id);
      if (state !== "ok") return proLogin(req, id, key, v, state === "removed" ? REMOVED : undefined);
      return page(smallPage("Поднять вакансию в топ", payBody(v, await offer(), proStates(ctx.db, id, ctx.now()).get(v.id), key, id)));
    }),
    // «Я оплатил»
    route("POST", "profile", "/e/:key/pro/:vacancy", async (req) => {
      const { id, key } = employerFrom(req);
      if (isBotVacancy(req.params.vacancy ?? "")) return redirect(botProLink(ctx.config.botUsername));
      const v = vacancyOf(ctx.db, id, req.params.vacancy ?? "");
      if (!v || !v.active) return redirect(`/e/${key}?m=gone`);
      const { account, state } = accessFor(req, id);
      if (!account || state !== "ok") return redirect(`/e/${key}/pro/${v.id}`);
      if (!starts.take(clientOf(req), ctx.now())) return render(req, id, key, NOTICES.busy, 429);
      const o = await offer();
      if (!o) return redirect(`/e/${key}/pro/${v.id}`);
      const error = await claimPro(ctx, { id, name: employerName(ctx.db, id) ?? "" }, v, { id: account.id, label: accountLabel(account, true) }, o);
      if (error) return page(smallPage("Поднять вакансию в топ", payBody(v, o, proStates(ctx.db, id, ctx.now()).get(v.id), key, id, error)), 409);
      return redirect(`/e/${key}?m=paid`);
    }),

    // Решение модератора по оплате Про из кабинета: бот (bot/src/payments.js, extDecided) сообщает его сюда
    route("POST", "api", "/internal/xpro", async (req) => {
      internal(req);
      const b = ((await req.json<Record<string, unknown>>()) ?? {}) as Record<string, unknown>;
      const order = Number(b.order);
      if (!Number.isSafeInteger(order) || order <= 0 || typeof b.ok !== "boolean") throw new HttpError(400, "Нужны order и ok");
      const row = decide(ctx.db, { order, ok: b.ok, until: typeof b.until === "string" ? b.until : null }, ctx.now());
      if (row) ctx.background(tellEmployer(row.id, b.ok));
      return { json: { ok: true, changed: !!row } };
    }),

    route("GET", "profile", "/e/:key", (req) => {
      const { id, key } = employerFrom(req);
      hit(req, id, "cabinet");
      const m = req.query.get("m") ?? "";
      return render(req, id, key, Object.hasOwn(NOTICES, m) ? NOTICES[m] : undefined);
    }),
  ];
}

function emailPage(key: string, row: CodeRow, error?: string): string {
  return smallPage(
    "Код из письма",
    html`${error ? html`<div class="note">${error}</div>` : ""}<p>Мы отправили код на <b>${row.email ?? ""}</b>. Введите его здесь:</p>
<form class="mail" method="post" action="/e/${key}/email/${row.id}"><input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="6 цифр"><button class="btn" type="submit">Войти</button></form>
<p class="quiet">Письма нет? Проверьте папку «Спам». Код действует ${EMAIL_MINUTES} минут. <a href="/e/${key}#login">Отправить ещё раз или войти иначе</a></p>`,
  );
}
