// Размещение вакансии целиком здесь, на сайте и в приложении, без анкеты в чате с ботом.
// 1. Заполнить: вставить готовый текст или ссылку (hh.kz, пост в Telegram), загрузить PDF, Word, фото или скриншот
//    (текст из файла достаёт сервер, server/src/extract.ts) — поля заполнятся сами, или вписать руками.
//    Черновик хранится на устройстве сразу, а после входа ещё и в боте (действие save): его можно дописать и в чате.
// 2. Проверить: бот приводит текст в порядок (bot/src/tidy.js), работодатель видит карточку, как её увидят кандидаты,
//    и выбирает тариф.
// 3. Оплатить: платный тариф ставит вакансию в «ждёт оплаты» (bot/src/webpost.js), на проверку она уходит только
//    после подтверждения перевода. Реквизиты Kaspi и «Я оплатил» здесь же.
// Вход через Telegram нужен один раз перед отправкой: туда приходят отклики кандидатов.
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Icon } from '../icons';
import { canPickPhoto, pickFile, shrinkPhoto } from '../profile/photo';
import { API_URL } from '../server';
import { Login } from '../Login';
import { authHeader } from '../session';
import { read, write } from '../storage';
import type { Colors } from '../theme';
import type { Lang } from '../types';
import { Button, Chip, focusTarget, Live, Loading, ScreenTitle, spaceKey, styles as ui } from '../ui';
import { AuthError, call, money, postApi, type ActionResult, type CabinetState, type Duplicate, type PostFields, type PostInfo } from './api';
import { cameOf } from './came';
import DEFAULTS from './postDefaults.json';
import { PayBox } from './PayBox';

const LOCAL = 'vacante.postDraft';
/** Убрать черновик с устройства: форма возьмёт черновик из бота (например, копию старой вакансии). */
export const forgetLocalDraft = () => write(LOCAL, null);
const EMPTY: PostFields = { city: '', title: '', company: '', salary: '', schedule: '', address: '', details: '' };
type Tariff = 'basic' | 'pro' | 'credit' | 'free';

