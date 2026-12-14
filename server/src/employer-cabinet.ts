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
// Имена, телефоны и профили на странице кабинета видны только после входа (cabinet-auth.ts, Мирас 07.12),
// до входа — вакансии, нажатия и сколько человек откликнулось.
import { createHmac, timingSafeEqual } from "node:crypto";

import { employerView, getEmployer } from "./crm.ts";
import type { Db } from "./db.ts";
import { html, raw, type Html } from "./html.ts";
import { cityName, experienceLabel, phoneLabel, startLabel } from "./labels.ts";
import { LOGO } from "./logo.ts";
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
export const MANAGER = "https://t.me/manager_vacante";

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
  /** Отклики в боте на вакансию, размещённую через @vacantekz_bot (таблица bot_applies). */
  bot: number;
}

const zero = (): Counts => ({ wa: 0, call: 0, tg: 0, post: 0, profile: 0, bot: 0 });
const sum = (c: Counts) => c.wa + c.call + c.tg + c.post + c.profile + c.bot;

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
  seeker: number;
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

// bot и take — «Откликнуться в боте» и «Беру смену» у вакансий и смен из бота: это тоже переход в Telegram
const CLICK_KIND: Record<string, keyof Counts> = { wa: "wa", call: "call", tg: "tg", bot: "tg", take: "tg", orig: "post", hh: "post", olx: "post" };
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
    const jobs = ids.filter(isBotVacancy).map((id) => Number(id.slice(4)));
    if (jobs.length) {
      for (const b of db
        .prepare(`SELECT job_id, day, n FROM bot_applies WHERE job_id IN (${jobs.map(() => "?").join(",")})`)
        .all(...jobs) as { job_id: number; day: string; n: number }[]) {
        add(`bot-${b.job_id}`, "bot", Number(b.n), b.day);
      }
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
      `SELECT a.id AS app, a.seeker_id AS seeker, a.vacancy_id, a.title, pr.name, pr.phone,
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

export const plural = (n: number, one: string, few: string, many: string) => {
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
    c.bot ? `🤖 откликнулись в боте ${c.bot}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "нажатий не было";
}

const placeOf = (v: { title: string; city: string | null }) => (v.city ? `${v.title} · ${cityName(v.city, "ru")}` : v.title);
const dayName = (day: string) => dateLabel(dayStartOf(day) + 12 * 3_600_000, "ru");

export interface Links {
  cabinet: string;
  profile: (code: string) => string;
  /** Страница оплаты Про для вакансии (cabinet-pro.ts). */
  pro?: (vacancy: string) => string;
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
  // Одна вакансия — сразу к оплате Про, несколько — в кабинет, там кнопка под каждой
  const live = s.vacancies.filter((v) => v.active);
  const top = live.length === 1 && links.pro ? links.pro(live[0]!.id) : links.cabinet;
  lines.push(`🔥 Чтобы откликались чаще, поднимите вакансию в топ: первая в списке города и закреп в нашем канале. Подключить: ${top}`);
  return lines.join("\n");
}

const hasActivity = (s: Summary) => s.applicants.length > 0 || s.vacancies.some((v) => sum(v.day) > 0);

// ---------- страница кабинета ----------

