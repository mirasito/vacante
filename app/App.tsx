import { StatusBar } from 'expo-status-bar';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { loadCity, loadIds, loadIndex, loadPage } from './src/api';
import { ApplicationsTab, type Focus } from './src/applications/ApplicationsTab';
import { ApplySheet, type Preset } from './src/applications/ApplySheet';
import { applyGate, needsPhoto, offerProfileAfter, withProfileSource } from './src/applications/gate';
import { Celebrate } from './src/applications/Celebrate';
import { Details } from './src/Details';
import { Booking } from './src/Booking';
import { ChatsTab } from './src/Chats';
import { Empty } from './src/Empty';
import { InviteSheet, Locked, ReliabilityCard, ReliabilityPage, ReportSheet } from './src/Extras';
import {
  applyPatch,
  copyOf,
  directAlternatives,
  fromLiked,
  moreLike,
  lastTried,
  localSummary,
  methodsFor,
  sourceOf,
  withGoal,
  type GoalHistory,
} from './src/applications/model';
import { A } from './src/applications/texts';
import { filterCount, matches, shiftTier, subscribeLink, why, type Filter, type Want } from './src/feed';
import { FeedList, type Dir } from './src/FeedList';
import { MAP_SUPPORTED, MapView } from './src/MapView';
import { Filters } from './src/Filters';
import { DEFAULT_NEAR, kmFromHome, type NearKm, type Point } from './src/geo';
import * as i18n from './src/i18n';
import { Icon } from './src/icons';
import {
  addToHomeScreen,
  downloadFile,
  haptic,
  homeScreenStatus,
  initTelegram,
  launchApp,
  launchApply,
  launchBeta,
  launchChat,
  launchCity,
  launchRef,
  launchSource,
  launchFrom,
  launchLang,
  launchEdit,
  launchTab,
  launchVia,
  leaveToSite,
  launchVacancy,
  loadWebFont,
  notify,
  onAppVisible,
  phoneLocation,
  openUrl,
  setPageLang,
  telegram,
  useBackButton,
  type HomeScreen,
} from './src/platform';
import { Onboarding } from './src/Onboarding';
import { SURVEY_WAVE, SurveyCard, surveyOn } from './src/SurveyCard';
import { findLaunched, findOnPages } from './src/openFromLink';
import { dayOf, nextOpen, type Opens } from './src/opens';
import { track } from './src/usage';
import { ApplyPhotoGate } from './src/profile/Photo';
import { canPickPhoto } from './src/profile/photo';
import { ProfileTab } from './src/profile/ProfileTab';
import { Wizard } from './src/profile/Wizard';
import { almaty, P } from './src/profile/texts';
import type { NoticeTarget } from './src/reminders/NoticesList';
import { RemindersTab, type Write } from './src/reminders/RemindersTab';
import { R } from './src/reminders/texts';
import {
  actOnReminder,
  deleteApplication,
  exportData,
  getReliability,
  listNotices,
  markTried,
  readNotices,
  patchApplication,
  putGoal,
  seenAchievements,
  setBeta,
  startApplication,
  useReferral,
  sendEvent,
  sendSentPlain,
  whoAmI,
  type Account,
  type Application,
  type ApplicationPatch,
  type GoalValue,
  type Method,
  type Notices,
  type Reliability,
  type Reminder,
  type VacancyCopy,
} from './src/server';
import { getSession, loadSession, onSessionChange, setSession } from './src/session';
import { read, write } from './src/storage';
import { Cabinet } from './src/employer/Cabinet';
import { Settings } from './src/Settings';
import { useCityFeed } from './src/useCityFeed';
import { useServerTracker } from './src/useServerTracker';
import { useColors } from './src/theme';
import type { Index, Lang, Liked, Vacancy } from './src/types';
import {
  Button,
  Chip,
  dialogName,
  focusTarget,
  LangSwitch,
  Loading,
  Logo,
  ModalArea,
  Retry,
  Screen,
  ScreenTitle,
  SkipLink,
  Tab,
  styles as ui,
} from './src/ui';
import { V } from './src/v2texts';

// hint: подсказку про свайпы закрыли; home: про значок на экране телефона уже спросили;
// beta: открыли по тестовой ссылке ?startapp=beta, профиль можно создать до общего запуска;
// near: включён фильтр «Рядом с домом», радиус в километрах
type Prefs = {
  lang?: Lang;
  city?: string;
  cat?: string | null;
  hint?: boolean;
  home?: boolean;
  beta?: boolean;
  near?: NearKm | null;
  /** Ответы стартовых экранов «Кем работаешь» и «Где и когда»; onboarded — старт пройден или пропущен. */
  want?: Want;
  onboarded?: boolean;
  /** Где был телефон, когда нажали «Рядом со мной» (округлено, только на телефоне). */
  here?: Point;
  filter?: Filter;
  /** Код друга из ссылки ?startapp=ref_…: уходит на сервер, когда появится профиль. */
  ref?: string;
  /** Откуда человек пришёл в первый раз: метка источника из ссылки запуска (канал, реклама, видео). */
  source?: string;
  /** Волна опроса, на карточку которой уже ответили или закрыли её (src/SurveyCard.tsx). */
  survey?: string;
};
type TabName = 'feed' | 'applications' | 'reminders' | 'chats' | 'profile';
/**
 * На что откликаемся. fromLink — пришли по ссылке на отклик из канала, с сайта или из подборки бота.
 * withProfile — кнопка сайта «Откликнуться с профилем» (с 04.12 анкета перед откликом у всех без профиля).
 */
type ApplyTarget = { copy: VacancyCopy; full?: Vacancy; fromLink?: boolean; withProfile?: boolean };
type Seen = Record<string, 'l' | 'r'>;

const samePoint = (a: Point | null, b: Point | null) => a?.lat === b?.lat && a?.lon === b?.lon;

const MAX_LIKED = 300;
// Сколько «Откликнуться» ждёт ответа сервера о профиле. Дольше — сервера считай нет: отклик идёт
// коротким текстом без профиля, как и раньше, когда сервер недоступен
const ACCOUNT_WAIT_MS = 10_000;

/**
 * Открытие приложения для воронки. Сколько дней назад его открывали в прошлый раз, помнит только
 * телефон (opens.ts); серверу уходит одно это число. День запоминаем, когда сервер событие принял:
 * иначе следующее открытие назвалось бы повторным, хотя первое не посчитано.
 */
async function reportOpen(source: string | undefined) {
  const { opens, gap } = nextOpen(await read<Opens | undefined>('opens', undefined), dayOf(Date.now()));
  if (await sendEvent('open', source, gap)) await write('opens', opens);
}
// Значок на экран телефона предлагаем один раз, когда человек уже полистал ленту
const HOME_AFTER = 5;

