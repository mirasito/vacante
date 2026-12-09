// Служба vacante-wa (systemd-юнит server/deploy/vacante-wa.service): WhatsApp Мираса для сервера vacante.
// Слушает только 127.0.0.1, с ней говорит один сервер vacante-api по общему ключу WA_KEY:
//   GET  /status — состояние, ограничение номера, квота новых чатов;
//   POST /pair   — начать привязку (QR-коды уходят серверу событиями);
//   POST /send   — отправить текст { phone, text, first };
//   POST /logout — отвязать устройство.
// События (QR, состояние, сообщения из чатов с работодателями) служба отправляет серверу на
// /internal/wa/event, список номеров этих чатов берёт у него же (/internal/wa/allow) раз в минуту.
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { normalizePhone } from "./messages.ts";
import { WaClient, WaError, type WaEvent } from "./wa.ts";

const KEY = process.env.WA_KEY ?? "";
if (!/^[0-9a-f]{64}$/.test(KEY)) throw new Error("Нет WA_KEY: без него служба не знает, кому верить");
const DIR = process.env.WA_DIR ?? "./data";
const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 8091);
const API = (process.env.API_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
const auth = { authorization: `Bearer ${KEY}`, "content-type": "application/json" };

/** События для сервера: по порядку, с повтором, пока сервер не ответит (он мог перезапускаться). */
const pending: WaEvent[] = [];
let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (pending.length) {
      const ev = pending[0]!;
      const res = await fetch(`${API}/internal/wa/event`, { method: "POST", headers: auth, body: JSON.stringify(ev), signal: AbortSignal.timeout(15_000) })
        .catch(() => null);
      if (res && res.status >= 400 && res.status < 500) {
        console.warn(`whatsapp: сервер не принял событие ${ev.type}: ${res.status}`);
        pending.shift();
        continue;
      }
      if (!res || !res.ok) {
        setTimeout(() => void flush(), 5_000).unref();
        return;
      }
      pending.shift();
    }
  } finally {
    flushing = false;
  }
}
function emit(ev: WaEvent) {
  // QR-коды старше следующего не нужны; очередь не растёт без конца, пока сервер лежит
  if (ev.type === "qr") for (let i = pending.length - 1; i >= 0; i--) if (pending[i]!.type === "qr") pending.splice(i, 1);
  if (pending.length >= 1000) pending.shift();
  pending.push(ev);
  void flush();
}

const wa = new WaClient({ dir: DIR, emit });

async function refreshAllow() {
  try {
    const res = await fetch(`${API}/internal/wa/allow`, { headers: auth, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
    const data = (await res.json()) as { phones?: unknown };
    const phones = Array.isArray(data.phones) ? data.phones.map((p) => normalizePhone(String(p))).filter((p): p is string => !!p) : [];
    wa.allow = new Set(phones);
    return true;
  } catch (err) {
    console.warn(`whatsapp: список чатов не обновился: ${(err as Error).message}`);
    return false;
  }
}

function sameKey(header: string | undefined) {
  const given = Buffer.from(/^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "");
  const want = Buffer.from(KEY);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64_000) throw new WaError("failed", "слишком большой запрос");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function status() {
  return {
    state: wa.state,
    reason: wa.reason,
    since: wa.since,
    me: wa.me,
    restricted: wa.restricted,
    quota: wa.quota,
    chats: wa.allow.size,
  };
}

const server = createServer(async (req, res) => {
  try {
    if (req.url === "/health") return reply(res, 200, { ok: true });
    if (!sameKey(req.headers.authorization)) return reply(res, 403, { error: "Нет доступа" });
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/status") return reply(res, 200, status());
    if (req.method === "POST" && path === "/pair") {
      await wa.pair();
      return reply(res, 200, status());
    }
    if (req.method === "POST" && path === "/logout") {
      await wa.logout();
      return reply(res, 200, status());
    }
    if (req.method === "POST" && path === "/limits") {
      await wa.refreshLimits();
      return reply(res, 200, status());
    }
    if (req.method === "POST" && path === "/send") {
      const b = await body(req);
      const phone = normalizePhone(String(b.phone ?? ""));
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!phone || !text || text.length > 4000) return reply(res, 400, { error: "Нужны номер и текст до 4000 знаков" });
      const sent = await wa.send(phone, text, b.first === true);
      return reply(res, 200, sent);
    }
    return reply(res, 404, { error: "Нет такого адреса" });
  } catch (err) {
    if (err instanceof WaError) return reply(res, err.code === "not_connected" ? 503 : 409, { error: err.code, message: err.message });
    console.error(`whatsapp: ${(err as Error).message}`);
    return reply(res, 500, { error: "failed", message: "ошибка службы" });
  }
});

server.listen(PORT, HOST, () => console.log(`vacante-wa слушает ${HOST}:${PORT}`));

// Сначала список чатов, потом соединение: иначе первые сообщения после запуска пропустим
for (let i = 0; i < 30 && !(await refreshAllow()); i++) await new Promise((r) => setTimeout(r, 2_000));
setInterval(() => void refreshAllow(), 60_000).unref();
// Ограничение и квоту WhatsApp иногда меняет без уведомления: перепроверяем раз в полчаса
setInterval(() => void wa.refreshLimits(), 30 * 60_000).unref();
await wa.start();

function stop() {
  wa.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
