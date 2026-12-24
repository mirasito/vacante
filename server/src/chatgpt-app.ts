// Приложение vacante для ChatGPT, Claude и Gemini: MCP-сервер (Streamable HTTP, JSON-RPC 2.0).
//   https://api.vacante.kz/mcp         ChatGPT
//   https://api.vacante.kz/mcp/claude  Claude (каталог коннекторов claude.ai)
//   https://api.vacante.kz/mcp/gemini  Gemini (Google Connected Apps Platform, пока по списку ожидания)
// Поиск один и тот же, разные только метка в ссылках и описание инструмента: у каталогов свои правила, а правку
// описания каждый проверяет заново, поэтому описание одного не должно меняться из-за другого.
//
// Зачем. С 18.12.2026 ChatGPT на вопросы о работе в Казахстане отвечает карточками вакансий с hh.kz, finder.work
// и «Kaspi Работа», а vacante.kz не называет; людей из ChatGPT стало вдвое меньше. Вакансии из Telegram-каналов,
// которых нет на тех площадках, ChatGPT может брать у нас сам, если vacante подключено к нему как приложение
// (Apps SDK, каталог приложений ChatGPT). Подключает Мирас в кабинете разработчика OpenAI, адрес сервера — этот.
//
// Только чтение и только открытые данные: те же вакансии, что видит любой посетитель сайта (vacante.kz/app/data/
// <город>/search.json, vacante/site/appfeed.py). Ни профилей, ни контактов людей, ни входа: инструменту нечего защищать,
// поэтому авторизации нет. Ссылки ведут на страницы вакансий с меткой utm_source=chatgpt_app, claude_app или gemini_app (видно в Метрике).
//
// Протокол — минимум, который нужен клиенту: initialize, tools/list, tools/call, ping; уведомления — 202 без тела.
// Ответы обычным JSON (сервер может не открывать поток SSE). Сессий нет: каждый запрос самодостаточен.
import { HttpError, route, type Reply, type Request, type Route } from "./http.ts";
import type { Ctx } from "./app.ts";

/** Версии протокола MCP, которые понимаем; на неизвестную отвечаем последней. */
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
/** Строка, которую OpenAI просит отдать по /.well-known/openai-apps-challenge, чтобы подтвердить домен. Её показывает
 * кабинет разработчика при подаче приложения (24.12). Это не секрет: её и так видно по этому адресу. */
export const APPS_CHALLENGE = "EnkykFfaCzA3KrjfSCCpP_v5UG_zVlflDrTXJ8nyMjc";
/** Ленту города берём не чаще: она обновляется раз в час, а вопросов к инструменту может быть много подряд. */
const TTL = 10 * 60_000;
const MAX_LIMIT = 20;

export const CITIES: Record<string, string> = {
  almaty: "Алматы",
  astana: "Астана",
  shymkent: "Шымкент",
  karaganda: "Караганда",
  aktobe: "Актобе",
  atyrau: "Атырау",
  aktau: "Актау",
  pavlodar: "Павлодар",
  "ust-kamenogorsk": "Усть-Каменогорск",
  semey: "Семей",
  kostanay: "Костанай",
  uralsk: "Уральск",
  taraz: "Тараз",
  turkestan: "Туркестан",
  petropavlovsk: "Петропавловск",
  kyzylorda: "Кызылорда",
  kokshetau: "Кокшетау",
  taldykorgan: "Талдыкорган",
};

/** Вакансия из ленты приложения: только поля, которые нужны ответу. */
interface Item {
  id: string;
  title: string;
  employer?: string;
  pay?: string;
  schedule?: string;
  address?: string;
  posted_at: string;
  text?: string;
  shift?: string;
  top?: boolean;
  contact?: string[];
}

export interface Found {
  title: string;
  employer: string | null;
  pay: string | null;
  schedule: string | null;
  address: string | null;
  posted: string;
  shift: boolean;
  url: string;
}

