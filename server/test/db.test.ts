import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { migrate, MIGRATIONS, openDb } from "../src/db.ts";

const tables = (db: DatabaseSync) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
    (r) => r.name,
  );

test("миграции применяются один раз, база в режиме WAL", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-db-"));
  try {
    const file = join(dir, "vacante.db");
    const db = openDb(file);
    assert.deepEqual(migrate(db), []);
    db.close();
    const again = openDb(file);
    const names = (again.prepare("SELECT name FROM migrations").all() as { name: string }[]).map((r) => r.name);
    assert.ok(names.includes("0001_init.sql"));
    assert.equal((again.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("сломанная миграция откатывается целиком, прошлые остаются", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-mig-"));
  try {
    writeFileSync(join(dir, "0001_ok.sql"), "CREATE TABLE a (x INTEGER);");
    writeFileSync(join(dir, "0002_bad.sql"), "CREATE TABLE b (x INTEGER); INSERT INTO nope VALUES (1);");
    const db = new DatabaseSync(":memory:");
    assert.throws(() => migrate(db, dir), /0002_bad\.sql/);
    assert.deepEqual(tables(db), ["a", "migrations"]);
    const done = (db.prepare("SELECT name FROM migrations").all() as { name: string }[]).map((r) => r.name);
    assert.deepEqual(done, ["0001_ok.sql"]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("галочку превью, включённую до кружка в превью, снимает миграция 0008", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-mig-"));
  try {
    const all = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    for (const name of all.filter((f) => f < "0008")) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    const db = new DatabaseSync(":memory:");
    migrate(db, dir);
    db.prepare(
      "INSERT INTO seekers (id, first_name, consent_version, consent_at, preview_at) VALUES (1, 'Дана', 'v', '2026-11-04T23:00:00Z', '2026-11-04T23:00:00Z')",
    ).run();
    copyFileSync(join(MIGRATIONS, "0008_preview_video.sql"), join(dir, "0008_preview_video.sql"));
    assert.deepEqual(migrate(db, dir), ["0008_preview_video.sql"]);
    assert.equal((db.prepare("SELECT preview_at AS at FROM seekers WHERE id = 1").get() as { at: string | null }).at, null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("миграция 0020 проходит на базе с данными: счётчики воронки и соискатели на месте", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-mig-"));
  try {
    const all = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    for (const name of all.filter((f) => f < "0020")) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    const db = new DatabaseSync(":memory:");
    migrate(db, dir);
    db.prepare(
      "INSERT INTO funnel_counts (day, source, step, n) VALUES ('2026-11-15', 'tg', 'open', 7), ('2026-11-15', 'tg', 'profile_start', 3), ('2026-11-16', '', 'sent_plain', 1)",
    ).run();
    db.prepare(
      "INSERT INTO seekers (id, first_name, consent_version, consent_at, source) VALUES (1, 'Дана', 'v', '2026-11-15T10:00:00Z', 'tg')",
    ).run();
    const before = {
      counts: db.prepare("SELECT * FROM funnel_counts ORDER BY day, step").all().map((r) => ({ ...r })),
      seekers: db.prepare("SELECT * FROM seekers").all().map((r) => ({ ...r })),
      tables: tables(db),
    };
    assert.equal(before.counts.length, 3);
    copyFileSync(join(MIGRATIONS, "0020_funnel_period.sql"), join(dir, "0020_funnel_period.sql"));
    assert.deepEqual(migrate(db, dir), ["0020_funnel_period.sql"]);
    assert.deepEqual(db.prepare("SELECT * FROM funnel_counts ORDER BY day, step").all().map((r) => ({ ...r })), before.counts);
    assert.deepEqual(db.prepare("SELECT * FROM seekers").all().map((r) => ({ ...r })), before.seekers);
    // Только новые таблицы: существующие не перестраиваются
    assert.deepEqual(tables(db), [...before.tables, "funnel_form", "funnel_returns"].sort());
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("миграция 0024 проходит на базе с данными: счётчик кнопок связи на месте, новый вид нажатия таблицу не ломает", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-mig-"));
  try {
    const all = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    for (const name of all.filter((f) => f < "0024")) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    const db = new DatabaseSync(":memory:");
    migrate(db, dir);
    db.prepare(
      "INSERT INTO contact_clicks (day, source, kind, n) VALUES ('2026-11-25', 'web', 'wa', 7), ('2026-11-25', 'web', 'robot', 3), ('2026-11-26', 'tg', 'miss', 1)",
    ).run();
    const before = {
      clicks: db.prepare("SELECT * FROM contact_clicks ORDER BY day, kind").all().map((r) => ({ ...r })),
      tables: tables(db),
    };
    copyFileSync(join(MIGRATIONS, "0024_vacancy_clicks.sql"), join(dir, "0024_vacancy_clicks.sql"));
    assert.deepEqual(migrate(db, dir), ["0024_vacancy_clicks.sql"]);
    assert.deepEqual(db.prepare("SELECT * FROM contact_clicks ORDER BY day, kind").all().map((r) => ({ ...r })), before.clicks);
    // Только новая таблица: существующие не перестраиваются
    assert.deepEqual(tables(db), [...before.tables, "vacancy_clicks"].sort());
    // Метки по умолчанию пустые; на виде нет CHECK, чтобы новый вид не требовал пересборки таблицы
    db.prepare("INSERT INTO vacancy_clicks (day, vacancy_id, kind, n) VALUES ('2026-11-27', 'hh-1', 'hh', 1), ('2026-11-27', 'hh-1', 'new_kind', 2)").run();
    assert.deepEqual(
      db.prepare("SELECT * FROM vacancy_clicks ORDER BY kind").all().map((r) => ({ ...r })),
      [
        { day: "2026-11-27", vacancy_id: "hh-1", kind: "hh", via: "", source: "", n: 1 },
        { day: "2026-11-27", vacancy_id: "hh-1", kind: "new_kind", via: "", source: "", n: 2 },
      ],
    );
    // Одна строка на день, вакансию, вид, источник визита и место кнопки
    assert.throws(() => db.prepare("INSERT INTO vacancy_clicks (day, vacancy_id, kind) VALUES ('2026-11-27', 'hh-1', 'hh')").run(), /UNIQUE/);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("миграция 0027 проходит на базе с данными: напоминания на месте со связями, новый вид contact_check пишется", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-mig-"));
  try {
    const all = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    for (const name of all.filter((f) => f < "0027")) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, dir);
    const at = "2026-12-01T06:00:00Z";
    db.prepare("INSERT INTO seekers (id, first_name, consent_version, consent_at) VALUES (7001, 'Айгерим', '2026-11-04.2', ?)").run(at);
    db.prepare(
      "INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at) VALUES (1, 7001, 'almatyrabota1-1', 'Бариста', ?, ?)",
    ).run(at, at);
    db.prepare(
      `INSERT INTO reminders (id, seeker_id, application_id, kind, key, due_at, status, created_at, updated_at)
       VALUES (5, 7001, 1, 'status_check', 'status_check:1:sent', ?, 'sent', ?, ?), (6, 7001, NULL, 'custom', NULL, ?, 'waiting', ?, ?)`,
    ).run(at, at, at, at, at, at);
    const before = db.prepare("SELECT * FROM reminders ORDER BY id").all().map((r) => ({ ...r }));
    copyFileSync(join(MIGRATIONS, "0027_contact_check.sql"), join(dir, "0027_contact_check.sql"));
    assert.deepEqual(migrate(db, dir), ["0027_contact_check.sql"]);
    assert.deepEqual(db.prepare("SELECT * FROM reminders ORDER BY id").all().map((r) => ({ ...r })), before);
    db.prepare(
      `INSERT INTO reminders (seeker_id, application_id, kind, key, due_at, created_at, updated_at)
       VALUES (7001, 1, 'contact_check', 'contact_check:1:x', ?, ?, ?)`,
    ).run(at, at, at);
    assert.throws(
      () => db.prepare("INSERT INTO reminders (seeker_id, kind, due_at, created_at, updated_at) VALUES (7001, 'nope', ?, ?, ?)").run(at, at, at),
      /CHECK/,
    );
    // Попытка отклика: способ из списка, остальное CHECK не пустит
    db.prepare("UPDATE applications SET tried_at = ?, tried_method = 'whatsapp' WHERE id = 1").run(at);
    assert.throws(() => db.prepare("UPDATE applications SET tried_method = 'sms' WHERE id = 1").run(), /CHECK/);
    // Связи и индексы пересозданной таблицы: удаление отклика стирает его напоминания
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'reminders' AND sql IS NOT NULL").all() as {
      name: string;
    }[]).map((r) => r.name).sort();
    assert.deepEqual(indexes, ["reminders_application", "reminders_due", "reminders_seeker"]);
    db.prepare("DELETE FROM applications WHERE id = 1").run();
    assert.deepEqual(db.prepare("SELECT id FROM reminders ORDER BY id").all().map((r) => ({ ...r })), [{ id: 6 }]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("миграция 0028 проходит на базе с данными: напоминания на месте, новый вид digest пишется", () => {
  const dir = mkdtempSync(join(tmpdir(), "vacante-mig-"));
  try {
    const all = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
    for (const name of all.filter((f) => f < "0028")) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, dir);
    const at = "2026-12-01T06:00:00Z";
    db.prepare("INSERT INTO seekers (id, first_name, consent_version, consent_at) VALUES (7001, 'Айгерим', '2026-11-04.2', ?)").run(at);
    db.prepare(
      "INSERT INTO applications (id, seeker_id, vacancy_id, title, created_at, updated_at) VALUES (1, 7001, 'almatyrabota1-1', 'Бариста', ?, ?)",
    ).run(at, at);
    db.prepare(
      `INSERT INTO reminders (id, seeker_id, application_id, kind, key, due_at, status, created_at, updated_at)
       VALUES (5, 7001, 1, 'contact_check', 'contact_check:1:x', ?, 'sent', ?, ?), (6, 7001, NULL, 'custom', NULL, ?, 'waiting', ?, ?)`,
    ).run(at, at, at, at, at, at);
    const before = db.prepare("SELECT * FROM reminders ORDER BY id").all().map((r) => ({ ...r }));
    copyFileSync(join(MIGRATIONS, "0028_digest.sql"), join(dir, "0028_digest.sql"));
    assert.deepEqual(migrate(db, dir), ["0028_digest.sql"]);
    assert.deepEqual(db.prepare("SELECT * FROM reminders ORDER BY id").all().map((r) => ({ ...r })), before);
    db.prepare(
      `INSERT INTO reminders (seeker_id, kind, key, due_at, created_at, updated_at) VALUES (7001, 'digest', 'digest:2026-12-01', ?, ?, ?)`,
    ).run(at, at, at);
    assert.throws(
      () => db.prepare("INSERT INTO reminders (seeker_id, kind, due_at, created_at, updated_at) VALUES (7001, 'nope', ?, ?, ?)").run(at, at, at),
      /CHECK/,
    );
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'reminders' AND sql IS NOT NULL").all() as {
      name: string;
    }[]).map((r) => r.name).sort();
    assert.deepEqual(indexes, ["reminders_application", "reminders_due", "reminders_seeker"]);
    db.prepare("DELETE FROM applications WHERE id = 1").run();
    assert.deepEqual(db.prepare("SELECT id FROM reminders WHERE kind != 'digest' ORDER BY id").all().map((r) => ({ ...r })), [{ id: 6 }]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