// Стиль по дизайн-системе vacante (design-system/vacante/MASTER.md): графит и бирюза логотипа, шрифт Onest
// с сайта (font-src https://vacante.kz в CSP), кнопки 48 px, значки вместо эмодзи. Цвета — те же токены, что
// в design-system/vacante/tokens.css (тест tests/test_design_system.py сверяет главные)
const STYLE = raw(`@font-face{font-family:Onest;font-style:normal;font-weight:400 800;font-display:swap;src:url(https://vacante.kz/static/fonts/onest-vacante.woff2) format("woff2")}
:root{color-scheme:light dark;--ink:#1B2023;--quiet:#5C666C;--line:#E3E6E8;--control:#868C95;--bg:#FFFFFF;--surface:#FFFFFF;--soft:#F4F6F7;--accent:#1B2023;--on-accent:#FFFFFF;--brand:#08758C;--pill:#E8F7FB;--hot:#C2410C;--warn:#7A4A08;--warn-soft:#FDF1E1;--focus:#08758C;--tg:#1C7DB5}
@media (prefers-color-scheme:dark){:root{--ink:#F2F5F6;--quiet:#A3ADB3;--line:#323B40;--control:#78838A;--bg:#1B2023;--surface:#22292D;--soft:#252D31;--accent:#8AF0FF;--on-accent:#1B2023;--brand:#8AF0FF;--pill:#263A40;--warn:#FCD9A0;--warn-soft:#33260F;--focus:#8AF0FF}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Onest,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:720px;margin:0 auto;padding:12px 16px 40px}a{color:var(--brand);text-underline-offset:3px}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.i{width:1.15em;height:1.15em;vertical-align:-.2em;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}
h1{font-size:clamp(26px,6vw,32px);line-height:1.15;font-weight:800;letter-spacing:-.01em;margin:12px 0 6px}
h2{font-size:20px;line-height:1.2;font-weight:700;margin:32px 0 12px}.quiet{color:var(--quiet)}
.top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;min-height:48px}
.logo{display:inline-flex;text-decoration:none;color:var(--ink);font-weight:800}.logo img{height:26px;width:auto;display:block}.logo .on-dark{display:none}
@media (prefers-color-scheme:dark){.logo .on-light{display:none}.logo .on-dark{display:block}}
.top form{margin:0;display:flex;align-items:center;gap:4px}
.link{background:none;border:0;min-height:44px;padding:0 6px;color:var(--brand);font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:20px;padding:16px;margin:0 0 12px}.card b{font-size:18px}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.pill{display:inline-flex;align-items:center;gap:5px;background:var(--pill);border-radius:999px;padding:4px 12px;font-size:14px}
.off{opacity:.65}.btns{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;flex:1 1 220px;min-height:48px;text-align:center;background:var(--accent);color:var(--on-accent);text-decoration:none;font-family:inherit;font-size:16px;font-weight:700;line-height:1.25;padding:10px 18px;border-radius:999px;border:0;cursor:pointer;width:100%;transition:filter .16s}
.btn:hover{filter:brightness(1.15)}
.btn.ghost{background:transparent;color:var(--ink);border:1.5px solid var(--control);font-weight:600}.btn.ghost:hover{background:var(--soft);filter:none}
.btn.tg{background:var(--tg);color:#FFFFFF}
.who{display:flex;gap:12px;border-top:1px solid var(--line);padding:14px 0}.who:first-of-type{border-top:0}
.who .acts{display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:4px}.who .acts a{display:inline-flex;align-items:center;gap:6px;min-height:44px;font-weight:600;white-space:nowrap}
.ph{width:56px;height:56px;border-radius:16px;object-fit:cover;flex:none;background:var(--soft)}
.ph.none{display:flex;align-items:center;justify-content:center;color:var(--quiet)}.ph.none .i{width:26px;height:26px}
.hid{filter:blur(5px);user-select:none}
.login{background:var(--surface);border:2px solid var(--accent);border-radius:20px;padding:18px;margin:16px 0}.login b{font-size:18px}
.login form{margin:10px 0 0}.login .btn{margin-top:10px}.login form .btn{margin-top:0}
.mail{display:flex;flex-wrap:wrap;gap:8px}.mail input{flex:1 1 200px;min-height:48px;font:inherit;padding:10px 16px;border-radius:14px;border:1.5px solid var(--control);background:var(--bg);color:var(--ink)}
.mail .btn{flex:1 1 160px;width:auto}.or{text-align:center;margin:12px 0 0;font-size:14px}
.note{background:var(--warn-soft);color:var(--ink);border-radius:14px;padding:12px 14px;margin:12px 0}
.people div{display:flex;justify-content:space-between;align-items:center;gap:8px;border-top:1px solid var(--line);padding:6px 0}.people form{margin:0}
.btn.hot{background:var(--hot);color:#FFFFFF}.pill.hot{background:var(--warn-soft);color:var(--ink);font-weight:600}.card .btns{margin-top:12px}
.list{padding-left:22px;margin:8px 0 16px}.list li{margin:6px 0}.price{font-size:18px;margin:16px 0 4px}.kaspi{font-weight:700;overflow-wrap:anywhere}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`);

