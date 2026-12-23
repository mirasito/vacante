import type { Point } from './geo';
import { authHeader, initData, setSession } from './session';

// Сервер Vacante в Казахстане (server/ в репозитории): профили, отклики, напоминания.
// Приложение входит на него подписанными данными Telegram, без паролей; на сайте вне Telegram —
// ключом входа от бота (src/session.ts).
export const API_URL = 'https://api.vacante.kz';

export interface Account {
  id: number;
  first_name: string;
  /** Профили открыты для всех (иначе только для тестировщиков). */
  open: boolean;
  /** Профиль уже создан. */
  profile: boolean;
  /** Фото в профиле есть. undefined — сервер старше 04.12 и не сообщает. */
  photo?: boolean;
  /** Дом из анкеты (округлён до 300–500 м): лента показывает по нему, далеко ли работа. */
  home: Point | null;
}

const pointOf = (value: unknown): Point | null => {
  const p = value as Partial<Point> | null | undefined;
  return p && typeof p.lat === 'number' && typeof p.lon === 'number' ? { lat: p.lat, lon: p.lon } : null;
};

export type Experience = 'none' | 'lt1' | '1to3' | 'gt3';
export type Employment = 'full' | 'shifts' | 'night' | 'flexible' | 'part' | 'weekends' | 'rotation';
export type Start = 'today' | 'week' | '2weeks' | 'later';
export type PayPeriod = 'month' | 'shift';
export type Language = 'kk' | 'ru' | 'en';
export type Tip = 'work' | 'details' | 'video' | 'photo' | 'docs' | 'phone' | 'about';
/** Санкнижка: есть действующая, оформлю, нет. */
export type Med = 'yes' | 'soon' | 'no';
export type JobTerm = 'lt6m' | '6to12' | '1to3' | 'gt3';
// Тот же список, что на сервере (server/src/profile.ts SKILLS)
export const SKILLS = [
  'hot', 'cold', 'prep', 'sushi', 'pizza', 'grill', 'bakery', 'kitchen_banquet',
  'espresso', 'alt_brew', 'latte_art',
  'classic_cocktails', 'signature_cocktails', 'hookah',
  'banquets', 'big_hall', 'wine', 'english_menu',
  'cash', 'iiko', 'rkeeper', 'poster',
  'display', 'onec', 'receiving',
  'own_car', 'own_bike', 'knows_city',
  'picking', 'tsd', 'forklift',
] as const;
export type Skill = (typeof SKILLS)[number];
/** Прошлое место работы: заведение, кем и сколько. */
export interface Job {
  place: string;
  role: string;
  term: JobTerm;
}

/** Где живёт человек: точка, округлённая сервером до 300–500 метров. Работодатель её не видит. */
export interface Home {
  lat: number;
  lon: number;
  source: 'phone' | '2gis';
}

export interface Profile {
  name: string;
  city: string;
  /** Район, который видит работодатель: сервер называет его по точке дома. Приложение его только показывает. */
  district: string | null;
  home: Home | null;
  /** Дом указан после предупреждения, что работодатель увидит район. Новое приложение всегда шлёт true. */
  home_district?: boolean;
  roles: string[];
  /** null — ещё не указан: короткая анкета спрашивает только имя и профессии. */
  experience: Experience | null;
  employment: Employment[];
  pay_from: number | null;
  pay_period: PayPeriod | null;
  start: Start | null;
  phone: string | null;
  languages: Language[];
  about: string | null;
  med_book: boolean;
  driver: boolean;
  /** Поля 2026-11-16; сервер до этой даты их не присылает. */
  jobs?: Job[];
  skills?: Skill[];
  med?: Med | null;
  trial?: boolean;
  /** Когда отмечено «ищу работу сейчас»; горит 30 дней (profile/skills.ts isLooking). */
  looking_at?: string | null;
  /** Только при сохранении: включить или выключить «ищу работу сейчас». Дату ставит сервер. */
  looking?: boolean;
}

