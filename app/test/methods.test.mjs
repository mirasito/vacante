// Способы отклика по виду вакансии: какая кнопка первая.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { methodsFor } from '../src/applications/model.ts';

const channel = (contact) => ({
  id: 'jobs_almaty-1',
  title: 'Официант',
  city: 'almaty',
  source_url: 'https://t.me/jobs_almaty/1',
  contact,
});

test('пост с пометкой WhatsApp: первым WhatsApp, потом звонок', () => {
  assert.deepEqual(methodsFor(channel(['whatsapp', 'phone'])), ['whatsapp', 'call', 'post']);
  assert.deepEqual(methodsFor(channel(['whatsapp'])), ['whatsapp', 'post']);
});

test('номер без пометки WhatsApp: первым звонок, WhatsApp вторым', () => {
  assert.deepEqual(methodsFor(channel(['phone'])), ['call', 'whatsapp', 'post']);
  assert.deepEqual(methodsFor(channel(['phone', 'telegram'])), ['call', 'whatsapp', 'telegram', 'post']);
});

test('без контактов в посте и у hh.kz, бота: один способ', () => {
  assert.deepEqual(methodsFor(channel([])), ['post']);
  assert.deepEqual(methodsFor({ ...channel([]), source_url: 'https://hh.kz/vacancy/1' }), ['hh']);
  assert.deepEqual(methodsFor({ ...channel([]), source_url: 'https://t.me/vacantekz_bot?start=apply_12' }), ['bot']);
});

import { lastTried } from '../src/applications/model.ts';

const NOW = Date.parse('2026-12-02T10:00:00Z');
const ago = (h) => new Date(NOW - h * 3600_000).toISOString();

test('второй шанс при запуске: самая свежая попытка без «Да» за три дня', () => {
  const list = [
    { id: 'a', stage: 'liked', tried_at: ago(5), tried_method: 'call' },
    { id: 'b', tried_at: ago(1), tried_method: 'whatsapp' }, // с телефона: стадии ещё нет, значит «Нравится»
    { id: 'c', stage: 'sent', tried_at: ago(0.5), tried_method: 'whatsapp' }, // уже отправлен
    { id: 'd', stage: 'liked', tried_at: ago(80), tried_method: 'whatsapp' }, // больше трёх дней
    { id: 'e', stage: 'liked', tried_at: null, tried_method: null }, // просто сохранён
  ];
  assert.equal(lastTried(list, NOW)?.id, 'b');
  assert.equal(lastTried(list.filter((x) => x.id !== 'b'), NOW)?.id, 'a');
  assert.equal(lastTried(list.filter((x) => x.id === 'c' || x.id === 'd' || x.id === 'e'), NOW), undefined);
  assert.equal(lastTried([], NOW), undefined);
});
