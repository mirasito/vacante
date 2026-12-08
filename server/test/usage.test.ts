import assert from "node:assert/strict";
import { after, test } from "node:test";

import { usageTotals } from "../src/usage.ts";
import { AIGERIM, initDataFor, NOW, startServer, type TestServer } from "./helpers.ts";

const OTHER = { id: 7002, first_name: "Ерлан", language_code: "kk" };
const DAY = 86_400_000;

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

async function server() {
  let clock = NOW;
  const s = await startServer({ now: () => clock });
  started.push(s);
  const auth = (user: Record<string, unknown>) => ({ authorization: `tma ${initDataFor(user, clock / 1000 - 60)}` });
  return {
    s,
    tick: (ms: number) => void (clock += ms),
    send: (body: unknown, user?: Record<string, unknown>, ip = "10.0.0.1") =>
      s.call("POST", "/me/usage", { headers: { ...(user ? auth(user) : {}), "x-forwarded-for": ip }, body }),
    rows: () =>
      s.db
        .prepare("SELECT day, platform, feature, people, actions FROM app_usage ORDER BY day, platform, feature")
        .all()
        .map((r) => [r.day, r.platform, r.feature, r.people, r.actions]),
  };
}

test("функции приложения: люди и действия за день, о человеке ничего", async () => {
  const t = await server();
  const r = await t.send({ p: "tg", items: [{ f: "map", n: 1, first: true }, { f: "feed", n: 12, first: true }] }, AIGERIM);
  assert.equal(r.status, 204);
  // Тот же человек снова «первый раз» (второе устройство): людей не прибавляет, действия считаются
  await t.send({ p: "tg", items: [{ f: "map", n: 2, first: true }] }, AIGERIM);
  await t.send({ p: "tg", items: [{ f: "map", n: 1, first: true }] }, OTHER);
  // Без входа (браузер): считается по слову устройства
  await t.send({ p: "web", items: [{ f: "swipe", n: 3, first: true }] });
  assert.deepEqual(t.rows(), [
    ["2026-11-04", "tg", "feed", 1, 12],
    ["2026-11-04", "tg", "map", 2, 4],
    ["2026-11-04", "web", "swipe", 1, 3],
  ]);
  assert.equal(t.s.db.prepare("SELECT COUNT(*) AS n FROM seekers").get()!.n, 0);
});

test("неизвестные функции и числа не по формату отбрасываются, вид запуска обязателен", async () => {
  const t = await server();
  assert.equal((await t.send({ p: "pc", items: [] })).status, 400);
  assert.equal((await t.send({ p: "tg", items: "map" })).status, 400);
  await t.send({ p: "tg", items: [{ f: "hack", n: 5, first: true }, { f: "map", n: -1 }, { f: "details", n: 1e9 }, { f: "map", n: 7 }] });
  assert.deepEqual(t.rows(), [["2026-11-04", "tg", "details", 0, 500]]);
});

test("люди за период: прошлый раз в том же периоде вычитается, давний — нет", async () => {
  const t = await server();
  await t.send({ p: "tg", items: [{ f: "map", n: 1, first: true }] }, AIGERIM);
  t.tick(DAY);
  // Тот же человек назавтра (вчера уже был) и новый
  await t.send({ p: "tg", items: [{ f: "map", n: 1, first: true, gap: 1 }] }, AIGERIM);
  await t.send({ p: "web", items: [{ f: "map", n: 1, first: true, gap: 30 }] });
  const map = (from: string, to: string) => usageTotals(t.s.db, from, to).find((u) => u.feature === "map")!;
  assert.deepEqual(map("2026-11-04", "2026-11-05"), { feature: "map", people: 2, people_daily: 3, actions: 3 });
  // Только второй день: вчерашний раз в период не попал, человек считается
  assert.equal(map("2026-11-05", "2026-11-05").people, 2);
  assert.equal(usageTotals(t.s.db, "2026-11-04", "2026-11-05", "web").find((u) => u.feature === "map")!.people, 1);
});