const T = {
  ru: {
    title: 'Разместить вакансию',
    back: 'Назад',
    steps: ['Заполнить', 'Проверить', 'Оплатить'],
    lead: 'Вакансия выйдет на vacante.kz, в приложении, в подборках тем, кто ищет работу, и в Telegram-канале вашего города.',
    seekerQ: 'Ищете работу, а не сотрудников?',
    seekerGo: 'Смотреть вакансии →',
    price: (basic: string, pro: string, days: number) =>
      `Цена: Базовый ${basic} на 30 дней, Про ${pro} на ${days} дней. Сначала заполните и посмотрите карточку, оплата в конце: Kaspi или счёт на ТОО/ИП.`,
    pasteTitle: 'Есть готовое объявление?',
    pasteLead: 'Вставьте сюда текст вакансии или ссылку на неё (hh.kz, пост в Telegram-канале). Поля ниже заполнятся сами.',
    fileLead: 'Или загрузите объявление файлом: PDF, Word, фото или скриншот. Текст из него мы прочитаем сами.',
    fileGo: '📎 Загрузить PDF, Word или фото',
    fileBig: 'Файл больше 8 МБ. Пришлите фото или PDF поменьше или вставьте текст.',
    pasteHint: 'Например: Требуется повар в кафе «Арман», 15 000 ₸ за смену, Алматы, график 2/2…',
    pasteGo: '✨ Заполнить поля',
    pasted: (names: string) => `Заполнили: ${names}. Проверьте поля ниже и допишите, чего нет.`,
    or: 'или заполните вручную',
    city: 'Город',
    jobTitle: 'Кого ищете',
    jobTitleHint: 'Например, «Официант» или «Повар, помощник повара»',
    company: 'Заведение или компания',
    companyHint: 'Например, кафе «Арман». Нанимаете для себя — оставьте пустым',
    privatePerson: 'Частное лицо',
    salary: 'Зарплата',
    salaryHint: 'Например, 250 000 ₸ в месяц или 12 000 ₸ за смену',
    schedule: 'График',
    scheduleHint: 'Например, 2/2, 10:00–22:00',
    address: 'Адрес',
    addressHint: 'Улица и дом или ТЦ, без города',
    details: 'Подробнее',
    detailsHint: 'Обязанности, условия (питание, развозка, оформление), требования',
    detailsNote: 'Телефон писать не нужно: отклики кандидатов придут вам в Telegram.',
    detailsLong: 'Описание длинное, это не страшно: перед публикацией модератор сократит его и оставит главное.',
    optional: 'необязательно',
    need: (names: string) => `Осталось заполнить: ${names}`,
    next: 'Дальше: проверить',
    saved: 'Черновик сохранён',
    savedHere: 'Черновик сохранён на этом устройстве',
    checkTitle: 'Так вакансию увидят кандидаты',
    tidied: (names: string) => `✨ Поправили оформление: ${names}. Агент-модератор ещё раз проверит текст перед публикацией.`,
    edit: 'Изменить',
    tariff: 'Тариф',
    basic: 'Базовый',
    basicWhat: 'Сайт и приложение на 30 дней, подборки соискателям, пост в канале города, отклики в Telegram.',
    pro: 'Про',
    proWhat: (days: number) => `Всё из Базового, ${days} дней первой в городе с пометкой «🔥 Срочно», закреп и повтор в канале, итог по откликам.`,
    credit: (n: number) => `Про из пакета (осталось ${n})`,
    creditWhat: 'Без оплаты: спишем одну вакансию из вашего пакета.',
    free: '🛡 Без оплаты',
    freeWhat: 'Вы модератор каналов vacante. Работодатели этой кнопки не видят.',
    send: (price: string) => `Отправить и оплатить ${price}`,
    sendFree: 'Отправить на проверку',
    loginTitle: 'Последний шаг: вход через Telegram',
    loginIntro:
      '1. Нажмите кнопку ниже, откроется Telegram\n2. В чате с ботом нажмите «Запустить» (Start), потом «✅ Да, войти»\n' +
      '3. Вернитесь на эту страницу: вакансия отправится сама, а отклики кандидатов потом придут в Telegram',
    payTitle: (price: string) => `Оплатите ${price}, и вакансия уйдёт на проверку`,
    payHow: 'Переведите сумму на Kaspi и в комментарии напишите',
    copy: 'Скопировать',
    copied: 'Скопировано',
    paid: 'Я оплатил',
    payNote: 'Без оплаты вакансия не публикуется. Если не пропустим её на проверке, деньги вернём.',
    waiting: 'Спасибо! Сверяем перевод, обычно до пары часов днём. Потом проверка, обычно до часа. Напишем в Telegram.',
    waitingInvoice: 'Спасибо! Счёт пришлём в рабочее время, обычно в тот же день. Когда оплата поступит, вакансия уйдёт на проверку. Напишем в Telegram.',
    waitingEarly: 'Спасибо! Вакансия уже на проверке, обычно это до часа. Перевод сверим позже. Напишем в Telegram, когда опубликуем.',
    pending: 'Отправили на проверку, обычно это до часа (с 8:00 до 22:00). Напишем в Telegram, когда опубликуем.',
    cabinet: 'Мои вакансии',
    another: 'Разместить ещё одну',
    fix: 'Изменить вакансию',
    hints: {
      details_cut: '✂️ Описание обрывается на «…». Если скопировали только начало объявления, вставьте его целиком.',
      company_person: '🏢 В названии компании ФИО. Кандидаты ищут заведение по названию: лучше написать его, например «Салон Арай».',
    } as Record<string, string>,
    dupTitle: (n: number, title: string) => `Похоже, это та же вакансия, что №${n} «${title}»`,
    dupWaiting: (n: number) => `Она ещё ждёт оплаты. Если хотели исправить №${n}, замените её этой: платить нужно только за одну.`,
    dupPaid: (n: number) => `По №${n} уже есть оплата. Если хотели её исправить, напишите в чат с ботом, что поменять: поправим без второй оплаты.`,
    dupReplace: (n: number) => `Заменить №${n} этой`,
    dupNew: 'Это другая вакансия',
    error: 'Не получилось связаться с сервером. Проверьте интернет и попробуйте ещё раз.',
    free_title: 'Бесплатно',
  },
  kk: {
    title: 'Вакансия орналастыру',
    back: 'Артқа',
    steps: ['Толтыру', 'Тексеру', 'Төлеу'],
    lead: 'Вакансия vacante.kz сайтында, қосымшада, жұмыс іздеушілерге іріктемелерде және қалаңыздың Telegram-арнасында шығады.',
    seekerQ: 'Қызметкер емес, жұмыс іздеп жүрсіз бе?',
    seekerGo: 'Вакансияларды көру →',
    price: (basic: string, pro: string, days: number) =>
      `Бағасы: Базалық ${basic} 30 күнге, Про ${pro} ${days} күнге. Алдымен толтырып, карточканы көріңіз, төлем соңында: Kaspi немесе ЖШС/ЖК үшін шот.`,
    pasteTitle: 'Дайын хабарландыру бар ма?',
    pasteLead: 'Вакансия мәтінін немесе сілтемесін қойыңыз (hh.kz, Telegram-арнадағы пост). Төмендегі өрістер өзі толады.',
    fileLead: 'Немесе хабарландыруды файлмен жүктеңіз: PDF, Word, фото не скриншот. Мәтінін өзіміз оқимыз.',
    fileGo: '📎 PDF, Word не фото жүктеу',
    fileBig: 'Файл 8 МБ-тан үлкен. Кішірек фото не PDF жіберіңіз немесе мәтінді қойыңыз.',
    pasteHint: 'Мысалы: «Арман» кафесіне аспаз керек, ауысымына 15 000 ₸, Алматы, 2/2 кесте…',
    pasteGo: '✨ Өрістерді толтыру',
    pasted: (names: string) => `Толтырдық: ${names}. Төмендегі өрістерді тексеріп, жоғын жазыңыз.`,
    or: 'немесе қолмен толтырыңыз',
    city: 'Қала',
    jobTitle: 'Кім керек',
    jobTitleHint: 'Мысалы, «Даяшы» немесе «Аспаз, аспаз көмекшісі»',
    company: 'Мекеме немесе компания',
    companyHint: 'Мысалы, «Арман» кафесі. Өзіңізге іздесеңіз — бос қалдырыңыз',
    privatePerson: 'Жеке тұлға',
    salary: 'Жалақы',
    salaryHint: 'Мысалы, айына 250 000 ₸ немесе ауысымына 12 000 ₸',
    schedule: 'Кесте',
    scheduleHint: 'Мысалы, 2/2, 10:00–22:00',
    address: 'Мекенжай',
    addressHint: 'Көше мен үй немесе СО, қаласыз',
    details: 'Толығырақ',
    detailsHint: 'Міндеттер, жағдайлар (тамақ, тасымал, рәсімдеу), талаптар',
    detailsNote: 'Телефон жазу керек емес: кандидаттардың жауаптары Telegram-ға келеді.',
    detailsLong: 'Сипаттама ұзын, бұл қорқынышты емес: жарияламас бұрын модератор оны қысқартып, ең маңыздысын қалдырады.',
    optional: 'міндетті емес',
    need: (names: string) => `Толтыру керек: ${names}`,
    next: 'Әрі қарай: тексеру',
    saved: 'Жоба сақталды',
    savedHere: 'Жоба осы құрылғыда сақталды',
    checkTitle: 'Кандидаттар вакансияны осылай көреді',
    tidied: (names: string) => `✨ Безендіруді түзедік: ${names}. Жарияламас бұрын агент-модератор мәтінді тағы тексереді.`,
    edit: 'Өзгерту',
    tariff: 'Тариф',
    basic: 'Базалық',
    basicWhat: 'Сайт пен қосымша 30 күнге, іздеушілерге іріктемелер, қала арнасында пост, жауаптар Telegram-ға.',
    pro: 'Про',
    proWhat: (days: number) => `Базалықтың бәрі, ${days} күн қалада «🔥 Шұғыл» белгісімен бірінші, арнада бекіту және қайта пост, жауаптар қорытындысы.`,
    credit: (n: number) => `Пакеттен Про (қалды ${n})`,
    creditWhat: 'Төлемсіз: пакетіңізден бір вакансия есептейміз.',
    free: '🛡 Төлемсіз',
    freeWhat: 'Сіз vacante арналарының модераторысыз. Жұмыс берушілер бұл батырманы көрмейді.',
    send: (price: string) => `Жіберу және ${price} төлеу`,
    sendFree: 'Тексеруге жіберу',
    loginTitle: 'Соңғы қадам: Telegram арқылы кіру',
    loginIntro:
      '1. Төмендегі батырманы басыңыз, Telegram ашылады\n2. Ботпен чатта «Бастау» (Start), содан соң «✅ Иә, кіру» басыңыз\n' +
      '3. Осы бетке оралыңыз: вакансия өзі жіберіледі, ал кандидаттардың жауаптары кейін Telegram-ға келеді',
    payTitle: (price: string) => `${price} төлеңіз, вакансия тексеруге кетеді`,
    payHow: 'Соманы Kaspi-ге аударыңыз, түсініктемеге жазыңыз',
    copy: 'Көшіру',
    copied: 'Көшірілді',
    paid: 'Төледім',
    payNote: 'Төлемсіз вакансия жарияланбайды. Тексеруден өтпесе, ақшаны қайтарамыз.',
    waiting: 'Рақмет! Аударымды тексеріп жатырмыз, күндіз әдетте екі сағатқа дейін. Содан соң тексеру, әдетте бір сағатқа дейін. Telegram-ға жазамыз.',
    waitingInvoice: 'Рақмет! Шотты жұмыс уақытында, әдетте сол күні жібереміз. Төлем түскенде вакансия тексеруге кетеді. Telegram-ға жазамыз.',
    waitingEarly: 'Рақмет! Вакансия тексеруде, әдетте бір сағатқа дейін. Аударымды кейін тексереміз. Жарияланғанда Telegram-ға жазамыз.',
    pending: 'Тексеруге жібердік, әдетте бір сағатқа дейін (8:00–22:00). Жариялағанда Telegram-ға жазамыз.',
    cabinet: 'Менің вакансияларым',
    another: 'Тағы біреуін орналастыру',
    fix: 'Вакансияны өзгерту',
    hints: {
      details_cut: '✂️ Сипаттама «…» деп үзіліп тұр. Хабарландырудың басын ғана көшірсеңіз, оны толық қойыңыз.',
      company_person: '🏢 Компания атауында аты-жөні тұр. Кандидаттар мекемені атауы бойынша іздейді: атауын жазған дұрыс, мысалы «Арай салоны».',
    } as Record<string, string>,
    dupTitle: (n: number, title: string) => `Бұл №${n} «${title}» вакансиясымен бірдей сияқты`,
    dupWaiting: (n: number) => `Ол әлі төлемді күтіп тұр. №${n} түзеткіңіз келсе, оны осымен ауыстырыңыз: тек біреуіне төлейсіз.`,
    dupPaid: (n: number) => `№${n} бойынша төлем бар. Оны түзеткіңіз келсе, ботпен чатқа не өзгерту керегін жазыңыз: қайта төлемсіз түзетеміз.`,
    dupReplace: (n: number) => `№${n} осымен ауыстыру`,
    dupNew: 'Бұл басқа вакансия',
    error: 'Серверге қосылу мүмкін болмады. Интернетті тексеріп, қайталап көріңіз.',
    free_title: 'Тегін',
  },
};

