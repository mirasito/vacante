// Обработчик всех запросов сервера. Caddy принимает HTTPS для api.vacante.kz и p.vacante.kz
// и передаёт запросы сюда, а здесь по имени хоста решаем, какой это сайт.
import { recentLogins } from "./admin-logins.ts";
import { recentReports, setReportStatus } from "./reports.ts";
import { extractRoutes } from "./extract.ts";
import { adminGuard } from "./auth.ts";
import type { IncomingMessage, ServerResponse } from "node:http";

import { hostOf, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import { HttpError, makeRequest, route, send, type Reply, type Request, type Route, type Site } from "./http.ts";
import { internalRoutes } from "./internal.ts";
import { meRoutes } from "./me.ts";
import { olxHourlyRoutes } from "./olx-hourly.ts";
import { olxImportRoutes } from "./olx-import.ts";
import { adminSeekerRoutes } from "./admin-seekers.ts";
import { crmRoutes } from "./crm.ts";
import { funnelRoutes } from "./funnel.ts";
import { surveyRoutes } from "./survey.ts";
import { usageRoutes } from "./usage.ts";
import { noticeRoutes } from "./notices.ts";
import { goRoutes } from "./go.ts";
import { businessRoutes, createBusiness } from "./business.ts";
import { chatgptAppRoutes } from "./chatgpt-app.ts";
import { botChatRoutes, createBotChats, type BotChats } from "./botchats.ts";
import { createVoice, type Voice } from "./voice.ts";
import { createWhatsApp, httpWaService, waKey, whatsappRoutes, type WaService, type WhatsApp } from "./whatsapp.ts";
import { createCrmBot, type CrmBot } from "./crm-bot.ts";
import { olxRoutes } from "./olx.ts";
import { cabinetRoutes } from "./cabinet-auth.ts";
import { pageRoutes } from "./page.ts";
import { v2Routes } from "./v2.ts";
import { verifyInitData, verifySession, type Bot, type InitData } from "./telegram.ts";

export interface Deps {
  config: Config;
  db: Db;
  bot: Bot;
  now?: () => number;
  /** Работа после ответа на запрос (скачать кружок из Telegram). Тесты её дожидаются. */
  background?: (task: Promise<unknown>) => void;
  /** Запросы наружу, кроме Bot API: исходный пост на t.me в момент отклика. */
  fetch?: typeof fetch;
  /** Служба WhatsApp vacante-wa (server/wa); в тестах — заглушка. */
  wa?: WaService;
}

export interface Ctx extends Deps {
  now: () => number;
  background: (task: Promise<unknown>) => void;
  fetch: typeof fetch;
  /** Кто открыл Mini App: подпись Telegram в заголовке Authorization: tma <initData> или ключ входа с сайта: session <ключ>. */
  auth(req: Request): InitData;
  /** Профиль работодателя в боте (/company), CRM работодателей. */
  crmBot?: CrmBot;
  /** Чаты @manager_vacante через Telegram Business (server/src/business.ts). */
  business?: ReturnType<typeof createBusiness>;
  /** Переписка бота с работодателями и ответы менеджера им (server/src/botchats.ts). */
  botChats?: BotChats;
  /** WhatsApp Мираса: чаты с работодателями и очередь первых писем (server/src/whatsapp.ts). */
  whatsapp?: WhatsApp;
  /** Расшифровка голосовых из всех трёх чатов (server/src/voice.ts). */
  voice?: Voice;
}

export function createApp(deps: Deps) {
  const ctx: Ctx = {
    ...deps,
    now: deps.now ?? Date.now,
    background: deps.background ?? ((task) => void task.catch((err) => console.error(err))),
    fetch: deps.fetch ?? fetch,
    auth(req) {
      const header = req.header("authorization") ?? "";
      if (header.startsWith("session ")) {
        // Сайт вне Telegram: ключ входа, который выдал бот (bot/src/login.js), живёт 30 дней
        const user = verifySession(header.slice(8), deps.config.botToken, ctx.now());
        if (!user) throw new HttpError(401, "Нужен вход через Telegram");
        return { user, authDate: Math.floor(ctx.now() / 1000) };
      }
      const raw = header.startsWith("tma ") ? header.slice(4) : "";
      const data = raw ? verifyInitData(raw, deps.config.botToken, ctx.now()) : null;
      if (!data) throw new HttpError(401, "Нужен вход через Telegram");
      return data;
    },
  };
  ctx.voice = createVoice(ctx);
  ctx.crmBot = createCrmBot(ctx);
  ctx.business = createBusiness(ctx);
  ctx.botChats = createBotChats(ctx);
  ctx.whatsapp = createWhatsApp(ctx, deps.wa ?? httpWaService(deps.config.waUrl, waKey(deps.config.botToken)));
  const routes = buildRoutes(ctx);
  const apiHost = hostOf(deps.config.apiOrigin);
  const profileHost = hostOf(deps.config.profileOrigin);
  const origins = new Set(deps.config.appOrigins);

  const handle = async (raw: IncomingMessage, res: ServerResponse) => {
    const host = (raw.headers.host ?? "").toLowerCase();
    const site: Site | undefined =
      host === apiHost || /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "api" : host === profileHost ? "profile" : undefined;
    const origin = raw.headers.origin;
    const cors: Record<string, string> =
      site === "api" && origin && origins.has(origin)
        ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
        : {};
    try {
      if (!site) throw new HttpError(404, "Неизвестный адрес");
      // Адрес вида «//» или «//x:99999999/» new URL не разбирает: раньше исключение вылетало
      // до try и роняло весь процесс, теперь это обычный ответ 400
      let url: URL;
      try {
        url = new URL(raw.url ?? "/", "http://local");
      } catch {
        throw new HttpError(400, "Неверный адрес");
      }
      if (raw.method === "OPTIONS") {
        return send(res, {
          status: 204,
          headers: {
            ...cors,
            "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
            "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Vacante-Beta",
            "Access-Control-Max-Age": "86400",
          },
        });
      }
      const { handler, params } = match(routes, raw.method ?? "GET", site, url.pathname);
      const reply = await handler(makeRequest(raw, site, params, url));
      send(res, withHeaders(reply, site, cors));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err instanceof Error ? err.stack : err);
      const message = err instanceof HttpError ? err.message : "Ошибка сервера";
      send(res, { status, json: { error: message }, headers: { ...cors, "Cache-Control": "no-store" } });
    }
  };
  // Последняя страховка: ни один запрос не должен уронить процесс необработанным отказом промиса
  const app = (raw: IncomingMessage, res: ServerResponse) => {
    handle(raw, res).catch((err) => {
      console.error(err instanceof Error ? err.stack : err);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Ошибка сервера" }));
      } else {
        res.destroy();
      }
    });
  };
  // main.ts запускает по ним фоновые задачи (рассылка WhatsApp)
  return Object.assign(app, { ctx });
}

