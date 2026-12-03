// Поиск профессии в анкете с опечатками (src/typos.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { near } from '../src/typos.ts';

test('опечатки находят профессию', () => {
  for (const [typed, title] of [
    ['афицант', 'Официант'],
    ['павар', 'Повар-универсал'],
    ['касир', 'Кассир'],
    ['грущик', 'Грузчик'],
    ['прадавец', 'Продавец-консультант'],
    ['бугалтер', 'Бухгалтер'],
    ['жургизуши', 'Жүргізуші'],
    ['афиц', 'Официант'],
  ]) assert.ok(near(typed, title), `${typed} → ${title}`);
});

test('непохожее и короткое не находит', () => {
  assert.equal(near('вахта', 'Оператор Восток'), false);
  assert.equal(near('сиделка', 'Сварщик'), false);
  assert.equal(near('пов', 'Повар'), false);
  assert.equal(near('юрист', 'Кристаллы'), false);
});
