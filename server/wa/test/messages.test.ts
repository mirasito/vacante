import assert from "node:assert/strict";
import { test } from "node:test";

import { contentOf, MESSAGE_EDIT, normalizePhone, parse, phoneOfJid, quotaSpent, REVOKE, typingMs, voiceMedia, voiceSeconds } from "../src/messages.ts";

test("номер берём только из JID личного чата с номером", () => {
  assert.equal(phoneOfJid("77011234567@s.whatsapp.net"), "77011234567");
  assert.equal(phoneOfJid("77011234567:12@s.whatsapp.net"), "77011234567");
  assert.equal(phoneOfJid("1203630@g.us"), null);
  assert.equal(phoneOfJid("123456789012345@lid"), null);
  assert.equal(phoneOfJid("status@broadcast"), null);
  assert.equal(phoneOfJid(undefined), null);
});

test("номер к виду сервера: только цифры, 8… → 7…", () => {
  assert.equal(normalizePhone("+7 (701) 123-45-67"), "77011234567");
  assert.equal(normalizePhone("87011234567"), "77011234567");
  assert.equal(normalizePhone("12345"), null);
});

test("текст, подписи и вложения", () => {
  assert.deepEqual(contentOf({ conversation: "Здравствуйте" }), { kind: "text", text: "Здравствуйте" });
  assert.deepEqual(contentOf({ extendedTextMessage: { text: "https://vacante.kz" } }), { kind: "text", text: "https://vacante.kz" });
  assert.deepEqual(contentOf({ imageMessage: { caption: "чек" } }), { kind: "photo", text: "чек" });
  assert.deepEqual(contentOf({ audioMessage: { ptt: true } }), { kind: "voice", text: "" });
  assert.deepEqual(contentOf({ documentWithCaptionMessage: { message: { documentMessage: { fileName: "счёт.pdf", caption: "вот" } } } }),
    { kind: "document", text: "счёт.pdf вот" });
  // Из карточки контакта номер не берём
  assert.deepEqual(contentOf({ contactMessage: { displayName: "Бухгалтер" } }), { kind: "contact", text: "Бухгалтер" });
  assert.equal(contentOf({ reactionMessage: {} }), null);
  assert.equal(contentOf(null), null);
});

test("правка и «удалено для всех» указывают на исходное сообщение", () => {
  assert.deepEqual(parse({ protocolMessage: { type: REVOKE, key: { id: "A1" } } }), { type: "delete", target: "A1" });
  assert.deepEqual(parse({ protocolMessage: { type: MESSAGE_EDIT, key: { id: "A1" }, editedMessage: { conversation: "нет" } } }),
    { type: "edit", target: "A1", kind: "text", text: "нет" });
  assert.equal(parse({ protocolMessage: { type: 3, key: { id: "A1" } } }), null);
  assert.deepEqual(parse({ conversation: "да" }), { type: "message", kind: "text", text: "да" });
});

test("«печатает…» от 3 до 8 секунд", () => {
  assert.equal(typingMs("", () => 0), 3000);
  assert.equal(typingMs("x".repeat(5000), () => 1), 8000);
});

test("квота новых чатов: 0 из 0 без ограничения — не помеха, CAPPED и исчерпанная квота — стоп", () => {
  assert.equal(quotaSpent(null), false);
  assert.equal(quotaSpent({ total: 0, used: 0, status: "NONE" }), false);
  assert.equal(quotaSpent({ total: 0, used: 0 }), false);
  assert.equal(quotaSpent({ total: 50, used: 12, status: "FIRST_WARNING" }), false);
  assert.equal(quotaSpent({ total: 50, used: 50 }), true);
  assert.equal(quotaSpent({ status: "CAPPED" }), true);
});

test("голосовое, аудио и кружок до пяти минут уходят на расшифровку, остальное — нет", () => {
  assert.deepEqual(voiceMedia({ audioMessage: { ptt: true, seconds: 12 } }), { seconds: 12 });
  assert.deepEqual(voiceMedia({ audioMessage: { ptt: false } }), { seconds: null });
  assert.deepEqual(voiceMedia({ ptvMessage: { seconds: 40 } }), { seconds: 40 });
  assert.equal(voiceMedia({ audioMessage: { ptt: true, seconds: 301 } }), null);
  assert.equal(voiceMedia({ conversation: "Алло" }), null);
  assert.equal(voiceMedia({ imageMessage: { caption: "чек" } }), null);
  // Длину сервер получает и у слишком длинных: такие он сразу помечает «длиннее пяти минут»
  assert.equal(voiceSeconds({ audioMessage: { ptt: true, seconds: 301 } }), 301);
  assert.equal(voiceSeconds({ audioMessage: { ptt: true } }), null);
  assert.equal(voiceSeconds({ conversation: "Алло" }), null);
  assert.equal(voiceMedia(null), null);
});
