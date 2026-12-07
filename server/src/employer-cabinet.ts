// Кабинет работодателя из каналов и его ежедневная сводка в боте (Мирас 07.12: «пиши, сколько нажали на WhatsApp,
// позвонить… каждый день присылай сводку по каждой вакансии… и ссылку на кабинет, где он видит все отклики»).
//
// Работодатель, чью вакансию мы взяли из Telegram-канала, в боте ничего не размещал, и входа у него нет. Ссылку
// на кабинет p.vacante.kz/e/<id>-<код> мы шлём ему сами (на номер из его же объявления); код — подпись номера
// работодателя в CRM ключом из токена бота, поэтому в базе его нет, а подобрать нельзя. По той же подписи бот
// включает сводку: t.me/<бот>?start=otk_<id>-<код> (бот передаёт /start серверу, bot/src/index.js).
//
// В кабинете и сводке: вакансии работодателя, нажатия «WhatsApp», «Позвонить», «Telegram» и переходы к его
// посту по каждой (vacancy_clicks, с 27.11), и кто откликнулся с профилем — только те, кто сам отправил ему
// отклик со ссылкой на профиль (или он уже открыл эту ссылку): имя, телефон, ссылка на профиль.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Ctx } from "./app.ts";
import { employerView, getEmployer } from "./crm.ts";
import type { Db } from "./db.ts";
import { html, raw, type Html } from "./html.ts";
import { HttpError, route, type Reply, type Request, type Route } from "./http.ts";
import {
  checkCode,
  cleanEmail,
  codeLetter,
  cookieOf,
  googleKeys,
  issueCode,
  LINK_LOGIN_DAYS,
  loginCookie,
  logoutCookie,
  recordLogin,
  signLogin,
  smtpMailer,
  tgCheck,
  tgStart,
  verifyGoogle,
  verifyLogin,
  type Mailer,
  type Provider,
  type Who,
} from "./employer-login.ts";
import { cityName, experienceLabel, jobTermLabel, medLabel, phoneLabel } from "./labels.ts";
import { RateLimit } from "./limits.ts";
import { LOGO } from "./page.ts";
import { isLooking, type Profile } from "./profile.ts";
import { getPhoto, getProfile } from "./seekers.ts";
import { TelegramError, type Bot } from "./telegram.ts";
import { dateLabel, dayStartOf, localDay, localHour } from "./time.ts";

const KEY = /^(\d{1,9})-([0-9a-f]{20})$/;
/** /start otk_<ключ> из ссылки в нашем письме работодателю. */
export const OTK_START = /^\/start(?:@\w+)?\s+otk_(\d{1,9}-[0-9a-f]{20})$/;
/** Кнопки под сводкой: es:stop:<id> — не присылать, es:on:<id> — снова присылать. */
export const DIGEST_BUTTON = /^es:(stop|on):(\d{1,9})$/;
/** Сводка приходит после этого часа по Казахстану и до DIGEST_UNTIL, за вчерашний день. */
export const DIGEST_HOUR = 10;
const DIGEST_UNTIL = 21;
/** Сколько вакансий показывать в сводке и в кабинете (у сетей их десятки). */
const MAX_IN_MESSAGE = 8;
const MAX_ON_PAGE = 40;
/** Закрытые вакансии видны в кабинете ещё две недели. */
const CLOSED_DAYS = 14;
const MANAGER = "https://t.me/manager_vacante";

export function cabinetCode(botToken: string, employerId: number): string {
  return createHmac("sha256", botToken).update(`vacante-employer-cabinet:${employerId}`).digest("hex").slice(0, 20);
}

export const cabinetKey = (botToken: string, employerId: number) => `${employerId}-${cabinetCode(botToken, employerId)}`;

