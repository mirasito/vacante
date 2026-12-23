// Подборка новых вакансий для напоминания «digest» (reminder-bot.ts): до четырёх раз в день в бот приходят новые
// вакансии по профессиям из профиля, ближние к дому первыми, а вакансия с Про — сразу («🔥 Новая вакансия», hot).
// Вакансии сервер берёт из той же открытой ленты, что читает телефон: vacante.kz/app/data/<город>.json и файлы
// профессий app/data/<город>/<ключ>.json (vacante/site/appfeed.py). Наружу при этом ничего о человеке не уходит:
// город и профессии — только в адресе общего файла, одного на всех.
import { createHash } from "node:crypto";

import { distanceKm, type Point } from "./geo.ts";

/** Вакансия из ленты приложения: только то, что нужно подборке. */
export interface FeedItem {
  id: string;
  title: string;
  title_kk?: string;
  employer?: string;
  pay?: string;
  pay_kk?: string;
  /** Зарплата за месяц числом, если её можно посчитать (appfeed.py pay_month). */
  pay_month?: number;
  lat?: number;
  lon?: number;
  approx?: boolean;
  posted_at: string;
  top?: boolean;
  /** Виды контактов в исходном посте (whatsapp, phone, telegram); у вакансий с hh.kz их нет. */
  contact?: string[];
}

export interface Picked {
  item: FeedItem;
  /** Сколько километров от дома, если и дом, и точная точка работы известны. */
  km: number | null;
}

/** Ближе этого — «рядом с домом»: такие идут в подборке первыми. */
export const NEAR_KM = 5;
/** Вакансий кнопками под сообщением. */
export const SHOW = 5;
/** Ленту города не берём чаще: подборки уходят пачкой в свои часы, файл один на всех в городе. */
const TTL = 20 * 60_000;

// Кеш на функцию fetch: в тестах у каждого сервера своя
const caches = new WeakMap<typeof fetch, Map<string, { at: number; items: FeedItem[] }>>();

/** Имя файла профессии, как его пишет appfeed.role_key: первые 10 знаков sha1 от названия. */
export const roleKey = (title: string) => createHash("sha1").update(title).digest("hex").slice(0, 10);

/** Профессии вакансии: «Повар, Пекарь» — две (как rolesOf в приложении). */
export const rolesOf = (title: string) => title.split(", ");

const isItem = (x: unknown): x is FeedItem => {
  const v = x as FeedItem | null;
  return !!v && typeof v.id === "string" && typeof v.title === "string" && typeof v.posted_at === "string";
};

async function load(fetcher: typeof fetch, url: string, now: number): Promise<FeedItem[]> {
  let cache = caches.get(fetcher);
  if (!cache) caches.set(fetcher, (cache = new Map()));
  const hit = cache.get(url);
  if (hit && now - hit.at < TTL) return hit.items;
  const r = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
  // Файла профессии нет, если все её вакансии города поместились в общую ленту
  if (r.status === 404) {
    cache.set(url, { at: now, items: [] });
    return [];
  }
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const body = (await r.json()) as { vacancies?: unknown };
  const items = Array.isArray(body.vacancies) ? body.vacancies.filter(isItem) : [];
  cache.set(url, { at: now, items });
  return items;
}

/** Вакансии города вместе с файлами профессий человека: в Алматы за сутки новых больше, чем в общей ленте. */
export async function cityFeed(fetcher: typeof fetch, siteUrl: string, city: string, roles: string[], now: number): Promise<FeedItem[]> {
  const urls = [`${siteUrl}/app/data/${city}.json`, ...roles.map((r) => `${siteUrl}/app/data/${city}/${roleKey(r)}.json`)];
  const lists = await Promise.all(urls.map((u) => load(fetcher, u, now)));
  const seen = new Map<string, FeedItem>();
  for (const v of lists.flat()) if (!seen.has(v.id)) seen.set(v.id, v);
  return [...seen.values()];
}

/** Сколько километров от дома до работы, если известны и дом, и точная точка работы. */
export const distanceTo = (home: Point | null, item: FeedItem): number | null =>
  home && typeof item.lat === "number" && typeof item.lon === "number" && !item.approx ? distanceKm(home, { lat: item.lat, lon: item.lon }) : null;

