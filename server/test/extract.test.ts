import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { deflateRawSync } from "node:zlib";

import { docxText, extractText, kindOf, zipEntry, type Runner } from "../src/extract.ts";
import { internalKey } from "../src/telegram.ts";
import { startServer, TOKEN, type TestServer } from "./helpers.ts";

/** Минимальный zip: файлы со сжатием deflate, как у настоящего .docx. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.from(content, "utf8");
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const DOCX = zip({
  "[Content_Types].xml": "<Types/>",
  "word/document.xml":
    '<?xml version="1.0"?><w:document><w:body>' +
    "<w:p><w:r><w:t>Требуется повар в цех</w:t></w:r></w:p>" +
    "<w:p><w:r><w:t>Зарплата 25 000 ₸ за смену</w:t></w:r><w:r><w:br/><w:t>График 2/2 &amp; 5/2</w:t></w:r></w:p>" +
    "<w:p><w:r><w:t>Адрес:</w:t><w:tab/><w:t>ул. Абая, 10</w:t></w:r></w:p>" +
    "</w:body></w:document>",
});
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const PDF = Buffer.from("%PDF-1.7\n...");

test("вид файла по первым байтам, текст — по типу", () => {
  assert.equal(kindOf(PDF, "application/octet-stream"), "pdf");
  assert.equal(kindOf(DOCX), "docx");
  assert.equal(kindOf(PNG), "image");
  assert.equal(kindOf(JPEG, "image/jpeg"), "image");
  assert.equal(kindOf(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image");
  assert.equal(kindOf(Buffer.from("Требуется повар"), "text/plain; charset=utf-8"), "text");
  assert.equal(kindOf(Buffer.from("Требуется повар"), "", "вакансия.txt"), "text");
  assert.equal(kindOf(Buffer.from("MZ\x90\0"), "application/x-msdownload"), null);
});

test("Word: абзацы, переносы и табуляция становятся строками, разметка уходит", async () => {
  assert.equal(docxText(DOCX), "Требуется повар в цех\nЗарплата 25 000 ₸ за смену\nГрафик 2/2 & 5/2\nАдрес:\tул. Абая, 10\n");
  assert.equal(zipEntry(DOCX, "word/nothing.xml"), null);
  assert.equal(zipEntry(Buffer.from("не zip"), "word/document.xml"), null);
  await assert.rejects(extractText(zip({ "a.txt": "x" }), "docx"), /Word/);
});

test("фото: tesseract с русским, казахским и английским; пустой результат — понятная ошибка", async () => {
  const calls: { cmd: string; args: string[]; size: number }[] = [];
  const run: Runner = async (cmd, args, input) => {
    calls.push({ cmd, args, size: input?.length ?? 0 });
    return Buffer.from("ТРЕБУЕТСЯ   ОФИЦИАНТ\r\n\r\n\r\n\r\nЗарплата от 200 000 тг\f");
  };
  assert.equal(await extractText(PNG, "image", run), "ТРЕБУЕТСЯ ОФИЦИАНТ\n\nЗарплата от 200 000 тг");
  assert.deepEqual(calls[0], { cmd: "tesseract", args: ["stdin", "stdout", "-l", "rus+kaz+eng"], size: PNG.length });
  await assert.rejects(extractText(PNG, "image", async () => Buffer.from(" | . \n")), /фото/);
});

test("PDF: текстовый слой через pdftotext, скан без текста — страницы в картинки и распознавание", async () => {
  const calls: string[] = [];
  const withText: Runner = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    return Buffer.from("Вакансия: бариста\nКофейня «Зерно», Астана");
  };
  assert.equal(await extractText(PDF, "pdf", withText), "Вакансия: бариста\nКофейня «Зерно», Астана");
  assert.deepEqual(calls, ["pdftotext -enc UTF-8 -l 3 - -"]);

  const steps: string[] = [];
  const scan: Runner = async (cmd, args) => {
    steps.push(cmd);
    if (cmd === "pdftotext") return Buffer.from("\f");
    if (cmd === "pdftoppm") {
      const prefix = args.at(-1)!;
      writeFileSync(`${prefix}-1.png`, PNG);
      writeFileSync(`${prefix}-2.png`, PNG);
      return Buffer.alloc(0);
    }
    return Buffer.from(`Страница ${steps.filter((s) => s === "tesseract").length}: требуется продавец`);
  };
  assert.equal(await extractText(PDF, "pdf", scan), "Страница 1: требуется продавец\n\nСтраница 2: требуется продавец");
  assert.deepEqual(steps, ["pdftotext", "pdftoppm", "tesseract", "tesseract"]);
});

const started: TestServer[] = [];
after(async () => {
  for (const s of started) await s.close().catch(() => undefined);
});

test("форма на сайте: файл телом запроса, Word и текст читаются, чужой файл — 422 с подсказкой", async () => {
  const s = await startServer();
  started.push(s);
  const r = await s.call("POST", "/extract", { headers: { "content-type": "application/octet-stream" }, body: DOCX });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.kind, "docx");
  assert.match(r.json.text, /^Требуется повар в цех\nЗарплата 25 000 ₸ за смену/);

  const txt = await s.call("POST", "/extract", { headers: { "content-type": "text/plain" }, body: Buffer.from("Нужен курьер, 300 000 тг, Алматы") });
  assert.equal(txt.json.text, "Нужен курьер, 300 000 тг, Алматы");

  const exe = await s.call("POST", "/extract", { headers: { "content-type": "application/x-msdownload" }, body: Buffer.from("MZ\x90\0") });
  assert.equal(exe.status, 422);
  assert.match(exe.json.error, /PDF, Word/);
  assert.equal((await s.call("POST", "/extract", { headers: { "content-type": "text/plain" }, body: Buffer.alloc(0) })).status, 400);
});

test("бот: передаёт file_id с внутренним ключом, сервер скачивает файл из Telegram", async () => {
  const s = await startServer();
  started.push(s);
  s.files.set("doc-file-id-123", DOCX);
  const key = { authorization: `Bearer ${internalKey(TOKEN)}` };
  assert.equal((await s.call("POST", "/internal/extract", { body: { file_id: "doc-file-id-123" } })).status, 403);
  const r = await s.call("POST", "/internal/extract", { headers: key, body: { file_id: "doc-file-id-123", name: "vakansiya.docx" } });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.text, /Адрес: ул\. Абая, 10/);
  const missing = await s.call("POST", "/internal/extract", { headers: key, body: { file_id: "no-such-file-1" } });
  assert.equal(missing.status, 422);
  assert.match(missing.json.error, /ещё раз/);
  assert.equal((await s.call("POST", "/internal/extract", { headers: key, body: {} })).status, 400);
});