/** Номер работодателя по ключу из ссылки или null, если подпись не сошлась. */
export function employerOfKey(botToken: string, key: string): number | null {
  const m = KEY.exec(key);
  if (!m) return null;
  const id = Number(m[1]);
  const want = Buffer.from(cabinetCode(botToken, id));
  const got = Buffer.from(m[2]!);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

export interface Counts {
  wa: number;
  call: number;
  tg: number;
  /** Открыли его исходный пост (или объявление на hh.kz / OLX). */
  post: number;
  /** Отклики с профилем. */
  profile: number;
}

const zero = (): Counts => ({ wa: 0, call: 0, tg: 0, post: 0, profile: 0 });
const sum = (c: Counts) => c.wa + c.call + c.tg + c.post + c.profile;

export interface VacancyStat {
  id: string;
  title: string;
  city: string | null;
  active: boolean;
  /** С какого дня вакансия у нас (ГГГГ-ММ-ДД). */
  since: string;
  total: Counts;
  day: Counts;
  week: Counts;
}

export interface Applicant {
  app: number;
  /** Чей отклик: профиль показываем только после входа в кабинет. */
  seeker_id: number;
  vacancy_id: string;
  title: string;
  name: string;
  phone: string | null;
  code: string | null;
  /** Когда отклик ушёл, ISO. */
  at: string;
}

export interface Summary {
  employerId: number;
  name: string;
  vacancies: VacancyStat[];
  /** Вакансий всего (в vacancies — не больше MAX_ON_PAGE). */
  count: number;
  applicants: Applicant[];
}

const CLICK_KIND: Record<string, keyof Counts> = { wa: "wa", call: "call", tg: "tg", orig: "post", hh: "post", olx: "post" };
const APP_METHOD: Record<string, keyof Counts> = { whatsapp: "wa", call: "call", telegram: "tg", post: "post", hh: "post" };
const SMOKE = 9007199254740991;

/**
 * Вакансии работодателя с нажатиями: всего, за неделю до day и за сам day (ГГГГ-ММ-ДД). Отклик с профилем
 * считается и в своём способе (WhatsApp, звонок), как в «Статистике» (stats.sql, touches), и отдельно в profile.
 */
export function employerSummary(db: Db, employerId: number, day: string, nowMs: number, afterApp = 0): Summary | null {
  const row = getEmployer(db, employerId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const closedSince = new Date(nowMs - CLOSED_DAYS * 86_400_000).toISOString();
  const all = db
    .prepare(
      `SELECT v.id, v.title, p.city, v.active, v.first_seen FROM employer_vacancies v JOIN venues p ON p.id = v.venue_id
       WHERE p.employer_id = ? AND (v.active = 1 OR v.last_seen >= ?) ORDER BY v.active DESC, v.posted_at DESC, v.id`,
    )
    .all(employerId, closedSince) as { id: string; title: string; city: string | null; active: number; first_seen: string }[];
  const shown = all.slice(0, MAX_ON_PAGE);
  const weekFrom = localDay(dayStartOf(day) - 6 * 86_400_000);
  const stats = new Map<string, VacancyStat>(
    shown.map((v) => [
      v.id,
      {
        id: v.id,
        title: v.title,
        city: v.city,
        active: v.active === 1,
        since: localDay(Date.parse(v.first_seen) || nowMs),
        total: zero(),
        day: zero(),
        week: zero(),
      },
    ]),
  );
  const add = (id: string, kind: keyof Counts | undefined, n: number, d: string) => {
    const s = stats.get(id);
    if (!s || !kind) return;
    s.total[kind] += n;
    if (d >= weekFrom && d <= day) s.week[kind] += n;
    if (d === day) s.day[kind] += n;
  };
  if (shown.length) {
    const ids = shown.map((v) => v.id);
    const marks = ids.map(() => "?").join(",");
    for (const c of db
      .prepare(`SELECT vacancy_id, kind, day, SUM(n) AS n FROM vacancy_clicks WHERE vacancy_id IN (${marks}) GROUP BY 1, 2, 3`)
      .all(...ids) as { vacancy_id: string; kind: string; day: string; n: number }[]) {
      add(c.vacancy_id, CLICK_KIND[c.kind], c.n, c.day);
    }
    for (const a of db
      .prepare(
        `SELECT vacancy_id, method, with_link, date(sent_at, '+5 hours') AS day FROM applications
         WHERE sent_at IS NOT NULL AND seeker_id != ? AND vacancy_id IN (${marks})`,
      )
      .all(SMOKE, ...ids) as { vacancy_id: string; method: string | null; with_link: number; day: string }[]) {
      add(a.vacancy_id, APP_METHOD[a.method ?? ""], 1, a.day);
      if (a.with_link) add(a.vacancy_id, "profile", 1, a.day);
    }
  }
  return {
    employerId,
    name: employerView(row).name,
    vacancies: [...stats.values()],
    count: all.length,
    applicants: applicantsOf(db, employerId, nowMs, afterApp),
  };
}

/** Кто откликнулся с профилем на вакансии работодателя (новые сверху), после отклика afterApp. */
export function applicantsOf(db: Db, employerId: number, nowMs: number, afterApp = 0): Applicant[] {
  return db
    .prepare(
      `SELECT a.id AS app, a.seeker_id, a.vacancy_id, a.title, pr.name, pr.phone,
         coalesce(a.sent_at, (SELECT MIN(w.at) FROM views w WHERE w.application_id = a.id)) AS at,
         (SELECT l.code FROM links l WHERE l.application_id = a.id AND l.active = 1
            AND (l.expires_at IS NULL OR l.expires_at > ?) ORDER BY l.created_at DESC LIMIT 1) AS code
       FROM applications a JOIN profiles pr ON pr.seeker_id = a.seeker_id
       WHERE a.vacancy_id IN (SELECT v.id FROM employer_vacancies v JOIN venues p ON p.id = v.venue_id WHERE p.employer_id = ?)
         AND a.id > ? AND a.seeker_id != ?
         AND ((a.sent_at IS NOT NULL AND a.with_link = 1) OR EXISTS (SELECT 1 FROM views w WHERE w.application_id = a.id))
       ORDER BY at DESC, a.id DESC LIMIT 100`,
    )
    .all(new Date(nowMs).toISOString(), employerId, afterApp, SMOKE) as unknown as Applicant[];
}

const plural = (n: number, one: string, few: string, many: string) => {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};

/** «💬 WhatsApp 2 · 📞 Позвонить 5 · 👤 с профилем 1» без нулей; пусто — «нажатий не было». */
export function countsLine(c: Counts): string {
  const parts = [
    c.wa ? `💬 WhatsApp ${c.wa}` : "",
    c.call ? `📞 Позвонить ${c.call}` : "",
    c.tg ? `✈️ Telegram ${c.tg}` : "",
    c.post ? `📄 открыли пост ${c.post}` : "",
    c.profile ? `👤 с профилем ${c.profile}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "нажатий не было";
}

const placeOf = (v: { title: string; city: string | null }) => (v.city ? `${v.title} · ${cityName(v.city, "ru")}` : v.title);
const dayName = (day: string) => dateLabel(dayStartOf(day) + 12 * 3_600_000, "ru");

export interface Links {
  cabinet: string;
  profile: (code: string) => string;
}

/** Имя для работодателя: кто-то вместо имени ставит точку или одну букву. */
export const nameOf = (a: { name: string }) => (/\p{L}{2}/u.test(a.name) ? a.name.trim() : "Кандидат (имя не указал)");

/** Строка о кандидате: имя, телефон, вакансия и ссылка на профиль. */
const applicantLines = (a: Applicant, links: Links) =>
  [`• ${nameOf(a)}${a.phone ? `, ${phoneLabel(a.phone)}` : ""} — ${a.title}`, a.code ? `  ${links.profile(a.code)}` : ""].filter(Boolean);

/**
 * Текст сводки в бот. daily — за день day (вакансии с нажатиями за день, новые отклики с профилем),
 * иначе первая сводка сразу после подписки: всё с начала.
 */
export function digestText(s: Summary, day: string, links: Links, daily: boolean): string {
  const lines = [daily ? `📊 Сводка vacante.kz за ${dayName(day)}` : "📊 vacante.kz: ваши вакансии", s.name, ""];
  const active = s.vacancies.filter((v) => v.active || sum(v.day) > 0);
  for (const v of active.slice(0, MAX_IN_MESSAGE)) {
    lines.push(`▫️ ${placeOf(v)}`);
    if (daily) lines.push(`за день: ${countsLine(v.day)}`);
    lines.push(`${daily ? "всего" : "нажали"} с ${dayName(v.since)}: ${countsLine(v.total)}`, "");
  }
  const more = active.length - Math.min(active.length, MAX_IN_MESSAGE) + (s.count - s.vacancies.length);
  if (more > 0) lines.push(`…и ещё ${more} ${plural(more, "вакансия", "вакансии", "вакансий")} — в кабинете.`, "");
  if (s.applicants.length) {
    lines.push(daily ? "👤 Новые отклики с профилем:" : "👤 Откликнулись с профилем:");
    for (const a of s.applicants.slice(0, 10)) lines.push(...applicantLines(a, links));
    if (s.applicants.length > 10) lines.push(`…и ещё ${s.applicants.length - 10} — в кабинете.`);
    lines.push("");
  }
  lines.push(`Все вакансии, нажатия и отклики: ${links.cabinet}`);
  lines.push("🔥 Чтобы откликались чаще, «Про» поднимет вакансию первой в списке города и закрепит в нашем канале. Написать: @manager_vacante");
  return lines.join("\n");
}

const hasActivity = (s: Summary) => s.applicants.length > 0 || s.vacancies.some((v) => sum(v.day) > 0);

// ---------- страница кабинета ----------
//
// Вид по дизайн-системе vacante (design-system/vacante/MASTER.md): графит и голубая точка логотипа, шрифт Manrope
// из Mini App, значки SVG вместо эмодзи, кнопки не ниже 44 px.

const STYLE = raw(`@font-face{font-family:Manrope;font-style:normal;font-weight:200 800;font-display:swap;src:url(/fonts/manrope-cyrillic-wght-normal.woff2) format("woff2");unicode-range:U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116}
@font-face{font-family:Manrope;font-style:normal;font-weight:200 800;font-display:swap;src:url(/fonts/manrope-cyrillic-ext-wght-normal.woff2) format("woff2");unicode-range:U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F}
@font-face{font-family:Manrope;font-style:normal;font-weight:200 800;font-display:swap;src:url(/fonts/manrope-latin-wght-normal.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
:root{color-scheme:light dark;--bg:#F7F8FA;--card:#fff;--ink:#1B2023;--quiet:#5C6066;--line:#E3E5E9;--control:#868C95;--accent:#1B2023;--on-accent:#fff;--brand:#08758C;--pill:#F0F2F5;--ok-bg:#E3F4EA;--ok-ink:#166534;--r-md:14px;--r-lg:20px}
@media (prefers-color-scheme:dark){:root{--bg:#1B2023;--card:#22292D;--ink:#F2F5F6;--quiet:#A3ADB3;--line:#323B40;--control:#78838A;--accent:#8AF0FF;--on-accent:#1B2023;--brand:#8AF0FF;--pill:#2B3337;--ok-bg:#173524;--ok-ink:#86efac}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Manrope,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
main{max-width:720px;margin:0 auto;padding:16px 16px 48px}a{color:var(--brand)}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px}.top .logo{font-weight:800;font-size:18px;color:var(--ink);text-decoration:none}
.top .logo b{color:var(--brand)}.top .logo img{display:block;height:26px;width:auto}.me{font-size:14px;color:var(--quiet);text-align:right}.me button{font:inherit;color:var(--brand);background:none;border:0;padding:10px 0;cursor:pointer;text-decoration:underline}
h1{font-size:26px;line-height:1.2;letter-spacing:-.02em;margin:12px 0 4px}h2{font-size:20px;line-height:1.3;letter-spacing:-.01em;margin:32px 0 12px}
.quiet{color:var(--quiet)}.lead{color:var(--quiet);margin:0 0 16px}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:16px 0}.stat{background:var(--card);border:1px solid var(--line);border-radius:var(--r-md);padding:12px}
.stat b{display:block;font-size:24px;line-height:1.1}.stat span{font-size:13px;color:var(--quiet)}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r-lg);padding:16px;margin:0 0 12px}.card h3{font-size:17px;margin:0}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px;font-size:14px}.pill{display:inline-flex;align-items:center;gap:4px;background:var(--pill);border-radius:999px;padding:4px 10px}
.off{opacity:.7}.btns{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0}
.btn{flex:1 1 200px;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;text-align:center;background:var(--accent);color:var(--on-accent);text-decoration:none;font:inherit;font-weight:700;padding:12px 16px;border-radius:var(--r-md);border:1.5px solid var(--accent);cursor:pointer}
.btn.ghost{background:transparent;color:var(--ink);border-color:var(--line)}.btn.small{flex:0 1 auto;min-height:44px;font-size:15px;padding:8px 14px}
.btn:focus-visible,a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid var(--brand);outline-offset:2px}
.btn[aria-disabled=true]{opacity:.55;pointer-events:none}
svg.i{width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.locked{position:relative}.lockrow{display:flex;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--line)}.lockrow:first-child{border-top:0}
.blur{filter:blur(5px);user-select:none}.ava{width:48px;height:48px;border-radius:14px;flex:none;display:flex;align-items:center;justify-content:center;font-weight:800;color:#fff;background:#5C6066;object-fit:cover}
.who{display:flex;gap:12px}.who .name{font-weight:800;font-size:17px}.who .sub{font-size:14px;color:var(--quiet)}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.tag{font-size:13px;font-weight:600;background:var(--pill);border-radius:999px;padding:3px 10px}.tag.live{background:var(--ok-bg);color:var(--ok-ink)}
.jobs{margin:8px 0 0;padding:0;list-style:none;font-size:14px}.jobs li{margin:2px 0}
.panel{background:var(--card);border:1px solid var(--line);border-radius:var(--r-lg);padding:20px;margin:16px 0}
.panel h2{margin-top:0}.or{display:flex;align-items:center;gap:12px;color:var(--quiet);font-size:14px;margin:16px 0}.or:before,.or:after{content:"";flex:1;border-top:1px solid var(--line)}
label{display:block;font-weight:700;font-size:15px;margin:0 0 6px}input{width:100%;font:inherit;min-height:48px;padding:12px 14px;border-radius:var(--r-md);border:1.5px solid var(--control);background:var(--card);color:var(--ink)}
.status{min-height:24px;font-size:14px;color:var(--quiet);margin:8px 0 0}.status.err{color:#B91C1C}
@media (prefers-color-scheme:dark){.status.err{color:#f87171}}
.g{display:flex;justify-content:center;min-height:44px}.panel>.btn{display:flex;width:100%}.fine{font-size:13px;color:var(--quiet);margin-top:16px}
@media (max-width:480px){.stats{grid-template-columns:1fr 1fr 1fr}.stat b{font-size:20px}.btn{flex-basis:100%}}
@media (prefers-reduced-motion:no-preference){.btn{transition:opacity .15s,filter .15s}.btn:hover{filter:brightness(.92)}}
`);

// Значки в духе Lucide (обводка 2 px), как в Mini App: эмодзи на кнопках выглядят по-разному на каждом телефоне
const ICON: Record<string, string> = {
  phone: `<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>`,
  chat: `<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/>`,
  user: `<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>`,
  lock: `<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>`,
  send: `<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>`,
  mail: `<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  bell: `<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>`,
  arrow: `<path d="M5 12h14M12 5l7 7-7 7"/>`,
  back: `<path d="M19 12H5M12 19l-7-7 7-7"/>`,
  fire: `<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3.4.3 1.6 1.4 2.9 2.5 2.9z"/>`,
};
const icon = (name: keyof typeof ICON) => raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`);

function pills(c: Counts): Html {
  const items: [string, number][] = [
    ["WhatsApp", c.wa],
    ["Позвонить", c.call],
    ["Telegram", c.tg],
    ["Открыли пост", c.post],
    ["С профилем", c.profile],
  ];
  const shown = items.filter(([, n]) => n > 0);
  return shown.length
    ? html`${shown.map(([label, n]) => html`<span class="pill">${label}: <b>${n}</b></span>`)}`
    : html`<span class="quiet">нажатий не было</span>`;
}

const PROVIDER: Record<Provider, string> = { tg: "Telegram", google: "Google", email: "почту" };

/** Что видит работодатель без входа и после него. */
export interface View {
  who: Who | null;
  /** Адрес страницы входа: /e/<ключ>/vhod. */
  login: string;
  /** Адрес выхода (форма POST): /e/<ключ>/logout. */
  logout: string;
  /** Как можно войти, для подсказки: «Telegram, Google или почту». */
  methods: string;
  /** Анкета кандидата по номеру соискателя: только после входа. */
  profile?: (seekerId: number) => { p: Profile; photo: boolean } | undefined;
  now: number;
}

/** «Айгуль» → «А•••••»: без входа видно только, что человек есть. */
const masked = (name: string) => {
  const n = nameOf({ name });
  return `${[...n][0] ?? "К"}${"•".repeat(Math.max(3, Math.min(8, [...n].length - 1)))}`;
};

const avatarOf = (a: Applicant, photo: boolean, links: Links) =>
  photo && a.code
    ? html`<img class="ava" src="${links.profile(a.code)}/photo.jpg" alt="" loading="lazy" width="48" height="48">`
    : html`<span class="ava" aria-hidden="true">${[...nameOf(a)][0]?.toUpperCase() ?? "К"}</span>`;

function applicantCard(a: Applicant, links: Links, view: View): Html {
  const data = view.profile?.(a.seeker_id);
  const p = data?.p;
  const med = p ? medLabel(p, "ru") : null;
  const tags = p
    ? [
        isLooking(p, view.now) ? html`<span class="tag live">Ищет работу сейчас</span>` : "",
        p.trial ? html`<span class="tag">Готов(а) на пробную смену</span>` : "",
        med ? html`<span class="tag">${med}</span>` : "",
        p.experience && !p.jobs.length ? html`<span class="tag">Опыт: ${experienceLabel(p, "ru")}</span>` : "",
      ].filter(Boolean)
    : [];
  const place = p ? [cityName(p.city, "ru"), p.district].filter(Boolean).join(", ") : "";
  return html`<article class="card">
<div class="who">${avatarOf(a, !!data?.photo, links)}<div>
<div class="name">${nameOf(a)}</div>
<div class="sub">отклик на «${a.title}» · ${dayName(localDay(Date.parse(a.at)))}</div>
${p && (p.roles.length || place) ? html`<div class="sub">${[p.roles.join(", "), place].filter(Boolean).join(" · ")}</div>` : ""}
</div></div>
${tags.length ? html`<div class="tags">${tags}</div>` : ""}
${p?.jobs.length ? html`<ul class="jobs">${p.jobs.map((j) => html`<li><b>${j.role}</b> — ${j.place}, ${jobTermLabel(j.term, "ru")}</li>`)}</ul>` : ""}
${p?.about ? html`<p class="quiet" style="margin:8px 0 0">${p.about}</p>` : ""}
<div class="btns">${
    a.phone
      ? html`<a class="btn small" href="tel:${a.phone}">${icon("phone")}${phoneLabel(a.phone)}</a><a class="btn small ghost" href="https://wa.me/${a.phone.slice(1)}">${icon("chat")}WhatsApp</a>`
      : ""
  }${a.code ? html`<a class="btn small ghost" href="${links.profile(a.code)}">${icon("user")}Профиль</a>` : ""}</div>
</article>`;
}

function lockedList(s: Summary, view: View): Html {
  const n = s.applicants.length;
  if (!n) {
    return html`<p class="quiet">Пока никто не отправил вам отклик с профилем. Звонки и сообщения в WhatsApp приходят вам напрямую — их число в карточках вакансий ниже.</p>
<div class="btns"><a class="btn ghost" href="${view.login}">${icon("lock")}Войти в кабинет</a></div>`;
  }
  return html`<div class="card locked">
${s.applicants.slice(0, 3).map(
    (a) => html`<div class="lockrow"><span class="ava" aria-hidden="true">${icon("lock")}</span><div><div class="name blur" aria-hidden="true">${masked(a.name)}</div>
<div class="sub quiet">отклик на «${a.title}» · ${dayName(localDay(Date.parse(a.at)))}</div></div></div>`,
  )}
${n > 3 ? html`<p class="quiet" style="margin:8px 0 0">…и ещё ${n - 3}</p>` : ""}
<div class="btns"><a class="btn" href="${view.login}">${icon("user")}Смотреть все отклики с профилями (${n})</a></div>
<p class="fine">Имена, телефоны и профили кандидатов видны только вам — после входа через ${view.methods}. Пароль не нужен.</p>
</div>`;
}

const head = (title: string) => html`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive"><title>${title} · vacante.kz</title>
<meta property="og:title" content="Кабинет работодателя vacante.kz"><meta property="og:description" content="Ваши вакансии, нажатия и отклики">
<meta name="theme-color" content="#1B2023"><style>${STYLE}</style></head>`;

const logo = () =>
  LOGO.dark && LOGO.light
    ? html`<a class="logo" href="https://vacante.kz"><picture><source media="(prefers-color-scheme: dark)" srcset="${LOGO.light}"><img src="${LOGO.dark}" alt="vacante.kz" height="26"></picture></a>`
    : html`<a class="logo" href="https://vacante.kz"><b>.</b>вакантэ</a>`;

const topBar = (view: View) => html`<header class="top">${logo()}${
  view.who
    ? html`<form class="me" method="post" action="${view.logout}">Вы вошли через ${PROVIDER[view.who.p]}${view.who.n || view.who.e ? html` (${view.who.n || view.who.e})` : ""}<br><button type="submit">Выйти</button></form>`
    : html`<a class="btn small ghost" href="${view.login}">Войти</a>`
}</header>`;

export function cabinetPage(s: Summary, day: string, links: Links & { digest: string; post: string }, view: View): string {
  const total = s.vacancies.reduce((t, v) => ({ call: t.call + v.total.call, wa: t.wa + v.total.wa }), { call: 0, wa: 0 });
  const vacancies = s.vacancies.map(
    (v) => html`<article class="card${v.active ? "" : " off"}"><h3>${v.title}</h3>
<div class="quiet" style="font-size:14px">${v.city ? cityName(v.city, "ru") : ""}${v.active ? "" : " · снята с публикации"} · на vacante.kz с ${dayName(v.since)} · <a href="https://vacante.kz/v/${v.id}/">вакансия</a></div>
<div class="row"><span class="quiet">Всего:</span> ${pills(v.total)}</div>
<div class="row"><span class="quiet">За 7 дней:</span> ${pills(v.week)}</div>
<div class="row"><span class="quiet">Вчера:</span> ${pills(v.day)}</div></article>`,
  );
  return html`${head("Кабинет работодателя")}
<body><main>
${topBar(view)}
<h1>${s.name}</h1>
<p class="lead">Ваши вакансии на vacante.kz: сколько раз нажали «WhatsApp» и «Позвонить» и кто откликнулся с профилем. Нажатия считаем с 27 ноября, данные — по ${dayName(day)} включительно.</p>
<div class="stats"><div class="stat"><b>${s.applicants.length}</b><span>откликнулись с профилем</span></div><div class="stat"><b>${total.call}</b><span>нажали «Позвонить»</span></div><div class="stat"><b>${total.wa}</b><span>написали в WhatsApp</span></div></div>
<h2 id="otkliki">Откликнулись с профилем${s.applicants.length ? ` (${s.applicants.length})` : ""}</h2>
${view.who ? (s.applicants.length ? s.applicants.map((a) => applicantCard(a, links, view)) : html`<p class="quiet">Пока никто не отправил вам отклик с профилем. Как только появятся, они будут здесь и в сводке в Telegram.</p>`) : lockedList(s, view)}
<div class="btns"><a class="btn ghost" href="${links.digest}">${icon("bell")}Сводка каждый день в Telegram</a><a class="btn ghost" href="${MANAGER}">${icon("fire")}Поднять вакансию: «Про»</a></div>
<h2>Вакансии (${s.count})</h2>
${vacancies.length ? vacancies : html`<p class="quiet">Сейчас вакансий на сайте нет.</p>`}
${s.count > s.vacancies.length ? html`<p class="quiet">Показаны ${s.vacancies.length} из ${s.count}.</p>` : ""}
<div class="btns"><a class="btn ghost" href="${links.post}">${icon("plus")}Разместить вакансию</a><a class="btn ghost" href="${MANAGER}">${icon("send")}Написать менеджеру</a></div>
</main></body></html>`.value;
}

export interface LoginOptions {
  /** Адрес кабинета, куда вернуться после входа. */
  back: string;
  /** База адресов входа: /e/<ключ>/login. */
  api: string;
  googleClientId: string;
  email: boolean;
}

/** Страница входа: Telegram всегда, Google и почта — если они настроены на сервере. */
export function loginPage(s: Summary, opts: LoginOptions, nonce: string): string {
  const n = s.applicants.length;
  const script = raw(`(function(){
var api=${JSON.stringify(opts.api)},back=${JSON.stringify(opts.back)};
function done(){location.href=back+"#otkliki"}
function post(path,body){return fetch(api+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})}).then(function(r){return r.json().catch(function(){return{}})})}
function say(id,text,err){var e=document.getElementById(id);if(e){e.textContent=text||"";e.className="status"+(err?" err":"")}}
var tg=document.getElementById("tg"),code=null,timer=null,started=0;
function fresh(){code=null;tg.setAttribute("aria-disabled","true");post("/tg").then(function(d){if(d.link){code=d.code;started=Date.now();tg.href=d.link;tg.removeAttribute("aria-disabled")}else say("tg-status",d.error||"Не получилось связаться с ботом. Обновите страницу",true)}).catch(function(){say("tg-status","Нет связи. Обновите страницу",true)})}
function check(){if(!code)return;fetch(api+"/tg?code="+code).then(function(r){return r.json()}).then(function(d){if(d.ok)return done();if(d.error){clearInterval(timer);timer=null;say("tg-status",d.error,true);fresh()}}).catch(function(){})}
tg.addEventListener("click",function(){say("tg-status","Откройте Telegram и нажмите «Да, войти». Потом вернитесь сюда — страница откроется сама.");if(!timer)timer=setInterval(check,2000)});
document.addEventListener("visibilitychange",function(){if(!document.hidden&&code){check();if(Date.now()-started>9*60000)fresh()}});
fresh();
window.vacGoogle=function(r){say("g-status","Проверяем…");post("/google",{credential:r.credential}).then(function(d){d.ok?done():say("g-status",d.error||"Не получилось войти через Google",true)})};
var f=document.getElementById("mail");if(f){var step=1;f.addEventListener("submit",function(e){e.preventDefault();var email=f.email.value.trim();
if(step===1){say("m-status","Отправляем код…");post("/email",{email:email}).then(function(d){if(d.sent){step=2;document.getElementById("code-box").hidden=false;f.code.focus();f.querySelector("button").textContent="Войти";say("m-status","Код отправлен на "+email+". Письмо может прийти в «Спам».")}else say("m-status",d.error||"Не получилось отправить письмо",true)})}
else{post("/email/check",{email:email,code:f.code.value}).then(function(d){d.ok?done():say("m-status",d.error||"Код не подошёл",true)})}})}
})();`);
  return html`${head("Вход в кабинет")}
<body><main>
<header class="top"><a class="btn small ghost" href="${opts.back}">${icon("back")}В кабинет</a></header>
<h1>Войдите, чтобы увидеть все отклики</h1>
<p class="lead">${n ? `${n} ${plural(n, "человек откликнулся", "человека откликнулись", "человек откликнулись")} на вакансии «${s.name}». ` : ""}Имена, телефоны и профили кандидатов видны только вам после входа. Пароль не нужен, вход занимает 10 секунд.</p>
<section class="panel">
<a class="btn" id="tg" href="#" target="_blank" rel="noopener" aria-disabled="true">${icon("send")}Войти через Telegram</a>
<p class="status" id="tg-status" role="status"></p>
${opts.googleClientId ? html`<div class="or">или</div>
<div id="g_id_onload" data-client_id="${opts.googleClientId}" data-callback="vacGoogle" data-auto_prompt="false" data-ux_mode="popup"></div>
<div class="g"><div class="g_id_signin" data-type="standard" data-size="large" data-shape="pill" data-text="signin_with" data-locale="ru" data-width="300"></div></div>
<p class="status" id="g-status" role="status"></p>
<script src="https://accounts.google.com/gsi/client" nonce="${nonce}" async></script>` : ""}
${opts.email ? html`<div class="or">или</div>
<form id="mail" novalidate>
<label for="email">Почта</label>
<input id="email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="name@company.kz" required>
<div id="code-box" hidden style="margin-top:12px"><label for="code">Код из письма</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6"></div>
<div class="btns"><button class="btn ghost" type="submit">${icon("mail")}Получить код на почту</button></div>
<p class="status" id="m-status" role="status"></p>
</form>` : ""}
</section>
<noscript><p class="status err">Для входа включите JavaScript в браузере.</p></noscript>
<p class="fine">Входя, вы соглашаетесь с <a href="https://vacante.kz/privacy/">политикой конфиденциальности</a>. Мы не пишем вам без вашего согласия и не передаём ваши данные.</p>
</main><script nonce="${nonce}">${script}</script></body></html>`.value;
}

// ---------- подписка, кнопки и ежедневная сводка ----------

interface DigestDeps {
  db: Db;
  bot: Bot;
  botToken: string;
  profileOrigin: string;
  botUsername: string;
  now: () => number;
}

export function linksFor(d: Pick<DigestDeps, "botToken" | "profileOrigin" | "botUsername">, employerId: number) {
  const key = cabinetKey(d.botToken, employerId);
  return {
    key,
    cabinet: `${d.profileOrigin}/e/${key}`,
    digest: `https://t.me/${d.botUsername}?start=otk_${key}`,
    post: `https://t.me/${d.botUsername}?start=post_otk`,
    profile: (code: string) => `${d.profileOrigin}/${code}`,
  };
}

/**
 * Кнопка «Открыть кабинет» в боте сразу входит через Telegram этого чата: человек уже доказал, что это его
 * Telegram, когда нажал ссылку подписки. Ключ входа в адресе живёт LINK_LOGIN_DAYS дней.
 */
const cabinetLogin = (d: { botToken: string; now: () => number }, cabinet: string, chat: number) =>
  `${cabinet}?s=${signLogin(d.botToken, { p: "tg", s: String(chat), n: "" }, d.now(), LINK_LOGIN_DAYS)}`;

const keyboard = (cabinet: string, employerId: number, on: boolean) => [
  [{ text: "📋 Открыть кабинет", url: cabinet }],
  [on ? { text: "🔕 Не присылать сводку", callback_data: `es:stop:${employerId}` } : { text: "🔔 Присылать сводку", callback_data: `es:on:${employerId}` }],
];

const yesterday = (nowMs: number) => localDay(nowMs - 86_400_000);

/** /start otk_<ключ>: включить сводку и сразу прислать первую. false — ключ не подошёл. */
export async function subscribe(d: DigestDeps, chat: number, key: string): Promise<boolean> {
  const employerId = employerOfKey(d.botToken, key);
  const now = d.now();
  const s = employerId ? employerSummary(d.db, employerId, yesterday(now), now) : null;
  if (!employerId || !s) {
    await d.bot.call("sendMessage", { chat_id: chat, text: "Ссылка не подошла. Напишите, пожалуйста, @manager_vacante — пришлём новую." });
    return false;
  }
  const lastApp = s.applicants.reduce((m, a) => Math.max(m, a.app), 0);
  d.db
    .prepare(
      `INSERT INTO employer_digests (employer_id, tg_chat, created_at, last_day, last_app) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (employer_id, tg_chat) DO UPDATE SET stopped_at = NULL, last_day = excluded.last_day, last_app = excluded.last_app`,
    )
    .run(employerId, chat, new Date(now).toISOString(), yesterday(now), lastApp);
  const links = linksFor(d, employerId);
  await d.bot.call("sendMessage", {
    chat_id: chat,
    text: `✅ Готово: каждый день после ${DIGEST_HOUR}:00 пришлю сюда сводку по вашим вакансиям за вчера — если были нажатия или отклики.\n\n${digestText(s, yesterday(now), links, false)}`,
    reply_markup: { inline_keyboard: keyboard(cabinetLogin(d, links.cabinet, chat), employerId, true) },
    link_preview_options: { is_disabled: true },
  });
  return true;
}

/** Кнопки es:stop / es:on под сводкой. */
export async function digestButton(d: DigestDeps, q: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number } } }) {
  const m = DIGEST_BUTTON.exec(q.data ?? "");
  if (!m) return false;
  const on = m[1] === "on";
  const employerId = Number(m[2]);
  const changed = d.db
    .prepare(`UPDATE employer_digests SET stopped_at = ? WHERE employer_id = ? AND tg_chat = ?`)
    .run(on ? null : new Date(d.now()).toISOString(), employerId, q.from.id).changes;
  await d.bot.call("answerCallbackQuery", {
    callback_query_id: q.id,
    text: !changed ? "Сводка не найдена" : on ? "Снова присылаю сводку" : "Больше не присылаю. Включить можно кнопкой ниже",
  });
  if (changed && q.message) {
    const links = linksFor(d, employerId);
    await d.bot
      .call("editMessageReplyMarkup", {
        chat_id: q.message.chat.id,
        message_id: q.message.message_id,
        reply_markup: { inline_keyboard: keyboard(cabinetLogin(d, links.cabinet, q.from.id), employerId, on) },
      })
      .catch(() => undefined);
  }
  return true;
}