// Значки страницы кабинета: линии 24×24 в стиле Lucide (лицензия ISC), цвет — currentColor. В сводке бота остаются эмодзи
const ICON = {
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3.4.3 1.6 1.4 2.9 2.5 2.9z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
};
export const icon = (name: keyof typeof ICON) => raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`);
const logo = () =>
  LOGO.dark && LOGO.light
    ? html`<a class="logo" href="https://vacante.kz" aria-label="vacante.kz"><img class="on-light" src="${LOGO.dark}" alt="вакантэ"><img class="on-dark" src="${LOGO.light}" alt=""></a>`
    : html`<a class="logo" href="https://vacante.kz">vacante.kz</a>`;

function pills(c: Counts): Html {
  const items: [keyof typeof ICON, string, number][] = [
    ["chat", "WhatsApp", c.wa],
    ["phone", "Позвонить", c.call],
    ["send", "Telegram", c.tg],
    ["file", "Открыли пост", c.post],
    ["user", "С профилем", c.profile],
    ["send", "Отклики в боте", c.bot],
  ];
  const shown = items.filter(([, , n]) => n > 0);
  return shown.length
    ? html`${shown.map(([name, label, n]) => html`<span class="pill">${icon(name)}${label}: <b>${n}</b></span>`)}`
    : html`<span class="quiet">нажатий не было</span>`;
}

/** Подробности кандидата для кабинета после входа: профессии, опыт, когда может выйти, есть ли фото. */
export interface ApplicantDetails {
  roles: string[];
  experience: string | null;
  start: string | null;
  photo: boolean;
}

export function applicantDetails(db: Db, applicants: Applicant[]): Map<number, ApplicantDetails> {
  const out = new Map<number, ApplicantDetails>();
  for (const a of applicants) {
    const p = getProfile(db, a.seeker);
    if (!p) continue;
    out.set(a.app, {
      roles: p.roles,
      experience: experienceLabel(p, "ru"),
      start: startLabel(p, "ru"),
      photo: !!a.code && !!getPhoto(db, a.seeker),
    });
  }
  return out;
}

/** Что видно на странице: кто вошёл, есть ли доступ к кандидатам, какие способы входа включены. */
export interface CabinetView {
  key: string;
  /** Кто вошёл: «Telegram · Айгерим», «Google · ai•••@gmail.com». */
  account: { id: number; label: string } | null;
  /** Вошёл и есть доступ: имена, телефоны и профили кандидатов видны. */
  full: boolean;
  /** Вошёл, но владелец кабинета убрал этот вход. */
  removed: boolean;
  methods: { google: boolean; email: boolean; phone: boolean };
  /** Про по вакансиям: идёт до until или ждёт проверки перевода (cabinet-pro.ts). */
  pro: Map<string, { until: string | null; pending: string | null }>;
  /** Кто ещё видит кабинет (только при full). */
  access: { id: number; label: string; owner: boolean; self: boolean }[];
  /** Этот вход — владелец: может убрать остальных. */
  canRemove: boolean;
  details: Map<number, ApplicantDetails>;
  /** Сообщение сверху: «Код неверный», «Вход отменён»… */
  notice?: string;
}

/**
 * Кнопки входа: по номеру телефона первым (если у работодателя есть номер в объявлениях), Telegram всегда,
 * Google и почта — если настроены на сервере. next — куда после входа по номеру: «pro:<вакансия>» — к оплате Про.
 */
export function loginBox(key: string, methods: CabinetView["methods"], title: string, hint: string, next = ""): Html {
  const base = `/e/${key}`;
  const phone = methods.phone
    ? html`<form class="mail" method="post" action="${base}/phone"><input type="tel" name="phone" required maxlength="20" placeholder="+7 7__ ___ __ __" autocomplete="tel" inputmode="tel" aria-label="Номер телефона">${next ? html`<input type="hidden" name="next" value="${next}">` : ""}<button class="btn" type="submit">Войти по номеру</button></form>
