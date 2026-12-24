// Приложение vacante для ChatGPT, Claude и Gemini (server/src/chatgpt-app.ts): MCP по JSON-RPC на /mcp, /mcp/claude, /mcp/gemini.
import assert from "node:assert/strict";
import { test } from "node:test";

import { APPS_CHALLENGE, search, stems, unpaidOrder } from "../src/chatgpt-app.ts";
import { startServer } from "./helpers.ts";

const FEED = {
  city: "astana",
  vacancies: [
    { id: "tg-1", title: "Грузчик", employer: "ТОО Склад", pay: "15 000 ₸ за смену", posted_at: "2026-12-22T05:00:00+00:00", shift: "shift", contact: ["phone"] },
    { id: "tg-2", title: "Повар", employer: "Кафе Арман", pay: "250 000 ₸", schedule: "5/2", posted_at: "2026-12-21T05:00:00+00:00" },
    { id: "hh-3", title: "Помощник повара", text: "Помогать повару на кухне", posted_at: "2026-12-22T06:00:00+00:00" },
    { id: "tg-4", title: "Разнорабочий", text: "Нужны грузчики на разгрузку фур", posted_at: "2026-12-20T05:00:00+00:00", shift: "part" },
  ],
};

async function server(file = "/app/data/astana/search.json") {
  const fetched: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    fetched.push(String(url));
    return String(url).endsWith(file)
      ? new Response(JSON.stringify(FEED))
      : new Response("Not Found", { status: 404 });
  }) as typeof fetch;
  const s = await startServer({ fetch: fetchImpl });
  const rpc = (body: unknown) => s.call("POST", "/mcp", { body });
  return { s, fetched, rpc };
}

test("stems: окончания не мешают найти профессию", () => {
  assert.deepEqual(stems("Грузчики, поваром"), ["грузчи", "повар"]);
  assert.deepEqual(stems("ночные смены"), ["ночн", "смен"]);
});

test("search: слово в названии выше слова в тексте, фильтр смен, ссылка с меткой", () => {
  const found = search(FEED.vacancies, { query: "повар" }, "https://vacante.kz", "chatgpt_app");
  assert.deepEqual(found.map((f) => f.title), ["Повар", "Помощник повара"]);
  assert.equal(found[0]!.url, "https://vacante.kz/v/tg-2/?utm_source=chatgpt_app");
  const shifts = search(FEED.vacancies, { query: "грузчик", shiftsOnly: true }, "https://vacante.kz", "chatgpt_app");
  assert.deepEqual(shifts.map((f) => f.title), ["Грузчик", "Разнорабочий"]);
  assert.equal(search(FEED.vacancies, { limit: 2 }, "https://vacante.kz", "chatgpt_app").length, 2);
});

