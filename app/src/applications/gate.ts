// Что открыть по нажатию «Откликнуться»: короткую анкету или сразу окно отклика.
// Отдельно от экрана, чтобы порядок загрузки проверялся тестом (app/test/gate.test.mjs).
//
// С 2026-12-02 (решение Мираса) анкета до отклика больше не стояла стеной: окно отклика открывалось
// сразу, а профиль предлагался после отправки. Из 178 человек, открывших окно отклика после анкеты,
// отклик отправили 51. Но новых профилей стало 3 и 0 в день вместо 10, а откликов не прибавилось
// (проверка 04.12, в том числе карточки на вопросе «Удалось отправить?»: показали 27 раз, нажали 2).
// С 04.12 короткая анкета снова перед первым откликом, но со ссылкой «Откликнуться без профиля» на каждом
// экране. Кто ею воспользовался, тому анкету перед откликом не показываем SKIP_DAYS дней. Кнопка сайта
// «Откликнуться с профилем» ведёт в анкету всегда: там человек сам выбрал отклик с профилем.

export type ApplyGate = 'wait' | 'quick' | 'sheet';

/**
 * known — сервер уже ответил, кто вошёл и есть ли у него профиль (или стало ясно, что ответа не будет).
 * Пока ответа нет, решать рано: окно отклика без профиля хранит отклик на телефоне, а с профилем — на
 * сервере, и отклик, нажатый в первую секунду после запуска, ушёл бы не туда.
 */
export function applyGate(state: {
  known: boolean;
  /** Профиль создать можно: сервер ответил и профили открыты (или это тестировщик). */
  canProfile: boolean;
  hasProfile: boolean;
  /** Человек сам попросил отклик с профилем (кнопка сайта «Откликнуться с профилем»). */
  withProfile: boolean;
  /** Когда человек последний раз нажал «Откликнуться без профиля» (мс), если нажимал. */
  skippedAt?: number | null;
  now?: number;
}): ApplyGate {
  if (!state.known) return 'wait';
  if (!state.canProfile || state.hasProfile) return 'sheet';
  if (state.withProfile) return 'quick';
  return skippedRecently(state.skippedAt, state.now ?? Date.now()) ? 'sheet' : 'quick';
}

/** После «Откликнуться без профиля» анкету перед откликом столько дней не показываем. */
export const SKIP_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
export const skippedRecently = (at: number | null | undefined, now: number) =>
  typeof at === 'number' && now - at >= 0 && now - at < SKIP_DAYS * DAY;

/** Предложить профиль после отправки: отклик ушёл без профиля, а профиль сделать можно. */
export const offerProfileAfter = (state: { canProfile: boolean; hasProfile: boolean }) =>
  state.canProfile && !state.hasProfile;

/**
 * Человек открыл WhatsApp, звонок или пост без профиля, и окно спрашивает «Удалось отправить?». Что предложить
 * сразу на этом вопросе, не дожидаясь «Да». До 03.12 профиль предлагали только после «Да», а «Да» нажимали
 * единицы (13 закрыли окно на вопросе, «Да» — 3), и новых профилей стало 3 в день вместо 10–20 (решение Мираса 03.12).
 * 'login' — сайт без Telegram: войти через бота, 'profile' — профиль за минуту, null — ничего.
 */
export function offerOnReturn(state: {
  /** Отклик уже на сервере: профиль есть. */
  hasApp: boolean;
  /** Готовый текст из напоминания или второй шанс при запуске: человек уже откликался. */
  repeat: boolean;
  anonymous: boolean;
  canLogin: boolean;
  canProfile: boolean;
}): 'login' | 'profile' | null {
  if (state.hasApp || state.repeat) return null;
  if (state.anonymous) return state.canLogin ? 'login' : null;
  return state.canProfile ? 'profile' : null;
}

/** Метка источника кнопки «Откликнуться с профилем»: к метке места добавлено «pf» (vacante/launch.py). */
export const withProfileSource = (source: string | null | undefined) => !!source && source.endsWith('pf');