<p class="or quiet">или</p>`
    : "";
  return html`<div class="login" id="login"><b>${title}</b>
<p class="quiet">${methods.phone ? PHONE_HINT : hint}</p>
${phone}<form method="post" action="${base}/tg"><button class="btn tg" type="submit">${icon("send")}Войти через Telegram</button></form>
${methods.google ? html`<a class="btn ghost" href="${base}/google">${GOOGLE_G}Войти через Google</a>` : ""}
${methods.email ? html`<p class="or quiet">или по коду на почту</p><form class="mail" method="post" action="${base}/email"><input type="email" name="email" required maxlength="254" placeholder="Ваша почта" autocomplete="email" inputmode="email"><button class="btn ghost" type="submit">Получить код</button></form>` : ""}
</div>`;
}

/** Буква G Google в четырёх цветах прямо в разметке: без внешних картинок и без ослабления CSP. */
const GOOGLE_G = raw(
  '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
);

const PHONE_HINT =
  "Введите номер, на который пришло наше сообщение, — он указан в вашем объявлении. Войти нужно один раз: потом кабинет открывается сам 30 дней.";

const LOGIN_HINT =
  "Имена, телефоны и профили кандидатов видит только работодатель, поэтому нужен вход. Войти нужно один раз: потом кабинет открывается сам 30 дней.";

function applicantCard(a: Applicant, d: ApplicantDetails | undefined, links: Links): Html {
  const about = d ? [d.roles.join(", "), d.experience ? `опыт: ${d.experience}` : "", d.start ? `выйти может ${d.start}` : ""].filter(Boolean).join(" · ") : "";
  return html`<div class="who">${d?.photo && a.code ? html`<img class="ph" src="/${a.code}/photo.jpg" alt="" loading="lazy" width="56" height="56">` : html`<span class="ph none">${icon("user")}</span>`}
<div><b>${nameOf(a)}</b> <span class="quiet">· ${dayName(localDay(Date.parse(a.at)))}</span><br>
<span class="quiet">Отклик на «${a.title}»</span>${about ? html`<br>${about}` : ""}
<div class="acts">${a.phone ? html`<a href="tel:${a.phone}">${icon("phone")}${phoneLabel(a.phone)}</a><a href="https://wa.me/${a.phone.slice(1)}">${icon("chat")}WhatsApp</a>` : ""}${a.code ? html`<a href="${links.profile(a.code)}">${icon("user")}Профиль и видео</a>` : ""}</div></div></div>`;
}

/** До входа: кто и когда откликнулся, без имён и телефонов. */
const hiddenCard = (a: Applicant) =>
  html`<div class="who"><span class="ph none">${icon("user")}</span><div><b class="hid">Имя Фамилия</b> <span class="quiet">· ${dayName(localDay(Date.parse(a.at)))}</span><br>
