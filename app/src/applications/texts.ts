// Тексты отклика и вкладки «Мои» на двух языках. Готовый текст сообщения с профилем
// собирает сервер (server/src/applications.ts), здесь только короткий текст без профиля.
import type { AchievementKind, Method, SearchStage, Stage } from '../server';
import type { Lang } from '../types';
import { almaty, MONTHS } from '../profile/texts';

/** 1 отклик, 2 отклика, 5 откликов. */
export function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

const RU = {
  tab: 'Мои',
  sheetTitle: 'Как откликнуться?',
  preparing: 'Готовим текст…',
  message: 'Сообщение работодателю',
  messageHint: 'Можно поправить перед отправкой',
  withLink: 'Добавить ссылку на мой профиль',
  withLinkHint: 'Работодатель откроет профиль, а вы узнаете, что его посмотрели',
  // После отклика без профиля: профиль за минуту и потом ссылка на него тому же работодателю
  afterTitle: 'С профилем отвечают охотнее',
  afterText: 'Профиль за минуту: имя, телефон и профессии. Потом отправите работодателю ссылку на него, а бот скажет, когда её открыли.',
  makeProfile: '👤 Сделать профиль за минуту',
  linkKicker: 'Ссылка на профиль',
  // Сайт без входа: после отклика — следить за ответом в Telegram
  followTitle: 'Следите за ответом в Telegram',
  followText: 'Бот напомнит написать ещё раз, если работодатель молчит, а профиль за минуту поможет получить ответ.',
  // Второй шанс при запуске: человек ушёл в WhatsApp или звонить и не ответил, ушло ли сообщение
  resumeKicker: 'Ваш отклик',
  resumeNote: {
    whatsapp: 'В прошлый раз вы открыли WhatsApp по этой вакансии.',
    telegram: 'В прошлый раз вы открыли чат в Telegram по этой вакансии.',
    call: 'В прошлый раз вы звонили по этой вакансии.',
    hh: 'В прошлый раз вы открыли эту вакансию на hh.kz.',
    bot: 'В прошлый раз вы откликались через бота.',
    post: 'В прошлый раз вы открыли объявление этой вакансии.',
  } as Record<Method, string>,
  linkText: (title: string) => `Добавляю к отклику на вакансию «${title}» ссылку на свой профиль: там опыт, график и контакты.`,
  methods: {
    whatsapp: '💬 WhatsApp',
    call: '📞 Позвонить',
    telegram: '✈️ Telegram',
    bot: '🤖 Откликнуться через Vacante',
    hh: 'Открыть на hh.kz',
    post: 'Открыть пост',
  } as Record<Method, string>,
  site: 'Открыть объявление',
  later: 'Позже',
  searching: 'Ищем контакт в посте…',
  foundTitle: 'Контакт из поста',
  foundNote: 'Номер мы не сохраняем: берём его из поста только сейчас, для вашего отклика.',
  openWhatsapp: '💬 Открыть WhatsApp с текстом',
  callNow: '📞 Позвонить',
  copyNumber: 'Скопировать номер',
  openChat: (name: string) => `✈️ Написать @${name}`,
  back: '← Назад',
  copied: 'Текст скопирован: вставьте его в чат.',
  numberCopied: 'Номер скопирован.',
  linkCopied: 'Ссылка на профиль скопирована: вставьте её в сопроводительное письмо.',
  noContact: 'В посте не нашли контакт. Откройте пост и откликнитесь там.',
  limit: 'Сегодня вы уже открыли 30 вакансий с номером. Это защита работодателей от спама: завтра снова можно, а сейчас откройте пост.',
  failed: 'Не получилось открыть пост. Попробуйте ещё раз или откройте его сами.',
  confirm: {
    whatsapp: 'Сообщение отправлено?',
    telegram: 'Сообщение отправлено?',
    call: 'Дозвонились?',
    hh: 'Откликнулись на hh.kz?',
    bot: 'Отклик в боте отправлен?',
    post: 'Откликнулись?',
  } as Record<Method, string>,
  confirmText: 'Отметим отклик во вкладке «Мои», чтобы следить за ответом.',
  yes: 'Да, отправлено',
  no: 'Нет, ещё нет',
  doneTitle: 'Отклик во вкладке «Мои»',
  doneLink: 'Когда работодатель откроет ссылку на профиль, бот вам напишет.',
  doneNoLink: 'Отмечайте там ответы работодателя: так видно, что дальше.',
  doneLocal: 'Отклик сохранён на этом телефоне.',
  ok: 'Готово',
  openTracker: 'Открыть «Мои»',
  saveError: 'Не получилось сохранить. Проверьте интернет и попробуйте ещё раз.',

  stages: {
    liked: 'Нравится',
    sent: 'Отправлен',
    seen: 'Просмотрен',
    invited: 'Пригласили',
    interview: 'Собеседование',
    offer: 'Предложили работу',
    hired: 'Работаю здесь',
    rejected: 'Отказ',
    no_answer: 'Нет ответа',
    not_interested: 'Уже не интересно',
  } as Record<Stage, string>,
  search: {
    looking: 'Смотрю',
    applying: 'Откликаюсь',
    interviews: 'Собеседования',
    choosing: 'Выбираю',
    working: 'Работаю',
  } as Record<SearchStage, string>,
  week: (sent: number, seen: number, invited: number) =>
    [
      `За неделю: ${sent} ${plural(sent, 'отклик', 'отклика', 'откликов')}`,
      seen ? `${seen} посмотрели` : '',
      invited ? `${invited} ${plural(invited, 'приглашение', 'приглашения', 'приглашений')}` : '',
    ]
      .filter(Boolean)
      .join(', '),
  nextInterview: (date: string) => `Собеседование ${date}`,
  groups: {
    interviews: 'Собеседования',
    waiting: 'Ждут ответа',
    liked: 'Нравится',
    work: 'Работа',
    closed: 'Завершённые',
  },
  segments: { active: 'Активные', saved: 'Сохранённые', history: 'История' },
  emptySaved: 'Нажмите на сердце у вакансии или смахните её вправо, и она появится здесь.',
  emptyHistory: 'Здесь будут отказы и отклики без ответа.',
  showClosed: (n: number) => `Показать завершённые (${n})`,
  hideClosed: 'Скрыть завершённые',
  empty: 'Смахните вакансию вправо, и она появится здесь.',
  localTitle: 'Отклики пока только на этом устройстве',
  localText: 'С профилем работодатель увидит вас по ссылке, а стадии будут меняться сами.',
  localWebText: 'Войдите через Telegram: отклики перенесутся в аккаунт и будут видны и здесь, и в Telegram, а работодатель увидит ваш профиль.',
  signIn: 'Войти через Telegram',
  next: {
    apply: 'Откликнуться',
    again: 'Написать ещё раз',
    contact: 'Позвонить или написать',
    setInterview: 'Указать дату собеседования',
    how: 'Как прошло?',
    map: '🗺 На карте',
    setStart: 'Указать день выхода',
    hired: '✓ Работаю здесь',
  },
  status: {
    liked: (d: string) => `Нравится с ${d}`,
    sent: (d: string) => `Отправлен ${d}`,
    seen: (d: string) => `Профиль открыли ${d}`,
    interview: (d: string) => `Собеседование ${d}`,
    start: (d: string) => `Выход на работу ${d}`,
    waiting: 'Ждём ответа',
  },
  detail: {
    stage: 'Стадия',
    interview: 'Собеседование',
    day: 'День',
    time: 'Время',
    save: 'Сохранить',
    clear: 'Убрать дату',
    start: 'День выхода на работу',
    note: 'Заметка',
    notePlaceholder: 'Например, имя того, кто звонил',
    history: 'История',
    by: { seeker: 'вы', employer: 'работодатель', system: 'Vacante' },
    link: 'Ссылка на профиль в этом отклике',
    views: (n: number) => `Работодатель открывал профиль ${n} ${plural(n, 'раз', 'раза', 'раз')}`,
    openVacancy: 'Открыть вакансию',
    openPost: 'Открыть пост',
    remove: 'Удалить отклик',
    removeConfirm: 'Удалить отклик? Ссылка на профиль из него перестанет открываться.',
    removeLocal: 'Удалить отклик?',
    yes: 'Удалить',
    no: 'Отмена',
    via: (m: string) => `Способ: ${m}`,
    methods: {
      whatsapp: 'WhatsApp',
      telegram: 'Telegram',
      call: 'звонок',
      hh: 'hh.kz',
      bot: 'бот Vacante',
      post: 'пост в канале',
    } as Record<Method, string>,
  },
  how: {
    title: 'Как прошло собеседование?',
    offer: 'Предложили работу',
    wait: 'Жду ответа',
    reject: 'Отказали',
  },
  goal: {
    title: '🎯 Цель недели',
    ask: 'Сколько откликов отправить на этой неделе?',
    hint: 'Цель держит ритм поиска. Неделя идёт с понедельника, поменять цель можно в любой момент.',
    of: (goal: number) => `Цель недели: ${goal} ${plural(goal, 'отклик', 'отклика', 'откликов')}`,
    left: (n: number) => `Ещё ${n} ${plural(n, 'отклик', 'отклика', 'откликов')} до цели`,
    done: 'Цель выполнена! 🎉',
    streak: (n: number) => `🔥 ${n} ${plural(n, 'неделя', 'недели', 'недель')} подряд`,
    forgiven: 'Прошлая неделя не засчитана, но серия сохранилась: один пропуск в месяц можно.',
    change: 'Изменить цель',
    off: 'Без цели',
    cancel: 'Отмена',
    failed: 'Не получилось сохранить цель. Проверьте интернет.',
  },
  achievements: {
    title: 'Достижения',
    count: (n: number, total: number) => `${n} из ${total}`,
    names: {
      video: 'Кружок записан',
      first_sent: 'Первый отклик',
      first_invite: 'Первое приглашение',
      first_interview: 'Первое собеседование',
      hired: 'Вышли на работу',
    } as Record<AchievementKind, string>,
    why: {
      video: 'Профиль с кружком открывают охотнее.',
      first_sent: 'Первый шаг к работе сделан.',
      first_invite: 'Работодатель хочет с вами познакомиться.',
      first_interview: 'Самое трудное позади.',
      hired: 'Поздравляем с новой работой!',
    } as Record<AchievementKind, string>,
    how: {
      video: 'Запишите кружок в профиле.',
      first_sent: 'Отправьте первый отклик.',
      first_invite: 'Получите приглашение на собеседование.',
      first_interview: 'Сходите на собеседование.',
      hired: 'Отметьте в отклике «Работаю здесь».',
    } as Record<AchievementKind, string>,
    newOne: 'Новое достижение',
    newMany: 'Новые достижения',
    ok: 'Отлично',
    // После первого отклика зовём друга: человек только что убедился, что приложение работает
    inviteText: 'Друг тоже ищет работу? Отправьте ему ссылку: это бесплатно.',
    invite: 'Позвать друга',
  },
  today: 'сегодня',
  tomorrow: 'завтра',
  at: 'в',
  weekdays: ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'],
  // Имени нет (сайт без входа): без «Меня зовут .», такое сообщение работодателю выглядит сломанным
  shortText: (title: string, name: string) =>
    `Здравствуйте! Пишу по вакансии «${title}».${name.trim() ? ` Меня зовут ${name.trim()}.` : ''}`,
};

