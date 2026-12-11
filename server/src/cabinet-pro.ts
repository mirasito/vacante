// «Про» прямо из кабинета работодателя (Мирас 11.12: «сделай возможность подключения сразу в топ вакансии через
// предложение, которое рассылаешь, по входу верному номера, чтобы сразу видно было кабинет, все отклики»).
//
// В нашем письме работодателю ссылка p.vacante.kz/e/<ключ>/pro/<вакансия>. Он входит по номеру из своего объявления
// (cabinet-auth.ts), видит, что даёт «Про», реквизиты Kaspi и жмёт «Я оплатил». Деньги ведёт бот на Cloudflare
// (bot/src/xpro.js): у него цены (wrangler.toml), реквизиты (секрет KASPI_DETAILS) и модераторы, которым приходит та же
// карточка «Деньги пришли / Не пришли», что и за вакансии из бота. Решение бот возвращает сюда (/internal/xpro):
// сервер пишет работодателю туда, откуда он вошёл, а срок Про сбор берёт из базы бота (vacante.collect.apply_boosts):
// вакансия первая в списке города с «🔥 Срочно», не уходит с сайта по возрасту, пост в канале с закрепом.
import type { Ctx } from "./app.ts";
import type { Db } from "./db.ts";
import { MANAGER, icon, plural } from "./employer-cabinet.ts";
import { html, type Html } from "./html.ts";
import { cityName, phoneLabel } from "./labels.ts";
import { internalKey } from "./telegram.ts";
import { dateLabel, dateTimeLabel } from "./time.ts";

export const OFERTA = "https://vacante.kz/oferta/";
/** Сколько минут держим в памяти цену и реквизиты от бота. */
const OFFER_MINUTES = 10;

export interface Offer {
  price: number;
  days: number;
  kaspi: string;
}

export interface ProVacancy {
  id: string;
  title: string;
  city: string | null;
  active: boolean;
}

/** Что с Про у вакансии: идёт до until, ждёт проверки перевода (pending, с какого времени). */
export interface ProState {
  until: string | null;
  pending: string | null;
}

export const money = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ₸`;

/** Комментарий к переводу на Kaspi: по нему модератор узнаёт перевод. */
export const proComment = (employerId: number) => `Про ${employerId}`;

/** Вакансия этого работодателя (из CRM: та, что на сайте) или null. */
export function vacancyOf(db: Db, employerId: number, vacancyId: string): ProVacancy | null {
  const row = db
    .prepare(
      `SELECT v.id, v.title, p.city, v.active FROM employer_vacancies v JOIN venues p ON p.id = v.venue_id
       WHERE v.id = ? AND p.employer_id = ?`,
    )
    .get(vacancyId, employerId) as { id: string; title: string; city: string | null; active: number } | undefined;
  return row ? { id: row.id, title: row.title, city: row.city, active: row.active === 1 } : null;
}

/** Про по вакансиям работодателя: идущий (последний подтверждённый срок) и ждущий проверки перевод. */
export function proStates(db: Db, employerId: number, nowMs: number): Map<string, ProState> {
  const now = new Date(nowMs).toISOString();
  const out = new Map<string, ProState>();
  for (const r of db
    .prepare(
      `SELECT vacancy_id, max(CASE WHEN status = 'confirmed' AND until > ? THEN until END) AS until,
         max(CASE WHEN status = 'pending' THEN created_at END) AS pending
       FROM cabinet_pro WHERE employer_id = ? GROUP BY vacancy_id`,
    )
    .all(now, employerId) as { vacancy_id: string; until: string | null; pending: string | null }[]) {
    if (r.until || r.pending) out.set(r.vacancy_id, { until: r.until, pending: r.pending });
  }
  return out;
}

// ---------- бот: цена, реквизиты и «Я оплатил» ----------

type BotReply = { status: number; data: Record<string, unknown> } | null;

async function callBot(ctx: Ctx, body: Record<string, unknown>): Promise<BotReply> {
  try {
    const res = await ctx.fetch(`${ctx.config.botUrl}/internal/xpro`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${internalKey(ctx.config.botToken)}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    return { status: res.status, data: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
  } catch (err) {
    console.warn(`Про из кабинета: бот не ответил: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/**
 * Цена, срок и реквизиты Kaspi от бота. null — Про сейчас не продаём (нет реквизитов), undefined — бот не ответил.
 * Удачный ответ держим в памяти OFFER_MINUTES минут.
 */
