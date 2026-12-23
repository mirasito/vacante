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

// Разбор UX 14.12: подпись «как откликнуться» на карточке и похожие с номером вместо hh.kz
import { applyWay, directAlternatives, moreLike, swapTitle } from '../src/applications/model.ts';

const card = (id, extra) => ({
  id,
  title: 'Повар',
  category: 'kitchen',
  posted_at: '2026-12-14T05:00:00Z',
  url: `https://vacante.kz/v/${id}/`,
  ...extra,
});

test('подпись на карточке: hh.kz, WhatsApp, звонок, бот; только пост — без подписи', () => {
  assert.equal(applyWay(card('hh-1', { source_url: 'https://hh.kz/vacancy/1' })), 'hh');
  assert.equal(applyWay(card('a-1', { source_url: 'https://t.me/jobs_almaty/1', contact: ['whatsapp', 'phone'] })), 'whatsapp');
  assert.equal(applyWay(card('a-2', { source_url: 'https://t.me/jobs_almaty/2', contact: ['phone'] })), 'call');
  assert.equal(applyWay(card('bot-3', { source_url: 'https://t.me/vacantekz_bot?start=apply_3' })), 'bot');
  assert.equal(applyWay(card('a-4', { source_url: 'https://t.me/jobs_almaty/4', contact: [] })), null);
});

test('похожие для hh.kz: та же сфера, номер в посте, сначала Про, потом свежие, не больше трёх', () => {
  const hh = card('hh-1', { source_url: 'https://hh.kz/vacancy/1' });
  const pool = [
    hh,
    card('a-1', { source_url: 'https://t.me/jobs_almaty/1', contact: ['phone'], posted_at: '2026-12-13T05:00:00Z' }),
    card('a-2', { source_url: 'https://t.me/jobs_almaty/2', contact: ['whatsapp'], posted_at: '2026-12-14T04:00:00Z' }),
    card('a-3', { source_url: 'https://t.me/jobs_almaty/3', contact: ['telegram'] }),
    card('a-4', { source_url: 'https://t.me/jobs_almaty/4', contact: ['phone'], category: 'sales' }),
    card('hh-5', { source_url: 'https://hh.kz/vacancy/5' }),
    card('a-6', { source_url: 'https://t.me/jobs_almaty/6', contact: ['phone'], posted_at: '2026-12-01T05:00:00Z', top: true }),
    card('a-7', { source_url: 'https://t.me/jobs_almaty/7', contact: ['phone'], posted_at: '2026-12-02T05:00:00Z' }),
  ];
  assert.deepEqual(directAlternatives(hh, pool).map((v) => v.id), ['a-6', 'a-2', 'a-1']);
  assert.deepEqual(directAlternatives({ ...hh, category: 'other' }, pool), []);
});

test('ещё в похожие после отклика: та же сфера, WhatsApp в посте, без откликнутых, сначала Про', () => {
  const sent = card('a-1', { source_url: 'https://t.me/jobs_almaty/1', contact: ['whatsapp'] });
  const pool = [
    sent,
    card('a-2', { source_url: 'https://t.me/jobs_almaty/2', contact: ['whatsapp'], posted_at: '2026-12-14T04:00:00Z' }),
    card('a-3', { source_url: 'https://t.me/jobs_almaty/3', contact: ['phone'] }),
    card('a-4', { source_url: 'https://t.me/jobs_almaty/4', contact: ['whatsapp'], category: 'sales' }),
    card('a-5', { source_url: 'https://t.me/jobs_almaty/5', contact: ['whatsapp'], posted_at: '2026-12-01T05:00:00Z', top: true }),
    card('a-6', { source_url: 'https://t.me/jobs_almaty/6', contact: ['whatsapp'] }),
    card('a-7', { source_url: 'https://t.me/jobs_almaty/7', contact: ['whatsapp'], posted_at: '2026-12-10T05:00:00Z' }),
    card('hh-8', { source_url: 'https://hh.kz/vacancy/8', contact: ['whatsapp'] }),
    card('a-9', { source_url: 'https://t.me/jobs_almaty/9', contact: ['whatsapp'], shift: 'slot' }),
  ];
  // a-6 уже откликались: её нет
  assert.deepEqual(moreLike(sent, pool, new Set(['a-6'])).map((v) => v.id), ['a-5', 'a-2', 'a-7']);
  assert.deepEqual(moreLike({ ...sent, category: 'other' }, pool, new Set()), []);
});

test('тот же текст для другой вакансии: меняется только название', () => {
  const text = 'Здравствуйте! Пишу по вакансии «Повар». Меня зовут Ержан. Вакансия ещё актуальна?';
  assert.equal(swapTitle(text, 'Повар', 'Повар-универсал'), 'Здравствуйте! Пишу по вакансии «Повар-универсал». Меня зовут Ержан. Вакансия ещё актуальна?');
  assert.equal(swapTitle('Мой текст без названия', 'Повар', 'Кассир'), 'Мой текст без названия');
});