const KK: typeof RU = {
  tab: 'Менікі',
  sheetTitle: 'Қалай өтінім жіберу керек?',
  preparing: 'Мәтін дайындалуда…',
  message: 'Жұмыс берушіге хабарлама',
  messageHint: 'Жібермес бұрын түзетуге болады',
  withLink: 'Профилімнің сілтемесін қосу',
  withLinkHint: 'Жұмыс беруші профильді ашады, ал сіз оның қаралғанын білесіз',
  afterTitle: 'Профиль болса, жиірек жауап береді',
  afterText: 'Бір минутта профиль: аты, телефон және мамандық. Содан кейін жұмыс берушіге оның сілтемесін жібересіз, ал бот оны қашан ашқанын айтады.',
  makeProfile: '👤 Бір минутта профиль жасау',
  linkKicker: 'Профиль сілтемесі',
  followTitle: 'Жауапты Telegram-да бақылаңыз',
  followText: 'Жұмыс беруші үндемесе, бот тағы жазуды еске салады, ал бір минуттық профиль жауап алуға көмектеседі.',
  resumeKicker: 'Сіздің өтініміңіз',
  resumeNote: {
    whatsapp: 'Өткенде осы бос орын бойынша WhatsApp-ты аштыңыз.',
    telegram: 'Өткенде осы бос орын бойынша Telegram чатын аштыңыз.',
    call: 'Өткенде осы бос орын бойынша қоңырау шалдыңыз.',
    hh: 'Өткенде осы бос орынды hh.kz-те аштыңыз.',
    bot: 'Өткенде бот арқылы өтінім жібердіңіз.',
    post: 'Өткенде осы бос орынның хабарландыруын аштыңыз.',
  },
  linkText: (title: string) => `«${title}» бос орнына өтінімге профилімнің сілтемесін қосамын: онда тәжірибе, кесте және байланыс бар.`,
  methods: {
    whatsapp: '💬 WhatsApp',
    call: '📞 Қоңырау шалу',
    telegram: '✈️ Telegram',
    bot: '🤖 Vacante арқылы өтінім жіберу',
    hh: 'hh.kz-те ашу',
    post: 'Постты ашу',
  },
  site: 'Хабарландыруды ашу',
  later: 'Кейінірек',
  searching: 'Посттан байланыс іздеп жатырмыз…',
  foundTitle: 'Посттағы байланыс',
  foundNote: 'Нөмірді сақтамаймыз: оны тек қазір, сіздің өтініміңіз үшін посттан аламыз.',
  openWhatsapp: '💬 WhatsApp-ты мәтінмен ашу',
  callNow: '📞 Қоңырау шалу',
  copyNumber: 'Нөмірді көшіру',
  openChat: (name: string) => `✈️ @${name} жазу`,
  back: '← Артқа',
  copied: 'Мәтін көшірілді: оны чатқа қойыңыз.',
  numberCopied: 'Нөмір көшірілді.',
  linkCopied: 'Профиль сілтемесі көшірілді: оны ілеспе хатқа қойыңыз.',
  noContact: 'Посттан байланыс табылмады. Постты ашып, сол жерде өтінім жіберіңіз.',
  limit: 'Бүгін нөмірі бар 30 бос орынды аштыңыз. Бұл жұмыс берушілерді спамнан қорғайды: ертең тағы болады, ал қазір постты ашыңыз.',
  failed: 'Постты ашу мүмкін болмады. Қайталап көріңіз немесе оны өзіңіз ашыңыз.',
  confirm: {
    whatsapp: 'Хабарлама жіберілді ме?',
    telegram: 'Хабарлама жіберілді ме?',
    call: 'Хабарластыңыз ба?',
    hh: 'hh.kz-те өтінім жібердіңіз бе?',
    bot: 'Боттағы өтінім жіберілді ме?',
    post: 'Өтінім жібердіңіз бе?',
  },
  confirmText: 'Жауапты бақылау үшін өтінімді «Менікі» бөлімінде белгілейміз.',
  yes: 'Иә, жіберілді',
  no: 'Жоқ, әлі емес',
  doneTitle: 'Өтінім «Менікі» бөлімінде',
  doneLink: 'Жұмыс беруші профиль сілтемесін ашқанда, бот сізге жазады.',
  doneNoLink: 'Жұмыс берушінің жауаптарын сонда белгілеңіз: келесі қадам көрініп тұрады.',
  doneLocal: 'Өтінім осы телефонда сақталды.',
  ok: 'Дайын',
  openTracker: '«Менікі» бөлімін ашу',
  saveError: 'Сақтау мүмкін болмады. Интернетті тексеріп, қайталап көріңіз.',

  stages: {
    liked: 'Ұнайды',
    sent: 'Жіберілді',
    seen: 'Қаралды',
    invited: 'Шақырды',
    interview: 'Сұхбат',
    offer: 'Жұмыс ұсынды',
    hired: 'Осында жұмыс істеймін',
    rejected: 'Бас тартты',
    no_answer: 'Жауап жоқ',
    not_interested: 'Енді қызық емес',
  },
  search: {
    looking: 'Қараймын',
    applying: 'Өтінім жіберемін',
    interviews: 'Сұхбаттар',
    choosing: 'Таңдаймын',
    working: 'Жұмыс істеймін',
  },
  week: (sent: number, seen: number, invited: number) =>
    [`Осы аптада: ${sent} өтінім`, seen ? `${seen} қаралды` : '', invited ? `${invited} шақыру` : '']
      .filter(Boolean)
      .join(', '),
  nextInterview: (date: string) => `Сұхбат: ${date}`,
  groups: {
    interviews: 'Сұхбаттар',
    waiting: 'Жауап күтуде',
    liked: 'Ұнайды',
    work: 'Жұмыс',
    closed: 'Аяқталғандар',
  },
  segments: { active: 'Белсенді', saved: 'Сақталған', history: 'Тарих' },
  emptySaved: 'Бос орындағы жүрекшені басыңыз немесе оны оңға сырғытыңыз, сонда ол осында шығады.',
  emptyHistory: 'Мұнда бас тартулар мен жауапсыз өтінімдер болады.',
  showClosed: (n: number) => `Аяқталғандарды көрсету (${n})`,
  hideClosed: 'Аяқталғандарды жасыру',
  empty: 'Бос орынды оңға сырғытыңыз, ол осында пайда болады.',
  localTitle: 'Өтінімдер әзірге тек осы құрылғыда',
  localText: 'Профиль болса, жұмыс беруші сізді сілтеме арқылы көреді, ал кезеңдер өздігінен ауысады.',
  localWebText: 'Telegram арқылы кіріңіз: өтінімдер аккаунтқа көшеді, сайтта да, Telegram-да да көрінеді, ал жұмыс беруші профиліңізді көреді.',
  signIn: 'Telegram арқылы кіру',
  next: {
    apply: 'Өтінім жіберу',
    again: 'Тағы жазу',
    contact: 'Қоңырау шалу немесе жазу',
    setInterview: 'Сұхбат күнін көрсету',
    how: 'Қалай өтті?',
    map: '🗺 Картада',
    setStart: 'Жұмысқа шығу күнін көрсету',
    hired: '✓ Осында жұмыс істеймін',
  },
  status: {
    liked: (d: string) => `${d} бастап ұнайды`,
    sent: (d: string) => `Жіберілді: ${d}`,
    seen: (d: string) => `Профиль ашылды: ${d}`,
    interview: (d: string) => `Сұхбат: ${d}`,
    start: (d: string) => `Жұмысқа шығу: ${d}`,
    waiting: 'Жауап күтеміз',
  },
  detail: {
    stage: 'Кезең',
    interview: 'Сұхбат',
    day: 'Күні',
    time: 'Уақыты',
    save: 'Сақтау',
    clear: 'Күнін алып тастау',
    start: 'Жұмысқа шығу күні',
    note: 'Жазба',
    notePlaceholder: 'Мысалы, қоңырау шалған адамның аты',
    history: 'Тарих',
    by: { seeker: 'сіз', employer: 'жұмыс беруші', system: 'Vacante' },
    link: 'Осы өтінімдегі профиль сілтемесі',
    views: (n: number) => `Жұмыс беруші профильді ${n} рет ашты`,
    openVacancy: 'Бос орынды ашу',
    openPost: 'Постты ашу',
    remove: 'Өтінімді жою',
    removeConfirm: 'Өтінімді жоясыз ба? Ондағы профиль сілтемесі енді ашылмайды.',
    removeLocal: 'Өтінімді жоясыз ба?',
    yes: 'Жою',
    no: 'Бас тарту',
    via: (m: string) => `Тәсілі: ${m}`,
    methods: {
      whatsapp: 'WhatsApp',
      telegram: 'Telegram',
      call: 'қоңырау',
      hh: 'hh.kz',
      bot: 'Vacante боты',
      post: 'арнадағы пост',
    },
  },
  how: {
    title: 'Сұхбат қалай өтті?',
    offer: 'Жұмыс ұсынды',
    wait: 'Жауап күтемін',
    reject: 'Бас тартты',
  },
  goal: {
    title: '🎯 Апта мақсаты',
    ask: 'Осы аптада қанша өтінім жібересіз?',
    hint: 'Мақсат іздеу ырғағын сақтайды. Апта дүйсенбіден басталады, мақсатты кез келген уақытта өзгертуге болады.',
    of: (goal: number) => `Апта мақсаты: ${goal} өтінім`,
    left: (n: number) => `Мақсатқа дейін тағы ${n} өтінім`,
    done: 'Мақсат орындалды! 🎉',
    streak: (n: number) => `🔥 Қатарынан ${n} апта`,
    forgiven: 'Өткен апта есептелмеді, бірақ серия сақталды: айына бір рет өткізуге болады.',
    change: 'Мақсатты өзгерту',
    off: 'Мақсатсыз',
    cancel: 'Болдырмау',
    failed: 'Мақсат сақталмады. Интернетті тексеріңіз.',
  },
  achievements: {
    title: 'Жетістіктер',
    count: (n: number, total: number) => `${n}/${total}`,
    names: {
      video: 'Бейнехабар жазылды',
      first_sent: 'Алғашқы өтінім',
      first_invite: 'Алғашқы шақыру',
      first_interview: 'Алғашқы сұхбат',
      hired: 'Жұмысқа шықтыңыз',
    },
    why: {
      video: 'Бейнехабары бар профильді жиірек ашады.',
      first_sent: 'Жұмысқа алғашқы қадам жасалды.',
      first_invite: 'Жұмыс беруші сізбен танысқысы келеді.',
      first_interview: 'Ең қиыны артта қалды.',
      hired: 'Жаңа жұмысыңыз құтты болсын!',
    },
    how: {
      video: 'Профильде бейнехабар жазыңыз.',
      first_sent: 'Алғашқы өтінімді жіберіңіз.',
      first_invite: 'Сұхбатқа шақыру алыңыз.',
      first_interview: 'Сұхбатқа барыңыз.',
      hired: 'Өтінімде «Осында жұмыс істеймін» деп белгілеңіз.',
    },
    newOne: 'Жаңа жетістік',
    newMany: 'Жаңа жетістіктер',
    ok: 'Керемет',
    inviteText: 'Досыңыз да жұмыс іздеп жүр ме? Оған сілтеме жіберіңіз: бұл тегін.',
    invite: 'Досыңызды шақыру',
  },
  today: 'бүгін',
  tomorrow: 'ертең',
  at: '',
  weekdays: ['Жс', 'Дс', 'Сс', 'Ср', 'Бс', 'Жм', 'Сб'],
  shortText: (title: string, name: string) =>
    `Сәлеметсіз бе! «${title}» бос орны бойынша жазып отырмын.${name.trim() ? ` Менің атым ${name.trim()}.` : ''}`,
};