export interface ProfileView {
  /** preview — фото и кружок в превью ссылки (сервер до 2026-11-05 его не присылает). */
  seeker: { first_name: string; lang: 'ru' | 'kk'; consent_at: string; base: boolean; write_access: boolean; preview?: boolean };
  profile: Profile | null;
  /** Кружок: poster — есть ли обложка (Telegram присылает её не всегда). */
  video: { duration: number; recorded_at: string; ready: boolean; poster: boolean } | null;
  photo: { width: number; height: number; uploaded_at: string } | null;
  strength: { percent: number; next: Tip | null } | null;
  /** Что сказать в кружке: готовые фразы из анкеты, на языке приложения. */
  script?: string[] | null;
  link: { code: string; url: string } | null;
}

export interface ProfileViewEvent {
  at: string;
  via: 'link' | 'application';
  viewer: string | null;
  phone_shown: boolean;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}


let beta = false;
/** Тестировщик открыл приложение по ссылке ?startapp=beta: ему можно создать профиль до общего запуска. */
export const setBeta = (on: boolean) => {
  beta = on;
};

const authHeaders = (auth: string): Record<string, string> => ({
  Authorization: auth,
  ...(beta ? { 'X-Vacante-Beta': '1' } : {}),
});

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const auth = authHeader();
  if (!auth) throw new ApiError(0, 'not in Telegram');
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...authHeaders(auth),
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  // Ключ входа с сайта устарел или отозван: выходим, приложение снова покажет «Войти через Telegram»
  if (res.status === 401 && !initData()) setSession('');
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
  return data;
}

/** Кто вошёл. null, если не вошли (ни Telegram, ни ключа с сайта) или сервер пока недоступен. */
export async function whoAmI(): Promise<Account | null> {
  if (!authHeader()) return null;
  try {
    const { user, open, profile, photo, home } = await api<{
      user: { id: number; first_name: string };
      open: boolean;
      profile: boolean;
      photo?: boolean;
      home?: unknown;
    }>('/me');
    return {
      id: user.id,
      first_name: user.first_name,
      open,
      profile,
      ...(typeof photo === 'boolean' ? { photo } : {}),
      home: pointOf(home),
    };
  } catch {
    return null;
  }
}

