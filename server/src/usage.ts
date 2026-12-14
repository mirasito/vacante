// Чем пользуются в приложении: карта, лента, свайпы, карточки вакансий, фильтры (Мирас 07.12, единая аналитика).
//
// Как и воронка (funnel.ts), это обезличенные числа за день: сколько людей и сколько действий по функции и виду
// запуска (Telegram, браузер, приложение из магазина). О человеке ничего не пишется. «Сегодня этой функцией
// уже пользовался» и «в прошлый раз — столько дней назад» помнит само устройство (app/src/usage.ts) и
// присылает пачкой: функция, сколько действий, первый ли раз за день и давность прошлого раза.
// Людей за период считаем, как открытия: сумма людей по дням минус те, чей прошлый раз попал в тот же период.
//
// Устройству верим не слепо: вошедшего человека за день считаем по функции не больше одного раза (только
// в памяти процесса), а с одного адреса без входа принимаем ограниченно. Под одним адресом мобильного
// оператора сидят сотни людей, поэтому людей по адресу не склеиваем, только ставим потолок.

import type { Ctx } from "./app.ts";
import { clientIp } from "./admin-logins.ts";
import type { Db } from "./db.ts";
import { gapOf } from "./funnel.ts";
import { HttpError, route, type Route } from "./http.ts";
import { localDay } from "./time.ts";

/**
 * app — открыл приложение (люди за период — знаменатель для долей);
 * feed — видел карточки в ленте (действия — сколько разных карточек прокрутил);
 * scroll — пролистал ленту дальше первого экрана (5+ карточек за запуск);
 * swipe — смахнул карточку пальцем (тот самый «тиндер»), save — сохранил сердечком, hide — скрыл кнопкой;
 * details — открыл вакансию целиком; map — открыл карту; map_open — открыл вакансию с карты;
 * filters — открыл фильтры; near — включил «Рядом с домом»; apply — открыл окно «Откликнуться»;
 * similar — нажал «Похожие вакансии» под откликом без ответа в «Мои».
 */