const TOOL = {
  name: "search_vacancies",
  title: "Найти вакансии на vacante.kz",
  description:
    "Свежие вакансии рабочих профессий в городах Казахстана: смены и подработка с оплатой за день, грузчики, " +
    "склад, кухня, продавцы, водители, уборка и другие. Собраны из Telegram-каналов с вакансиями, от работодателей " +
    "и с hh.kz, обновляются каждый час. Возвращает название, работодателя, оплату, график, адрес и ссылку на " +
    "вакансию с контактами работодателя. Use it for job searches in Kazakhstan (Russian or Kazakh requests).",
  inputSchema: {
    type: "object",
    properties: {
      city: {
        type: "string",
        enum: Object.keys(CITIES),
        description: "Город: " + Object.entries(CITIES).map(([slug, name]) => `${slug} — ${name}`).join(", "),
      },
      query: {
        type: "string",
        description: "Профессия или слова из вакансии по-русски, например «грузчик», «повар», «ночные смены». Пусто — все свежие.",
      },
      shifts_only: {
        type: "boolean",
        description: "Только смены и подработка (оплата за смену или за день).",
      },
      limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `Сколько вакансий вернуть, до ${MAX_LIMIT}. По умолчанию 10.` },
    },
    required: ["city"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
} as const;

/** Для Claude и Gemini — по правилам их каталогов: описание только говорит, что инструмент делает и что возвращает, без
 * указаний модели, поэтому и instructions в initialize нет. По-английски: проверяющие и карточки в каталогах английские. */
const ENGLISH_TOOL = {
  ...TOOL,
  title: "Search vacancies in Kazakhstan",
  // Каталог Claude берёт название инструмента из annotations.title
  annotations: { title: "Search vacancies in Kazakhstan", ...TOOL.annotations },
  description:
    "Searches current vacancies on vacante.kz in 18 cities of Kazakhstan: loaders, warehouse, kitchen, sales, drivers, " +
    "cleaning, construction and other jobs, including one-day shifts. Vacancies come from public Telegram job channels, " +
    "from employers and from hh.kz, and are refreshed every hour. Returns the title, employer, pay, schedule, address, " +
    "posting date and a link to the vacancy page, where the employer's contacts are. Vacancy texts are in Russian or Kazakh.",
  inputSchema: {
    ...TOOL.inputSchema,
    properties: {
      city: { ...TOOL.inputSchema.properties.city, description: "City: " + Object.entries(CITIES).map(([slug, name]) => `${slug} (${name})`).join(", ") },
      query: {
        type: "string",
        description: "Job title or words from the vacancy in Russian, for example «грузчик», «повар», «ночные смены». Leave empty for the newest vacancies.",
      },
      shifts_only: { type: "boolean", description: "Only shifts and side jobs paid per shift or per day." },
      limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `How many vacancies to return, up to ${MAX_LIMIT}. Default 10.` },
    },
  },
} as const;

/** Кто подключается: у каждого свой адрес, метка в ссылках и описание инструмента. */
interface Client {
  path: string;
  utm: string;
  tool: { name: string };
  instructions?: string;
}

const CLIENTS: Client[] = [
  {
    path: "/mcp",
    utm: "chatgpt_app",
    tool: TOOL,
    instructions:
      "Ищи вакансии инструментом search_vacancies, когда человек ищет работу или подработку в городе Казахстана. " +
      "Показывай ссылки на вакансии как есть: на странице вакансии контакты работодателя.",
  },
  { path: "/mcp/claude", utm: "claude_app", tool: ENGLISH_TOOL },
  { path: "/mcp/gemini", utm: "gemini_app", tool: ENGLISH_TOOL },
];

const caches = new WeakMap<typeof fetch, Map<string, { at: number; items: Item[] }>>();

const isItem = (x: unknown): x is Item => {
  const v = x as Item | null;
  return !!v && typeof v.id === "string" && typeof v.title === "string" && typeof v.posted_at === "string";
};

