// Текст объявления из файла: PDF, Word (.docx), обычный текст или фото и скриншот (распознавание).
//
// Работодатель присылает боту файл или фото объявления, или загружает его в форму на сайте. Сервер
// достаёт из него текст, а бот и форма разбирают этот текст так же, как вставленный (bot/src/paste.js).
// PDF читает pdftotext (poppler-utils), скан без текстового слоя и фото — tesseract с русским,
// казахским и английским. Word — сам сервер: .docx это zip, текст лежит в word/document.xml.
// Файлы нигде не сохраняются: только в памяти и во временной папке на время разбора.
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

import type { Ctx } from "./app.ts";
import { clientIp } from "./admin-logins.ts";
import { internalGuard } from "./auth.ts";
import { HttpError, route, type Route } from "./http.ts";
import { RateLimit } from "./limits.ts";

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Столько знаков текста отдаём: анкета берёт до 1 000 в описание, остальное — для разбора полей. */
export const MAX_TEXT = 4000;
/** Страниц PDF, которые читаем: объявление умещается на одной-двух. */
const PDF_PAGES = 3;
const RUN_TIMEOUT_MS = 40_000;
const OCR_LANGS = "rus+kaz+eng";

export type FileKind = "pdf" | "docx" | "text" | "image";

/** Запуск внешней программы: в тестах подменяется. */
export type Runner = (cmd: string, args: string[], input?: Buffer) => Promise<Buffer>;

export class ExtractError extends Error {}

/** Вид файла по первым байтам, а если по ним не понять — по типу и имени. null — такой файл не читаем. */
export function kindOf(bytes: Buffer, mime = "", name = ""): FileKind | null {
  const head = bytes.subarray(0, 12);
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return "docx";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image";
  const type = mime.toLowerCase().split(";")[0]!.trim();
  const ext = name.toLowerCase().includes(".") ? name.toLowerCase().split(".").pop() : "";
  if (type === "text/plain" || ext === "txt") return "text";
  return null;
}

/** Текст объявления из файла. Бросает ExtractError с понятным человеку сообщением. */
export async function extractText(bytes: Buffer, kind: FileKind, run: Runner = runProgram): Promise<string> {
  let text: string;
  if (kind === "text") text = bytes.toString("utf8");
  else if (kind === "docx") text = docxText(bytes);
  else if (kind === "image") text = await ocr(bytes, run);
  else text = await pdfText(bytes, run);
  const clean = tidy(text);
  if (clean.replace(/[^\p{L}\p{N}]/gu, "").length < 10) {
    throw new ExtractError(kind === "image"
      ? "Не получилось прочитать текст на фото. Пришлите фото чётче или вставьте текст сообщением."
      : "В файле не нашлось текста. Вставьте текст вакансии сообщением.");
  }
  return clean.slice(0, MAX_TEXT);
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\f/g, "\n")
    .replace(/[\t  ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Распознавание тяжёлое: по одному за раз, чтобы десяток фото подряд не занял весь сервер
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

async function ocr(image: Buffer, run: Runner): Promise<string> {
  return oneAtATime(() => run("tesseract", ["stdin", "stdout", "-l", OCR_LANGS], image)).then((out) => out.toString("utf8"));
}

async function pdfText(pdf: Buffer, run: Runner): Promise<string> {
  const text = (await run("pdftotext", ["-enc", "UTF-8", "-l", String(PDF_PAGES), "-", "-"], pdf)).toString("utf8");
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length >= 10) return text;
  // Скан без текстового слоя: страницы в картинки и распознаём
  const dir = await mkdtemp(join(tmpdir(), "vacante-pdf-"));
  try {
    await writeFile(join(dir, "in.pdf"), pdf);
    await run("pdftoppm", ["-r", "200", "-png", "-f", "1", "-l", "2", join(dir, "in.pdf"), join(dir, "page")]);
    const pages = (await readdir(dir)).filter((f) => f.startsWith("page") && f.endsWith(".png")).sort();
    const parts: string[] = [];
    for (const page of pages) parts.push(await ocr(await readFile(join(dir, page)), run));
    return parts.join("\n\n");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Текст из .docx без сторонних программ: находим word/document.xml в zip и снимаем разметку. */
export function docxText(zip: Buffer): string {
  const xml = zipEntry(zip, "word/document.xml");
  if (!xml) throw new ExtractError("Не получилось открыть файл Word. Сохраните его как .docx или PDF, или вставьте текст сообщением.");
  return xml.toString("utf8")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>|<w:cr\/>|<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
      const named: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
      if (named[e.toLowerCase()]) return named[e.toLowerCase()]!;
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    });
}

/** Один файл из zip по имени (центральный каталог, сжатие deflate или без сжатия). null — нет такого. */
export function zipEntry(zip: Buffer, wanted: string, maxBytes = 5 * 1024 * 1024): Buffer | null {
  // Конец центрального каталога: в последних 64 КБ + 22 байта
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= zip.length; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) return null;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    try {
      if (method === 0) return data.length <= maxBytes ? data : null;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes });
    } catch {
      return null;
    }
    return null;
  }
  return null;
}

