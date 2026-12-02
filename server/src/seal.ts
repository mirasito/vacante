// Запечатанные письма между сервером и ассистентом (server/src/business.ts, .claude/skills/answer-chats):
// чаты @manager_vacante идут к ассистенту через GitHub Actions, где всё видно публично, поэтому едут
// только зашифрованными. X25519 + HKDF-SHA256 + AES-256-GCM, всё из node:crypto, без зависимостей.
//
// Ассистент на каждый запуск делает новую пару ключей и отдаёт серверу открытый ключ: письмо с чатами
// открывается только его закрытым ключом, который никуда не уходит и пропадает с запуском. Ответы
// ассистент запечатывает открытым ключом сервера, закрытый сервер считает из токена бота.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";

// Обёртки DER для сырых 32 байт ключа X25519 (RFC 8410)
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI = Buffer.from("302a300506032b656e032100", "hex");

export interface Sealed {
  v: 1;
  /** Одноразовый открытый ключ отправителя, base64url. */
  epk: string;
  iv: string;
  /** Шифртекст с тегом GCM в конце, base64url. */
  ct: string;
}

/** Закрытый ключ X25519 из 32 байт. */
export const privateFromSeed = (seed: Buffer): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8, seed.subarray(0, 32)]), format: "der", type: "pkcs8" });

/** Открытый ключ как строка base64url из 32 байт. */
export const publicText = (key: KeyObject): string =>
  (key.type === "private" ? createPublicKey(key) : key).export({ format: "der", type: "spki" }).subarray(SPKI.length).toString("base64url");

export function publicFromText(text: string): KeyObject {
  const raw = Buffer.from(String(text).trim(), "base64url");
  if (raw.length !== 32) throw new Error("открытый ключ — 32 байта в base64url");
  return createPublicKey({ key: Buffer.concat([SPKI, raw]), format: "der", type: "spki" });
}

/** Закрытый ключ сервера для ответов ассистента: из токена бота, отдельный секрет не нужен. */
export const serverKey = (botToken: string): KeyObject =>
  privateFromSeed(createHmac("sha256", botToken).update("vacante-business-agent").digest());

export function newKeyPair(): { privateKey: KeyObject; publicKey: string } {
  const { privateKey } = generateKeyPairSync("x25519");
  return { privateKey, publicKey: publicText(privateKey) };
}

function keyFor(secret: Buffer, epk: string, recipient: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, Buffer.from(`${epk}.${recipient}`), "vacante-box-v1", 32));
}

/** Запечатать data (любой JSON) для владельца открытого ключа recipient. */
export function seal(data: unknown, recipient: string): Sealed {
  const to = publicFromText(recipient);
  const { privateKey, publicKey: epk } = newKeyPair();
  const key = keyFor(diffieHellman({ privateKey, publicKey: to }), epk, publicText(to));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, epk, iv: iv.toString("base64url"), ct: ct.toString("base64url") };
}

/** Открыть письмо своим закрытым ключом. Чужое или испорченное письмо — исключение. */
export function open<T = unknown>(box: Sealed, own: KeyObject): T {
  if (!box || box.v !== 1 || typeof box.epk !== "string" || typeof box.iv !== "string" || typeof box.ct !== "string") {
    throw new Error("не письмо");
  }
  const key = keyFor(diffieHellman({ privateKey: own, publicKey: publicFromText(box.epk) }), box.epk, publicText(own));
  const ct = Buffer.from(box.ct, "base64url");
  if (ct.length < 17) throw new Error("письмо пустое");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64url"));
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as T;
}