/**
 * Новые с `since` вакансии по профессиям человека, кроме тех, что уже есть в его откликах:
 * «🔥 Срочно» первыми, дальше ближние к дому, дальше свежие.
 */
export function pickNew(
  items: FeedItem[],
  o: { roles: string[]; since: number; home: Point | null; skip: Set<string> },
): Picked[] {
  const roles = new Set(o.roles);
  const picked = items
    .filter((v) => Date.parse(v.posted_at) > o.since && !o.skip.has(v.id) && rolesOf(v.title).some((r) => roles.has(r)))
    .map((item) => ({ item, km: distanceTo(o.home, item) }));
  const near = (p: Picked) => (p.km !== null && p.km <= NEAR_KM ? 1 : 0);
  return picked.sort(
    (a, b) => Number(!!b.item.top) - Number(!!a.item.top) || near(b) - near(a) || Date.parse(b.item.posted_at) - Date.parse(a.item.posted_at),
  );
}

/** Вакансий в недельной подборке тем, кто перестал открывать ежедневную. */
export const WEEKLY = 3;

/**
 * Недельная подборка тем, кто перестал открывать ежедневную (пункт 5 от 21.12): три лучшие вакансии за неделю по его
 * профессиям, только с оплатой и прямым номером в посте. Лучшие — «Срочно», потом рядом с домом (ближние первыми),
 * потом с большей оплатой за месяц, потом свежие.
 */
export function pickWeekly(items: FeedItem[], o: { roles: string[]; home: Point | null; skip: Set<string>; now: number }): Picked[] {
  const roles = new Set(o.roles);
  const picked = items
    .filter(
      (v) =>
        !o.skip.has(v.id) &&
        !!v.pay?.trim() &&
        hasDirectNumber(v) &&
        o.now - Date.parse(v.posted_at) <= 7 * 86_400_000 &&
        rolesOf(v.title).some((r) => roles.has(r)),
    )
    .map((item) => ({ item, km: distanceTo(o.home, item) }));
  const near = (p: Picked) => (p.km !== null && p.km <= NEAR_KM ? 1 : 0);
  return picked
    .sort(
      (a, b) =>
        Number(!!b.item.top) - Number(!!a.item.top) ||
        near(b) - near(a) ||
        (near(a) && near(b) ? a.km! - b.km! : 0) ||
        (b.item.pay_month ?? 0) - (a.item.pay_month ?? 0) ||
        Date.parse(b.item.posted_at) - Date.parse(a.item.posted_at),
    )
    .slice(0, WEEKLY);
}

/** Похожие вакансии — не старше этого: работодатель с недельной вакансией тоже может молчать. */
export const SIMILAR_DAYS = 7;
/** Сколько похожих вакансий присылает «Работодатель молчит». */
export const SIMILAR = 3;

/** Номер прямо в посте: позвонить или написать в WhatsApp можно сразу, без hh.kz и регистрации. */
export const hasDirectNumber = (v: FeedItem) => Array.isArray(v.contact) && v.contact.some((k) => k === "whatsapp" || k === "phone");

/**
 * Похожие на вакансию из отклика, пока работодатель молчит: те же профессии, номер прямо в посте, не старше
 * SIMILAR_DAYS, не тот же работодатель и не те, что уже в откликах. Ближние к дому первыми, дальше с Про, дальше свежие.
 */
export function pickSimilar(
  items: FeedItem[],
  o: { roles: string[]; home: Point | null; skip: Set<string>; employer: string | null; now: number },
): Picked[] {
  const roles = new Set(o.roles);
  const silent = o.employer?.trim().toLowerCase() || null;
  const picked = items
    .filter(
      (v) =>
        !o.skip.has(v.id) &&
        hasDirectNumber(v) &&
        o.now - Date.parse(v.posted_at) <= SIMILAR_DAYS * 86_400_000 &&
        (!silent || v.employer?.trim().toLowerCase() !== silent) &&
        rolesOf(v.title).some((r) => roles.has(r)),
    )
    .map((item) => ({ item, km: distanceTo(o.home, item) }));
  const near = (p: Picked) => (p.km !== null && p.km <= NEAR_KM ? 1 : 0);
  return picked
    .sort(
      (a, b) =>
        near(b) - near(a) || Number(!!b.item.top) - Number(!!a.item.top) || Date.parse(b.item.posted_at) - Date.parse(a.item.posted_at),
    )
    .slice(0, SIMILAR);
}