export function offerSource(ctx: Ctx): () => Promise<Offer | null | undefined> {
  let cached: { at: number; offer: Offer | null } | null = null;
  return async () => {
    const now = ctx.now();
    if (cached && now - cached.at < OFFER_MINUTES * 60_000) return cached.offer;
    const r = await callBot(ctx, { action: "offer" });
    if (!r || r.status !== 200) return undefined;
    const o = r.data.offer as Partial<Offer> | null | undefined;
    const offer =
      o && Number.isSafeInteger(o.price) && Number(o.price) > 0 && Number.isSafeInteger(o.days) && Number(o.days) > 0 && typeof o.kaspi === "string"
        ? { price: Number(o.price), days: Number(o.days), kaspi: o.kaspi }
        : null;
    cached = { at: now, offer };
    return offer;
  };
}

/** «Я оплатил»: заказ здесь и оплата в боте с карточкой модераторам. → null или текст ошибки для человека. */
export async function claimPro(
  ctx: Ctx,
  employer: { id: number; name: string },
  v: ProVacancy,
  account: { id: number; label: string },
  offer: Offer,
): Promise<string | null> {
  const db = ctx.db;
  if (db.prepare("SELECT 1 FROM cabinet_pro WHERE vacancy_id = ? AND status = 'pending'").get(v.id)) {
    return "Мы уже сверяем перевод за эту вакансию. Как только найдём, включим Про и напишем вам.";
  }
  const order = (
    db
      .prepare(
        `INSERT INTO cabinet_pro (employer_id, vacancy_id, title, city, account_id, amount, days, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(employer.id, v.id, v.title, v.city, account.id, offer.price, offer.days, new Date(ctx.now()).toISOString()) as { id: number }
  ).id;
  const r = await callBot(ctx, {
    action: "claim",
    order,
    vacancy: v.id,
    title: v.title,
    city: v.city ?? "",
    employer: employer.name,
    who: account.label,
    comment: proComment(employer.id),
  });
  const payment = Number(r?.data.payment);
  if (r?.status === 200 && Number.isSafeInteger(payment) && payment > 0) {
    db.prepare("UPDATE cabinet_pro SET payment_id = ?, amount = coalesce(?, amount), days = coalesce(?, days) WHERE id = ?").run(
      payment,
      Number.isSafeInteger(r.data.amount) ? Number(r.data.amount) : null,
      Number.isSafeInteger(r.data.days) ? Number(r.data.days) : null,
      order,
    );
    return null;
  }
  db.prepare("DELETE FROM cabinet_pro WHERE id = ?").run(order);
  if (r?.status === 409 && r.data.error === "pending") {
    return "Мы уже сверяем перевод за эту вакансию. Как только найдём, включим Про и напишем вам.";
  }
  return `Не получилось передать оплату. Попробуйте ещё раз через минуту или напишите ${MANAGER.replace("https://t.me/", "@")}.`;
}

// ---------- решение модератора ----------

export interface Decision {
  order: number;
  ok: boolean;
  until: string | null;
}

interface OrderRow {
  id: number;
  employer_id: number;
  vacancy_id: string;
  title: string;
  city: string | null;
  account_id: number | null;
  amount: number;
  days: number;
  status: string;
  until: string | null;
}

/** Решение по заказу: записать и вернуть заказ, если он ещё ждал решения (иначе null: повтор). */
export function decide(db: Db, d: Decision, nowMs: number): OrderRow | null {
  const until = d.ok && d.until && Number.isFinite(Date.parse(d.until)) ? new Date(Date.parse(d.until)).toISOString() : null;
  const { changes } = db
    .prepare("UPDATE cabinet_pro SET status = ?, until = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
    .run(d.ok ? "confirmed" : "rejected", until, new Date(nowMs).toISOString(), d.order);
  return Number(changes) ? (db.prepare("SELECT * FROM cabinet_pro WHERE id = ?").get(d.order) as unknown as OrderRow) : null;
}

const place = (o: { title: string; city: string | null }) => `«${o.title}»${o.city ? ` (${cityName(o.city, "ru")})` : ""}`;

/** Что написать работодателю о решении. */
export function decisionText(o: OrderRow, ok: boolean, links: { cabinet: string; pro: string }, employerId: number): string {
  if (ok) {
    const until = o.until ? ` до ${dateLabel(Date.parse(o.until), "ru")}` : "";
    return [
      `🔥 Про включён: ${place(o)}${until}.`,
      "Вакансия первая в списке своего города на vacante.kz с пометкой «🔥 Срочно». Пост в нашем Telegram-канале города выйдет и закрепится в ближайший час (посты выходят с 8:00 до 22:00), а через неделю — ещё раз.",
      `Все отклики и нажатия: ${links.cabinet}`,
    ].join("\n\n");
  }
  return [
    `Мы не нашли перевод ${money(o.amount)} за Про для ${place(o)}.`,
    `Если вы уже переводили, проверьте сумму и комментарий «${proComment(employerId)}» и нажмите «Я оплатил» ещё раз: ${links.pro}`,
    "Или просто ответьте на это сообщение — разберёмся.",
  ].join("\n\n");
}

// ---------- страницы ----------

/** Что даёт Про: одинаково на странице входа и оплаты. */
export function benefits(offer: Offer | null | undefined): Html {
  const days = offer?.days ?? 14;
  return html`<ul class="list">
<li>Первая в списке вакансий своего города на vacante.kz и в приложении, с пометкой «🔥 Срочно».</li>
<li>Пост в нашем Telegram-канале города, закреплённый наверху все ${days} ${plural(days, "день", "дня", "дней")}, и повтор через неделю.</li>
<li>Вакансия не уходит с сайта весь срок, даже если объявлению больше двух недель.</li>
</ul>`;
}

export function vacancyLine(v: ProVacancy): Html {
  return html`<div class="card"><b>${v.title}</b><div class="quiet">${v.city ? cityName(v.city, "ru") : ""}${v.active ? "" : " · снята с публикации"} · <a href="https://vacante.kz/v/${v.id}/">вакансия на сайте</a></div></div>`;
}

/** Страница оплаты Про для вошедшего работодателя. */
export function payBody(v: ProVacancy, offer: Offer | null | undefined, state: ProState | undefined, key: string, employerId: number, error?: string): Html {
  const back = html`<p><a href="/e/${key}">← Все вакансии, нажатия и отклики</a></p>`;
  const price = offer ? html`<p class="price">Тариф «Про» на ${offer.days} ${plural(offer.days, "день", "дня", "дней")} — <b>${money(offer.price)}</b></p>` : "";
  const head = html`${vacancyLine(v)}${error ? html`<div class="note">${error}</div>` : ""}`;
  if (state?.pending) {
    return html`${head}<div class="note">⏳ Сверяем ваш перевод (вы нажали «Я оплатил» ${dateTimeLabel(Date.parse(state.pending), "ru")}). Как только найдём, включим Про и напишем вам. Обычно это до пары часов с 8:00 до 22:00.</div>
${benefits(offer)}<p class="quiet">Вопросы — <a href="${MANAGER}">@manager_vacante</a>.</p>${back}`;
  }
  if (!v.active) {
    return html`${head}<div class="note">Эта вакансия уже снята с сайта. Разместите её заново — и сразу с Про.</div>${back}`;
  }
  if (offer === undefined) {
    return html`${head}${benefits(offer)}<div class="note">Не получилось загрузить реквизиты для оплаты. Обновите страницу через минуту или напишите <a href="${MANAGER}">@manager_vacante</a>.</div>${back}`;
  }
  if (offer === null) {
    return html`${head}${benefits(offer)}<p>Подключить Про сейчас можно через менеджера: <a href="${MANAGER}">@manager_vacante</a>.</p>${back}`;
  }
  const active = state?.until
    ? html`<div class="note">🔥 Про уже включён до ${dateLabel(Date.parse(state.until), "ru")}. Оплата ниже продлит его ещё на ${offer.days} ${plural(offer.days, "день", "дня", "дней")} от конца срока.</div>`
    : "";
  return html`${head}${active}${price}${benefits(offer)}
<h2>Как оплатить</h2>
<ol class="list"><li>Переведите <b>${money(offer.price)}</b> на Kaspi:<br><span class="kaspi">${offer.kaspi}</span></li>
<li>В комментарии к переводу напишите <b>«${proComment(employerId)}»</b>.</li>
<li>Нажмите «Я оплатил». Мы сверим перевод (обычно до пары часов с 8:00 до 22:00), включим Про и напишем вам.</li></ol>
<form method="post" action="/e/${key}/pro/${v.id}"><button class="btn" type="submit">${icon("flame")}Я оплатил ${money(offer.price)}</button></form>
<p class="quiet">Нужен счёт на ТОО или ИП — напишите <a href="${MANAGER}">@manager_vacante</a>. Оплачивая, вы принимаете условия <a href="${OFERTA}">публичной оферты</a>.</p>
${back}`;
}

/** Номер для подписи входа: «+7 701 ••• •• 67» чужой, целиком свой. */
export function phoneAccountLabel(digits: string, mine: boolean): string {
  const full = phoneLabel(`+${digits}`);
  return mine || !/^7\d{10}$/.test(digits) ? full : `+7 ${digits.slice(1, 4)} ••• •• ${digits.slice(9)}`;
}