<span class="quiet">Отклик на «${a.title}»</span><br><span class="hid">+7 7•• ••• •• ••</span></div></div>`;

export function cabinetPage(s: Summary, day: string, links: Links & { digest: string; post: string }, view: CabinetView): string {
  const proHref = (id: string) => (isBotVacancy(id) && links.pro ? links.pro(id) : `/e/${view.key}/pro/${id}`);
  const proLine = (v: VacancyStat): Html | "" => {
    const st = view.pro.get(v.id);
    if (st?.until) {
      return html`<div class="row"><span class="pill hot">${icon("flame")}Про до ${dayName(localDay(Date.parse(st.until)))}</span><a href="/e/${view.key}/pro/${v.id}">Продлить</a></div>`;
    }
    if (st?.pending) return html`<div class="row"><span class="pill">⏳ Сверяем перевод за Про</span></div>`;
    return v.active ? html`<div class="btns"><a class="btn hot" href="${proHref(v.id)}">${icon("flame")}Поднять в топ</a></div>` : "";
  };
  const vacancies = s.vacancies.map(
    (v) => html`<div class="card${v.active ? "" : " off"}"><b>${v.title}</b>
<div class="quiet">${v.city ? cityName(v.city, "ru") : ""}${v.active ? "" : " · снята с публикации"} · на vacante.kz с ${dayName(v.since)} · <a href="https://vacante.kz/v/${v.id}/">вакансия</a></div>
<div class="row"><span class="quiet">Всего:</span> ${pills(v.total)}</div>
<div class="row"><span class="quiet">За 7 дней:</span> ${pills(v.week)}</div>
<div class="row"><span class="quiet">Вчера:</span> ${pills(v.day)}</div>${proLine(v)}</div>`,
  );
  const n = s.applicants.length;
  let people: Html;
  if (view.full) {
    people = n
      ? html`${s.applicants.map((a) => applicantCard(a, view.details.get(a.app), links))}`
      : html`<p class="quiet">Пока никто не отправил вам отклик с профилем. Звонки и сообщения в WhatsApp приходят вам напрямую — их число в карточках вакансий ниже.</p>`;
  } else {
    const box = view.removed
      ? html`<div class="note">Владелец кабинета закрыл доступ для этого входа. Если это ошибка, напишите <a href="${MANAGER}">@manager_vacante</a>.</div>`
      : loginBox(
          view.key,
          view.methods,
          n ? `Войдите, чтобы увидеть ${n} ${plural(n, "кандидата", "кандидатов", "кандидатов")}` : "Войдите, чтобы видеть отклики, когда они появятся",
          LOGIN_HINT,
        );
    people = html`${s.applicants.slice(0, 5).map(hiddenCard)}${n > 5 ? html`<p class="quiet">…и ещё ${n - 5}.</p>` : ""}${n ? "" : html`<p class="quiet">Пока никто не отправил вам отклик с профилем.</p>`}${box}`;
  }
  const accessList =
    view.full && view.access.length > 1
      ? html`<h2>Кто видит этот кабинет</h2><div class="people">${view.access.map(
          (p) => html`<div><span>${p.label}${p.owner ? html` <span class="quiet">· владелец</span>` : ""}${p.self ? html` <span class="quiet">· это вы</span>` : ""}</span>${
            view.canRemove && !p.self
              ? html`<form method="post" action="/e/${view.key}/remove"><input type="hidden" name="a" value="${p.id}"><button class="link" type="submit">Убрать</button></form>`
              : ""
          }</div>`,
        )}</div><p class="quiet">Кто откроет вашу ссылку и войдёт, тоже увидит кандидатов. Если ссылку переслали не тому, уберите его здесь.</p>`
      : "";
  // Одна вакансия на сайте — сразу к оплате Про, несколько — к списку, где под каждой своя кнопка
  const live = s.vacancies.filter((v) => v.active);
  const topHref = live.length === 1 ? proHref(live[0]!.id) : "#vacancies";
  return html`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive"><title>Кабинет работодателя · vacante.kz</title>
<meta property="og:title" content="Кабинет работодателя vacante.kz"><meta property="og:description" content="Ваши вакансии, нажатия и отклики">
<style>${STYLE}</style></head>
<body><main>
<div class="top">${logo()}${
    view.account
      ? html`<form method="post" action="/e/logout"><input type="hidden" name="k" value="${view.key}"><span class="quiet">${view.account.label} · </span><button class="link" type="submit">Выйти</button></form>`
      : ""
  }</div>
