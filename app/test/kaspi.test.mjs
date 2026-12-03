// Кнопка «Скопировать» у реквизитов Kaspi копирует только номер (src/employer/kaspi.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { kaspiNumber } from '../src/employer/kaspi.ts';

test('из реквизитов берётся номер без скобок и пробелов', () => {
  assert.equal(kaspiNumber('+77001234567 (Kaspi Gold)\nИван И.'), '+77001234567');
  assert.equal(kaspiNumber('+7 (700) 123-45-67, Kaspi Gold, Иван И.'), '+77001234567');
  assert.equal(kaspiNumber('8 700 123 45 67 Иван'), '87001234567');
});

test('без номера копируется строка целиком', () => {
  assert.equal(kaspiNumber('Kaspi QR у менеджера'), 'Kaspi QR у менеджера');
});