// Шрифт Onest в вебе и Mini App (design-system/vacante)
loadWebFont();

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const c = useColors();
  const [booted, setBooted] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>({});
  const [index, setIndex] = useState<Index | null>(null);
  // Лента города страницами и вакансии выбранных профессий (src/useCityFeed.ts)
  const { feed, setFeed, setExtra, extraCity, total, setTotal, pages, loadNext, loadAll, loadRoles, withExtra } =
    useCityFeed(prefs.city, index);
  const [seen, setSeen] = useState<Seen>({});
  const [liked, setLiked] = useState<Liked[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<TabName>('feed');
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState<Vacancy | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Карта вакансий ленты (только в вебе: Mini App и /app/ на сайте), src/MapView.tsx
  const [mapOpen, setMapOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Кабинет работодателя: из настроек или по ссылке бота /app/?tab=employer
  // ?tab=post: кнопка «Разместить вакансию» на сайте сразу открывает форму (src/employer/PostForm.tsx)
  const [cabinetOpen, setCabinetOpen] = useState(() => launchTab() === 'employer' || launchTab() === 'post');
  const [locError, setLocError] = useState('');
  // Профиль открыли кнопкой «Рядом с домом», а дома ещё нет: сразу шаг «Где вы живёте?»
  const [profileStart, setProfileStart] = useState<'home' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [home, setHome] = useState<HomeScreen>('unsupported');
  const [account, setAccount] = useState<Account | null>(null);
  // Сервер ответил, кто вошёл и есть ли профиль (или ясно, что ответа не будет). Пока нет, «профиля нет»
  // и «ещё не знаем» выглядят одинаково, поэтому отклик ждёт (applications/gate.ts)
  const [accountKnown, setAccountKnown] = useState(false);
  // Цель недели без профиля: с какой недели какая цель, на телефоне
  const [goalHistory, setGoalHistory] = useState<GoalHistory>([]);
  // С какими достижениями уже поздравили в этом запуске: сервер узнает об этом чуть позже
  const celebrated = useRef(new Set<string>());
  // Свайпы вправо, которые вернули кнопкой «Вернуть», пока сервер их ещё сохранял (tracker server)
  const undoneSaves = useRef(new Set<string>());
  // Какую карточку отклика открыть: из ссылки бота или кнопкой «Перенести» в напоминании
  const [showApp, setShowApp] = useState<{ id: number; focus: Focus } | null>(null);
  // Окно «Как откликнуться?»: копия вакансии и, если есть, вакансия из ленты целиком.
  // preset — готовый текст из напоминания («Написать ещё раз», «Опаздываю»)
  // fromLink — окно открыто ссылкой на отклик: закрыл, не отправив, — остаётся карточка этой вакансии
  // resume — второй шанс при запуске: человек открывал этот способ и не ответил, ушло ли сообщение
  const [applying, setApplying] = useState<{
    copy: VacancyCopy;
    full?: Vacancy;
    preset?: Preset;
    onDone?(): void;
    fromLink?: boolean;
    resume?: Method;
  } | null>(null);
  // vacante 2.0: открытая переписка, экран «Запись», надёжность, «Пригласить друга», жалоба
  const [chat, setChat] = useState<number | null>(null);
  const [booking, setBooking] = useState<Application | null>(null);
  const [reliability, setReliability] = useState<Reliability | null>(null);
  const [reliabilityOpen, setReliabilityOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [reportFor, setReportFor] = useState<Vacancy | null>(null);
  const seenCity = useRef<string | null>(null);
  // Опрос: в этом окне отклика человек открыл WhatsApp, звонок или пост или отметил отправку; surveyAsk — показать карточку
  const sheetActed = useRef(false);
  const [surveyAsk, setSurveyAsk] = useState(false);
  // Ответили или закрыли: на этом устройстве в эту волну больше не спрашиваем
  const closeSurvey = useCallback(() => {
    setSurveyAsk(false);
    setPrefs((p) => ({ ...p, survey: SURVEY_WAVE.id }));
  }, []);
  // Шаг назад внутри вкладки «Профиль» (анкета); null — назад некуда, уходим в ленту
  const profileBack = useRef<(() => boolean) | null>(null);
  // Вакансия из ссылки запуска: открываем один раз, когда загрузится лента города
  const launchedVacancy = useRef(launchVacancy());
  // Ссылка вела на отклик (кнопка «Откликнуться» или «С профилем»): вместо карточки сразу окно отклика
  const launchedApply = useRef(launchApply());
  // Запуск без ссылки на вакансию или вкладку: можно спросить про отклик, на который не ответили «Да»
  const plainLaunch = useRef(!launchVacancy() && !launchTab());
  const resumeAsked = useRef(false);
  const langRef = useRef<Lang>('ru');
  // Короткая анкета: before — до отклика (кнопка «С профилем»), after — после отправленного без профиля
  // отклика, чтобы отправить работодателю ссылку на профиль
  const [quickFor, setQuickFor] = useState<(ApplyTarget & { after?: boolean }) | null>(null);
  // Фото перед откликом: без него окно отклика не открывается (с 04.12)
  const [photoFor, setPhotoFor] = useState<ApplyTarget | null>(null);
  // Профиль сделан после отклика: окно со ссылкой на него для этой вакансии, когда отклик переедет на сервер
  const [linkFor, setLinkFor] = useState<ApplyTarget | null>(null);
  // Нажали «Откликнуться»: ждём, пока станет известно, есть ли профиль, и только потом решаем, что открыть
  const [pendingApply, setPendingApply] = useState<ApplyTarget | null>(null);
  const quickBack = useRef<(() => boolean) | null>(null);
  const tabsRef = useRef<ComponentRef<typeof View>>(null);

  const lang: Lang = prefs.lang ?? 'ru';
  langRef.current = lang;
  const city = prefs.city;
  const t = (key: i18n.Key) => i18n.t(lang, key);

  // Запуск: настройки с устройства, Telegram (язык пользователя), список городов
  useEffect(() => {
    (async () => {
      const [stored, storedLiked, storedGoal, app] = await Promise.all([
        read<Prefs>('prefs', {}),
        read<Liked[]>('liked', []),
        read<GoalHistory>('goal', []),
        initTelegram(),
        loadSession(),
      ]);
      const tgLang = app?.initDataUnsafe?.user?.language_code === 'kk' ? 'kk' : undefined;
      // Открыли по кнопке из подборки бота: сразу город этой подборки. Кнопка «Открыть профиль»
      // передаёт город профиля только на случай, если на этом устройстве город ещё не выбран
      const linkCity = launchTab() === 'profile' && stored.city ? undefined : launchCity();
      const beta = stored.beta || launchBeta();
      const ref = launchRef();
      // Первая метка источника остаётся: по ней воронка в админке видит, откуда пришёл человек
      const source = stored.source ?? launchSource();
      setBeta(beta);
      setPrefs({
        ...stored,
        lang: launchLang() ?? stored.lang ?? tgLang ?? 'ru',
        ...(linkCity ? { city: linkCity } : {}),
        ...(beta ? { beta: true } : {}),
        ...(ref && !stored.ref ? { ref } : {}),
        ...(source ? { source } : {}),
        // Пришёл по кнопке «Откликнуться» под постом: сразу к вакансии, без стартовых вопросов
        ...(launchVacancy() ? { onboarded: true } : {}),
      });
      setLiked(storedLiked);
      setGoalHistory(storedGoal);
      setBooted(true);
      track('app');
      if (app) homeScreenStatus().then(setHome);
      // Вход на сервер Vacante: в Telegram сам, на сайте — если раньше вошли через бота (src/session.ts).
      // Пока сервер не ответил, просто ничего не показываем
      if (app || getSession()) {
        const giveUp = setTimeout(() => setAccountKnown(true), ACCOUNT_WAIT_MS);
        whoAmI().then((who) => {
          clearTimeout(giveUp);
          setAccount(who);
          setAccountKnown(true);
          if (who) void reportOpen(source);
        });
      } else setAccountKnown(true);
    })();
  }, []);

  useEffect(() => setPageLang(lang), [lang]);

  // Вход и выход на сайте вне Telegram: заново узнаём, кто это. Отклики с устройства переносятся
  // в аккаунт сами, когда у него есть профиль (src/useServerTracker.ts)
  useEffect(
    () =>
      onSessionChange(() => {
        if (telegram()) return;
        if (!getSession()) {
          setAccount(null);
          return;
        }
        whoAmI().then(setAccount);
      }),
    [],
  );

  useEffect(() => {
    setError(false);
    loadIndex().then(setIndex, (err) => {
      // Причина видна в консоли браузера и в журнале телефона (logcat) у сборки для Android
      console.warn('Список городов не загрузился', err);
      setError(true);
    });
  }, [attempt]);

  // Города нет в ленте (старая ссылка или в нём не осталось вакансий): просим выбрать заново
  useEffect(() => {
    if (index && city && !index.cities.some((ct) => ct.slug === city)) {
      setPrefs((p) => ({ ...p, city: undefined }));
    }
  }, [index, city]);

  // Вакансии города и то, что в нём уже просмотрено
  useEffect(() => {
    if (!city) return;
    let alive = true;
    setFeed(null);
    setExtra({});
    extraCity.current = city;
    setError(false);
    seenCity.current = null;
    pages.current = { city, next: 2, last: 1, busy: null };
    // Пришли по ссылке на вакансию: список id города качаем сразу, вместе с первой страницей,
    // чтобы, если вакансия дальше 400 свежих, сразу взять её страницу. Ошибка здесь не мешает ленте
    const ids = launchedVacancy.current ? loadIds(city).catch(() => undefined) : undefined;
    Promise.all([loadCity(city), read<Seen>(`seen:${city}`, {})]).then(
      ([{ items, total, pages: last }, stored]) => {
        if (!alive) return;
        // Лента догружается страницами, поэтому просмотренное храним без сверки с первой страницей,
        // но не больше 3000 последних отметок, чтобы память не росла бесконечно
        const kept: Seen = Object.fromEntries(Object.entries(stored).slice(-3000));
        pages.current = { city, next: 2, last, busy: null };
        setTotal(total);
        seenCity.current = city;
        setSeen(kept);
        setHistory([]);
        setFeed(items);
        // Ссылка под постом в канале: открываем эту вакансию; если её уже сняли, остаётся лента города
        const wanted = launchedVacancy.current;
        const launched = findLaunched(items, wanted);
        launchedVacancy.current = undefined;
        // Ссылка на отклик открывает сразу окно отклика (кнопка «С профилем» — сначала короткая анкета,
        // если профиля нет), остальные ссылки на вакансию — её карточку. Смену на день берут в боте
        const show = (v: Vacancy) =>
          launchedApply.current && v.shift !== 'slot'
            ? setPendingApply({ copy: copyOf(v, city), full: v, fromLink: true, withProfile: withProfileSource(launchSource()) })
            : setOpen(v);
        if (launched.vacancy) show(launched.vacancy);
        else if (launched.closed && wanted) {
          // В большом городе вакансия недельной давности уже не в первых 400: берём её страницу по списку id
          void findOnPages(wanted, last, (n) => loadPage(city, n), ids).then((found) => {
            if (!alive) return;
            if (found) show(found);
            else notify(i18n.t(langRef.current, 'vacancyClosed'));
          });
        }
      },
      (err) => {
        console.warn(`Вакансии города ${city} не загрузились`, err);
        if (alive) setError(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [city, attempt]);

  useEffect(() => {
    if (booted) write('prefs', prefs);
  }, [prefs, booted]);
  useEffect(() => {
    if (booted) write('liked', liked);
  }, [liked, booted]);
  useEffect(() => {
    if (booted) write('goal', goalHistory);
  }, [goalHistory, booted]);
  useEffect(() => {
    if (city && seenCity.current === city) write(`seen:${city}`, seen);
  }, [seen, city]);

  useEffect(() => {
    telegram()?.setHeaderColor?.(c.bg);
    telegram()?.setBackgroundColor?.(c.bg);
  }, [c.bg]);

  // Ушли из профиля, так и не сохранив дом: в следующий раз профиль открывается как обычно
  useEffect(() => {
    if (tab !== 'profile') setProfileStart(null);
  }, [tab]);

  // Кнопка «Назад» на Android сначала закрывает выбор города и «Избранное», а не всё приложение
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (picking && city) {
        setPicking(false);
        return true;
      }
      if (tab === 'profile' && profileBack.current?.()) return true;
      if (tab !== 'feed') {
        setTab('feed');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [picking, city, tab]);

  // В Telegram то же самое делает кнопка «Назад» в шапке, а ещё она закрывает карточку вакансии
  useBackButton(
    !!pendingApply || !!quickFor || !!photoFor || !!applying || !!open || mapOpen || filtersOpen || settingsOpen || cabinetOpen || !!booking || reliabilityOpen || inviteOpen || !!reportFor || (picking && !!city) || tab !== 'feed',
    () => {
    if (cabinetOpen) setCabinetOpen(false);
    else if (reportFor) setReportFor(null);
    else if (inviteOpen) setInviteOpen(false);
    else if (reliabilityOpen) setReliabilityOpen(false);
    else if (booking) setBooking(null);
    else if (tab === 'chats' && chat) setChat(null);
    else if (tab === 'chats') setTab('applications');
    else if (filtersOpen) setFiltersOpen(false);
    else if (settingsOpen) setSettingsOpen(false);
    else if (pendingApply) setPendingApply(null);
    else if (quickFor) quickBack.current?.();
    else if (photoFor) setPhotoFor(null);
    else if (applying) closeApplying();
    else if (open) setOpen(null);
    else if (mapOpen) setMapOpen(false);
    else if (picking && city) setPicking(false);
    else if (tab === 'profile' && profileBack.current?.()) return;
    else setTab('feed');
    },
  );

  // Вкладка «Профиль» видна, когда сервер ответил и профили открыты (или это тестировщик)
  const showProfile = !!account && (account.open || !!prefs.beta);
  // Отклики: на сервере, когда есть профиль; без профиля — на телефоне; без сервера — просто «Избранное»
  // «Мои» есть у всех: без профиля отклики и стадии хранятся на телефоне
  const tracker: 'off' | 'local' | 'server' = account?.profile ? 'server' : 'local';

  // «Откликнуться»: без профиля сначала короткая анкета, без фото — фото, потом окно отклика (applications/gate.ts).
  // Решаем здесь, а не в момент нажатия: нажатие в первую секунду после запуска приходит раньше ответа
  // сервера о профиле, а от него зависит, где хранится отклик
  useEffect(() => {
    if (!pendingApply) return;
    const gate = applyGate({
      known: accountKnown,
      canProfile: showProfile,
      hasProfile: !!account?.profile,
      photo: account?.photo,
      canPhoto: canPickPhoto(),
    });
    if (gate === 'wait') return;
    setPendingApply(null);
    if (gate === 'quick') setQuickFor(pendingApply);
    else if (gate === 'photo') setPhotoFor(pendingApply);
    else setApplying(pendingApply);
  }, [pendingApply, accountKnown, showProfile, account]);

  // Открыли кнопкой бота «Открыть профиль» (?tab=profile), из сообщения об отклике (?tab=applications)
  // или из напоминания (?tab=reminders; «Перенести» добавляет &app=<id>: сразу дата собеседования)
  const launched = useRef(false);
  useEffect(() => {
    if (!showProfile || launched.current) return;
    launched.current = true;
    const want = launchTab();
    if (want === 'employer' || want === 'post') return;  // кабинет открыт сразу (cabinetOpen)
    if ((want === 'reminders' || want === 'chats') && !account.profile) return;
    // Напоминание «Где вы живёте?»: сразу экран дома, после сохранения — лента с фильтром «Рядом с домом»
    if (want === 'profile' && launchEdit() === 'home' && account.profile && !account.home) setProfileStart('home');
    if (want) setTab(want);
    if (want === 'chats') setChat(launchChat() ?? null);
    const app = launchApp();
    if (want === 'applications' && app) setShowApp({ id: app, focus: 'interview' });
  }, [showProfile, account]);

  // Отклики и напоминания с сервера, перенос накопленного на телефоне (src/useServerTracker.ts)
  const {
    apps,
    setApps,
    summary,
    setSummary,
    appsFailed,
    reloadApps,
    reminders,
    setReminders,
    remindersFailed,
    refreshReminders,
    putApp,
  } = useServerTracker(tracker, liked, setLiked, goalHistory, setGoalHistory);

  // Лента уведомлений под колокольчиком (server/src/notices.ts): при запуске — ради счётчика непрочитанных,
  // и каждый раз, когда открывают колокольчик
  const [notices, setNotices] = useState<Notices | null>(null);
  useEffect(() => {
    if (tracker !== 'server') return setNotices(null);
    if (tab !== 'reminders' && notices) return;
    let alive = true;
    listNotices().then(
      (n) => alive && setNotices(n),
      () => undefined,
    );
    return () => {
      alive = false;
    };
    // notices в зависимостях не нужен: грузим при входе на вкладку, а не после каждой отметки «прочитано»
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracker, tab]);
  const noticesSeen = useCallback(() => {
    // Отметку «новое» на карточках оставляем до следующего открытия, счётчик на колокольчике гасим сразу
    setNotices((n) => (n ? { ...n, unread: 0 } : n));
    readNotices().catch(() => undefined);
  }, []);
  const openNotice = (target: NoticeTarget) => {
    haptic();
    if (target === 'feed' || target === 'profile' || target === 'reminders') return setTab(target);
    if ('chat' in target) {
      setChat(target.chat);
      return setTab('chats');
    }
    setShowApp({ id: target.application, focus: null });
    setTab('applications');
  };

  // Профиль сделан сразу после отклика: когда отклик с телефона переехал на сервер (там он уже «Отправлен»),
  // открываем окно с готовым текстом и ссылкой на профиль. Раньше нельзя: окно заведёт отклик заново,
  // со стадией «Нравится», и перенос его уже не тронет. Ссылку можно отправить только в WhatsApp или Telegram
  useEffect(() => {
    if (!linkFor || tracker !== 'server' || !apps || liked.some((l) => l.id === linkFor.copy.id)) return;
    setLinkFor(null);
    if (!methodsFor(linkFor.copy).some((m) => m === 'whatsapp' || m === 'telegram')) {
      setTab('applications');
      return;
    }
    const tr = A[lang];
    const title = (lang === 'kk' && linkFor.copy.title_kk) || linkFor.copy.title;
    // Ссылку отправили (открыли WhatsApp или Telegram): отмечаем у отклика, стадия не меняется. Без этого
    // отклик не попадёт в «со ссылкой» и «дошли до работодателя» статистики (server/src/funnel.ts)
    const sent = apps.find((a) => a.vacancy.id === linkFor.copy.id);
    setApplying({
      copy: linkFor.copy,
      full: linkFor.full,
      preset: { kicker: tr.linkKicker, text: tr.linkText(title), link: true, textOnly: true },
      onDone: sent
        ? () =>
            void patchApplication(sent.id, { with_link: true }).then(
              (r) => putApp(r.application, r.summary),
              () => undefined,
            )
        : undefined,
    });
  }, [linkFor, tracker, apps, liked, lang, putApp]);

  // Второй шанс: в прошлый раз человек ушёл из окна отклика в WhatsApp или звонить и не сказал, ушло ли
  // сообщение (Telegram на телефоне часто перезапускает приложение после WhatsApp). Спрашиваем один раз
  // за запуск про самую свежую такую попытку за три дня
  useEffect(() => {
    if (resumeAsked.current || !plainLaunch.current || !accountKnown) return;
    if (applying || pendingApply || quickFor || photoFor || linkFor || open || tab !== 'feed') return;
    if (tracker === 'server' && !apps) return;
    resumeAsked.current = true;
    if (tracker === 'server') {
      const a = lastTried(apps ?? [], Date.now());
      if (a) setApplying({ copy: a.vacancy, resume: a.tried_method });
      return;
    }
    const l = lastTried(liked, Date.now());
    if (l) setApplying({ copy: copyOf(l, l.city), full: l, resume: l.tried_method });
  }, [accountKnown, applying, pendingApply, quickFor, photoFor, linkFor, open, tab, tracker, apps, liked]);

  // Друг пригласил по ссылке: сервер запишет это один раз, когда появится профиль
  useEffect(() => {
    if (tracker !== 'server' || !prefs.ref) return;
    useReferral(prefs.ref).then(
      () => setPrefs((p) => ({ ...p, ref: undefined })),
      () => undefined,
    );
  }, [tracker, prefs.ref]);

  // Надёжность для карточки в профиле: при входе на вкладку и после отметки явки
  useEffect(() => {
    if (tracker !== 'server' || tab !== 'profile') return;
    getReliability().then(setReliability, () => undefined);
  }, [tracker, tab]);

  const unread = (apps ?? []).reduce((n, a) => n + (a.unread ?? 0), 0);
  const unreadRef = useRef(unread);
  unreadRef.current = unread;
  // Чаты прочитали или пришёл ответ: обновим отклики, чтобы значок на вкладке был верным
  const onUnread = useCallback((n: number) => {
    if (n !== unreadRef.current) reloadApps();
  }, [reloadApps]);
  // На вкладке свежее: кнопки в боте меняют и напоминания, и стадии откликов
  useEffect(() => {
    if (tab === 'reminders' || tab === 'profile') refreshReminders();
    if (tab === 'applications') reloadApps();
    if (tab !== 'chats') setChat(null);
  }, [tab, refreshReminders, reloadApps]);

  // Вернулись в приложение: работодатель мог открыть профиль или ответить, а в боте могли нажать кнопку
  useEffect(() => {
    if (tracker !== 'server') return;
    return onAppVisible(() => {
      reloadApps();
      refreshReminders();
    });
  }, [tracker, refreshReminders, reloadApps]);

  const clearShowApp = useCallback(() => setShowApp(null), []);
  const localItems = useMemo(() => liked.map(fromLiked), [liked]);
  const trackerItems = tracker === 'server' ? apps : localItems;
  const trackerSummary = tracker === 'server' ? summary : localSummary(localItems, goalHistory);

  const onGoal = async (goal: GoalValue | null) => {
    if (tracker === 'server') {
      const r = await putGoal(goal);
      setSummary(r.summary);
      return;
    }
    setGoalHistory((h) => withGoal(h, goal));
  };

  // Новое достижение поздравляем один раз, когда не открыто другое окно
  const fresh = tracker === 'server' && summary ? summary.achievements.filter((a) => !a.seen && !celebrated.current.has(a.kind)) : [];
  const closeCelebrate = () => {
    for (const a of fresh) celebrated.current.add(a.kind);
    setSummary((s) => s && { ...s, achievements: s.achievements.map((a) => ({ ...a, seen: true })) });
    seenAchievements().catch(() => undefined);
  };

  /** Отклик без профиля (или сервер не ответил): на телефоне, с той же стадией. */
  const saveLocal = (
    copy: VacancyCopy,
    full: Vacancy | undefined,
    patch: ApplicationPatch & Pick<Liked, 'tried_at' | 'tried_method'>,
  ) => {
    const now = new Date().toISOString();
    setLiked((list) => {
      const known = list.find((x) => x.id === copy.id);
      const base: Liked = known ?? {
        ...(full ?? {
          id: copy.id,
          title: copy.title,
          title_kk: copy.title_kk ?? undefined,
          employer: copy.employer ?? undefined,
          address: copy.address ?? undefined,
          map: copy.map ?? undefined,
          url: copy.url ?? '',
          source_url: copy.source_url ?? undefined,
          contact: copy.contact,
          category: 'other',
          posted_at: now,
        }),
        city: copy.city ?? city ?? '',
        liked_at: now,
      };
      return [applyPatch(base, patch, now), ...list.filter((x) => x.id !== copy.id)].slice(0, MAX_LIKED);
    });
  };

  /** Закрыть окно отклика. Пришли по ссылке на отклик и не отправили — остаётся карточка вакансии, а не лента. */
  const closeApplying = () => {
    const card = applying?.fromLink ? applying.full : undefined;
    // Закрыл, ничего не открыв и не отправив, — под лентой один раз спросим, что помешало (опрос, src/SurveyCard.tsx).
    // Второй шанс при запуске и готовый текст из напоминания не в счёт: там человек уже пробовал
    if (applying && !sheetActed.current && !applying.resume && !applying.preset && prefs.survey !== SURVEY_WAVE.id && surveyOn()) {
      setSurveyAsk(true);
    }
    sheetActed.current = false;
    setApplying(null);
    if (card) setOpen(card);
  };

  const onSent = async (method: Method, app: Application | null, link: boolean) => {
    if (!applying) return;
    sheetActed.current = true;
    // Отклик отправлен: карточку этой вакансии после окна уже не показываем
    setApplying((a) => (a ? { ...a, fromLink: false } : a));
    if (tracker === 'server' && app) {
      // «Написать ещё раз» не отматывает стадию назад
      const patch: ApplicationPatch = app.stage === 'liked' ? { stage: 'sent', method, with_link: link } : { method, with_link: link };
      const r = await patchApplication(app.id, patch);
      putApp(r.application, r.summary);
      return;
    }
    // Отклик без профиля: человек отказался от анкеты. В воронке это обезличенное число, иначе его не отличить от ушедшего.
    // Вакансия и способ связи идут туда же: по ним сервер считает переходы к работодателю, тоже числом
    void sendSentPlain(applying.copy.id, method, prefs.source);
    const known = liked.find((x) => x.id === applying.copy.id);
    saveLocal(applying.copy, applying.full, !known?.stage || known.stage === 'liked' ? { stage: 'sent', method } : { method });
  };

  /**
   * Попытка отклика: человек открыл WhatsApp, звонок или пост, а «Да» ещё не нажал (null — сказал «Ещё нет»).
   * С профилем её запоминает сервер (через час бот спросит «Удалось связаться?»), без профиля — телефон:
   * при следующем запуске приложение спросит само
   */
  const onTried = (m: Method | null, app: Application | null) => {
    if (!applying) return;
    if (m) sheetActed.current = true;
    if (tracker === 'server') {
      if (app) markTried(app.id, m).then((r) => putApp(r.application, r.summary), () => undefined);
      return;
    }
    const known = liked.find((x) => x.id === applying.copy.id);
    if (known?.stage && known.stage !== 'liked') return;
    saveLocal(applying.copy, applying.full, { tried_at: m ? new Date().toISOString() : null, tried_method: m });
  };

  /**
   * «Ещё в похожие» с последнего экрана окна отклика: человек открыл WhatsApp по похожей вакансии (sent false —
   * попытка, через час бот спросит «Удалось связаться?») или сказал «Да, отправил» (sent true).
   */
  const onMore = (v: Vacancy, app: Application | null, sent: boolean) => {
    sheetActed.current = true;
    if (tracker === 'server' && app) {
      const done = sent ? patchApplication(app.id, { stage: 'sent', method: 'whatsapp', with_link: true }) : markTried(app.id, 'whatsapp');
      done.then((r) => putApp(r.application, r.summary), () => undefined);
      return;
    }
    if (sent) void sendSentPlain(v.id, 'whatsapp', prefs.source);
    saveLocal(
      copyOf(v, city ?? null),
      v,
      sent ? { stage: 'sent', method: 'whatsapp' } : { tried_at: new Date().toISOString(), tried_method: 'whatsapp' },
    );
  };

  const patchItem = async (a: Application, patch: ApplicationPatch): Promise<Application> => {
    if (a.id > 0) {
      const r = await patchApplication(a.id, patch);
      putApp(r.application, r.summary);
      return r.application;
    }
    const i = liked.findIndex((x) => x.id === a.vacancy.id);
    const item = liked[i];
    if (!item) return a;
    const next = applyPatch(item, patch);
    setLiked((list) => list.map((x) => (x.id === item.id ? next : x)));
    return fromLiked(next, i);
  };

  const removeItem = async (a: Application) => {
    if (a.id > 0) {
      const r = await deleteApplication(a.id);
      setApps((list) => (list ?? []).filter((x) => x.id !== a.id));
      setSummary(r.summary);
      refreshReminders();
      return;
    }
    setLiked((list) => list.filter((x) => x.id !== a.vacancy.id));
  };

  // Смена на день: «Беру смену» сразу в боте, там номер, подтверждение работодателя и напоминание
  /**
   * Отклик на вакансию: сразу окно отклика. Без профиля — короткий текст, а после отправки окно
   * предлагает профиль за минуту и потом отправить работодателю ссылку на него.
   */
  const beginApply = (target: ApplyTarget) => setPendingApply(target);
  const startApply = (v: Vacancy) => {
    track('apply');
    return v.shift === 'slot' && v.source_url ? openUrl(v.source_url) : city && beginApply({ copy: copyOf(v, city), full: v });
  };

  /** Готовый текст работодателю из напоминания или «Написать ещё раз» в отклике. */
  const presetFor = (kind: Write, title: string, interviewAt?: string | null): Preset => {
    const tr = R[lang];
    if (kind === 'again') return { kicker: tr.againKicker, text: tr.followUp(title), link: true };
    const at = interviewAt ? almaty(Date.parse(interviewAt)) : null;
    const time = at ? `${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}` : '';
    return { kicker: tr.lateKicker, text: tr.lateText(account?.first_name ?? '', time, title), link: false };
  };

  const writeFromReminder = (r: Reminder, kind: Write) => {
    const a = r.application;
    if (!a) return;
    const { id: _id, vacancy_id, method: _m, stage: _s, interview_at, start_at: _st, ...copy } = a;
    const title = (lang === 'kk' && a.title_kk) || a.title;
    setApplying({
      copy: { ...copy, id: vacancy_id },
      preset: presetFor(kind, title, interview_at),
      // «Опаздываю» может понадобиться ещё раз, а «Написать ещё раз» после сообщения сделано
      onDone:
        kind === 'again'
          ? () =>
              void actOnReminder(r.id, 'done').then(
                (next) => setReminders(next),
                () => undefined,
              )
          : undefined,
    });
  };
  // «Рядом»: только вакансии с точкой не дальше радиуса. Точка — дом из профиля на сервере
  // или место, где человек нажал «Рядом со мной» (хранится только на телефоне)
  const homePoint = account?.home ?? prefs.here ?? null;
  const near = homePoint && prefs.near ? prefs.near : null;
  const withinKm = useCallback(
    (v: Vacancy, km: NearKm | null) => {
      if (!km) return true;
      const d = kmFromHome(homePoint, v);
      return d !== null && d <= km;
    },
    [homePoint],
  );
  const isNear = useCallback((v: Vacancy) => withinKm(v, near), [withinKm, near]);
  const filter = useMemo(() => prefs.filter ?? {}, [prefs.filter]);
  useEffect(() => loadRoles(filter.roles), [filter.roles, loadRoles]);
  const inCategory = useCallback((v: Vacancy) => (!prefs.cat || v.category === prefs.cat) && matches(v, filter), [prefs.cat, filter]);
  const cards = useMemo(() => {
    const list = (filter.roles?.length ? withExtra : (feed ?? [])).filter((v) => !seen[v.id] && inCategory(v) && isNear(v));
    // «Смены»: сначала подработка, полная неделя с оплатой за смену в конце (разбор UX 14.12); sort устойчивый
    return filter.shift ? [...list].sort((a, b) => shiftTier(a) - shiftTier(b)) : list;
  }, [feed, withExtra, filter.roles, filter.shift, seen, inCategory, isNear]);
  // Кнопка «Смены» стоит отдельно от «Фильтров», но тоже сужает ленту
  const filters = filterCount(filter) + (filter.shift ? 1 : 0);
  const sheetFilters = filterCount(filter);
  // С фильтром, сферой, «Рядом с домом» или на карте ищем по всему городу, а не по загруженным страницам.
  // Город сменили (в том числе прямо на карте): догружаем, когда пришла его первая страница
  const loaded = !!feed;
  useEffect(() => {
    if (total && loaded && (mapOpen || filtersOpen || filters || near || prefs.cat)) void loadAll();
  }, [total, loaded, mapOpen, filtersOpen, filters, near, prefs.cat, loadAll]);
  const reason = useCallback((v: Vacancy) => why(v, prefs.want, kmFromHome(homePoint, v), lang), [prefs.want, homePoint, lang]);
  // На карте те же сфера, фильтры и «Рядом с домом», что в ленте, но и уже просмотренные: пропадают только скрытые
  const mapItems = useMemo(
    () =>
      mapOpen ? (filter.roles?.length ? withExtra : (feed ?? [])).filter((v) => seen[v.id] !== 'l' && inCategory(v) && isNear(v)) : [],
    [mapOpen, feed, withExtra, filter.roles, seen, inCategory, isNear],
  );
  // Карта показывает весь город, а не только загруженные страницы ленты: догружает эффект выше
  const openMap = () => {
    track('map');
    setMapOpen(true);
  };

  /** «Рядом со мной»: место телефона, округлённое до ~100 м, остаётся только на телефоне. */
  const locate = async () => {
    const r = await phoneLocation();
    if (typeof r === 'string') return r;
    const point = { lat: Math.round(r.lat * 1000) / 1000, lon: Math.round(r.lon * 1000) / 1000 };
    setPref({ here: point });
    return point;
  };
  const locateNear = async () => {
    setLocError('');
    const r = await locate();
    if (typeof r === 'string') setLocError(t(r === 'denied' ? 'locDenied' : 'locFailed'));
    else setPref({ near: DEFAULT_NEAR });
  };
  // Рядом с домом есть вакансии, просто все уже просмотрены
  const nearSeen = useMemo(() => !!near && (feed ?? []).some((v) => inCategory(v) && isNear(v)), [near, feed, inCategory, isNear]);
  const skipped = useMemo(() => Object.values(seen).some((d) => d === 'l'), [seen]);
  const toggleNear = () => {
    haptic();
    if (!near) track('near');
    if (near) setPref({ near: null });
    else if (homePoint) setPref({ near: DEFAULT_NEAR });
    else if (tracker === 'server') {
      // Дома в профиле ещё нет: сначала «Где вы живёте?», после сохранения сразу назад в ленту
      setProfileStart('home');
      setTab('profile');
    } else void locateNear();
  };
  const askHome =
    !prefs.home && (home === 'missed' || home === 'unknown') && Object.keys(seen).length >= HOME_AFTER;

  const onSwipe = useCallback(
    (v: Vacancy, dir: Dir) => {
      haptic(dir === 'right' ? 'medium' : 'light');
      setSeen((s) => ({ ...s, [v.id]: dir === 'right' ? 'r' : 'l' }));
      setHistory((h) => [...h.slice(-49), v.id]);
      if (dir === 'right' && city) {
        // Свайп вправо и сердечко только сохраняют в «Мои»: откликаются кнопкой «Откликнуться».
        // Раньше свайп открывал и окно отклика, хотя многие хотели только сохранить
        if (tracker === 'server') {
          undoneSaves.current.delete(v.id);
          startApplication(copyOf(v, city), lang).then(
            (r) => {
              // «Вернуть» нажали, пока сервер сохранял: сохранённое убираем
              if (!undoneSaves.current.delete(v.id)) return putApp(r.application);
              if (r.application.stage === 'liked') {
                deleteApplication(r.application.id).then(
                  (d) => setSummary(d.summary),
                  () => undefined,
                );
              }
            },
            () => undefined,
          );
        } else {
          setLiked((list) =>
            [{ ...v, city, liked_at: new Date().toISOString() }, ...list.filter((x) => x.id !== v.id)].slice(
              0,
              MAX_LIKED,
            ),
          );
        }
      }
    },
    [city, tracker, lang, putApp, setSummary],
  );

  const undo = () => {
    const id = history[history.length - 1];
    if (!id) return;
    haptic();
    setHistory((h) => h.slice(0, -1));
    setSeen((s) => {
      const { [id]: _, ...rest } = s;
      return rest;
    });
    setLiked((list) => list.filter((x) => x.id !== id));
    // Лайк с профилем уже на сервере: убираем, если откликнуться не успели
    const app = apps?.find((a) => a.vacancy.id === id);
    // Сервер ещё сохраняет этот свайп: уберём, когда ответит
    if (!app && tracker === 'server' && seen[id] === 'r') undoneSaves.current.add(id);
    if (app?.stage === 'liked') {
      deleteApplication(app.id).then(
        (r) => {
          setApps((list) => (list ?? []).filter((x) => x.id !== app.id));
          setSummary(r.summary);
        },
        () => undefined,
      );
    }
  };

  const showSkipped = () =>
    setSeen((s) => Object.fromEntries(Object.entries(s).filter(([, d]) => d === 'r')));

  const setPref = (patch: Prefs) => setPrefs((p) => ({ ...p, ...patch }));

  if (!booted) return <Loading c={c} text="" />;

  // Кабинет работодателя поверх всего: работодателю не нужны выбор города и стартовые вопросы соискателя
  if (cabinetOpen) {
    return (
      <Cabinet
        c={c}
        lang={lang}
        startPost={launchTab() === 'post'}
        from={launchFrom()}
        via={launchVia()}
        // Пришли с сайта по ссылке: назад на сайт, а не в ленту соискателя с выбором города
        onClose={() => {
          if ((launchTab() === 'post' || launchTab() === 'employer') && leaveToSite()) return;
          setCabinetOpen(false);
        }}
      />
    );
  }

  // Первый запуск: язык и город
  if (!city || picking) {
    return (
      <Screen c={c}>
        <View style={styles.pickerHead}>
          <Logo c={c} height={30} />
          <LangSwitch lang={lang} c={c} onChange={(l) => setPref({ lang: l })} />
        </View>
        {account ? (
          <Text style={[styles.account, { color: c.quiet }]}>✓ {i18n.signedIn(lang, account.first_name)}</Text>
        ) : null}
        <ScreenTitle style={[ui.h1, { color: c.ink }]}>{t('chooseCity')}</ScreenTitle>
        {index ? (
          <ScrollView contentContainerStyle={styles.cityList}>
            {index.cities.map((ct) => (
              <Pressable
                key={ct.slug}
                accessibilityRole="button"
                // Имя из видимого текста «Алматы 3407 вакансий»: своё имя с двоеточием axe считал
                // несовпадением с видимым текстом (WCAG 2.5.3)
                {...({ 'aria-current': ct.slug === city ? 'true' : undefined } as object)}
                onPress={() => {
                  haptic();
                  setPref({ city: ct.slug });
                  setPicking(false);
                  setTab('feed');
                }}
                style={[
                  styles.cityRow,
                  { backgroundColor: c.card, borderColor: ct.slug === city ? c.strong : c.line },
                ]}
              >
                <View style={styles.cityLeft}>
                  <Icon name="pin" color={ct.slug === city ? c.accent : c.faint} size={20} />
                  <Text style={[styles.cityName, { color: c.ink }]}>{i18n.cityName(ct, lang)}</Text>
                </View>
                <Text style={[styles.cityCount, { color: c.quiet }]}>{i18n.count(ct.count, lang)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : error ? (
          <Retry c={c} lang={lang} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <Loading c={c} text={t('loading')} />
        )}
      </Screen>
    );
  }

  // Старт из макета: «Кем работаешь» и «Где и когда». Один раз; у кого профиль, тем не нужен
  if (!prefs.onboarded && !account?.profile) {
    return (
      <Onboarding
        c={c}
        lang={lang}
        index={index}
        initial={prefs.want}
        here={prefs.here ?? null}
        near={prefs.near ?? null}
        onLang={(l) => setPref({ lang: l })}
        locate={async () => {
          const r = await locate();
          return r;
        }}
        onDone={(want, here, km) => {
          haptic();
          setPref({
            want,
            onboarded: true,
            ...(here ? { here } : {}),
            near: here ? km : null,
            filter: { ...(prefs.filter ?? {}), roles: want.roles },
          });
          setTab('feed');
        }}
      />
    );
  }

  const cityInfo = index?.cities.find((ct) => ct.slug === city);
  const cityLabel = cityInfo ? i18n.cityName(cityInfo, lang) : city;
  const subscribeUrl = city ? subscribeLink(city, prefs.cat, filter.payFrom, filter.shift) : null;
  // Поверх ленты открыто окно: ленту прячем от скринридера (окна в вебе рисуются отдельно, в body)
  const covered =
    !!open ||
    (!!pendingApply && !accountKnown) ||
    !!quickFor ||
    !!photoFor ||
    !!applying ||
    filtersOpen ||
    settingsOpen ||
    !!booking ||
    reliabilityOpen ||
    inviteOpen ||
    !!reportFor ||
    (!!fresh.length && !applying && !open);
  return (
    <Screen c={c} hidden={covered}>
      {/* Видимого заголовка у ленты нет: h1 для скринридера, на него встаёт фокус после выбора города */}
      <ScreenTitle hidden>{`${lang === 'kk' ? 'Бос орындар' : 'Вакансии'}: ${cityLabel}`}</ScreenTitle>
      <View style={styles.header}>
        <Pressable
          onPress={() => setPicking(true)}
          hitSlop={8}
          style={styles.cityButton}
          accessibilityRole="button"
          // Имя начинается с видимого текста: «Алматы. Выберите город» (голосовое «нажми Алматы» тоже находит)
          accessibilityLabel={`${cityLabel}${near ? ` · ${i18n.upToKm(near, lang)}` : ''}. ${t('chooseCity')}`}
        >
          <Icon name="pin" color={c.accent} />
          <Text style={[styles.cityText, { color: c.ink }]} numberOfLines={1}>
            {cityLabel}
            {near ? ` · ${i18n.upToKm(near, lang)}` : ''}
          </Text>
          <Icon name="down" color={c.faint} />
        </Pressable>
        <View style={styles.headerRight}>
          <LangSwitch lang={lang} c={c} onChange={(l) => setPref({ lang: l })} />
          {tracker === 'server' ? (
            <Pressable
              onPress={() => setTab('reminders')}
              hitSlop={8}
              style={styles.gear}
              accessibilityRole="button"
              accessibilityLabel={V[lang].reminders}
            >
              <Icon name="bell" color={tab === 'reminders' ? c.accent : c.ink} />
              {(reminders?.due ?? 0) + (notices?.unread ?? 0) ? (
                <View style={[styles.dot, { backgroundColor: c.skip, borderColor: c.bg }]}>
                  <Text style={styles.dotText}>{Math.min(99, (reminders?.due ?? 0) + (notices?.unread ?? 0))}</Text>
                </View>
              ) : null}
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => setSettingsOpen(true)}
            hitSlop={8}
            style={styles.gear}
            accessibilityRole="button"
            accessibilityLabel={t('settings')}
          >
            <Icon name="settings" color={c.ink} />
          </Pressable>
        </View>
      </View>

      {tab === 'feed' ? (
        <>
          <SkipLink
            c={c}
            label={lang === 'kk' ? 'Төменгі мәзірге өту' : 'К меню внизу'}
            onPress={() => {
              // В вебе ref — это сам DOM-узел: фокус на выбранную вкладку, иначе на меню целиком
              const menu = tabsRef.current as unknown as (HTMLElement & { focus?(): void }) | null;
              const active = menu?.querySelector?.<HTMLElement>('[role=tab][aria-selected=true]');
              (active ?? menu)?.focus?.();
            }}
          />
          {index ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.cats}
              contentContainerStyle={styles.catsRow}
            >
              <Chip
                c={c}
                active={!!sheetFilters}
                icon="sliders"
                label={sheetFilters ? `${t('filters')} · ${sheetFilters}` : t('filters')}
                toggle={false}
                onPress={() => {
                  track('filters');
                  setFiltersOpen(true);
                }}
              />
              {MAP_SUPPORTED ? <Chip c={c} active={false} toggle={false} icon="map" label={lang === 'kk' ? 'Картада' : 'На карте'} onPress={openMap} /> : null}
              <Chip
                c={c}
                active={!!filter.shift}
                icon="zap"
                label={lang === 'kk' ? 'Ауысымдар' : 'Смены'}
                onPress={() => setPref({ filter: { ...filter, shift: !filter.shift || undefined } })}
              />
              <Chip c={c} active={!!near} icon="home" label={near ? i18n.upToKm(near, lang) : t('near')} onPress={toggleNear} />
              <Chip c={c} active={!prefs.cat} label={t('all')} onPress={() => setPref({ cat: null })} />
              {index.categories
                .filter((cat) => feed?.some((v) => v.category === cat.slug))
                .map((cat) => (
                  <Chip
                    key={cat.slug}
                    c={c}
                    active={prefs.cat === cat.slug}
                    label={i18n.categoryName(cat, lang)}
                    onPress={() => setPref({ cat: cat.slug })}
                  />
                ))}
            </ScrollView>
          ) : null}
          {locError ? <Text style={[styles.locError, { color: c.skip }]}>{locError}</Text> : null}

          <View style={styles.deckArea}>
            {error ? (
              <Retry c={c} lang={lang} onRetry={() => setAttempt((n) => n + 1)} />
            ) : !feed ? (
              <Loading c={c} text={t('loading')} />
            ) : cards.length ? (
              <FeedList
                onEnd={() => void loadNext()}
                items={cards}
                lang={lang}
                c={c}
                home={homePoint}
                reason={reason}
                tip={!prefs.hint}
                onTipDone={() => setPref({ hint: true })}
                onSwipe={onSwipe}
                onOpen={(v) => {
                  track('details');
                  setOpen(v);
                }}
                onApply={startApply}
                header={
                  <View style={styles.countRow}>
                    <Text style={[styles.count, { color: c.quiet }]}>
                      {i18n.count(
                        filters || near || prefs.cat ? cards.length : Math.max(cards.length, total - Object.keys(seen).length),
                        lang,
                      )}
                      {near ? ` · ${t('near').toLowerCase()}` : ''}
                      {filters ? (lang === 'kk' ? ' · сүзгі бойынша' : ' · по фильтрам') : ''}
                    </Text>
                    {history.length ? <Chip c={c} active={false} toggle={false} icon="undo" label={t('undo')} onPress={undo} /> : null}
                  </View>
                }
              />
            ) : near && !nearSeen ? (
              <Empty c={c} icon="home" title={t('nearEmptyTitle')} text={t('nearEmptyText')}>
                <Button c={c} label={t('nearAll')} onPress={() => setPref({ near: null })} />
                {subscribeUrl ? <Button c={c} ghost icon="bell" label={t('subscribe')} onPress={() => openUrl(subscribeUrl)} /> : null}
              </Empty>
            ) : (
              <Empty c={c} icon="search" title={t(filters ? 'noneTitle' : 'endTitle')} text={t(filters ? 'noneText' : 'endText')}>
                {subscribeUrl ? <Button c={c} icon="bell" label={t('subscribe')} onPress={() => openUrl(subscribeUrl)} /> : null}
                {filters ? <Button c={c} ghost label={t('resetFilters')} onPress={() => setPref({ filter: {} })} /> : null}
                {skipped ? <Button c={c} ghost label={t('showSkipped')} onPress={showSkipped} /> : null}
                {near ? <Button c={c} ghost label={t('nearAll')} onPress={() => setPref({ near: null })} /> : null}
                {history.length ? <Button c={c} ghost icon="undo" label={t('undo')} onPress={undo} /> : null}
              </Empty>
            )}
            {surveyAsk && prefs.survey !== SURVEY_WAVE.id ? (
              <SurveyCard c={c} lang={lang} onDone={closeSurvey} />
            ) : askHome && cards.length && prefs.hint ? (
              <View style={[styles.hint, { backgroundColor: c.strong }]}>
                <Text style={[styles.hintText, { color: c.onStrong }]}>{t('homeText')}</Text>
                <Pressable
                  onPress={() => {
                    haptic();
                    addToHomeScreen();
                    setPref({ home: true });
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  style={styles.hintButton}
                >
                  <Text style={[styles.hintOk, { color: c.onStrong }]}>{t('homeAdd')}</Text>
                </Pressable>
                <Pressable
                  onPress={() => setPref({ home: true })}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t('close')}
                  style={styles.hintButton}
                >
                  <Icon name="close" color={c.strongQuiet} size={20} />
                </Pressable>
              </View>
            ) : null}
          </View>
        </>
      ) : tab === 'profile' && showProfile ? (
        <ProfileTab
          c={c}
          lang={lang}
          index={index}
          name={account.first_name}
          city={city}
          backRef={profileBack}
          start={profileStart ?? undefined}
          want={prefs.want}
          source={prefs.source}
          onHome={(point) => {
            setAccount((a) => (a && !samePoint(a.home, point) ? { ...a, home: point } : a));
            // Дом сохранили после кнопки «Рядом с домом»: назад в ленту, фильтр уже включён
            if (point && profileStart === 'home') {
              setProfileStart(null);
              setPref({ near: DEFAULT_NEAR });
              setTab('feed');
            }
          }}
          onPhoto={(has) => setAccount((a) => (a && a.photo !== has ? { ...a, photo: has } : a))}
          onProfile={(has) => {
            setAccount((a) => (a ? { ...a, profile: has, home: has ? a.home : null } : a));
            if (!has) {
              setApps(null);
              setSummary(null);
              setReminders(null);
            }
          }}
          reminders={
            tracker === 'server'
              ? { data: reminders, onChange: setReminders, onOpenAll: () => setTab('reminders') }
              : undefined
          }
          extra={
            tracker === 'server' ? (
              <View style={styles.extra}>
                {/* Переписка с работодателями: только когда она есть */}
                {unread || (apps ?? []).some((a) => (a.messages ?? 0) > 0) ? (
                  <Button
                    c={c}
                    ghost={!unread}
                    icon="chat"
                    label={unread ? `${V[lang].chats} · ${unread}` : V[lang].chats}
                    onPress={() => setTab('chats')}
                  />
                ) : null}
                <ReliabilityCard c={c} lang={lang} data={reliability} onOpen={() => setReliabilityOpen(true)} />
                <Button c={c} ghost icon="user" label={V[lang].invite} onPress={() => setInviteOpen(true)} />
              </View>
            ) : undefined
          }
        />
      ) : tab === 'chats' && tracker === 'server' ? (
        <ChatsTab c={c} lang={lang} open={chat} onOpen={setChat} onUnread={onUnread} />
      ) : tab === 'chats' || (tab === 'profile' && !showProfile) ? (
        <Locked
          c={c}
          lang={lang}
          what={tab === 'chats' ? 'chats' : 'profile'}
          where={!telegram() && !getSession() ? 'browser' : showProfile ? 'ready' : account ? 'closed' : 'offline'}
          onProfile={() => setTab('profile')}
          openUrl={openUrl}
          city={city}
          subscribeUrl={subscribeUrl}
        />
      ) : tab === 'reminders' && tracker === 'server' ? (
        <RemindersTab
          c={c}
          lang={lang}
          data={reminders}
          failed={remindersFailed}
          onRetry={refreshReminders}
          onChange={setReminders}
          onWrite={writeFromReminder}
          onOpenApplication={(id, focus) => {
            setShowApp({ id, focus });
            setTab('applications');
          }}
          onStage={async (id, stage) => {
            const r = await patchApplication(id, { stage });
            putApp(r.application, r.summary);
          }}
          onNotYet={async (id) => {
            const r = await markTried(id, null);
            putApp(r.application, r.summary);
          }}
          onRecord={() => setTab('profile')}
          onTab={setTab}
          notices={notices}
          onNoticesSeen={noticesSeen}
          onNotice={openNotice}
        />
      ) : (
        <ApplicationsTab
          c={c}
          lang={lang}
          items={trackerItems}
          summary={trackerSummary}
          local={tracker === 'local'}
          failed={appsFailed}
          onRetry={() => reloadApps()}
          onApply={(a, again) =>
            again
              ? setApplying({
                  copy: a.vacancy,
                  preset: presetFor('again', (lang === 'kk' && a.vacancy.title_kk) || a.vacancy.title),
                })
              : // Первый отклик из «Моих» — через ту же проверку профиля и фото, что и из ленты
                beginApply({ copy: a.vacancy })
          }
          onPatch={patchItem}
          onDelete={removeItem}
          onGoal={onGoal}
          onMakeProfile={() => setTab('profile')}
          signIn={!telegram() && !account}
          show={showApp}
          onShown={clearShowApp}
          onBooking={tracker === 'server' ? setBooking : undefined}
          onInvite={tracker === 'server' ? () => setInviteOpen(true) : undefined}
          onSimilar={(a) => {
            // Лента с профессией отклика (и городом вакансии): то, что знает лента, иначе профессии из стартовых вопросов
            const known = new Set(index?.roles?.map((r) => r.title) ?? []);
            const own = a.vacancy.title.split(', ').filter((r) => known.has(r));
            const roles = own.length ? own : (prefs.want?.roles ?? []);
            setPref({
              ...(a.vacancy.city && a.vacancy.city !== city ? { city: a.vacancy.city } : {}),
              filter: { ...(prefs.filter ?? {}), roles },
            });
            track('similar');
            setTab('feed');
          }}
        />
      )}

      <View ref={tabsRef} style={[styles.tabs, { borderColor: c.line, backgroundColor: c.card }]} role="tablist" {...focusTarget}>
        <Tab c={c} active={tab === 'feed'} icon="pin" label={t('feed')} onPress={() => setTab('feed')} />
        {/* «Чаты» не отдельной вкладкой, а внутри «Мои» (разбор UX 14.12: с 01.12 работодатели написали 1 сообщение).
            Новое сообщение видно красным значком на «Мои» */}
        <Tab
          c={c}
          active={tab === 'applications' || tab === 'chats'}
          icon="calendar"
          label={A[lang].tab}
          badge={unread || trackerItems?.length}
          alert={!!unread}
          onPress={() => setTab('applications')}
        />
        <Tab c={c} active={tab === 'profile'} icon="user" label={P[lang].tab} onPress={() => setTab('profile')} />
      </View>

      {/* Карта раньше страницы вакансии: вакансия, открытая с карты, встаёт поверх неё */}
      {MAP_SUPPORTED ? (
        <Modal visible={mapOpen} animationType="slide" onRequestClose={() => setMapOpen(false)} {...dialogName(lang === 'kk' ? 'Картадағы вакансиялар' : 'Вакансии на карте')}>
          <ModalArea>
            {mapOpen ? (
              <MapView
                items={mapItems}
                city={cityInfo}
                cities={index?.cities ?? []}
                onCity={(slug) => {
                  haptic();
                  setPref({ city: slug });
                }}
                loading={!feed}
                lang={lang}
                c={c}
                home={homePoint}
                onOpen={(v) => {
                  track('map_open');
                  track('details');
                  setOpen(v);
                }}
                onClose={() => setMapOpen(false)}
                locate={locate}
              />
            ) : null}
          </ModalArea>
        </Modal>
      ) : null}
      <Modal visible={!!open} animationType="slide" onRequestClose={() => setOpen(null)} {...dialogName(open ? i18n.title(open, lang) : '')}>
        {/* У модального окна своя иерархия view: отступы под вырез экрана считаем заново */}
        <ModalArea>
          {open ? (
            <Details
              v={open}
              lang={lang}
              c={c}
              home={homePoint}
              all={feed ?? []}
              onOther={(v) => {
                track('details');
                setOpen(v);
              }}
              onReport={account ? () => setReportFor(open) : undefined}
              onClose={() => setOpen(null)}
              onSave={() => {
                track('save');
                setOpen(null);
                onSwipe(open, 'right');
              }}
              // То же, что свайп влево, но кнопкой: свайп доступен не всем (WCAG 2.5.7)
              onHide={() => {
                track('hide');
                setOpen(null);
                onSwipe(open, 'left');
              }}
              onApply={() => {
                setOpen(null);
                startApply(open);
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>
      {/* Нажали «Откликнуться» раньше, чем сервер ответил о профиле: ждём ответа, анкету не пропускаем */}
      <Modal
        visible={!!pendingApply && !accountKnown}
        animationType="fade"
        onRequestClose={() => setPendingApply(null)}
        {...dialogName(t('loading'))}
      >
        <ModalArea>
          <Loading c={c} text="" />
        </ModalArea>
      </Modal>
      <Modal visible={!!quickFor} animationType="slide" onRequestClose={() => void quickBack.current?.()} {...dialogName(P[lang].tab)}>
        <ModalArea>
          {quickFor && account ? (
            <Wizard
              c={c}
              lang={lang}
              index={index}
              name={account.first_name}
              city={city}
              existing={null}
              seed={prefs.want}
              quick
              source={prefs.source}
              backRef={quickBack}
              onCancel={() => {
                // С 04.12 без профиля окно отклика не открываем (решение Мираса): «Назад» просто закрывает анкету.
                // После отклика: отклик уже отправлен, тоже просто закрываем
                setQuickFor(null);
              }}
              onDone={(view) => {
                setAccount((a) => (a ? { ...a, profile: true, photo: !!view.photo } : a));
                // После отклика: окно со ссылкой на профиль откроется, когда отклик переедет на сервер
                if (quickFor.after) setLinkFor(quickFor);
                // До отклика: фото обязательно, без него окно отклика не открываем
                else if (needsPhoto({ photo: !!view.photo, canPhoto: canPickPhoto() })) setPhotoFor(quickFor);
                else setApplying(quickFor);
                setQuickFor(null);
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>

      <Modal visible={!!photoFor} animationType="slide" onRequestClose={() => setPhotoFor(null)} {...dialogName(P[lang].photoGateTitle)}>
        <ModalArea>
          {photoFor && account ? (
            <ApplyPhotoGate
              c={c}
              lang={lang}
              name={account.first_name}
              onCancel={() => setPhotoFor(null)}
              onPhoto={() => setAccount((a) => (a ? { ...a, photo: true } : a))}
              onDone={() => {
                setApplying(photoFor);
                setPhotoFor(null);
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>

      <Modal visible={!!applying} animationType="slide" onRequestClose={closeApplying} transparent {...dialogName(t('apply'))}>
        <ModalArea>
          {applying ? (
            <ApplySheet
              key={`${applying.copy.id}-${applying.preset?.kicker ?? ''}-${applying.resume ?? ''}`}
              preset={applying.preset}
              onDone={applying.onDone}
              resume={applying.resume}
              onTried={onTried}
              source={prefs.source}
              anonymous={!telegram() && !account}
              index={index}
              alternatives={
                applying.full && sourceOf(applying.copy.source_url) === 'hh'
                  ? directAlternatives(applying.full, filter.roles?.length ? withExtra : (feed ?? []))
                  : undefined
              }
              more={
                applying.full && !applying.preset && !applying.resume
                  ? moreLike(
                      applying.full,
                      filter.roles?.length ? withExtra : (feed ?? []),
                      new Set([...(apps ?? []).filter((a) => a.stage !== 'liked').map((a) => a.vacancy.id), ...liked.filter((l) => l.stage && l.stage !== 'liked').map((l) => l.id)]),
                    )
                  : undefined
              }
              onMore={onMore}
              onAlternative={(v) => {
                // Нет аккаунта hh.kz: похожая вакансия с номером, окно отклика сразу для неё
                track('similar');
                sheetActed.current = false;
                setApplying(null);
                void startApply(v);
              }}
              onSignedIn={() => {
                // Вошли после отклика с сайта: дальше профиль, отклик с телефона переедет в него
                setApplying(null);
                setTab('profile');
              }}
              c={c}
              lang={lang}
              vacancy={applying.copy}
              server={tracker === 'server'}
              name={account?.first_name ?? ''}
              onStarted={(a) => putApp(a)}
              onSent={onSent}
              onClose={closeApplying}
              onMakeProfile={
                !applying.preset && offerProfileAfter({ canProfile: showProfile, hasProfile: !!account?.profile })
                  ? () => {
                      setQuickFor({ copy: applying.copy, full: applying.full, after: true });
                      setApplying(null);
                    }
                  : undefined
              }
              onOpenTracker={() => {
                setApplying(null);
                setTab('applications');
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>
      <Modal visible={filtersOpen} animationType="slide" transparent onRequestClose={() => setFiltersOpen(false)} {...dialogName(t('filters'))}>
        <ModalArea>
          {filtersOpen ? (
            <Filters
              c={c}
              lang={lang}
              index={index}
              value={filter}
              near={near}
              canNear={!!homePoint}
              pool={(feed ?? []).filter((v) => !seen[v.id] && (!prefs.cat || v.category === prefs.cat))}
              rolePool={withExtra.filter((v) => !seen[v.id] && (!prefs.cat || v.category === prefs.cat))}
              onRoles={loadRoles}
              isNear={withinKm}
              onLocate={() => void locateNear()}
              onApply={(f, km) => {
                setPref({ filter: f, near: km });
                setFiltersOpen(false);
              }}
              onClose={() => setFiltersOpen(false)}
            />
          ) : null}
        </ModalArea>
      </Modal>
      <Modal visible={settingsOpen} animationType="slide" onRequestClose={() => setSettingsOpen(false)} {...dialogName(t('settings'))}>
        <ModalArea>
          {settingsOpen ? (
            <Settings
              c={c}
              lang={lang}
              subscribeUrl={subscribeUrl}
              server={tracker === 'server'}
              onLang={(l) => setPref({ lang: l })}
              onReminders={() => {
                setSettingsOpen(false);
                setTab('reminders');
              }}
              onProfile={() => {
                setSettingsOpen(false);
                setTab('profile');
              }}
              onRestart={() => {
                setSettingsOpen(false);
                setPref({ onboarded: false });
              }}
              onClear={() => {
                setSettingsOpen(false);
                setLiked([]);
                setSeen({});
                setHistory([]);
                setPrefs((p) => ({ lang: p.lang, city: p.city, beta: p.beta }));
              }}
              onClose={() => setSettingsOpen(false)}
              onEmployer={() => {
                setSettingsOpen(false);
                setCabinetOpen(true);
              }}
              site={
                telegram()
                  ? undefined
                  : {
                      signedIn: account ? account.first_name : getSession() ? '' : null,
                      onSignIn: () => {
                        setSettingsOpen(false);
                        setTab('profile');
                      },
                      onSignOut: () => {
                        setSettingsOpen(false);
                        setSession('');
                        setTab('feed');
                      },
                    }
              }
              onInvite={() => setInviteOpen(true)}
              onExport={async () => {
                const { url } = await exportData();
                downloadFile(url, 'vacante-data.json');
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>
      <Modal visible={!!booking} animationType="slide" onRequestClose={() => setBooking(null)} {...dialogName(V[lang].bookingTitle)}>
        <ModalArea>
          {booking ? (
            <Booking
              key={`${booking.id}-${booking.updated_at}`}
              c={c}
              lang={lang}
              app={booking}
              onClose={() => setBooking(null)}
              onChange={(a, rel) => {
                putApp(a);
                setBooking(a);
                if (rel) setReliability(rel);
              }}
              onChat={() => {
                setChat(booking.id);
                setBooking(null);
                setTab('chats');
              }}
              onSetTime={() => {
                setShowApp({ id: booking.id, focus: 'interview' });
                setBooking(null);
                setTab('applications');
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>
      <Modal
        visible={reliabilityOpen}
        animationType="slide"
        onRequestClose={() => setReliabilityOpen(false)}
        {...dialogName(V[lang].reliability)}
      >
        <ModalArea>{reliabilityOpen ? <ReliabilityPage c={c} lang={lang} onClose={() => setReliabilityOpen(false)} /> : null}</ModalArea>
      </Modal>
      <Modal visible={inviteOpen} animationType="slide" transparent onRequestClose={() => setInviteOpen(false)} {...dialogName(V[lang].invite)}>
        <ModalArea>{inviteOpen ? <InviteSheet c={c} lang={lang} onClose={() => setInviteOpen(false)} /> : null}</ModalArea>
      </Modal>
      <Modal visible={!!reportFor} animationType="slide" transparent onRequestClose={() => setReportFor(null)} {...dialogName(V[lang].report)}>
        <ModalArea>
          {reportFor ? (
            <ReportSheet
              c={c}
              lang={lang}
              v={reportFor}
              onClose={() => setReportFor(null)}
              onSent={() => {
                // Вакансию, на которую пожаловались, в ленте больше не показываем
                setSeen((x) => ({ ...x, [reportFor.id]: 'l' }));
                setOpen(null);
              }}
            />
          ) : null}
        </ModalArea>
      </Modal>
      {fresh.length && !applying && !open ? (
        <Celebrate
          c={c}
          lang={lang}
          list={fresh}
          onClose={closeCelebrate}
          onInvite={() => {
            closeCelebrate();
            setInviteOpen(true);
          }}
        />
      ) : null}
      <StatusBar style="auto" />
    </Screen>
  );
}

const styles = StyleSheet.create({
  pickerHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 12,
  },
  account: { fontSize: 13, paddingHorizontal: 20, marginTop: -4, marginBottom: 8 },
  cityList: { paddingHorizontal: 20, paddingBottom: 24, gap: 8 },
  cityRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    minHeight: 56,
    borderRadius: 14,
    borderWidth: 1,
  },
  cityLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cityName: { fontSize: 16, fontWeight: '700' },
  cityCount: { fontSize: 13, fontWeight: '600' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 8,
  },
  cityButton: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minHeight: 44 },
  cityText: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  cats: { flexGrow: 0 },
  catsRow: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8, gap: 8 },
  deckArea: { flex: 1 },
  countRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 36 },
  count: { fontSize: 13, fontWeight: '600' },
  // Подсказка в потоке под лентой, а не поверх неё: поверх она закрывала кнопку в фокусе (WCAG 2.4.11)
  hint: {
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 12,
    borderRadius: 16,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  hintText: { flex: 1, fontSize: 14, lineHeight: 19 },
  hintOk: { fontSize: 15, fontWeight: '800', textDecorationLine: 'underline' },
  hintButton: { minHeight: 24, minWidth: 24, justifyContent: 'center', alignItems: 'center' },
  tabs: { flexDirection: 'row', borderTopWidth: 1, paddingHorizontal: 8 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  gear: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  dot: {
    position: 'absolute',
    top: 2,
    right: 0,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotText: { color: '#fff', fontSize: 10, fontWeight: '800', lineHeight: 12 },
  extra: { gap: 10 },
  locError: { fontSize: 13, paddingHorizontal: 20, paddingBottom: 6 },
});