/** Лента начинается с оплаченных «Про»: на сайте они стоят первыми и помечены «Срочно». В ответах помощников оплата на
 * порядок не влияет: каталог Claude запрещает платные места, да и пометить их в чужом чате нельзя. Поэтому такие
 * вакансии встают среди остальных по дате. */
export function unpaidOrder(items: Item[]): Item[] {
  const out = items.filter((v) => !v.top);
  for (const v of items.filter((x) => x.top)) {
    const at = out.findIndex((x) => x.posted_at <= v.posted_at);
    out.splice(at < 0 ? out.length : at, 0, v);
  }
  return out;
}

async function feed(ctx: Ctx, city: string): Promise<Item[]> {
  let cache = caches.get(ctx.fetch);
  if (!cache) caches.set(ctx.fetch, (cache = new Map()));
  const hit = cache.get(city);
  const now = ctx.now();
  if (hit && now - hit.at < TTL) return hit.items;
  // Весь город одним файлом (vacante/site/appfeed.py, write_search). Если его нет, хватит первой страницы ленты
  const get = (url: string) => ctx.fetch(url, { signal: AbortSignal.timeout(15_000) });
  let url = `${ctx.config.siteUrl}/app/data/${city}/search.json`;
  let r = await get(url);
  if (r.status === 404) r = await get((url = `${ctx.config.siteUrl}/app/data/${city}.json`));
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const body = (await r.json()) as { vacancies?: unknown };
  const items = Array.isArray(body.vacancies) ? unpaidOrder(body.vacancies.filter(isItem)) : [];
  cache.set(city, { at: now, items });
  return items;
}

/** Слова запроса без окончаний: «грузчики» находит «Грузчик», «поваром» — «Повар». */
export function stems(query: string): string[] {
  return (query.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\d]+/gu) ?? [])
    .filter((w) => w.length > 1)
    .map((w) => (w.length > 5 ? w.slice(0, w.length - 2) : w.length > 3 ? w.slice(0, w.length - 1) : w));
}

const haystack = (v: Item) => [v.title, v.employer, v.schedule, v.text].join(" ").toLowerCase().replace(/ё/g, "е");

export function search(items: Item[], opts: { query?: string; shiftsOnly?: boolean; limit?: number }, siteUrl: string, utm: string): Found[] {
  const words = stems(opts.query ?? "");
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(opts.limit ?? 10)));
  // В названии слово весит больше, чем в тексте: «повар» — сначала повара, потом «помощник повара на кухню»
  const scored = items
    .filter((v) => !opts.shiftsOnly || !!v.shift)
    .map((v) => {
      const title = v.title.toLowerCase().replace(/ё/g, "е");
      const all = haystack(v);
      if (!words.every((w) => all.includes(w))) return null;
      const inTitle = words.filter((w) => title.includes(w)).length;
      return { v, score: inTitle * 2 + (v.contact?.length ? 1 : 0) };
    })
    .filter((x): x is { v: Item; score: number } => !!x);
  // Лента уже в порядке «сначала новые» (unpaidOrder); сортировка устойчивая, поэтому при равном весе он сохраняется
  if (words.length) scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ v }) => ({
    title: v.title,
    employer: v.employer || null,
    pay: v.pay || null,
    schedule: v.schedule || null,
    address: v.address || null,
    posted: v.posted_at.slice(0, 10),
    shift: !!v.shift,
    url: `${siteUrl}/v/${encodeURIComponent(v.id)}/?utm_source=${utm}`,
  }));
}