export const FEATURES = [
  "app", "feed", "scroll", "swipe", "save", "hide", "details", "map", "map_open", "filters", "near", "apply", "similar",
] as const;
export type Feature = (typeof FEATURES)[number];
export const PLATFORMS = ["tg", "web", "native"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Функций в одной пачке не больше (их всего столько). */
const MAX_ITEMS = FEATURES.length;
/** Действий по функции в одной пачке не больше: дальше — сбой или подделка. */
export const MAX_N = 500;
/** С одного входа за день действий по функции не больше. */
export const ACTIONS_PER_DAY = 3000;
/** С одного адреса без входа за день «первых раз» по функции не больше (общий адрес мобильного оператора). */
export const PEOPLE_PER_IP = 200;

export interface UsageItem {
  feature: Feature;
  /** Сколько действий. */
  n: number;
  /** Первый раз за день на этом устройстве. */
  first: boolean;
  /** Давность прошлого раза на устройстве, дней (только у первого раза). */
  gap: number | null;
}

export function countUsage(db: Db, platform: Platform, item: UsageItem, people: boolean, now: number): void {
  const day = localDay(now);
  db.prepare(
    `INSERT INTO app_usage (day, platform, feature, people, actions) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (day, platform, feature) DO UPDATE SET people = people + excluded.people, actions = actions + excluded.actions`,
  ).run(day, platform, item.feature, people ? 1 : 0, item.n);
  if (people && item.gap !== null) {
    db.prepare(
      `INSERT INTO app_usage_returns (day, platform, feature, gap, n) VALUES (?, ?, ?, ?, 1)
       ON CONFLICT (day, platform, feature, gap) DO UPDATE SET n = n + 1`,
    ).run(day, platform, item.feature, item.gap);
  }
}

export interface UsageTotal {
  feature: Feature;
  /** Разных людей за период (повторные дни вычтены). */
  people: number;
  /** Сумма людей по дням. */
  people_daily: number;
  actions: number;
}

/** Итог за дни from…to включительно по функциям; platform — один вид запуска или все. */
export function usageTotals(db: Db, from: string, to: string, platform?: Platform): UsageTotal[] {
  const only = platform ? "AND platform = ?" : "";
  const args = platform ? [from, to, platform] : [from, to];
  const sums = db
    .prepare(`SELECT feature, SUM(people) AS people, SUM(actions) AS actions FROM app_usage WHERE day BETWEEN ? AND ? ${only} GROUP BY feature`)
    .all(...args) as { feature: string; people: number; actions: number }[];
  // Повтор для периода: прошлый раз был не раньше from, то есть gap ≤ day − from
  const back = db
    .prepare(
      `SELECT feature, SUM(n) AS n FROM app_usage_returns
       WHERE day BETWEEN ? AND ? ${only} AND gap <= CAST(julianday(day) - julianday(?) AS INTEGER) GROUP BY feature`,
    )
    .all(...args, from) as { feature: string; n: number }[];
  const repeated = new Map(back.map((r) => [r.feature, Number(r.n)]));
  const by = new Map(sums.map((r) => [r.feature, r]));
  return FEATURES.map((feature) => {
    const r = by.get(feature);
    const daily = Number(r?.people ?? 0);
    return {
      feature,
      people: Math.max(0, daily - (repeated.get(feature) ?? 0)),
      people_daily: daily,
      actions: Number(r?.actions ?? 0),
    };
  });
}

/** Пачка из приложения после проверки: функции не по списку и числа не по формату отбрасываются. */
export function parseUsage(body: Record<string, unknown>): { platform: Platform; items: UsageItem[] } {
  if (!(PLATFORMS as readonly unknown[]).includes(body.p)) throw new HttpError(400, `Поле p: ${PLATFORMS.join(", ")}`);
  if (!Array.isArray(body.items) || body.items.length > MAX_ITEMS) throw new HttpError(400, "Поле items: список функций");
  const items: UsageItem[] = [];
  const met = new Set<string>();
  for (const raw of body.items as unknown[]) {
    const it = (raw ?? {}) as Record<string, unknown>;
    if (!(FEATURES as readonly unknown[]).includes(it.f) || met.has(it.f as string)) continue;
    met.add(it.f as string);
    const n = typeof it.n === "number" && Number.isSafeInteger(it.n) && it.n >= 0 ? Math.min(it.n, MAX_N) : 0;
    const first = it.first === true;
    if (!n && !first) continue;
    items.push({ feature: it.f as Feature, n, first, gap: first ? gapOf(it.gap) : null });
  }
  return { platform: body.p as Platform, items };
}

export function usageRoutes(ctx: Ctx): Route[] {
  // Только в памяти процесса и только за сегодня: кто из вошедших уже посчитан по функции, сколько действий
  // принято с входа или адреса, сколько «первых раз» пришло с адреса без входа
  let day = "";
  let people = new Set<string>();
  let actions = new Map<string, number>();
  let perIp = new Map<string, number>();
  const startDay = (now: number) => {
    const today = localDay(now);
    if (today === day) return;
    day = today;
    people = new Set();
    actions = new Map();
    perIp = new Map();
  };

  return [
    // Без входа тоже: /app/ на сайте открывают и вне Telegram. Ответ всегда 204, ошибки приложению не важны
    route("POST", "api", "/me/usage", async (req) => {
      let user: number | null = null;
      try {
        user = ctx.auth(req).user.id;
      } catch {
        user = null;
      }
      const key = user !== null ? `u${user}` : `ip${clientIp(req)}`;
      const { platform, items } = parseUsage((await req.json<Record<string, unknown>>()) ?? {});
      const now = ctx.now();
      startDay(now);
      for (const item of items) {
        const done = actions.get(`${key}:${item.feature}`) ?? 0;
        const n = Math.max(0, Math.min(item.n, ACTIONS_PER_DAY - done));
        let person = false;
        if (item.first) {
          if (user !== null) {
            const id = `${key}:${item.feature}`;
            person = !people.has(id);
            if (person) people.add(id);
          } else {
            const seen = perIp.get(`${key}:${item.feature}`) ?? 0;
            person = seen < PEOPLE_PER_IP;
            if (person) perIp.set(`${key}:${item.feature}`, seen + 1);
          }
        }
        if (!n && !person) continue;
        actions.set(`${key}:${item.feature}`, done + n);
        countUsage(ctx.db, platform, { ...item, n }, person, now);
      }
      return { status: 204 };
    }),
  ];
}
