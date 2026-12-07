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
import { createHmac, timingSafeEqual } from "node:crypto";

import type { Ctx } from "./app.ts";
import { employerView, getEmployer } from "./crm.ts";
import type { Db } from "./db.ts";
import { html, raw, type Html } from "./html.ts";
import { HttpError, route, type Request, type Route } from "./http.ts";
import { cityName, phoneLabel } from "./labels.ts";
import { RateLimit } from "./limits.ts";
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
      `SELECT a.id AS app, a.vacancy_id, a.title, pr.name, pr.phone,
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

const STYLE = raw(`:root{--bg:#fff;--ink:#14171a;--quiet:#667085;--line:#e4e7ec;--pill:#f2f4f7;--accent:#1f6feb;--on-accent:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--ink:#f2f4f7;--quiet:#98a2b3;--line:#2a2f37;--pill:#1b1f26;--accent:#4c8dff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}
main{max-width:720px;margin:0 auto;padding:20px 16px 40px}a{color:var(--accent)}
h1{font-size:24px;margin:8px 0 2px}h2{font-size:18px;margin:26px 0 8px}.quiet{color:var(--quiet)}
.card{border:1px solid var(--line);border-radius:14px;padding:12px 14px;margin:0 0 10px}.card b{font-size:17px}
.row{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.pill{background:var(--pill);border-radius:10px;padding:3px 9px;font-size:14px}
.off{opacity:.6}.btns{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0}
.btn{flex:1 1 220px;text-align:center;background:var(--accent);color:var(--on-accent);text-decoration:none;font-weight:700;padding:12px 14px;border-radius:12px}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.who{border-top:1px solid var(--line);padding:10px 0}.who:first-of-type{border-top:0}.who a{margin-right:12px}
`);

function pills(c: Counts): Html {
  const items: [string, number][] = [
    ["💬 WhatsApp", c.wa],
    ["📞 Позвонить", c.call],
    ["✈️ Telegram", c.tg],
    ["📄 Открыли пост", c.post],
    ["👤 С профилем", c.profile],
  ];
  const shown = items.filter(([, n]) => n > 0);
  return shown.length
    ? html`${shown.map(([label, n]) => html`<span class="pill">${label}: <b>${n}</b></span>`)}`
    : html`<span class="quiet">нажатий не было</span>`;
}

export function cabinetPage(s: Summary, day: string, links: Links & { digest: string; post: string }): string {
  const vacancies = s.vacancies.map(
    (v) => html`<div class="card${v.active ? "" : " off"}"><b>${v.title}</b>
<div class="quiet">${v.city ? cityName(v.city, "ru") : ""}${v.active ? "" : " · снята с публикации"} · на vacante.kz с ${dayName(v.since)} · <a href="https://vacante.kz/v/${v.id}/">вакансия</a></div>
<div class="row"><span class="quiet">Всего:</span> ${pills(v.total)}</div>
<div class="row"><span class="quiet">За 7 дней:</span> ${pills(v.week)}</div>
<div class="row"><span class="quiet">Вчера:</span> ${pills(v.day)}</div></div>`,
  );
  const who = s.applicants.map(
    (a) => html`<div class="who"><b>${nameOf(a)}</b> — ${a.title} <span class="quiet">· ${dayName(localDay(Date.parse(a.at)))}</span><br>
${a.phone ? html`<a href="tel:${a.phone}">${phoneLabel(a.phone)}</a><a href="https://wa.me/${a.phone.slice(1)}">WhatsApp</a>` : ""}${a.code ? html`<a href="${links.profile(a.code)}">Профиль</a>` : ""}</div>`,
  );
  return html`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive"><title>Кабинет работодателя · vacante.kz</title>
<meta property="og:title" content="Кабинет работодателя vacante.kz"><meta property="og:description" content="Ваши вакансии, нажатия и отклики">
<style>${STYLE}</style></head>
<body><main>
<a href="https://vacante.kz">vacante.kz</a>
<h1>${s.name}</h1>
<p class="quiet">Ваши вакансии на vacante.kz: сколько раз нажали «WhatsApp» и «Позвонить» и кто откликнулся с профилем. Нажатия считаем с 27 ноября, данные за вчера — по ${dayName(day)} включительно.</p>
<div class="btns"><a class="btn" href="${links.digest}">📲 Сводка каждый день в Telegram</a><a class="btn ghost" href="${MANAGER}">🔥 Поднять вакансию: «Про»</a></div>
<h2>Откликнулись с профилем${s.applicants.length ? ` (${s.applicants.length})` : ""}</h2>
${s.applicants.length ? who : html`<p class="quiet">Пока никто не отправил вам отклик с профилем. Звонки и сообщения в WhatsApp приходят вам напрямую — их число в карточках вакансий ниже.</p>`}
<h2>Вакансии (${s.count})</h2>
${vacancies.length ? vacancies : html`<p class="quiet">Сейчас вакансий на сайте нет.</p>`}
${s.count > s.vacancies.length ? html`<p class="quiet">Показаны ${s.vacancies.length} из ${s.count}.</p>` : ""}
<div class="btns"><a class="btn ghost" href="${links.post}">➕ Разместить вакансию</a><a class="btn ghost" href="${MANAGER}">✉️ Написать менеджеру</a></div>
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
    reply_markup: { inline_keyboard: keyboard(links.cabinet, employerId, true) },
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
        reply_markup: { inline_keyboard: keyboard(links.cabinet, employerId, on) },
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
        reply_markup: { inline_keyboard: keyboard(links.cabinet, sub.employer_id, true) },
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

export function cabinetRoutes(ctx: Ctx): Route[] {
  const limit = new RateLimit(30, 60_000);
  const deps = () => ({
    botToken: ctx.config.botToken,
    profileOrigin: ctx.config.profileOrigin,
    botUsername: ctx.config.botUsername,
  });
  const clientOf = (req: Request) => (req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || "local";
  return [
    route("GET", "profile", "/e/:key", (req) => {
      const now = ctx.now();
      const client = clientOf(req);
      if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const employerId = employerOfKey(ctx.config.botToken, req.params.key ?? "");
      const day = yesterday(now);
      const s = employerId ? employerSummary(ctx.db, employerId, day, now) : null;
      if (!s) {
        limit.take(client, now, 5);
        throw new HttpError(404, "Не найдено");
      }
      return {
        headers: { "Content-Type": "text/html; charset=utf-8" },
        body: Buffer.from(cabinetPage(s, day, linksFor(deps(), s.employerId))),
      };
    }),
  ];
}