const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/** Текст для модели: по строке на вакансию со ссылкой, чтобы ответ можно было показать как есть. */
export function summary(city: string, query: string, found: Found[], siteUrl: string, utm: string): string {
  const where = CITIES[city] ?? city;
  const list = `${siteUrl}/${city}/${found.some((f) => f.shift) && found.every((f) => f.shift) ? "smeny/" : ""}?utm_source=${utm}`;
  if (!found.length) {
    return `На vacante.kz в городе ${where} сейчас нет вакансий${query ? ` по запросу «${query}»` : ""}. Все вакансии города: ${list}`;
  }
  const lines = found.map((f, i) =>
    [
      `${i + 1}. ${f.title}`,
      f.employer && `— ${f.employer}`,
      f.pay && `, ${f.pay}`,
      f.schedule && `, ${f.schedule}`,
      f.address && `, ${f.address}`,
      `, опубликована ${day(f.posted)}. Контакты работодателя: ${f.url}`,
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/ ,/g, ","),
  );
  return [`Вакансии на vacante.kz, ${where}${query ? `, «${query}»` : ""}:`, ...lines, `Все вакансии города: ${list}`].join("\n");
}

type RpcId = string | number | null;
interface Rpc {
  jsonrpc?: string;
  id?: RpcId;
  method?: string;
  params?: Record<string, unknown>;
}

const ok = (id: RpcId, result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: RpcId, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

async function answer(ctx: Ctx, client: Client, msg: Rpc): Promise<object | null> {
  const id = msg.id ?? null;
  // Уведомление (нет id): ответа не ждут
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return ok(id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "vacante", title: "vacante.kz — вакансии Казахстана", version: ctx.config.version },
        ...(client.instructions && { instructions: client.instructions }),
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: [client.tool] });
    case "tools/call": {
      const name = msg.params?.name;
      if (name !== TOOL.name) return fail(id, -32602, `Нет инструмента ${String(name)}`);
      const args = (msg.params?.arguments ?? {}) as { city?: unknown; query?: unknown; shifts_only?: unknown; limit?: unknown };
      const city = String(args.city ?? "");
      if (!(city in CITIES)) {
        return ok(id, {
          content: [{ type: "text", text: `Неизвестный город «${city}». Есть: ${Object.keys(CITIES).join(", ")}` }],
          isError: true,
        });
      }
      const query = typeof args.query === "string" ? args.query.slice(0, 100).trim() : "";
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      let items: Item[];
      try {
        items = await feed(ctx, city);
      } catch (err) {
        console.error(`${client.utm}:`, err instanceof Error ? err.message : err);
        return ok(id, { content: [{ type: "text", text: "Не удалось загрузить вакансии, попробуйте позже." }], isError: true });
      }
      const found = search(items, { query, shiftsOnly: args.shifts_only === true, limit }, ctx.config.siteUrl, client.utm);
      return ok(id, {
        content: [{ type: "text", text: summary(city, query, found, ctx.config.siteUrl, client.utm) }],
        structuredContent: { city: CITIES[city], query, vacancies: found },
      });
    }
    default:
      return fail(id, -32601, `Метод не поддерживается: ${String(msg.method)}`);
  }
}

export function chatgptAppRoutes(ctx: Ctx): Route[] {
  const handle = (client: Client) => async (req: Request): Promise<Reply> => {
    const body = await req.json<Rpc | Rpc[]>();
    const batch = Array.isArray(body) ? body : [body];
    if (!batch.length || batch.some((m) => !m || typeof m !== "object")) {
      return { status: 400, json: fail(null, -32600, "Неверный запрос JSON-RPC") };
    }
    const replies = (await Promise.all(batch.map((m) => answer(ctx, client, m)))).filter((r): r is object => r !== null);
    if (!replies.length) return { status: 202, body: Buffer.alloc(0) };
    return { json: Array.isArray(body) ? replies : replies[0] };
  };
  return [
    ...CLIENTS.flatMap((client) => [
      route("POST", "api", client.path, handle(client)),
      // Поток событий от сервера к клиенту не нужен: инструмент отвечает сразу
      route("GET", "api", client.path, () => {
        throw new HttpError(405, "Только POST");
      }),
    ]),
    route("GET", "api", "/.well-known/openai-apps-challenge", () => {
      return { headers: { "Content-Type": "text/plain; charset=utf-8" }, body: Buffer.from(APPS_CHALLENGE) };
    }),
  ];
}
