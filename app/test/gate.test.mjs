// Что открыть по нажатию «Откликнуться»: окно отклика сразу, анкета — только по кнопке «С профилем».
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyGate, offerProfileAfter, withProfileSource } from '../src/applications/gate.ts';

const state = (patch = {}) => ({ known: true, canProfile: true, hasProfile: false, withProfile: false, ...patch });

test('сервер ещё не ответил, есть ли профиль: ждём, иначе отклик сохранится не там', () => {
  assert.equal(applyGate(state({ known: false, canProfile: false })), 'wait');
  assert.equal(applyGate(state({ known: false })), 'wait');
  assert.equal(applyGate(state({ known: false, withProfile: true })), 'wait');
});

test('профиля нет: сразу окно отклика, без анкеты перед ним', () => {
  assert.equal(applyGate(state()), 'sheet');
});

test('кнопка «Откликнуться с профилем» и профиля нет: сначала короткая анкета', () => {
  assert.equal(applyGate(state({ withProfile: true })), 'quick');
  // Профиль уже есть или профили недоступны: анкета не нужна или невозможна
  assert.equal(applyGate(state({ withProfile: true, hasProfile: true })), 'sheet');
  assert.equal(applyGate(state({ withProfile: true, canProfile: false })), 'sheet');
});

test('профиль есть: окно отклика с готовым текстом и ссылкой', () => {
  assert.equal(applyGate(state({ hasProfile: true })), 'sheet');
});

test('после отправки профиль предлагаем только тем, у кого его нет и кто может его сделать', () => {
  assert.equal(offerProfileAfter({ canProfile: true, hasProfile: false }), true);
  assert.equal(offerProfileAfter({ canProfile: true, hasProfile: true }), false);
  assert.equal(offerProfileAfter({ canProfile: false, hasProfile: false }), false);
});

test('метка кнопки «С профилем» — метка места плюс pf', () => {
  assert.equal(withProfileSource('sitepf'), true);
  assert.equal(withProfileSource('tgpf'), true);
  assert.equal(withProfileSource('site'), false);
  assert.equal(withProfileSource(undefined), false);
  assert.equal(withProfileSource(null), false);
});