test("unpaidOrder: «Про» не поднимает вакансию в ответах помощников", () => {
  const v = (id: string, day: number, top = false) => ({ id, title: "Повар", posted_at: `2026-12-${day}T05:00:00+00:00`, top });
  const items = unpaidOrder([v("pro", 15, true), v("a", 22), v("b", 16), v("c", 14)]);
  assert.deepEqual(items.map((x) => x.id), ["a", "b", "pro", "c"]);
  assert.match(search(items, { query: "повар" }, "https://vacante.kz", "claude_app")[0]!.url, /\/v\/a\//);
  assert.deepEqual(unpaidOrder([v("old", 10, true), v("a", 22)]).map((x) => x.id), ["a", "old"]);
});

test("MCP: initialize, список инструментов, поиск, уведомление и ошибки", async () => {
  const { s, fetched, rpc } = await server();
  try {
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.protocolVersion, "2025-06-18");
    assert.ok(init.json.result.capabilities.tools);

    const note = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(note.status, 202);
    assert.equal(note.text, "");

    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tool = list.json.result.tools[0];
    assert.equal(tool.name, "search_vacancies");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.ok(tool.inputSchema.properties.city.enum.includes("astana"));

    const call = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "astana", query: "грузчик" } } });
    const result = call.json.result;
    assert.equal(result.structuredContent.vacancies.length, 2);
    assert.match(result.content[0].text, /^Вакансии на vacante\.kz, Астана, «грузчик»:/);
    assert.match(result.content[0].text, /1\. Грузчик — ТОО Склад, 15 000 ₸ за смену, опубликована 22\.12\. Контакты работодателя: https:\/\/vacante\.kz\/v\/tg-1\/\?utm_source=chatgpt_app/);
    // Вторая выдача по тому же городу — из памяти, без нового запроса ленты
    await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "astana" } } });
    assert.equal(fetched.length, 1);

    const empty = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "taraz", query: "повар" } } });
    assert.match(empty.json.result.content[0].text, /нет вакансий по запросу «повар»/);

    const city = await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "moscow" } } });
    assert.equal(city.json.result.isError, true);

    const unknown = await rpc({ jsonrpc: "2.0", id: 7, method: "resources/list" });
    assert.equal(unknown.json.error.code, -32601);

    const batch = await rpc([{ jsonrpc: "2.0", id: 8, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }]);
    assert.deepEqual(batch.json, [{ jsonrpc: "2.0", id: 8, result: {} }]);

    assert.equal((await s.call("GET", "/mcp")).status, 405);
    // Подтверждение домена для OpenAI: ровно строка из кабинета, без JSON и переводов строк
    const challenge = await s.call("GET", "/.well-known/openai-apps-challenge");
    assert.equal(challenge.status, 200);
    assert.equal(challenge.text, APPS_CHALLENGE);
    // Только API: на страницах профиля инструмента нет
    const profile = await s.call("POST", "/mcp", { host: "p.vacante.kz", body: { jsonrpc: "2.0", id: 9, method: "ping" } });
    assert.ok(profile.status >= 400);
  } finally {
    await s.close();
  }
});

test("MCP: нет файла всего города — ищем по первой странице ленты", async () => {
  const { s, fetched, rpc } = await server("/app/data/astana.json");
  try {
    const call = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "astana", query: "грузчик" } } });
    assert.equal(call.json.result.structuredContent.vacancies.length, 2);
    assert.deepEqual(fetched.map((u) => new URL(u).pathname), ["/app/data/astana/search.json", "/app/data/astana.json"]);
  } finally {
    await s.close();
  }
});

test("MCP для Claude и Gemini: свой адрес, метка claude_app, описание без указаний модели", async () => {
  const { s, rpc } = await server();
  const claude = (body: unknown) => s.call("POST", "/mcp/claude", { body });
  try {
    // У ChatGPT описание прежнее: оно на проверке в OpenAI, менять его нельзя
    const chatgpt = (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json.result.tools[0];
    assert.match(chatgpt.description, /^Свежие вакансии рабочих профессий/);
    assert.ok((await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} })).json.result.instructions);

    const init = await claude({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    assert.equal(init.json.result.protocolVersion, "2025-06-18");
    assert.equal(init.json.result.instructions, undefined);
    const tool = (await claude({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json.result.tools[0];
    assert.equal(tool.name, "search_vacancies");
    assert.equal(tool.title, "Search vacancies in Kazakhstan");
    assert.equal(tool.annotations.title, tool.title);
    assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint], [true, false]);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), Object.keys(chatgpt.inputSchema.properties));
    assert.deepEqual(tool.inputSchema.required, ["city"]);

    const call = await claude({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "astana", query: "грузчик" } } });
    const text = JSON.stringify(call.json.result);
    assert.match(text, /v\/tg-1\/\?utm_source=claude_app/);
    assert.ok(!text.includes("chatgpt_app"));
    assert.equal((await s.call("GET", "/mcp/claude")).status, 405);

    // Gemini: то же описание, своя метка
    const gemini = await s.call("POST", "/mcp/gemini", { body: { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "search_vacancies", arguments: { city: "astana" } } } });
    assert.ok(gemini.json.result.structuredContent.vacancies.every((v: { url: string }) => v.url.endsWith("utm_source=gemini_app")));
  } finally {
    await s.close();
  }
});