/** Профиль или null, если его ещё нет. */
export async function getProfile(): Promise<ProfileView | null> {
  try {
    return await api<ProfileView>('/me/profile');
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export const CONSENT_VERSION = '2026-11-16.2';

/** source — метка источника из ссылки запуска: сервер запоминает её вместе с первой анкетой. */
export const saveProfile = (
  profile: Profile,
  lang: 'ru' | 'kk',
  consent?: { adult: boolean; base: boolean },
  source?: string,
) =>
  api<ProfileView>('/me/profile', {
    method: 'PUT',
    body: {
      profile,
      lang,
      ...(consent ? { consent: { version: CONSENT_VERSION, ...consent } } : {}),
      ...(source ? { source } : {}),
    },
  });

/**
 * Шаг воронки: открыл приложение или начал анкету (отклик без профиля шлёт sendSentPlain ниже),
 * с меткой источника из ссылки запуска. gap — только у открытия: сколько дней назад приложение
 * открывали на этом устройстве в прошлый раз (opens.ts), чтобы итог за период считал людей, а не дни.
 * Сервер считает шаги обезличенно. Ошибки не важны: приложение работает и без этого.
 * Возвращает, принял ли сервер событие.
 */
export const sendEvent = (step: 'open' | 'profile_start', source?: string, gap?: number): Promise<boolean> =>
  api<unknown>('/me/events', { method: 'POST', body: { step, ...(source ? { source } : {}), ...(gap ? { gap } : {}) } }).then(
    () => true,
    () => false,
  );

/**
 * Шаг воронки «откликнулся без профиля» (sent_plain): человек подтвердил, что написал или позвонил работодателю.
 * Вакансия и способ связи нужны счётчику переходов к работодателю: сервер прибавляет по ним число за день
 * у этой вакансии, так же обезличенно, как сам шаг.
 */
export const sendSentPlain = (vacancyId: string, method: Method, source?: string): Promise<void> =>
  api<unknown>('/me/events', {
    method: 'POST',
    body: { step: 'sent_plain', vacancy_id: vacancyId, method, ...(source ? { source } : {}) },
  }).then(
    () => undefined,
    () => undefined,
  );

/** Шаги окна отклика; сервер знает тот же список (SHEET_STEPS в server/src/funnel.ts). */
export type SheetStep =
  | 'open'
  | 'choose'
  | 'found'
  | 'nocontact'
  | 'opened'
  | 'yes'
  | 'no'
  | 'close_choose'
  | 'close_contact'
  | 'close_confirm'
  | 'close_done'
  | 'resume'
  | 'offer'
  | 'offer_tap'
  | 'jobs_ask'
  | 'jobs_saved'
  | 'jobs_none'
  | 'jobs_skip'
  | 'more_show'
  | 'more_tap'
  | 'more_open'
  | 'more_yes';
export type SheetKind = 'channel' | 'hh' | 'bot' | 'olx' | 'other';

/**
 * Шаг окна отклика обезличенным числом за день: по виду вакансии, способу и тому, есть ли профиль.
 * По ним видно, где окно отклика бросают: не нашли номер, не открыл WhatsApp, не вернулся сказать «Да».
 */
export const sendSheetStep = (
  step: SheetStep,
  vkind: SheetKind,
  who: 'profile' | 'plain',
  method?: Method | null,
  source?: string,
): Promise<void> =>
  // Без входа тоже: на сайте окно отклика открывают и без Telegram, сервер считает таких по адресу, не записывая его
  fetch(`${API_URL}/me/sheet`, {
    method: 'POST',
    headers: { ...(authHeader() ? authHeaders(authHeader()!) : {}), 'Content-Type': 'application/json' },
    body: JSON.stringify({ step, vkind, who, ...(method ? { method } : {}), ...(source ? { source } : {}) }),
  }).then(
    () => undefined,
    () => undefined,
  );

/**
 * Переход по ссылке заведения «Instagram» или «2ГИС» в карточке заведения: тот же маячок /hit, что у сайта
 * (server/src/go.ts), с местом кнопки app. Только число за день по вакансии, без человека. Ответ не читаем.
 */
export const sendVenueHit = (vacancyId: string, kind: 'ig' | 'map'): void => {
  fetch(`${API_URL}/hit`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ id: vacancyId, kind, s: 'app' }),
    // Простой запрос без проверки CORS, как sendBeacon на сайте: ответ 204 без заголовков CORS нам не нужен
    mode: 'no-cors',
    keepalive: true,
  }).catch(() => undefined);
};

/** Ответы карточки «Что помешало откликнуться?» (APP_SEGMENTS в server/src/survey.ts). */
export type SheetCloseAnswer = 'not_fit' | 'no_answer' | 'what_write' | 'no_whatsapp' | 'later';

/** Ответ карточки опроса: сервер прибавляет его к числу за день, человека не записывает. Без входа тоже. */
export const sendSurvey = (segment: 'sheet_close', answer: SheetCloseAnswer): Promise<void> =>
  fetch(`${API_URL}/me/survey`, {
    method: 'POST',
    headers: { ...(authHeader() ? authHeaders(authHeader()!) : {}), 'Content-Type': 'application/json' },
    body: JSON.stringify({ segment, answer }),
  }).then(
    () => undefined,
    () => undefined,
  );

/** Экраны полной анкеты по порядку; сервер знает тот же список (FORM_SCREENS в server/src/funnel.ts). */
export type FormScreen = 'consent' | 'place' | 'phone' | 'roles' | 'experience' | 'employment' | 'pay' | 'home' | 'start';
/** Экраны короткой анкеты (после отклика или по кнопке «С профилем») считаются отдельно от полной. */
export type QuickScreen = 'q_consent' | 'q_place' | 'q_phone' | 'q_roles' | 'q_experience' | 'q_start';

/**
 * Шаг полной анкеты для воронки: человек дошёл до экрана (form_reach) или прошёл его (form_pass).
 * Тоже обезличенное число за день: по нему видно, на каком экране анкету бросают.
 */
export const sendFormStep = (step: 'form_reach' | 'form_pass', screen: FormScreen | QuickScreen, source?: string): Promise<void> =>
  api<unknown>('/me/events', { method: 'POST', body: { step, screen, ...(source ? { source } : {}) } }).then(
    () => undefined,
    () => undefined,
  );

