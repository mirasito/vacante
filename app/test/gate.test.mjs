// Что открыть по нажатию «Откликнуться»: без профиля анкета, без фото фото, потом окно отклика (с 04.12).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyGate, needsPhoto, offerOnReturn, offerProfileAfter, withProfileSource } from '../src/applications/gate.ts';

const state = (patch = {}) => ({ known: true, canProfile: true, hasProfile: false, photo: false, canPhoto: true, ...patch });

test('сервер ещё не ответил, есть ли профиль: ждём, иначе отклик сохранится не там', () => {
  assert.equal(applyGate(state({ known: false, canProfile: false })), 'wait');
  assert.equal(applyGate(state({ known: false })), 'wait');
  assert.equal(applyGate(state({ known: false, hasProfile: true })), 'wait');
});

test('профиля нет: сначала короткая анкета, без неё окно отклика не открываем', () => {
  assert.equal(applyGate(state()), 'quick');
  assert.equal(applyGate(state({ canPhoto: false })), 'quick');
});

test('профиль есть, фото нет: сначала фото', () => {
  assert.equal(applyGate(state({ hasProfile: true })), 'photo');
  // Фото на этом устройстве не выбрать (приложение Android): не держим человека
  assert.equal(applyGate(state({ hasProfile: true, canPhoto: false })), 'sheet');
  // Старый сервер не сообщает о фото: не держим
  assert.equal(applyGate(state({ hasProfile: true, photo: undefined })), 'sheet');
});

test('профиль и фото есть: окно отклика с готовым текстом и ссылкой', () => {
  assert.equal(applyGate(state({ hasProfile: true, photo: true })), 'sheet');
});

test('профиль сделать нельзя (сайт без входа, профили закрыты): сразу окно отклика', () => {
  assert.equal(applyGate(state({ canProfile: false })), 'sheet');
  assert.equal(applyGate(state({ canProfile: false, hasProfile: true })), 'sheet');
});

test('после короткой анкеты фото просим, только если его нет и его можно выбрать', () => {
  assert.equal(needsPhoto({ photo: false, canPhoto: true }), true);
  assert.equal(needsPhoto({ photo: true, canPhoto: true }), false);
  assert.equal(needsPhoto({ photo: false, canPhoto: false }), false);
});

test('после отправки профиль предлагаем только тем, у кого его нет и кто может его сделать', () => {
  assert.equal(offerProfileAfter({ canProfile: true, hasProfile: false }), true);
  assert.equal(offerProfileAfter({ canProfile: true, hasProfile: true }), false);
  assert.equal(offerProfileAfter({ canProfile: false, hasProfile: false }), false);
});

test('вернулся из WhatsApp без профиля: профиль или вход предлагаем сразу на вопросе «Удалось отправить?»', () => {
  const back = (patch = {}) => offerOnReturn({ hasApp: false, repeat: false, anonymous: false, canLogin: false, canProfile: true, ...patch });
  assert.equal(back(), 'profile');
  // Сайт без Telegram: профиль без входа не сделать, предлагаем войти через бота
  assert.equal(back({ anonymous: true, canLogin: true }), 'login');
  assert.equal(back({ anonymous: true, canLogin: false }), null);
  // Профиль уже есть, профили закрыты, или человек уже откликался (напоминание, второй шанс): ничего
  assert.equal(back({ hasApp: true }), null);
  assert.equal(back({ canProfile: false }), null);
  assert.equal(back({ repeat: true }), null);
});

test('метка кнопки «С профилем» — метка места плюс pf', () => {
  assert.equal(withProfileSource('sitepf'), true);
  assert.equal(withProfileSource('tgpf'), true);
  assert.equal(withProfileSource('site'), false);
  assert.equal(withProfileSource(undefined), false);
  assert.equal(withProfileSource(null), false);
});