<h1>${s.name}</h1>
<p class="quiet">Ваши вакансии на vacante.kz: сколько раз нажали «WhatsApp» и «Позвонить» и кто откликнулся с профилем. Нажатия считаем с 27 ноября, данные за вчера — по ${dayName(day)} включительно.</p>
${view.notice ? html`<div class="note">${view.notice}</div>` : ""}
<h2>Откликнулись с профилем${n ? ` (${n})` : ""}</h2>
${people}
<div class="btns"><a class="btn${view.full ? "" : " ghost"}" href="${links.digest}">${icon("bell")}Сводка каждый день в Telegram</a><a class="btn ghost" href="${topHref}">${icon("flame")}Поднять вакансию в топ</a></div>
<h2 id="vacancies">Вакансии (${s.count})</h2>
${vacancies.length ? vacancies : html`<p class="quiet">Сейчас вакансий на сайте нет.</p>`}
${s.count > s.vacancies.length ? html`<p class="quiet">Показаны ${s.vacancies.length} из ${s.count}.</p>` : ""}
${accessList}
<div class="btns"><a class="btn ghost" href="${links.post}">${icon("plus")}Разместить вакансию</a><a class="btn ghost" href="${MANAGER}">${icon("mail")}Написать менеджеру</a></div>
</main></body></html>`.value;
}

/** Простая страница кабинета: вход по почте, ожидание Telegram, ошибки. refresh — обновлять сама каждые N секунд. */
export function smallPage(title: string, body: Html, refresh = 0): string {
  return html`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">${refresh ? html`<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${title} · vacante.kz</title>
<style>${STYLE}</style></head>
<body><main><div class="top">${logo()}</div>
<h1>${title}</h1>
${body}
</main></body></html>`.value;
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

export const isBotVacancy = (id: string) => /^bot-\d+$/.test(id);
export const botProLink = (botUsername: string) => `https://t.me/${botUsername}?start=myjobs`;

export function linksFor(d: Pick<DigestDeps, "botToken" | "profileOrigin" | "botUsername">, employerId: number) {
  const key = cabinetKey(d.botToken, employerId);
  return {
    key,
    cabinet: `${d.profileOrigin}/e/${key}`,
    digest: `https://t.me/${d.botUsername}?start=otk_${key}`,
    post: `https://t.me/${d.botUsername}?start=post_otk`,
    profile: (code: string) => `${d.profileOrigin}/${code}`,
    // У вакансии из бота свой «Про» (срок в базе бота, кнопка в «Мои вакансии»): Про из кабинета ей не поможет
    pro: (vacancy: string) => (isBotVacancy(vacancy) ? botProLink(d.botUsername) : `${d.profileOrigin}/e/${key}/pro/${vacancy}`),
  };
}

/**
 * Кабинеты, которые человек из Telegram открывает без вопросов: компании, где он подтверждённый участник
 * (members, профиль из бота или подтверждённый в админке). Ключ кабинета — пропуск, поэтому только им.
 */
export function cabinetsOfChat(d: Pick<DigestDeps, "db" | "botToken" | "profileOrigin" | "botUsername">, chat: number, max = 3) {
  const rows = d.db
    .prepare(
      "SELECT employer_id FROM members WHERE tg_chat = ? AND confirmed_at IS NOT NULL ORDER BY confirmed_at LIMIT ?",
    )
    .all(chat, max) as { employer_id: number }[];
  return rows.flatMap((r) => {
    const e = getEmployer(d.db, r.employer_id);
    return e ? [{ name: employerView(e).name, url: linksFor(d, r.employer_id).cabinet }] : [];
  });
}