export const A: Record<Lang, typeof RU> = { ru: RU, kk: KK };

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (t: { year: number; month: number; day: number }) => t.year * 10000 + t.month * 100 + t.day;

/** «сегодня в 15:00», «завтра в 15:00», «5 ноября в 15:00» (по-казахски «5 қараша, 15:00»). */
export function whenRelative(iso: string, lang: Lang, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const t = almaty(ms);
  const today = almaty(now);
  const tomorrow = almaty(now + 86_400_000);
  const time = `${pad(t.hour)}:${pad(t.minute)}`;
  const a = A[lang];
  const day =
    dayKey(t) === dayKey(today) ? a.today : dayKey(t) === dayKey(tomorrow) ? a.tomorrow : `${t.day} ${MONTHS[lang][t.month]}`;
  if (lang === 'kk') return dayKey(t) === dayKey(today) || dayKey(t) === dayKey(tomorrow) ? `${day} ${time}` : `${day}, ${time}`;
  return `${day} ${a.at} ${time}`;
}

/** «3 ноября» — день без времени. */
export function dayLabel(iso: string, lang: Lang): string {
  const ms = Date.parse(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(ms)) return iso;
  const t = iso.length === 10 ? { day: Number(iso.slice(8, 10)), month: Number(iso.slice(5, 7)) - 1 } : almaty(ms);
  return `${t.day} ${MONTHS[lang][t.month]}`;
}
