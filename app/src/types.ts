import type { ApplicationPatch, ContactKind, Method } from './server';

export type Lang = 'ru' | 'kk';

export interface Vacancy {
  id: string;
  title: string;
  title_kk?: string;
  category: string;
  employer?: string;
  pay?: string;
  pay_kk?: string;
  monthly?: string;
  monthly_kk?: string;
  /** Верх вилки в месяц, ₸: фильтр «Зарплата от». */
  pay_month?: number;
  schedule?: string;
  perks?: string[];
  perks_kk?: string[];
  address?: string;
  map?: string;
  /** Точка адреса работы: по ней видно, далеко ли от дома. Ставит hh.kz или находит OpenStreetMap. */
  lat?: number;
  lon?: number;
  /** Точка из OpenStreetMap: рядом с расстоянием пишем «© OpenStreetMap» (так требует лицензия ODbL). */
  osm?: boolean;
  /** Точка примерная: адрес не нашёлся точно, она посередине улицы или микрорайона. */
  approx?: boolean;
  posted_at: string;
  top?: boolean;
  url: string;
  source_url?: string;
  text?: string;
  avatar?: string;
  /** Ссылки заведения (если оно найдено): для страницы заведения. */
  venue?: { instagram?: string; website?: string; gis?: string };
  /** Какие контакты есть в исходном посте: по ним окно «Как откликнуться?» показывает кнопки. */
  contact?: ContactKind[];
  /** Смена или подработка: part — подработка, day — оплата за смену, hour — почасовая, daily — платят каждый день. */
  shift?: ShiftKind;
  /** Смена на день от работодателя (shift = slot): «сб, 07.11», «10:00–22:00», сколько человек нужно. */
  shift_day?: string;
  shift_day_kk?: string;
  shift_time?: string;
  need?: number;
}

/** slot — смена на конкретный день от работодателя, «Беру смену» в боте. */
export type ShiftKind = 'slot' | 'part' | 'day' | 'hour' | 'daily';

export interface City {
  slug: string;
  name: string;
  name_kk: string;
  count: number;
  /** Центр города (широта, долгота): метка города на карте вакансий. В старых index.json его нет. */
  at?: [number, number];
}

export interface Category {
  slug: string;
  name: string;
  name_kk: string;
}

/** Профессия для анкеты «Кем хочу работать». */
export interface Role {
  title: string;
  title_kk: string;
  category: string;
  /** Файл всех вакансий этой профессии в городе (app/data/<город>/<key>.json), если они не влезли в ленту. */
  key?: string;
}

export interface Index {
  updated_at: string;
  cities: City[];
  categories: Category[];
  /** Профессии, частые в вакансиях первыми (с ноября 2026). */
  roles?: Role[];
}

/**
 * Понравившаяся вакансия на телефоне. Без профиля это и есть отклик: стадия, способ и заметка
 * живут только здесь, а с профилем всё переезжает на сервер (server.importApplications).
 */
export interface Liked extends Vacancy, ApplicationPatch {
  city: string;
  liked_at: string;
  method?: Method | null;
  sent_at?: string | null;
  /** Открыл WhatsApp, звонок или пост из окна отклика, а «Да, отправлено» не нажал: при запуске спросим. */
  tried_at?: string | null;
  tried_method?: Method | null;
}