export const patchMe = (patch: { lang?: 'ru' | 'kk'; base?: boolean; write_access?: boolean; preview?: boolean }) =>
  api<ProfileView>('/me', { method: 'PATCH', body: patch });

/** Сейчас откроется окно Telegram «Поделиться номером»: контакт, пришедший боту, относится к профилю. */
export const askPhone = () => api<{ ok: boolean; minutes: number }>('/me/phone/ask', { method: 'POST' });
export const cancelPhone = () => api<{ ok: boolean }>('/me/phone/ask', { method: 'DELETE' });
/** Номер, который бот получил для анкеты, которой ещё нет (запасной путь шага «Телефон»). */
export const pendingPhone = () => api<{ phone: string | null }>('/me/phone/ask');

export const deleteMe = () => api<{ deleted: boolean }>('/me', { method: 'DELETE' });
export const newLink = () => api<{ code: string; url: string }>('/me/link', { method: 'POST' });
export const dropLink = () => api<{ ok: boolean }>('/me/link', { method: 'DELETE' });
export const getViews = async () => (await api<{ views: ProfileViewEvent[] }>('/me/views')).views;

/** Убрать кружок из профиля. */
export const deleteVideo = () => api<ProfileView>('/me/video', { method: 'DELETE' });

/** Фото в профиль: JPEG, уже уменьшенный на телефоне (profile/photo.ts). */
export async function putPhoto(photo: Blob): Promise<ProfileView> {
  const auth = authHeader();
  if (!auth) throw new ApiError(0, 'not in Telegram');
  const res = await fetch(`${API_URL}/me/photo`, {
    method: 'PUT',
    headers: { ...authHeaders(auth), 'Content-Type': 'image/jpeg' },
    body: photo,
  });
  const data = (await res.json().catch(() => ({}))) as ProfileView & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
  return data;
}

export const deletePhoto = () => api<ProfileView>('/me/photo', { method: 'DELETE' });

/** Дом по ссылке из 2ГИС: точка и подпись 2ГИС, чтобы человек проверил, его ли это дом. Ничего не сохраняет. */
export const homeFromLink = (link: string) =>
  api<Home & { label: string | null }>('/me/home/link', { method: 'POST', body: { link } });

/**
 * Свой кружок, его обложка или фото как адрес blob:… для <video> и <Image>. Файлы закрыты входом
 * Telegram, а заголовок Authorization тегу не передать, поэтому скачиваем сами.
 * null, если файла нет, сервер недоступен или это не браузер.
 */
