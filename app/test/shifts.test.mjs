// Порядок ленты с кнопкой «Смены»: подработка первой, полная неделя с оплатой за смену в конце (как на сайте).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shiftTier } from '../src/feed.ts';

test('смена на день, подработка, сменный график, полная неделя', () => {
  assert.equal(shiftTier({ shift: 'slot' }), 0);
  assert.equal(shiftTier({ shift: 'part', schedule: '5/2, 4 часа, подработка' }), 1);
  assert.equal(shiftTier({ shift: 'hour' }), 1);
  assert.equal(shiftTier({ shift: 'day', schedule: '2/2, 12 часов' }), 2);
  assert.equal(shiftTier({ shift: 'day' }), 2);
  assert.equal(shiftTier({ shift: 'day', schedule: '6/1, 5/2, 4/4 и др.' }), 2);
  assert.equal(shiftTier({ shift: 'day', schedule: '5/2' }), 3);
  assert.equal(shiftTier({ shift: 'daily', schedule: '6/1, 12 часов' }), 3);
});