/** Как на сервере (server/src/extract.ts MAX_FILE_BYTES). */
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Как в боте (bot/src/details.js): описание берём целиком, длиннее DETAILS_SHORT его сокращает модератор. */
const DETAILS_MAX = 4096;
const DETAILS_SHORT = 1000;
const FILE_ACCEPT = 'image/*,.pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain';

// «Компания» последней и необязательной, как в боте (разбор UX 14.12: на ней бросали анкету); пусто — «Частное лицо»
const FIELD_ORDER: (keyof PostFields)[] = ['title', 'salary', 'schedule', 'address', 'details', 'company'];
const REQUIRED: (keyof PostFields)[] = ['city', 'title', 'salary'];

export function PostForm(props: {
  c: Colors;
  lang: Lang;
  /** Откуда пришли на форму (came.ts): с какой кнопки и из какого источника визита на сайт. */
  from: string;
  via?: string;
  /** Состояние кабинета, если уже вошли: черновик из бота, пакеты, модератор ли. */
  state: CabinetState | null;
  onState(next: CabinetState): void;
  onAuthed(): void;
  onCabinet(): void;
  onClose(): void;
}) {
  const { c, lang, state } = props;
  const t = T[lang];
  const [info, setInfo] = useState<PostInfo | null>(null);
  const [fields, setFields] = useState<PostFields>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [step, setStep] = useState<'form' | 'check' | 'done'>('form');
  const [paste, setPaste] = useState('');
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState('');
  const [tidied, setTidied] = useState('');
  const [tariff, setTariff] = useState<Tariff>('basic');
  const [askLogin, setAskLogin] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [paidSent, setPaidSent] = useState<'' | 'kaspi' | 'invoice' | 'early'>('');
  // Подсказки к карточке (bot/src/tidy.js tidyHints), «Похоже, это та же вакансия» и черновик, возвращённый с оплаты
  const [hints, setHints] = useState<string[]>([]);
  const [dup, setDup] = useState<Duplicate | null>(null);
  const [draftId, setDraftId] = useState(0);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const title = useRef<ComponentRef<typeof Text>>(null);
  const cityGroup = useRef<ComponentRef<typeof View>>(null);
  const inputs = useRef<Partial<Record<keyof PostFields, ComponentRef<typeof TextInput> | null>>>({});
  // Нажали «Дальше» с пустыми обязательными полями: подсвечиваем их (aria-invalid)
  const [tried, setTried] = useState(false);
  // Города и частые должности видны сразу, не дожидаясь сервера бота (~1.3 s): раньше кнопки появлялись
  // позже и сдвигали форму вниз (CLS 0.11–0.16). Ответ сервера их заменяет; тест бота следит, что списки те же
  const cities = (info?.cities ?? DEFAULTS.cities) as [string, string][];
  const titles = info?.titles ?? DEFAULTS.titles;
  const top = () => scroll.current?.scrollTo({ y: 0, animated: true });
  // Метки идут с каждым запросом формы: бот считает по ним, на каком шаге её бросают
  const came = useMemo(() => cameOf(props.from, props.via), [props.from, props.via]);

  // Города и тарифы открыты всем; черновик: с устройства, иначе из бота
  useEffect(() => {
    postApi<PostInfo>(came).then((i) => (i.cities ? setInfo(i) : setNote({ text: t.error, error: true }))).catch(() => setNote({ text: t.error, error: true }));
    read<PostFields | null>(LOCAL, null).then((local) => {
      if (local && Object.values(local).some(Boolean)) setFields({ ...EMPTY, ...local });
      setLoaded(true);
    });
  }, [t, came]);
  const serverDraft = state?.draft;
  useEffect(() => {
    if (!loaded || !serverDraft) return;
    setFields((f) => (Object.values(f).some(Boolean) ? f : { ...EMPTY, ...serverDraft, city: serverDraft.city || '' }));
  }, [loaded, serverDraft]);

  // Сохраняем черновик: на устройстве сразу, в боте через пару секунд тишины (если вошли)
  const authed = !!authHeader();
  const first = useRef(true);
  useEffect(() => {
    if (!loaded || step === 'done') return;
    if (first.current) {
      first.current = false;
      return;
    }
    write(LOCAL, fields);
    setSaved(t.savedHere);
    if (!authed || !Object.values(fields).some(Boolean)) return;
    const timer = setTimeout(() => {
      call({ action: 'save', fields, ...(draftId ? { draft_id: draftId } : {}), ...came })
        .then(() => setSaved(t.saved))
        .catch(() => undefined);
    }, 2000);
    return () => clearTimeout(timer);
  }, [fields, loaded, authed, step, t, came, draftId]);

  const set = (field: keyof PostFields, value: string) => setFields((f) => ({ ...f, [field]: value }));
  const labels: Record<keyof PostFields, string> = {
    city: t.city, title: t.jobTitle, company: t.company, salary: t.salary, schedule: t.schedule, address: t.address, details: t.details,
  };
  const lack = REQUIRED.filter((f) => !fields[f].trim());

  // Новый шаг: фокус на заголовок формы. Иначе он остаётся на исчезнувшей кнопке, то есть в body,
  // и место на странице приходится искать заново (клавиатурой и скринридером)
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    (title.current as unknown as { focus?(): void } | null)?.focus?.();
  }, [step]);

  // «Дальше» с пустыми полями не отключена (отключённую клавиатура и скринридер не находят):
  // нажатие ведёт к первому пустому полю, а строка «Осталось заполнить» описывает кнопку
  const next = () => {
    if (!lack.length) return void check();
    setTried(true);
    const target = lack[0] === 'city' ? cityGroup.current : inputs.current[lack[0]!];
    (target as unknown as { focus?(): void } | null)?.focus?.();
  };

  const fill = async (text = paste) => {
    setBusy('paste');
    setNote(null);
    try {
      const r = await postApi<{ fields: Partial<PostFields>; found: (keyof PostFields)[] }>(came, { action: 'parse', text });
      if (r.error || !r.fields) {
        setNote({ text: r.error || t.error, error: true });
        return;
      }
      const got = Object.fromEntries(Object.entries(r.fields).filter(([, v]) => v)) as Partial<PostFields>;
      // Вставили другое объявление (другая должность): старые зарплата, адрес и прочее от прошлого не остаются
      setFields((f) => {
        const other = !!got.title && !!f.title.trim() && got.title.trim().toLowerCase() !== f.title.trim().toLowerCase();
        return { ...(other ? EMPTY : f), ...got };
      });
      setNote({ text: t.pasted(r.found.map((f) => labels[f].toLowerCase()).join(', ')) });
      setPaste('');
    } catch {
      setNote({ text: t.error, error: true });
    } finally {
      setBusy('');
    }
  };

  // Объявление файлом: сервер достаёт текст (из фото и сканов распознаёт), он встаёт в поле вставки
  // и сразу разбирается так же, как вставленный руками. Окно выбора открывается прямо в нажатии
  const upload = () => {
    pickFile(FILE_ACCEPT).then(async (file) => {
      if (!file) return;
      setBusy('file');
      setNote(null);
      try {
        let body: Blob = file;
        // Снимок тяжелее 8 МБ или в формате, который сервер не знает (HEIC): перерисовываем в JPEG
        if (file.type.startsWith('image/') && (file.size > MAX_FILE_BYTES || !/jpeg|png|webp/.test(file.type))) {
          body = (await shrinkPhoto(file)) ?? file;
        }
        if (body.size > MAX_FILE_BYTES) return setNote({ text: t.fileBig, error: true });
        const res = await fetch(`${API_URL}/extract`, {
          method: 'POST',
          headers: { 'Content-Type': body.type || 'application/octet-stream' },
          body,
        });
        const r = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
        if (!res.ok || !r.text) return setNote({ text: r.error || t.error, error: true });
        setPaste(r.text);
        setBusy('');
        await fill(r.text);
      } catch {
        setNote({ text: t.error, error: true });
      } finally {
        setBusy((b) => (b === 'file' ? '' : b));
      }
    });
  };

  const check = async () => {
    setBusy('check');
    setNote(null);
    try {
      const r = await postApi<{ fields: Partial<PostFields>; changed_names: string[]; hints?: string[] }>(came, { action: 'tidy', fields });
      if (r.fields) setFields((f) => ({ ...f, ...r.fields }));
      setTidied(r.changed_names?.length ? t.tidied(r.changed_names.join(', ')) : '');
      setHints(r.hints ?? []);
      setDup(null);
      setStep('check');
      top();
    } catch {
      setNote({ text: t.error, error: true });
    } finally {
      setBusy('');
    }
  };

  // choice — ответ на «Похоже, это та же вакансия»: new (другая) или номер старой (заменить её этой)
  const submit = useCallback(async (choice?: 'new' | number) => {
    if (!authHeader()) {
      setAskLogin(true);
      return;
    }
    setBusy('submit');
    setNote(null);
    try {
      const answer = choice === 'new' || typeof choice === 'number' ? { dup: choice } : {};
      const r = await call({ action: 'submit', fields, tariff, ...answer, ...(draftId ? { draft_id: draftId } : {}), ...came });
      props.onState(r);
      if (r.duplicate) {
        setDup(r.duplicate);
        return;
      }
      if (r.error) {
        setNote({ text: r.error, error: true });
        return;
      }
      setDup(null);
      setDraftId(0);
      setResult(r);
      setStep('done');
      write(LOCAL, null);
      top();
    } catch (e) {
      if (e instanceof AuthError) setAskLogin(true);
      else setNote({ text: e instanceof Error ? e.message : t.error, error: true });
    } finally {
      setBusy('');
    }
  }, [fields, tariff, props, t, came, draftId]);

  // «Изменить вакансию» после отправки: пока не нажали «Я оплатил», она снова черновик под тем же номером
  const fix = async () => {
    if (!result?.submitted) return;
    setBusy('fix');
    setNote(null);
    try {
      const r = await call({ action: 'unsubmit', id: result.submitted });
      props.onState(r);
      if (r.error || !r.draft) {
        setNote({ text: r.error || t.error, error: true });
        return;
      }
      const { id, ...back } = r.draft;
      setFields({ ...EMPTY, ...back });
      setDraftId(id);
      setResult(null);
      setPaidSent('');
      setStep('form');
      top();
    } catch {
      setNote({ text: t.error, error: true });
    } finally {
      setBusy('');
    }
  };

  const paid = async () => {
    if (!result?.submitted) return;
    setBusy('paid');
    try {
      const r = await call({ action: 'paid_post', id: result.submitted });
      props.onState(r);
      if (r.error) setNote({ text: r.error, error: true });
      else setPaidSent(r.early ? 'early' : 'kaspi');
    } catch {
      setNote({ text: t.error, error: true });
    } finally {
      setBusy('');
    }
  };

  // Счёт на компанию вместо перевода: модератор выставит его и подтвердит оплату той же кнопкой
  const invoice = async (text: string) => {
    if (!result?.submitted) return;
    setBusy('invoice');
    setNote(null);
    try {
      const r = await call({ action: 'invoice_post', id: result.submitted, text });
      props.onState(r);
      if (r.error) setNote({ text: r.error, error: true });
      else setPaidSent('invoice');
    } catch {
      setNote({ text: t.error, error: true });
    } finally {
      setBusy('');
    }
  };

  // На форму работодателя с сайта приходят и соискатели (кнопка в шапке на каждой странице): им дорога к вакансиям,
  // а нажатие считаем в воронке формы (шаг seeker), чтобы видеть, сколько открытий формы на самом деле не работодатели
  const seekerExit = Platform.OS === 'web' && /^(site|land)/.test(props.from);
  const toVacancies = () => {
    void postApi(came, { action: 'seeker' }).catch(() => undefined);
    window.location.assign('/app/');
  };

  // Блок входа показали (нажали «Отправить», а входа нет): шаг login в воронке, один раз за форму
  const loginCounted = useRef(false);
  useEffect(() => {
    if (!askLogin || loginCounted.current) return;
    loginCounted.current = true;
    void postApi(came, { action: 'login' }).catch(() => undefined);
  }, [askLogin, came]);

  const tariffs = info?.tariffs ?? null;
  const credits = state?.credits ?? 0;
  const price = !tariffs ? 0 : tariff === 'pro' ? tariffs.pro : tariff === 'basic' ? tariffs.post : 0;
  const stepIndex = step === 'form' ? 0 : step === 'check' ? 1 : 2;

  const header = (
    <View style={s.top}>
      <Pressable
        onPress={step === 'check' ? () => setStep('form') : props.onClose}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={t.back}
        style={s.back}
      >
        <Icon name="back" color={c.ink} />
      </Pressable>
      <Text ref={title} style={[s.h1, { color: c.ink }]} role="heading" aria-level={1} {...focusTarget}>
        {t.title}
      </Text>
    </View>
  );

  const stepper = (
    // Шаги списком, текущий отмечен aria-current. Раньше это был progressbar без имени и без значения:
    // PageSpeed снимал за него оценку доступности и «Agentic Browsing» у формы
    <View style={s.steps} role="list" aria-label={t.title}>
      {t.steps.map((name, i) => (
        <View key={name} style={s.stepItem} role="listitem" {...({ 'aria-current': i === stepIndex ? 'step' : undefined } as object)}>
          <View style={[s.dot, { backgroundColor: i <= stepIndex ? c.accent : c.pill }]}>
            <Text style={[s.dotText, { color: i <= stepIndex ? c.onAccent : c.quiet }]}>{i < stepIndex ? '✓' : i + 1}</Text>
          </View>
          <Text style={[s.stepName, { color: i === stepIndex ? c.ink : c.quiet }]}>{name}</Text>
        </View>
      ))}
    </View>
  );

  // Ошибки разбора и отправки объявляются скринридеру (role=alert), остальное вежливо (aria-live)
  const noteBox = (
    <Live>
      {note ? (
        <View style={[s.note, { backgroundColor: note.error ? c.warnBg : c.okBg }]} role={note.error ? 'alert' : undefined}>
          <Text style={[s.text, { color: note.error ? c.warnInk : c.okInk }]}>{note.text}</Text>
        </View>
      ) : null}
    </Live>
  );

  let body;
  if (!loaded) {
    body = <Loading c={c} text="" />;
  } else if (step === 'form') {
    body = (
      <View style={s.gap}>
        {seekerExit ? (
          <Pressable onPress={toVacancies} accessibilityRole="link" style={[s.seeker, { backgroundColor: c.pill }]}>
            <Text style={[s.small, ui.flex, { color: c.ink }]}>{t.seekerQ}</Text>
            <Text style={[s.link, { color: c.brand }]}>{t.seekerGo}</Text>
          </Pressable>
        ) : null}
        <Text style={[s.text, { color: c.quiet }]}>{t.lead}</Text>
        {info?.tariffs ? (
          <Text style={[s.small, { color: c.ink }]}>{t.price(money(info.tariffs.post), money(info.tariffs.pro), info.tariffs.days)}</Text>
        ) : null}
        <View style={[s.paste, { borderColor: c.brand, backgroundColor: c.soft }]}>
          <Text style={[s.h3, { color: c.ink }]}>{t.pasteTitle}</Text>
          <Text style={[s.small, { color: c.quiet }]}>{t.pasteLead}</Text>
          <TextInput
            value={paste}
            onChangeText={setPaste}
            placeholder={t.pasteHint}
            placeholderTextColor={c.quiet}
            multiline
            maxLength={4000}
            accessibilityLabel={t.pasteTitle}
            style={[s.input, s.area, { color: c.ink, borderColor: c.control, backgroundColor: c.card }]}
          />
          <Button c={c} label={t.pasteGo} busy={busy === 'paste'} disabled={paste.trim().length < 10} onPress={() => fill()} />
          {canPickPhoto() ? (
            <>
              <Text style={[s.small, { color: c.quiet }]}>{t.fileLead}</Text>
              <Button c={c} ghost label={t.fileGo} busy={busy === 'file'} onPress={upload} />
            </>
          ) : null}
        </View>
        {noteBox}
        <Text style={[s.or, { color: c.quiet }]}>{t.or}</Text>

        <Text style={[s.label, { color: c.ink }]} nativeID="post-city-label">
          {t.city} *
        </Text>
        <View
          ref={cityGroup}
          style={s.wrap}
          role="group"
          aria-labelledby="post-city-label"
          {...focusTarget}
          // aria-required у group недопустим: что город обязателен, говорит звёздочка в подписи группы
          {...({ 'aria-invalid': (tried && !fields.city) || undefined } as object)}
        >
          {cities.map(([slug, name]) => (
            <Chip key={slug} c={c} active={fields.city === slug} label={name} onPress={() => set('city', slug)} />
          ))}
        </View>

        {FIELD_ORDER.map((field) => (
          <View key={field} style={s.field}>
            <Text style={[s.label, { color: c.ink }]}>
              {labels[field]}
              {REQUIRED.includes(field) ? ' *' : <Text style={{ color: c.quiet, fontWeight: '400' }}>{` · ${t.optional}`}</Text>}
            </Text>
            <TextInput
              ref={(el) => {
                inputs.current[field] = el;
              }}
              value={fields[field]}
              onChangeText={(v) => set(field, v)}
              // Звёздочку скринридер не читает: «обязательное» скажет он сам по aria-required
              {...({
                'aria-required': REQUIRED.includes(field) || undefined,
                'aria-invalid': (tried && lack.includes(field)) || undefined,
              } as object)}
              placeholder={t[`${field === 'title' ? 'jobTitle' : field}Hint` as 'salaryHint']}
              placeholderTextColor={c.quiet}
              maxLength={info?.limits[field] ?? DETAILS_MAX}
              multiline={field === 'details'}
              accessibilityLabel={labels[field]}
              style={[s.input, field === 'details' && s.area, { color: c.ink, borderColor: c.control, backgroundColor: c.card }]}
            />
            {field === 'title' && titles.length ? (
              <View style={s.wrap}>
                {titles.map((name) => (
                  <Chip key={name} c={c} active={fields.title === name} label={name} onPress={() => set('title', name)} />
                ))}
              </View>
            ) : null}
            {field === 'details' ? <Text style={[s.small, { color: c.quiet }]}>{t.detailsNote}</Text> : null}
            {field === 'details' && (fields.details || '').length > DETAILS_SHORT ? (
              <Text style={[s.small, { color: c.quiet }]}>✂️ {t.detailsLong}</Text>
            ) : null}
          </View>
        ))}

        {lack.length ? (
          <Text style={[s.small, { color: tried ? c.skip : c.quiet }]} nativeID="post-lack">
            {t.need(lack.map((f) => labels[f].toLowerCase()).join(', '))}
          </Text>
        ) : null}
        <Button
          c={c}
          label={t.next}
          busy={busy === 'check'}
          blocked={lack.length > 0}
          describedBy={lack.length ? 'post-lack' : undefined}
          onPress={next}
        />
        {saved ? <Text style={[s.small, s.center, { color: c.quiet }]}>✓ {saved}</Text> : null}
      </View>
    );
  } else if (step === 'check') {
    const cityName = cities.find(([slug]) => slug === fields.city)?.[1] ?? '';
    const options: { key: Tariff; name: string; what: string; price?: number }[] = [];
    if (tariffs) {
      options.push({ key: 'basic', name: t.basic, what: t.basicWhat, price: tariffs.post });
      options.push({ key: 'pro', name: t.pro, what: t.proWhat(tariffs.days), price: tariffs.pro });
      if (credits > 0) options.push({ key: 'credit', name: t.credit(credits), what: t.creditWhat });
      if (state?.admin) options.push({ key: 'free', name: t.free, what: t.freeWhat });
    }
    const chosen = tariffs ? tariff : 'basic';
    body = (
      <View style={s.gap}>
        <Text style={[s.sec, { color: c.quiet }]}>{t.checkTitle}</Text>
        <View style={[s.card, { borderColor: c.line, backgroundColor: c.card }]}>
          <Text style={[s.cardTitle, { color: c.ink }]}>{fields.title}</Text>
          <Text style={[s.cardCompany, { color: c.accent }]}>{fields.company.trim() || t.privatePerson}</Text>
          <Text style={[s.small, { color: c.quiet }]}>📍 {[cityName, fields.address].filter(Boolean).join(', ')}</Text>
          <Text style={[s.strong, { color: c.ink }]}>💰 {fields.salary}</Text>
          {fields.schedule ? <Text style={[s.small, { color: c.ink }]}>🕒 {fields.schedule}</Text> : null}
          {fields.details ? <Text style={[s.text, { color: c.ink }]}>{fields.details}</Text> : null}
          <Pressable onPress={() => setStep('form')} accessibilityRole="button">
            <Text style={[s.link, { color: c.brand }]}>✏️ {t.edit}</Text>
          </Pressable>
        </View>
        {(fields.details || '').length > DETAILS_SHORT ? <Text style={[s.small, { color: c.quiet }]}>✂️ {t.detailsLong}</Text> : null}
        {tidied ? <Text style={[s.small, { color: c.quiet }]}>{tidied}</Text> : null}
        {hints.map((h) =>
          t.hints[h] ? (
            <View key={h} style={[s.note, { backgroundColor: c.soft }]}>
              <Text style={[s.small, { color: c.ink }]}>{t.hints[h]}</Text>
            </View>
          ) : null,
        )}

        {options.length ? (
          <>
            <Text style={[s.sec, { color: c.quiet }]} nativeID="post-tariff-label">
              {t.tariff}
            </Text>
            <View style={s.gap} role="radiogroup" aria-labelledby="post-tariff-label">
              {options.map((o) => (
                <Pressable
                  key={o.key}
                  onPress={() => setTariff(o.key)}
                  {...spaceKey(() => setTariff(o.key))}
                  accessibilityRole="radio"
                  aria-checked={chosen === o.key}
                  style={[s.tariff, { borderColor: chosen === o.key ? c.accent : c.line, backgroundColor: c.card }]}
                >
                  <View style={[s.radio, { borderColor: chosen === o.key ? c.accent : c.control }]}>
                    {chosen === o.key ? <View style={[s.radioDot, { backgroundColor: c.accent }]} /> : null}
                  </View>
                  <View style={ui.flex}>
                    <Text style={[s.h3, { color: c.ink }]}>
                      {o.key === 'pro' ? '🔥 ' : ''}
                      {o.name}
                      {o.price ? `: ${money(o.price)}` : ''}
                    </Text>
                    <Text style={[s.small, { color: c.quiet }]}>{o.what}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}
        {noteBox}
        {dup ? (
          <View style={[s.paste, { borderColor: c.accent, backgroundColor: c.soft }]} role="alert">
            <Text style={[s.h3, { color: c.ink }]}>⚠️ {t.dupTitle(dup.id, dup.title)}</Text>
            <Text style={[s.text, { color: c.ink }]}>{dup.replace ? t.dupWaiting(dup.id) : t.dupPaid(dup.id)}</Text>
            {dup.replace ? (
              <Button c={c} label={`🔄 ${t.dupReplace(dup.id)}`} busy={busy === 'submit'} onPress={() => submit(dup.id)} />
            ) : null}
            <Button c={c} ghost label={t.dupNew} busy={busy === 'submit'} onPress={() => submit('new')} />
          </View>
        ) : askLogin && !authHeader() ? (
          <View style={[s.paste, { borderColor: c.brand, backgroundColor: c.soft }]}>
            {/* Блок входа встаёт на место кнопки «Отправить»: фокус на его заголовок, а не в body */}
            <ScreenTitle level={2} style={[s.h3, { color: c.ink }]}>
              {t.loginTitle}
            </ScreenTitle>
            <Login
              c={c}
              lang={lang}
              intro={t.loginIntro}
              steps
              onDone={() => {
                setAskLogin(false);
                props.onAuthed();
                submit();
              }}
            />
          </View>
        ) : (
          <Button c={c} label={price ? t.send(money(price)) : t.sendFree} busy={busy === 'submit'} onPress={() => submit()} />
        )}
        {price ? <Text style={[s.small, s.center, { color: c.quiet }]}>{t.payNote}</Text> : null}
      </View>
    );
  } else {
    const kaspi = result?.kaspi;
    const job = result?.jobs.find((j) => j.id === result.submitted);
    const amount = job?.pay?.amount ?? price;
    body = (
      <View style={s.gap}>
        {result?.outcome === 'payment' && kaspi ? (
          paidSent || job?.pay?.waiting ? (
            <View style={[s.note, { backgroundColor: c.okBg }]}>
              <Text style={[s.text, { color: c.okInk }]}>{paidSent === 'early' ? t.waitingEarly : paidSent === 'invoice' || job?.pay?.invoice ? t.waitingInvoice : t.waiting}</Text>
            </View>
          ) : (
            <>
              <Text style={[s.h3, { color: c.ink }]}>{t.payTitle(money(amount))}</Text>
              <PayBox
                c={c}
                t={t}
                lang={lang}
                kaspi={kaspi}
                comment={`№${result.submitted}`}
                busy={busy === 'paid'}
                onPaid={paid}
                invoiceBusy={busy === 'invoice'}
                onInvoice={invoice}
              />
              <Text style={[s.small, { color: c.quiet }]}>{t.payNote}</Text>
              <Button c={c} ghost label={`✏️ ${t.fix}`} busy={busy === 'fix'} onPress={fix} />
            </>
          )
        ) : (
          <View style={[s.note, { backgroundColor: c.okBg }]}>
            <Text style={[s.text, { color: c.okInk }]}>{t.pending}</Text>
          </View>
        )}
        {noteBox}
        <Button c={c} ghost label={t.cabinet} onPress={props.onCabinet} />
        <Pressable
          onPress={() => {
            setFields(EMPTY);
            setResult(null);
            setPaidSent('');
            setStep('form');
          }}
          accessibilityRole="button"
          style={s.center}
        >
          <Text style={[s.link, { color: c.brand }]}>{t.another}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <SafeAreaView style={[s.page, { backgroundColor: c.bg }]} edges={['top', 'bottom']}>
      {/* main вместе с шапкой: заголовок формы тоже основное содержимое (axe region) */}
      <View style={ui.column} role="main">
        {header}
        <ScrollView ref={scroll} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          {stepper}
          {body}
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  h1: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4, flexShrink: 1 },
  body: { paddingHorizontal: 20, paddingBottom: 40 },
  steps: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  stepItem: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  dotText: { fontSize: 12, fontWeight: '800' },
  stepName: { fontSize: 13, fontWeight: '700', flexShrink: 1 },
  gap: { gap: 12 },
  field: { gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  text: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 13, lineHeight: 18 },
  strong: { fontSize: 15, fontWeight: '700' },
  h3: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 15, fontWeight: '700' },
  sec: { fontSize: 12, fontWeight: '800', letterSpacing: 0.5, textTransform: 'uppercase', marginTop: 4 },
  or: { fontSize: 13, textAlign: 'center' },
  link: { fontSize: 14, fontWeight: '700' },
  center: { textAlign: 'center', alignSelf: 'center', padding: 4 },
  note: { borderRadius: 12, padding: 12 },
  paste: { borderWidth: 2, borderRadius: 16, padding: 14, gap: 10 },
  seeker: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, lineHeight: 21 },
  area: { minHeight: 110, textAlignVertical: 'top' },
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 6 },
  cardTitle: { fontSize: 20, fontWeight: '800' },
  cardCompany: { fontSize: 15, fontWeight: '700' },
  tariff: { flexDirection: 'row', gap: 12, borderWidth: 2, borderRadius: 14, padding: 14, alignItems: 'flex-start' },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
});
