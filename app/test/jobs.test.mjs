// «Где вы работали раньше?» после отклика: кого спрашивать и какой опыт записать.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { experienceFrom, needsJobs, skippedRecently, SKIP_DAYS } from '../src/applications/jobs.ts';

const DAY = 86_400_000;
const profile = (patch = {}) => ({ roles: ['Грузчик'], experience: null, jobs: [], ...patch });

test('короткая анкета без мест работы: спрашиваем', () => {
  assert.equal(needsJobs(profile()), true);
  assert.equal(needsJobs(profile({ experience: 'lt1' })), true);
  // Сервер до 2026-11-16 поле jobs не присылает
  assert.equal(needsJobs(profile({ jobs: undefined })), true);
});

test('место работы уже есть, «опыта пока нет» или профиля нет: не спрашиваем', () => {
  assert.equal(needsJobs(profile({ jobs: [{ place: 'Magnum', role: 'Грузчик', term: '1to3' }] })), false);
  assert.equal(needsJobs(profile({ experience: 'none' })), false);
  assert.equal(needsJobs(null), false);
});

test('«Пропустить» молчит три дня', () => {
  const now = Date.parse('2026-12-02T10:00:00Z');
  assert.equal(SKIP_DAYS, 3);
  assert.equal(skippedRecently(0, now), false);
  assert.equal(skippedRecently(now - DAY, now), true);
  assert.equal(skippedRecently(now - 3 * DAY + 1, now), true);
  assert.equal(skippedRecently(now - 3 * DAY, now), false);
});

test('опыт: указанный не меняем, пустой берём из срока', () => {
  assert.equal(experienceFrom(null, 'lt6m'), 'lt1');
  assert.equal(experienceFrom(null, '6to12'), 'lt1');
  assert.equal(experienceFrom(null, '1to3'), '1to3');
  assert.equal(experienceFrom(null, 'gt3'), 'gt3');
  assert.equal(experienceFrom('gt3', 'lt6m'), 'gt3');
});
