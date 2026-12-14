// Запросы кабинета и формы размещения к боту (bot/src/cabinet.js, bot/src/webpost.js) и общие типы.
import { authHeader, initData, setSession } from '../session';
import { withCame, type Came } from './came';

export const WORKER = 'https://vacante-bot.vacante-kz.workers.dev';
export const CABINET_URL = `${WORKER}/api/cabinet`;

export type CabinetJob = {
  id: number;
  kind: 'vacancy' | 'shift';
  title: string;
  company: string;
  city: string;
  salary: string;
  status: 'payment' | 'pending' | 'approved' | 'rejected' | 'closed';
  status_text: string;
  applications: number;
  confirmed?: number;
  need?: number;
  shift_date?: string;
  pro_until: string | null;
  url: string | null;
  /** Закрыта или ушла с сайта по сроку: «Разместить ещё раз» копией (action again). */
  again?: boolean;
  /** invoice: ждём оплату по счёту на компанию, а не перевод на Kaspi. */
  pay: { amount: number; tariff: 'basic' | 'pro'; waiting: boolean; invoice?: boolean } | null;
  boost: { price: number; days: number; shift: boolean; active?: boolean; waiting: boolean } | null;
};

export type CabinetState = {
  user: { id: number; first_name: string };
  admin: boolean;
  jobs: CabinetJob[];
  credits: number;
  kaspi: string | null;
  tariffs: { post: number; pro: number; days: number; shift_pro: number; packs: { count: number; price: number; days: number }[] } | null;
  pack_waiting: boolean;
  bot: string;
  /** Начатая вакансия: в форме на сайте или в анкете бота (bot/src/webpost.js draftView). */
  draft?: (PostFields & { id: number }) | null;
  /** Кабинеты на сайте p.vacante.kz/e/ (bot/src/server.js siteCabinets): нажатия по вакансиям и «Поднять в топ». */
  site?: { name: string; url: string }[];
};

export type PostFields = {
  city: string;
  title: string;
  company: string;
  salary: string;
  schedule: string;
  address: string;
  details: string;
};

export type PostInfo = {
  cities: [string, string][];
  titles: string[];
  limits: Record<string, number>;
  required: string[];
  tariffs: { post: number; pro: number; days: number; packs: { count: number; price: number; days: number }[] } | null;
  bot: string;
};

export const POST_URL = `${WORKER}/api/post`;

export type Action = {
  action: string;
  id?: number;
  count?: number;
  text?: string;
  fields?: Partial<PostFields>;
  tariff?: string;
  /** Ответ на «Похоже, это та же вакансия»: new — другая, номер — заменить ту этой. */
  dup?: 'new' | number;
  /** Черновик, который вернули с оплаты кнопкой «Изменить» (unsubmit). */
  draft_id?: number;
} & Came;
/** Похожая вакансия того же работодателя ещё ждёт оплаты (bot/src/posting.js similarJob): форма спрашивает, та же ли. */
export type Duplicate = { id: number; title: string; waiting: boolean; paid: boolean; replace: boolean };
export type ActionResult = CabinetState & {
  message?: string;
  error?: string;
  submitted?: number;
  outcome?: 'payment' | 'pending';
  /** «Я оплатил» днём за Базовый: вакансия уже на проверке, перевод сверят позже (bot/src/payments.js requestPost). */
  early?: boolean;
  duplicate?: Duplicate;
  draft?: PostFields & { id: number };
};

export const money = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ₸`;

export class AuthError extends Error {}

export async function call(init?: Action): Promise<ActionResult> {
  const res = await fetch(CABINET_URL, {
    method: init ? 'POST' : 'GET',
    headers: { Authorization: authHeader(), ...(init ? { 'Content-Type': 'application/json' } : {}) },
    body: init ? JSON.stringify(init) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !initData()) {
    setSession('');  // ключ устарел: войти ещё раз
    throw new AuthError(data.error || 'auth');
  }
  if (init) {
    if (!data.state) throw new Error(data.error || `HTTP ${res.status}`);
    return {
      ...data.state,
      message: data.message,
      error: data.error,
      submitted: data.submitted,
      outcome: data.outcome,
      duplicate: data.duplicate,
      draft: data.draft,
    };
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}


/**
 * Открытая часть формы: города, тарифы, разбор текста и оформление (без входа).
 * came — откуда пришли на форму: в адресе запроса настроек и в теле остальных, бот считает по ним воронку формы.
 */
export async function postApi<T>(came: Came, body?: object): Promise<T & { error?: string }> {
  const res = await fetch(body ? POST_URL : withCame(POST_URL, came), {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify({ ...body, ...came }) : undefined,
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  return data;
}
