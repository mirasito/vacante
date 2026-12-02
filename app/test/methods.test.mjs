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
