// Что открыть по нажатию «Откликнуться»: короткую анкету или сразу окно отклика.
// Отдельно от экрана, чтобы порядок загрузки проверялся тестом (app/test/gate.test.mjs).
//
// 2026-12-02 (решение Мираса) анкету до отклика убрали: окно отклика открывалось сразу, а профиль
// предлагался после отправки. Новых профилей стало 3 и 0 в день вместо 10, а откликов не прибавилось
// (проверка 04.12; карточку профиля на вопросе «Удалось отправить?» показали 27 раз, нажали 2).
// С 04.12 (решение Мираса «Да, обязательно») без профиля и фото окно отклика не открывается: сначала
// короткая анкета, потом фото. Без входа на сайте (нет Telegram) профиль сделать нельзя — там окно отклика
// сразу, как раньше, и после отправки предлагается войти.

export type ApplyGate = 'wait' | 'quick' | 'photo' | 'sheet';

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
  /** Фото в профиле есть (GET /me). undefined — сервер ещё не сообщает: тогда не задерживаем. */
  photo?: boolean;
  /** Фото можно выбрать на этом устройстве (в браузере и Telegram да, в приложении Android пока нет). */
  canPhoto: boolean;
}): ApplyGate {
  if (!state.known) return 'wait';
  if (!state.canProfile) return 'sheet';
  if (!state.hasProfile) return 'quick';
  return state.photo === false && state.canPhoto ? 'photo' : 'sheet';
}

/** После короткой анкеты: фото ещё нет и его можно выбрать — сначала фото, потом окно отклика. */
export const needsPhoto = (state: { photo: boolean; canPhoto: boolean }) => !state.photo && state.canPhoto;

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
