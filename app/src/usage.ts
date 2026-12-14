// Чем пользуются в приложении: карта, лента, свайпы, карточки вакансий, фильтры (Мирас 07.12, единая аналитика).
// Серверу уходят только числа: функция, сколько действий, первый ли раз за день на этом устройстве и сколько
// дней назад был прошлый раз (как у открытий, opens.ts). Кто человек, сервер из этого не узнаёт.
// Пачка уходит раз в 20 секунд и когда приложение сворачивают. Ошибки не важны: приложение работает и без этого.
import { AppState, Platform } from 'react-native';

import { dayOf, nextOpen, type Opens } from './opens';
import { inTelegram } from './platform';
import { API_URL } from './server';
import { authHeader } from './session';
import { read, write } from './storage';

/** Тот же список, что на сервере (FEATURES в server/src/usage.ts). */
export type Feature =
  | 'app'
  | 'feed'
  | 'scroll'
  | 'swipe'
  | 'save'
  | 'hide'
  | 'details'
  | 'map'
  | 'map_open'
  | 'filters'
  | 'near'
  | 'apply'
  | 'similar';

type Stored = Partial<Record<Feature, Opens>>;
type Pending = { n: number; first?: boolean; gap?: number; next?: Opens };

const KEY = 'uses';
const FLUSH_MS = 20_000;

let stored: Stored | null = null;
let loading: Promise<Stored> | null = null;
const pending = new Map<Feature, Pending>();
// «Первый раз за день» уже в пути к серверу: пока ответа нет, второй раз его не шлём
const inflight = new Set<Feature>();
let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;

const platform = () => (inTelegram() ? 'tg' : Platform.OS === 'web' ? 'web' : 'native');

function load(): Promise<Stored> {
  if (stored) return Promise.resolve(stored);
  loading ??= read<Stored>(KEY, {}).then(
    (s) => (stored = s && typeof s === 'object' ? s : {}),
    () => (stored = {}),
  );
  return loading;
}

/** Человек воспользовался функцией n раз. */
export function track(feature: Feature, n = 1): void {
  void load().then((s) => {
    const today = dayOf(Date.now());
    const p = pending.get(feature) ?? { n: 0 };
    p.n += n;
    // Первый раз за день на этом устройстве: с давностью прошлого раза. День запомним, когда сервер примет
    if (!p.first && !inflight.has(feature) && s[feature]?.day !== today) {
      const { opens, gap } = nextOpen(s[feature], today);
      p.first = true;
      p.gap = gap;
      p.next = opens;
    }
    pending.set(feature, p);
    timer ??= setTimeout(() => void flush(), FLUSH_MS);
  });
}

/** Отправить накопленное. keepalive — запрос доживёт, даже если страницу сейчас закроют. */
export async function flush(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  if (sending || !pending.size) return;
  const batch = new Map(pending);
  pending.clear();
  for (const [f, p] of batch) if (p.first) inflight.add(f);
  sending = true;
  const auth = authHeader();
  try {
    const res = await fetch(`${API_URL}/me/usage`, {
      method: 'POST',
      keepalive: true,
      headers: { ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p: platform(),
        items: [...batch].map(([f, p]) => ({ f, n: p.n, ...(p.first ? { first: true } : {}), ...(p.gap ? { gap: p.gap } : {}) })),
      }),
    });
    if (!res.ok) throw new Error(String(res.status));
    const s = await load();
    for (const [f, p] of batch) if (p.next) s[f] = p.next;
    await write(KEY, s);
  } catch {
    // Не дошло: вернём в очередь, «первый раз» тоже, чтобы человек не потерялся
    for (const [f, p] of batch) {
      const now = pending.get(f);
      pending.set(f, now ? { ...p, n: p.n + now.n } : p);
    }
  } finally {
    inflight.clear();
    sending = false;
  }
}

// Свернули приложение или закрыли вкладку: отправляем сразу, не ждём таймера
if (Platform.OS === 'web' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
} else {
  AppState.addEventListener('change', (state) => {
    if (state !== 'active') void flush();
  });
}