export async function mediaUrl(path: '/me/video' | '/me/video/poster' | '/me/photo'): Promise<string | null> {
  const auth = authHeader();
  if (!auth || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  try {
    const res = await fetch(`${API_URL}${path}`, { headers: authHeaders(auth) });
    if (!res.ok) return null;
    return URL.createObjectURL(await res.blob());
  } catch {
    return null;
  }
}

// Отклики: стадии, способ, своя ссылка на профиль у каждого (server/src/applications.ts)
export type Stage =
  | 'liked'
  | 'sent'
  | 'seen'
  | 'invited'
  | 'interview'
  | 'offer'
  | 'hired'
  | 'rejected'
  | 'no_answer'
  | 'not_interested';
export type Method = 'whatsapp' | 'telegram' | 'call' | 'hh' | 'bot' | 'post';
export type SearchStage = 'looking' | 'applying' | 'interviews' | 'choosing' | 'working';
export type ContactKind = 'whatsapp' | 'phone' | 'telegram';

/** Копия вакансии в отклике: то, что было в ленте на момент отклика. */
export interface VacancyCopy {
  id: string;
  title: string;
  title_kk: string | null;
  employer: string | null;
  city: string | null;
  address: string | null;
  /** Адрес в 2ГИС. */
  map: string | null;
  url: string | null;
  source_url: string | null;
  contact: ContactKind[];
}

export interface ApplicationEvent {
  stage: Stage;
  by: 'seeker' | 'employer' | 'system';
  at: string;
}

export interface Application {
  id: number;
  vacancy: VacancyCopy;
  method: Method | null;
  stage: Stage;
  interview_at: string | null;
  start_at: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  /** Когда работодатель впервые открыл ссылку отклика и сколько раз открывал. */
  seen_at: string | null;
  views: number;
  link: { code: string; url: string } | null;
  /** vacante 2.0 (сервер до 2026-11-05 этих полей не присылает). */
  slots?: string[];
  attended?: 'yes' | 'no' | null;
  attended_by?: 'seeker' | 'employer' | null;
  cancelled_at?: string | null;
  messages?: number;
  unread?: number;
  review?: number | null;
  /** Попытка: открыл WhatsApp, звонок или пост из окна отклика, а «Да, отправлено» не нажал (с 2026-12-02). */
  tried_at?: string | null;
  tried_method?: Method | null;
  events?: ApplicationEvent[];
}

/** Цель недели: сколько откликов отправить с понедельника по воскресенье. */
export const GOALS = [3, 5, 10] as const;
export type GoalValue = (typeof GOALS)[number];

export interface Goal {
  /** null — цели нет. */
  goal: GoalValue | null;
  /** Отправлено на этой неделе. */
  sent: number;
  /** Недель подряд с выполненной целью, вместе с этой, если она уже выполнена. */
  streak: number;
  /** Прошлую неделю не выполнили, но серия сохранилась: один пропуск в месяц можно. */
  forgiven: boolean;
}

export const ACHIEVEMENTS = ['video', 'first_sent', 'first_invite', 'first_interview', 'hired'] as const;
export type AchievementKind = (typeof ACHIEVEMENTS)[number];

export interface Achievement {
  kind: AchievementKind;
  at: string;
  /** Приложение уже поздравило. */
  seen: boolean;
}

export interface Summary {
  stage: SearchStage;
  week: { from: string; sent: number; seen: number; invited: number };
  next_interview: { id: number; at: string; title: string; employer: string | null; address: string | null } | null;
  counts: Record<Stage, number>;
  goal: Goal;
  achievements: Achievement[];
}

/** Готовый текст отклика и отдельно строка со ссылкой на профиль. */
export interface Message {
  text: string;
  link_text: string;
}

export type ApplicationPatch = Partial<Pick<Application, 'stage' | 'method' | 'interview_at' | 'start_at' | 'note'>> & {
  /** Отклик ушёл со ссылкой на профиль: галочка в окне отклика. */
  with_link?: boolean;
};

/** Попытка отклика этим способом (через час бот спросит «Удалось связаться?»); null — человек сказал «Ещё нет». */
export const markTried = (id: number, tried: Method | null) =>
  api<{ application: Application; summary: Summary }>(`/me/applications/${id}`, { method: 'PATCH', body: { tried } });

/** Лайк или отклик, сделанный на телефоне до профиля. */
export interface ImportItem extends ApplicationPatch {
  vacancy: VacancyCopy;
  liked_at: string;
  sent_at?: string | null;
}

export const listApplications = () => api<{ applications: Application[]; summary: Summary }>('/me/applications');

/** «Хочу сюда»: отклик со стадией «Нравится», его ссылка и готовый текст. Для той же вакансии — тот же отклик. */
export const startApplication = (vacancy: VacancyCopy, lang: 'ru' | 'kk') =>
  api<{ application: Application; message: Message | null }>('/me/applications', {
    method: 'POST',
    body: { vacancy, lang },
  });

export const importApplications = (items: ImportItem[]) =>
  api<{ imported: number; applications: Application[]; summary: Summary }>('/me/applications/import', {
    method: 'POST',
    body: { items },
  });

export const getApplication = (id: number) => api<Application>(`/me/applications/${id}`);

export const patchApplication = (id: number, patch: ApplicationPatch) =>
  api<{ application: Application; summary: Summary }>(`/me/applications/${id}`, { method: 'PATCH', body: patch });

export const deleteApplication = (id: number) =>
  api<{ deleted: boolean; summary: Summary }>(`/me/applications/${id}`, { method: 'DELETE' });

/** Цель недели: 3, 5 или 10 откликов; null выключает. */
export const putGoal = (goal: GoalValue | null) => api<{ summary: Summary }>('/me/goal', { method: 'PUT', body: { goal } });

/** Цель с телефона, заведённая до профиля, с прошлыми неделями. Сервер берёт её, только если своей цели нет. */
export const importGoal = (goal: GoalValue | null, history: { week: string; goal: number }[]) =>
  api<{ summary: Summary }>('/me/goal/import', { method: 'POST', body: { goal, history } });

/** Поздравление с новыми достижениями показано. */
export const seenAchievements = () => api<{ ok: boolean }>('/me/achievements/seen', { method: 'POST' });

/** Контакт работодателя из исходного поста: сервер берёт его в момент запроса и не хранит. */
export interface PostContact {
  whatsapp: string | null;
  phone: string | null;
  telegram: string | null;
  /** Сколько ещё вакансий с номером можно открыть сегодня. */
  left: number;
}

export const lookupContact = (vacancyId: string, sourceUrl: string) =>
  api<PostContact>('/me/contact', { method: 'POST', body: { vacancy_id: vacancyId, source_url: sourceUrl } });

// Напоминания: системные сервер сам выводит из откликов и профиля, свои человек заводит сам
// (server/src/reminders.ts). В бот они приходят с 9:00 до 21:00 и не больше двух в день
export type ReminderKind =
  | 'write_again'
  | 'status_check'
  | 'interview_eve'
  | 'interview_soon'
  | 'how_was_it'
  | 'start_eve'
  | 'profile'
  | 'week'
  | 'custom'
  | 'contact_check';
/** Группы, которые включают и выключают в профиле. Свои напоминания не выключаются. */
// digest — подборка новых вакансий по профессиям раз в день: только в боте, во вкладке её нет
export type ReminderGroup = 'applications' | 'interviews' | 'start' | 'profile' | 'week' | 'digest';
export const REMINDER_GROUPS: ReminderGroup[] = ['digest', 'applications', 'interviews', 'start', 'profile', 'week'];

export interface Reminder {
  id: number;
  kind: ReminderKind;
  /** Текст своего напоминания. */
  text: string | null;
  due_at: string;
  expires_at: string | null;
  status: 'waiting' | 'sent' | 'done' | 'dismissed';
  closed_by: 'seeker' | 'system' | null;
  sent_at: string | null;
  /** Ещё ждёт действия: не сделано, не убрано и не прошло. */
  active: boolean;
  application:
    | (Omit<VacancyCopy, 'id'> & {
        id: number;
        vacancy_id: string;
        method: Method | null;
        stage: Stage;
        interview_at: string | null;
        start_at: string | null;
      })
    | null;
  /** У итога недели: цифры прошлой недели. */
  week?: { sent: number; seen: number; invited: number };
}

export interface ReminderSettings {
  off: ReminderGroup[];
  /** Присылать ли в чат бота. В приложении напоминания видны всегда. */
  bot: boolean;
}

export interface Reminders {
  /** Сначала то, что ждёт, по времени, потом история за 30 дней. */
  reminders: Reminder[];
  /** Сколько пора сделать сегодня: счётчик на вкладке. */
  due: number;
  settings: ReminderSettings;
}

export const listReminders = () => api<Reminders>('/me/reminders');

/** «Добавить своё»: at — время в UTC. */
export const addReminder = (text: string, at: string) =>
  api<Reminders & { id: number }>('/me/reminders', { method: 'POST', body: { text, at } });

/** «Готово», «Убрать» или «Отложить» (без until — на час, в окне с 9 до 21). */
export const actOnReminder = (id: number, action: 'done' | 'dismiss' | 'snooze', until?: string) =>
  api<Reminders>(`/me/reminders/${id}`, { method: 'PATCH', body: { action, ...(until ? { until } : {}) } });

export const saveReminderSettings = (settings: ReminderSettings) =>
  api<Reminders>('/me/reminders/settings', { method: 'PUT', body: settings });

/* ---------- vacante 2.0: запись, чаты, надёжность, отзывы, приглашения, выгрузка, жалобы ---------- */

/** Удобное время для собеседования: до трёх вариантов, работодатель увидит их кнопками. */
export const putSlots = (id: number, slots: string[]) =>
  api<{ application: Application }>(`/me/applications/${id}/slots`, { method: 'PUT', body: { slots } });

/** «Не смогу прийти»: собеседование снимается, работодатель получит текст в переписке. */
export const cancelInterview = (id: number, text: string) =>
  api<{ application: Application }>(`/me/applications/${id}/cancel`, { method: 'POST', body: { text } });

export type Level = 'bronze' | 'silver' | 'gold';
export interface Reliability {
  level: Level | null;
  attended: number;
  missed: number;
  cancelled: number;
  next: { level: Level; need: number } | null;
}

export const markAttended = (id: number, attended: 'yes' | 'no') =>
  api<{ application: Application; reliability: Reliability }>(`/me/applications/${id}/attended`, {
    method: 'PUT',
    body: { attended },
  });

export const getReliability = () => api<Reliability>('/me/reliability');

export interface ChatMessage {
  id: number;
  by: 'seeker' | 'employer';
  text: string;
  at: string;
  read_at: string | null;
}

export interface Chat {
  application: Application;
  last: { by: 'seeker' | 'employer'; text: string; at: string } | null;
}

export const listChats = () => api<{ chats: Chat[]; unread: number }>('/me/chats');
export const getMessages = (id: number) =>
  api<{ messages: ChatMessage[]; application: Application }>(`/me/applications/${id}/messages`);
export const sendMessage = (id: number, text: string) =>
  api<{ message: ChatMessage; link: string }>(`/me/applications/${id}/messages`, { method: 'POST', body: { text } });

export const REVIEW_TAGS = ['polite', 'on_time', 'as_described', 'clean', 'late', 'rude', 'different_pay'] as const;
export type ReviewTag = (typeof REVIEW_TAGS)[number];

export const putReview = (id: number, review: { stars: number; tags: ReviewTag[]; text: string }) =>
  api<{ application: Application }>(`/me/applications/${id}/review`, { method: 'PUT', body: review });

export interface VenueReviews {
  count: number;
  stars: number | null;
  tags: { tag: ReviewTag; n: number }[];
}

/** Сводка отзывов о заведении: без входа, только числа. null, если сервер недоступен. */
export async function venueReviews(name: string): Promise<VenueReviews | null> {
  try {
    const res = await fetch(`${API_URL}/venues/reviews?name=${encodeURIComponent(name)}`);
    return res.ok ? ((await res.json()) as VenueReviews) : null;
  } catch {
    return null;
  }
}

export const getReferral = () => api<{ code: string; url: string; invited: number }>('/me/referral');
export const useReferral = (code: string) => api<{ ok: boolean }>('/me/referral', { method: 'POST', body: { code } });

/** Ссылка на файл со всеми своими данными: живёт 10 минут. */
export const exportData = () => api<{ url: string }>('/me/export', { method: 'POST' });

export const REPORT_REASONS = ['fraud', 'prepay', 'contacts', 'closed', 'wrong', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export const reportVacancy = (report: {
  vacancy_id: string;
  title: string;
  employer: string | null;
  url: string | null;
  reason: ReportReason;
  text: string;
}) => api<{ ok: boolean }>('/me/report', { method: 'POST', body: report });

/** Уведомление в ленте под колокольчиком (server/src/notices.ts): что было с откликами и что писал бот. */
export interface Notice {
  id: string;
  kind: 'view' | 'phone' | 'invited' | 'interview' | 'offer' | 'hired' | 'rejected' | 'message' | 'reminder';
  at: string;
  application: { id: number; vacancy_id: string; title: string; title_kk: string | null; employer: string | null; city: string | null } | null;
  viewer: string | null;
  text: string | null;
  /** Вид напоминания у kind reminder: write_again, digest, hot, home… */
  reminder: string | null;
  /** Дошло ли сообщение бота: false — бот заблокирован или ни разу не запускался. */
  delivered: boolean | null;
  unread: boolean;
}
export interface Notices {
  notices: Notice[];
  unread: number;
}

export const listNotices = () => api<Notices>('/me/notices');
export const readNotices = () => api<{ unread: number }>('/me/notices/read', { method: 'POST' });
