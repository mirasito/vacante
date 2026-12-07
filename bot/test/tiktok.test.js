import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { stateSig, tiktokCallback, validState } from "../src/tiktok.js";

function testDB() {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), "utf8"));
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    run: async () => (db.prepare(sql).run(...args), { success: true }),
  });
  return { raw: db, prepare: (sql) => statement(sql) };
}

const env = (DB) => ({ DB, TIKTOK_CLIENT_KEY: "KEY", TIKTOK_CLIENT_SECRET: "SECRET" });
const req = (query) => new Request(`https://vacante-bot.vacante-kz.workers.dev/tiktok/callback?${new URLSearchParams(query)}`);

test("подпись state совпадает с send_tiktok.py", async () => {
  // то же значение даёт connect_url("KEY", "SECRET", 1796630000) в cartoons/40-kanalov/send_tiktok.py
  assert.equal(await stateSig("SECRET", "1796630000"), "d12d902d82219a924786da7c39b5c36860f77797187e0e740aa4405b059a4369");
  const now = 1796630000;
  const sig = await stateSig("SECRET", String(now));
  assert.equal(await validState("SECRET", `${now}.${sig}`, now + 60), true);
  assert.equal(await validState("SECRET", `${now}.${sig}`, now + 2 * 3600), false, "старая ссылка");
  assert.equal(await validState("OTHER", `${now}.${sig}`, now), false, "чужой секрет");
  assert.equal(await validState("SECRET", "garbage", now), false);
});

test("callback меняет код на токены и сохраняет их", async () => {
  const DB = testDB();
  const ts = Math.floor(Date.now() / 1000);
  const state = `${ts}.${await stateSig("SECRET", String(ts))}`;
  let sent;
  const fetcher = async (url, init) => {
    sent = { url, body: Object.fromEntries(init.body) };
    return Response.json({ access_token: "act", refresh_token: "rft", open_id: "oid", scope: "user.info.basic,video.upload", expires_in: 7200, refresh_expires_in: 15552000 });
  };
  const r = await tiktokCallback(req({ code: "abc", state }), env(DB), fetcher);
  assert.equal(r.status, 200);
  assert.equal(sent.url, "https://open.tiktokapis.com/v2/oauth/token/");
  assert.equal(sent.body.code, "abc");
  assert.equal(sent.body.redirect_uri, "https://vacante-bot.vacante-kz.workers.dev/tiktok/callback");
  const row = DB.raw.prepare("SELECT * FROM tiktok_auth").get();
  assert.equal(row.refresh_token, "rft");
  assert.equal(row.open_id, "oid");
  // повторное подключение перезаписывает ту же строку
  await tiktokCallback(req({ code: "def", state }), env(DB), async () => Response.json({ access_token: "a2", refresh_token: "r2", scope: "video.upload", expires_in: 1, refresh_expires_in: 1 }));
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM tiktok_auth").get().n, 1);
  assert.equal(DB.raw.prepare("SELECT refresh_token FROM tiktok_auth").get().refresh_token, "r2");
});

test("callback без верной подписи и без ключей не ходит в TikTok", async () => {
  const DB = testDB();
  const fetcher = async () => assert.fail("не должен звать TikTok");
  assert.equal((await tiktokCallback(req({ code: "abc", state: "1.2" }), env(DB), fetcher)).status, 403);
  assert.equal((await tiktokCallback(req({ code: "abc", state: "x" }), { DB }, fetcher)).status, 503);
  assert.equal((await tiktokCallback(req({ error: "access_denied", state: "x" }), env(DB), fetcher)).status, 400);
});