/** Один проход: после DIGEST_HOUR прислать сводку за вчера всем, кому её ещё не слали. Возвращает число отправленных. */
export async function runDigests(d: DigestDeps): Promise<number> {
  const now = d.now();
  const hour = localHour(now);
  if (hour < DIGEST_HOUR || hour >= DIGEST_UNTIL) return 0;
  const day = yesterday(now);
  const due = d.db
    .prepare(`SELECT employer_id, tg_chat, last_app FROM employer_digests WHERE stopped_at IS NULL AND (last_day IS NULL OR last_day < ?)`)
    .all(day) as { employer_id: number; tg_chat: number; last_app: number }[];
  let sent = 0;
  for (const sub of due) {
    const s = employerSummary(d.db, sub.employer_id, day, now, sub.last_app);
    const mark = (extra = "") =>
      d.db.prepare(`UPDATE employer_digests SET last_day = ?${extra} WHERE employer_id = ? AND tg_chat = ?`);
    if (!s || !hasActivity(s)) {
      mark().run(day, sub.employer_id, sub.tg_chat);
      continue;
    }
    const links = linksFor(d, sub.employer_id);
    const lastApp = s.applicants.reduce((m, a) => Math.max(m, a.app), sub.last_app);
    try {
      await d.bot.call("sendMessage", {
        chat_id: sub.tg_chat,
        text: digestText(s, day, links, true),
        reply_markup: { inline_keyboard: keyboard(cabinetLogin(d, links.cabinet, sub.tg_chat), sub.employer_id, true) },
        link_preview_options: { is_disabled: true },
      });
      mark(", last_app = ?, sent = sent + 1").run(day, lastApp, sub.employer_id, sub.tg_chat);
      sent++;
    } catch (err) {
      if (err instanceof TelegramError && (err.code === 403 || err.code === 400)) {
        // Заблокировал бота: больше не пробуем
        mark(", stopped_at = ?").run(day, new Date(now).toISOString(), sub.employer_id, sub.tg_chat);
      } else {
        console.warn(`сводка работодателю ${sub.employer_id}: повторю позже: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  return sent;
}

/** Планировщик в процессе сервера: раз в 10 минут, проходы не накладываются. */
export function startEmployerDigests(d: DigestDeps, everyMs = 10 * 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sent = await runDigests(d);
      if (sent) console.log(`сводки работодателям: отправлено ${sent}`);
    } catch (err) {
      console.error(`сводки работодателям: ${err instanceof Error ? (err.stack ?? err.message) : err}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 30_000);
  const timer = setInterval(tick, everyMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/** Кабинет без скриптов: строгая политика, как у страницы профиля (page.ts). */
const CABINET_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** Страница входа: свой скрипт по nonce и кнопка Google (адреса из справки Google Identity Services о CSP). */
const loginCsp = (nonce: string) =>
  `default-src 'none'; script-src 'nonce-${nonce}' https://accounts.google.com/gsi/client; connect-src 'self' https://accounts.google.com/gsi/; ` +
  `frame-src https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data:; ` +
  `font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/** Manrope, как в Mini App (app/public/fonts, лицензия OFL рядом): со своего адреса, без запросов к чужим сайтам. */
const FONTS = new Set(["manrope-cyrillic-wght-normal.woff2", "manrope-cyrillic-ext-wght-normal.woff2", "manrope-latin-wght-normal.woff2"]);
const fontFiles = new Map<string, Buffer>();

export function cabinetRoutes(ctx: Ctx): Route[] {
  const limit = new RateLimit(30, 60_000);
  /** Попытки входа: код в Telegram, письмо, проверка кода и токена Google. */
  const logins = new RateLimit(40, 10 * 60_000);
  const deps = () => ({
    botToken: ctx.config.botToken,
    profileOrigin: ctx.config.profileOrigin,
    botUsername: ctx.config.botUsername,
  });
  const keyOfGoogle = googleKeys(ctx.fetch, ctx.now);
  const mailer: Mailer | null = ctx.mailer ?? (ctx.config.smtp ? smtpMailer(ctx.config.smtp) : null);
  const methods = ["Telegram", ctx.config.googleClientId ? "Google" : "", mailer ? "почту" : ""].filter(Boolean);
  const methodsText = methods.length > 1 ? `${methods.slice(0, -1).join(", ")} или ${methods.at(-1)}` : methods[0]!;
  const clientOf = (req: Request) => (req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || "local";

  /** Номер работодателя по ключу из адреса; чужой ключ — 404 и штраф к пределу запросов. */
  const employerOf = (req: Request, points = 1): number => {
    const now = ctx.now();
    const client = clientOf(req);
    if (!limit.take(client, now, points)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
    const employerId = employerOfKey(ctx.config.botToken, req.params.key ?? "");
    if (!employerId || !getEmployer(ctx.db, employerId)) {
      limit.take(client, now, 5);
      throw new HttpError(404, "Не найдено");
    }
    return employerId;
  };
  const loginTry = (req: Request) => {
    if (!logins.take(clientOf(req), ctx.now())) throw new HttpError(429, "Слишком много попыток входа, попробуйте через 10 минут");
  };
  /** Вошёл: запомнить, поставить куку и ответить { ok }. */
  const signedIn = (employerId: number, who: Who): Reply => {
    recordLogin(ctx.db, employerId, who, ctx.now());
    return { json: { ok: true }, headers: { "Set-Cookie": loginCookie(signLogin(ctx.config.botToken, who, ctx.now())) } };
  };
  const base = (key: string) => `/e/${key}`;

  return [
    route("GET", "profile", "/fonts/:file", (req): Reply => {
      const file = req.params.file ?? "";
      if (!FONTS.has(file)) throw new HttpError(404, "Не найдено");
      let body = fontFiles.get(file);
      if (!body) fontFiles.set(file, (body = readFileSync(new URL(`../assets/fonts/${file}`, import.meta.url))));
      return { body, headers: { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" } };
    }),
    route("GET", "profile", "/e/:key", (req): Reply => {
      const employerId = employerOf(req);
      const now = ctx.now();
      const key = req.params.key!;
      // Ссылка «Открыть кабинет» из бота: вход через Telegram того, кому бот её прислал
      const fromBot = req.query.get("s");
      if (fromBot) {
        const who = verifyLogin(ctx.config.botToken, fromBot, now);
        if (who) recordLogin(ctx.db, employerId, who, now);
        return {
          status: 303,
          headers: { Location: base(key), ...(who ? { "Set-Cookie": loginCookie(signLogin(ctx.config.botToken, who, now)) } : {}) },
        };
      }
      const who = verifyLogin(ctx.config.botToken, cookieOf(req), now);
      const day = yesterday(now);
      const s = employerSummary(ctx.db, employerId, day, now)!;
      if (who) recordLogin(ctx.db, employerId, who, now);
      const view: View = {
        who,
        login: `${base(key)}/vhod`,
        logout: `${base(key)}/logout`,
        methods: methodsText,
        now,
        profile: who
          ? (seekerId) => {
              const p = getProfile(ctx.db, seekerId);
              return p ? { p, photo: !!getPhoto(ctx.db, seekerId) } : undefined;
            }
          : undefined,
      };
      return {
        headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": CABINET_CSP },
        body: Buffer.from(cabinetPage(s, day, linksFor(deps(), employerId), view)),
      };
    }),
    route("GET", "profile", "/e/:key/vhod", (req): Reply => {
      const employerId = employerOf(req);
      const key = req.params.key!;
      if (verifyLogin(ctx.config.botToken, cookieOf(req), ctx.now())) return { status: 303, headers: { Location: base(key) } };
      const s = employerSummary(ctx.db, employerId, yesterday(ctx.now()), ctx.now())!;
      const nonce = randomBytes(16).toString("base64");
      const page = loginPage(s, { back: base(key), api: `${base(key)}/login`, googleClientId: ctx.config.googleClientId, email: !!mailer }, nonce);
      return { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": loginCsp(nonce) }, body: Buffer.from(page) };
    }),
    route("POST", "profile", "/e/:key/login/tg", async (req) => {
      employerOf(req);
      loginTry(req);
      try {
        return { json: await tgStart(ctx.fetch, ctx.config.botUrl) };
      } catch (err) {
        console.warn(`вход в кабинет через Telegram: ${err instanceof Error ? err.message : err}`);
        return { status: 502, json: { error: "Бот сейчас не отвечает. Попробуйте через минуту" } };
      }
    }),
    route("GET", "profile", "/e/:key/login/tg", async (req) => {
      const employerId = employerOf(req);
      const r = await tgCheck(ctx.fetch, ctx.config.botUrl, ctx.config.botToken, req.query.get("code") ?? "", ctx.now()).catch(
        () => ({ pending: true }) as const,
      );
      if ("who" in r) return signedIn(employerId, r.who);
      return { json: r };
    }),
    route("POST", "profile", "/e/:key/login/google", async (req) => {
      const employerId = employerOf(req);
      loginTry(req);
      if (!ctx.config.googleClientId) throw new HttpError(404, "Вход через Google не настроен");
      const body = await req.json<{ credential?: unknown }>();
      const who = await verifyGoogle(String(body?.credential ?? ""), ctx.config.googleClientId, keyOfGoogle, ctx.now()).catch(() => null);
      if (!who) return { status: 401, json: { error: "Google не подтвердил вход. Попробуйте ещё раз или войдите через Telegram" } };
      return signedIn(employerId, who);
    }),
    route("POST", "profile", "/e/:key/login/email", async (req) => {
      employerOf(req);
      loginTry(req);
      if (!mailer) throw new HttpError(404, "Вход по почте не настроен");
      const email = cleanEmail((await req.json<{ email?: unknown }>())?.email);
      if (!email) return { status: 400, json: { error: "Проверьте адрес почты" } };
      const issued = issueCode(ctx.db, ctx.config.botToken, email, ctx.now());
      if ("wait" in issued) return { status: 429, json: { error: issued.wait } };
      const letter = codeLetter(issued.code);
      try {
        await mailer(email, letter.subject, letter.text);
      } catch (err) {
        console.warn(`письмо с кодом входа не ушло: ${err instanceof Error ? err.message : err}`);
        return { status: 502, json: { error: "Письмо не ушло. Попробуйте ещё раз или войдите через Telegram" } };
      }
      return { json: { sent: true } };
    }),
    route("POST", "profile", "/e/:key/login/email/check", async (req) => {
      const employerId = employerOf(req);
      loginTry(req);
      const body = await req.json<{ email?: unknown; code?: unknown }>();
      const email = cleanEmail(body?.email);
      if (!email) return { status: 400, json: { error: "Проверьте адрес почты" } };
      const r = checkCode(ctx.db, ctx.config.botToken, email, String(body?.code ?? ""), ctx.now());
      if ("error" in r) return { status: 400, json: r };
      return signedIn(employerId, r);
    }),
    route("POST", "profile", "/e/:key/logout", (req) => {
      employerOf(req);
      return { status: 303, headers: { Location: base(req.params.key!), "Set-Cookie": logoutCookie() } };
    }),
  ];
}