function match(routes: Route[], method: string, site: Site, path: string) {
  let allowed = false;
  for (const r of routes) {
    if (r.site !== "any" && r.site !== site) continue;
    const m = r.pattern.exec(path);
    if (!m) continue;
    if (r.method !== method && !(r.method === "GET" && method === "HEAD")) {
      allowed = true;
      continue;
    }
    return { handler: r.handler, params: { ...m.groups } };
  }
  throw allowed ? new HttpError(405, "Метод не поддерживается") : new HttpError(404, "Не найдено");
}

function withHeaders(reply: Reply, site: Site, cors: Record<string, string>): Reply {
  const extra: Record<string, string | string[]> = { ...cors };
  if (!reply.headers?.["Cache-Control"]) extra["Cache-Control"] = "no-store";
  if (site === "profile") {
    // Страницы профиля не для поисковиков и не передают адрес дальше по ссылкам
    extra["X-Robots-Tag"] = "noindex, nofollow, noarchive";
    extra["Referrer-Policy"] = "no-referrer";
  }
  return { ...reply, headers: { ...extra, ...reply.headers } };
}

function buildRoutes(ctx: Ctx): Route[] {
  return [
    route("GET", "any", "/health", () => {
      ctx.db.prepare("SELECT 1").get();
      return { json: { ok: true, version: ctx.config.version } };
    }),
    // API не для поисковиков: роботы ходили по кнопкам «Позвонить» и «WhatsApp» (/go/…) и накручивали счётчик
    route("GET", "api", "/robots.txt", () => ({
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: Buffer.from("User-agent: *\nDisallow: /\n"),
    })),
    // Журнал попыток входа в админку (server/src/admin-logins.ts)
    route("GET", "api", "/admin/logins", (req) => {
      adminGuard(ctx)(req);
      return { json: { logins: recentLogins(ctx.db) } };
    }),
    // Жалобы соискателей на вакансии (server/src/reports.ts): список и отметка «Разобрано»
    route("GET", "api", "/admin/reports", (req) => {
      adminGuard(ctx)(req);
      return { json: { reports: recentReports(ctx.db) } };
    }),
    route("POST", "api", "/admin/reports/:id", async (req) => {
      adminGuard(ctx)(req);
      const id = Number(req.params.id);
      const body = ((await req.json<Record<string, unknown>>()) ?? {}) as Record<string, unknown>;
      if (body.status !== "new" && body.status !== "done") throw new HttpError(400, "status: new или done");
      if (!Number.isSafeInteger(id) || id <= 0 || !setReportStatus(ctx.db, id, body.status, ctx.now())) {
        throw new HttpError(404, "Нет такой жалобы");
      }
      return { json: { ok: true } };
    }),
    ...extractRoutes(ctx),
    ...meRoutes(ctx),
    ...v2Routes(ctx),
    ...internalRoutes(ctx),
    ...olxRoutes(ctx),
    ...olxImportRoutes(ctx),
    ...olxHourlyRoutes(ctx),
    ...crmRoutes(ctx),
    ...funnelRoutes(ctx),
    ...usageRoutes(ctx),
    ...noticeRoutes(ctx),
    ...surveyRoutes(ctx),
    ...adminSeekerRoutes(ctx),
    ...(ctx.business ? businessRoutes(ctx, ctx.business) : []),
    ...(ctx.whatsapp ? whatsappRoutes(ctx, ctx.whatsapp) : []),
    ...(ctx.botChats ? botChatRoutes(ctx, ctx.botChats) : []),
    ...goRoutes(ctx),
    // Приложение vacante для ChatGPT: MCP-сервер /mcp (server/src/chatgpt-app.ts)
    ...chatgptAppRoutes(ctx),
    ...cabinetRoutes(ctx),
    ...pageRoutes(ctx),
  ];
}
