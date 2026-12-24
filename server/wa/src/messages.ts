// Что пришло в WhatsApp и от кого. Без Baileys: только разбор его структур, чтобы проверять тестами.

/** Номер из JID личного чата: 77011234567@s.whatsapp.net или 77011234567:12@s.whatsapp.net → 77011234567. */
export function phoneOfJid(jid: string | null | undefined): string | null {
  const m = /^(\d{6,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid ?? "");
  return m ? m[1]! : null;
}

/** Номер в том виде, в каком его хранит сервер: только цифры, казахстанский 8… → 7…. */
export function normalizePhone(raw: string): string | null {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) digits = `7${digits.slice(1)}`;
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

/** Части сообщения WhatsApp, которые нам нужны (proto.IMessage после normalizeMessageContent). */
export interface WaContent {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null } | null;
  imageMessage?: { caption?: string | null } | null;
  videoMessage?: { caption?: string | null; gifPlayback?: boolean | null } | null;
  ptvMessage?: { seconds?: number | null } | null;
  audioMessage?: { ptt?: boolean | null; seconds?: number | null } | null;
  documentMessage?: { fileName?: string | null; caption?: string | null; title?: string | null } | null;
  documentWithCaptionMessage?: { message?: WaContent | null } | null;
  stickerMessage?: object | null;
  contactMessage?: { displayName?: string | null } | null;
  contactsArrayMessage?: { displayName?: string | null } | null;
  locationMessage?: { degreesLatitude?: number | null; degreesLongitude?: number | null; name?: string | null; address?: string | null } | null;
  liveLocationMessage?: object | null;
  reactionMessage?: object | null;
  pollCreationMessage?: { name?: string | null } | null;
  pollCreationMessageV3?: { name?: string | null } | null;
  buttonsResponseMessage?: { selectedDisplayText?: string | null } | null;
  listResponseMessage?: { title?: string | null } | null;
  templateButtonReplyMessage?: { selectedDisplayText?: string | null } | null;
  protocolMessage?: {
    type?: number | null;
    key?: { id?: string | null } | null;
    editedMessage?: WaContent | null;
  } | null;
}

/** Тип протокольного сообщения WhatsApp: отзыв («удалено для всех») и правка. */
export const REVOKE = 0;
export const MESSAGE_EDIT = 14;

export type Parsed =
  | { type: "message"; kind: string; text: string }
  | { type: "edit"; target: string; kind: string; text: string }
  | { type: "delete"; target: string }
  | null;

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" ");

/** Вид сообщения и его текст (подпись, имя файла, место). null — ничего, что стоит хранить (реакция, служебное). */
export function contentOf(m: WaContent | null | undefined): { kind: string; text: string } | null {
  if (!m) return null;
  if (typeof m.conversation === "string") return { kind: "text", text: m.conversation };
  if (m.extendedTextMessage) return { kind: "text", text: m.extendedTextMessage.text ?? "" };
  if (m.imageMessage) return { kind: "photo", text: m.imageMessage.caption ?? "" };
  if (m.ptvMessage) return { kind: "video_note", text: "" };
  if (m.videoMessage) return { kind: "video", text: m.videoMessage.caption ?? "" };
  if (m.audioMessage) return { kind: m.audioMessage.ptt ? "voice" : "audio", text: "" };
  if (m.documentWithCaptionMessage?.message) return contentOf(m.documentWithCaptionMessage.message);
  if (m.documentMessage) {
    const d = m.documentMessage;
    return { kind: "document", text: join(d.fileName ?? d.title, d.caption) };
  }
  if (m.stickerMessage) return { kind: "sticker", text: "" };
  // Карточка контакта: только имя, номер из неё не берём
  if (m.contactMessage) return { kind: "contact", text: m.contactMessage.displayName ?? "" };
  if (m.contactsArrayMessage) return { kind: "contact", text: m.contactsArrayMessage.displayName ?? "" };
  if (m.locationMessage) {
    const l = m.locationMessage;
    const place = join(l.name, l.address);
    return { kind: "location", text: place || `${l.degreesLatitude ?? ""}, ${l.degreesLongitude ?? ""}` };
  }
  if (m.liveLocationMessage) return { kind: "location", text: "" };
  if (m.buttonsResponseMessage) return { kind: "text", text: m.buttonsResponseMessage.selectedDisplayText ?? "" };
  if (m.templateButtonReplyMessage) return { kind: "text", text: m.templateButtonReplyMessage.selectedDisplayText ?? "" };
  if (m.listResponseMessage) return { kind: "text", text: m.listResponseMessage.title ?? "" };
  const poll = m.pollCreationMessage ?? m.pollCreationMessageV3;
  if (poll) return { kind: "other", text: poll.name ?? "" };
  if (m.reactionMessage || m.protocolMessage) return null;
  return { kind: "other", text: "" };
}

/** Сообщение, правка или отзыв сообщения. */
export function parse(m: WaContent | null | undefined): Parsed {
  const p = m?.protocolMessage;
  if (p) {
    const target = p.key?.id ?? "";
    if (!target) return null;
    if (p.type === REVOKE) return { type: "delete", target };
    if (p.type === MESSAGE_EDIT) {
      const c = contentOf(p.editedMessage);
      return c ? { type: "edit", target, ...c } : null;
    }
    return null;
  }
  const c = contentOf(m);
  return c ? { type: "message", ...c } : null;
}

/** Длиннее пяти минут запись не качаем: сервер такие не расшифровывает (server/src/voice.ts, MAX_SECONDS). */
export const VOICE_MAX_SECONDS = 300;

/**
 * Голосовое, аудио или кружок, которые стоит расшифровать: служба скачивает запись и отдаёт серверу.
 * null — не они или слишком длинные.
 */
export function voiceMedia(m: WaContent | null | undefined): { seconds: number | null } | null {
  if (!m?.audioMessage && !m?.ptvMessage) return null;
  const seconds = voiceSeconds(m);
  return seconds !== null && seconds > VOICE_MAX_SECONDS ? null : { seconds };
}

/** Длина голосового, аудио или кружка в секундах (сервер по ней сразу видит слишком длинные), иначе null. */
export function voiceSeconds(m: WaContent | null | undefined): number | null {
  const media = m?.audioMessage ?? m?.ptvMessage;
  return typeof media?.seconds === "number" && media.seconds >= 0 ? media.seconds : null;
}

/** Сколько «печатает…» перед отправкой: как человек, который вставил готовый текст, от 3 до 8 секунд. */
export function typingMs(text: string, random = Math.random): number {
  return Math.round(3000 + Math.min(3000, text.length * 3) + random() * 2000);
}

/**
 * Кончилась ли квота новых чатов. WhatsApp отвечает и номерам без лимита: capping_status NONE и квота 0 из 0,
 * поэтому 0 из 0 — это «не ограничено», а не «нельзя ни одного» (так было у номера Мираса 09.12).
 */
export function quotaSpent(q: { total?: number; used?: number; status?: string } | null | undefined): boolean {
  if (!q) return false;
  if (q.status === "CAPPED") return true;
  return typeof q.total === "number" && q.total > 0 && (q.used ?? 0) >= q.total;
}