export const digestKeyboard = (cabinet: string, employerId: number, on: boolean) => [
  [{ text: "📋 Открыть кабинет", url: cabinet }],
  [on ? { text: "🔕 Не присылать сводку", callback_data: `es:stop:${employerId}` } : { text: "🔔 Присылать сводку", callback_data: `es:on:${employerId}` }],
];

export const yesterday = (nowMs: number) => localDay(nowMs - 86_400_000);

/**
 * Владелец кабинета убрал этот Telegram из доступа (cabinet-auth.ts, «Убрать»): сводка с именами и телефонами
 * кандидатов ему больше не приходит, и включить её снова по ссылке otk_ или кнопкой он не может.
 */
const REMOVED_CHAT = `EXISTS (SELECT 1 FROM cabinet_access c JOIN cabinet_accounts a ON a.id = c.account_id
  WHERE a.kind = 'tg' AND a.subject = CAST(%chat% AS TEXT) AND c.employer_id = %employer% AND c.removed_at IS NOT NULL)`;

export function chatRemoved(db: Db, employerId: number, chat: number): boolean {
  // Число из JS sqlite передаёт как REAL («777.0»), поэтому номер чата сразу строкой
  return !!db.prepare(`SELECT ${REMOVED_CHAT.replace("CAST(%chat% AS TEXT)", "?").replace("%employer%", "?")} AS r`).get(String(chat), employerId)!.r;
}

const CLOSED_TEXT = "Владелец кабинета закрыл доступ для этого Telegram, поэтому сводку не присылаю. Если это ошибка, напишите @manager_vacante.";

/**
 * Включить сводку тому, кто вошёл в кабинет через Telegram, если её ещё нет (выключенную не трогаем).
 * Старые отклики считаем уже показанными: в первой ежедневной сводке только новые. true — включили сейчас.
 */
export function ensureDigest(db: Db, employerId: number, chat: number, nowMs: number): boolean {
  const lastApp = applicantsOf(db, employerId, nowMs).reduce((m, a) => Math.max(m, a.app), 0);
  return (
    db
      .prepare(
        `INSERT OR IGNORE INTO employer_digests (employer_id, tg_chat, created_at, last_day, last_app) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(employerId, chat, new Date(nowMs).toISOString(), yesterday(nowMs), lastApp).changes > 0
  );
}

/** /start otk_<ключ>: включить сводку и сразу прислать первую. false — ключ не подошёл. */
export async function subscribe(d: DigestDeps, chat: number, key: string): Promise<boolean> {
  const employerId = employerOfKey(d.botToken, key);
  const now = d.now();
  const s = employerId ? employerSummary(d.db, employerId, yesterday(now), now) : null;
  if (!employerId || !s) {
    await d.bot.call("sendMessage", { chat_id: chat, text: "Ссылка не подошла. Напишите, пожалуйста, @manager_vacante — пришлём новую." });
    return false;
  }
  if (chatRemoved(d.db, employerId, chat)) {
    await d.bot.call("sendMessage", { chat_id: chat, text: CLOSED_TEXT });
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
    reply_markup: { inline_keyboard: digestKeyboard(links.cabinet, employerId, true) },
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
  if (on && chatRemoved(d.db, employerId, q.from.id)) {
    await d.bot.call("answerCallbackQuery", { callback_query_id: q.id, text: CLOSED_TEXT, show_alert: true });
    return true;
  }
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
        reply_markup: { inline_keyboard: digestKeyboard(links.cabinet, employerId, on) },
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
    .prepare(
      `SELECT employer_id, tg_chat, last_app FROM employer_digests d WHERE stopped_at IS NULL AND (last_day IS NULL OR last_day < ?)
       AND NOT ${REMOVED_CHAT.replace("%chat%", "d.tg_chat").replace("%employer%", "d.employer_id")}`,
    )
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
        reply_markup: { inline_keyboard: digestKeyboard(links.cabinet, sub.employer_id, true) },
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