/** Запуск программы с данными на входе: ответ — её вывод, не больше 4 МБ, не дольше RUN_TIMEOUT_MS. */
export const runProgram: Runner = (cmd, args, input) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", OMP_THREAD_LIMIT: "1" } });
    const out: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) child.kill("SIGKILL");
      else out.push(chunk);
    });
    child.stderr.resume();
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new ExtractError(`Не получилось прочитать файл (${(err as NodeJS.ErrnoException).code === "ENOENT" ? `нет программы ${cmd}` : err.message})`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new ExtractError("Не получилось прочитать файл. Пришлите другой файл или вставьте текст сообщением."));
    });
    child.stdin.on("error", () => undefined); // программа могла закрыть вход раньше
    child.stdin.end(input ?? Buffer.alloc(0));
  });

/**
 * POST /internal/extract — бот передаёт file_id из сообщения работодателя, сервер скачивает файл из Telegram.
 * POST /extract — форма размещения на сайте присылает файл телом запроса, тип в Content-Type. Вид файла сервер
 * узнаёт по первым байтам, поэтому имя не нужно.
 * Ответ: { text } или 422 { error } с понятным человеку сообщением.
 */
export function extractRoutes(ctx: Ctx, run: Runner = runProgram): Route[] {
  const internal = internalGuard(ctx);
  // С сайта без входа: 20 файлов в час с адреса, чтобы распознавание нельзя было гонять без конца
  const perIp = new RateLimit(20, 3_600_000);
  const answer = async (bytes: Buffer, mime: string, name: string) => {
    if (!bytes.length) throw new HttpError(400, "Пустой файл");
    const kind = kindOf(bytes, mime, name);
    if (!kind) throw new HttpError(422, "Такой файл не прочитать. Пришлите PDF, Word (.docx), фото или скриншот объявления.");
    try {
      return { json: { text: await extractText(bytes, kind, run), kind } };
    } catch (err) {
      if (err instanceof ExtractError) throw new HttpError(422, err.message);
      throw err;
    }
  };
  return [
    route("POST", "api", "/internal/extract", async (req) => {
      internal(req);
      const b = ((await req.json<Record<string, unknown>>()) ?? {}) as Record<string, unknown>;
      const fileId = typeof b.file_id === "string" ? b.file_id : "";
      if (!/^[\w-]{10,200}$/.test(fileId)) throw new HttpError(400, "Нужен file_id");
      let bytes: Buffer;
      try {
        bytes = await ctx.bot.download(fileId, MAX_FILE_BYTES);
      } catch (err) {
        const big = err instanceof Error && /413|больше|байт/.test(err.message);
        throw new HttpError(422, big ? "Файл слишком большой: до 8 МБ. Пришлите фото или PDF поменьше." : "Не получилось скачать файл из Telegram. Пришлите его ещё раз.");
      }
      return answer(bytes, typeof b.mime === "string" ? b.mime : "", typeof b.name === "string" ? b.name : "");
    }),
    route("POST", "api", "/extract", async (req) => {
      if (!perIp.take(clientIp(req), ctx.now())) throw new HttpError(429, "Слишком много файлов подряд, попробуйте через час или вставьте текст.");
      const bytes = await req.bytes(MAX_FILE_BYTES);
      return answer(bytes, req.header("content-type") ?? "", "");
    }),
  ];
}
