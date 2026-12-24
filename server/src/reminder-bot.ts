// Напоминания в чате бота: тексты и кнопки, отправка тех, кому пора, нажатия кнопок под ними
// и команды /napominaniya и /otkliki. Кнопки работают без открытия приложения: бот на Cloudflare
// передаёт нажатия серверу (internal.ts), и сервер сам меняет стадию отклика или напоминание.
// В бот уходит не больше двух напоминаний в день и только с 9:00 до 21:00 по Казахстану.
// Исключение одно: напоминание за два часа до собеседования приходит вовремя, но не раньше 7:00.
// Подборка новых вакансий (до четырёх в день) и «🔥 Новая вакансия» с Про идут со своими ограничениями
// и места двух напоминаний дня не занимают.
import type { Ctx } from "./app.ts";
import { ensureLink, getApplication, patchApplication, weekNumbers, type ApplicationRow, type Method, type Stage } from "./applications.ts";
import { fetchPostContacts, POST_URL, type PostContacts } from "./contacts.ts";
import { cityFeed, distanceTo, NEAR_KM, pickNew, pickSimilar, pickWeekly, rolesOf, SHOW, SIMILAR, type FeedItem, type Picked } from "./digest.ts";
import type { TgCallback } from "./internal.ts";
import type { Lang } from "./labels.ts";
import {
  ackDigest,
  actOn,
  DIGEST,
  expire,
  getReminder,
  getSettings,
  groupOf,
  isActive,
  isDay1,
  listReminders,
  PER_DAY,
  planAll,
  planReminders,
  setDigestOften,
  snoozeTime,
  turnOff,
  WINDOW,
  type Kind,
  type ReminderRow,
  type ReminderView,
} from "./reminders.ts";
import { RateLimit } from "./limits.ts";
import { askText, BOT_SEGMENTS, saveAnswer, saveText, segmentOf, SURVEY_ASK, surveyOpen, type BotSegment } from "./survey.ts";
import { getProfile, getSeeker, iso } from "./seekers.ts";
import { goalView, type GoalView } from "./progress.ts";
import { TelegramError } from "./telegram.ts";
import { dateLabel, dateTimeLabel, dayWord, DAY_MS, localDayStart, localHour, timeLabel, weekStart } from "./time.ts";

export type BotDeps = Pick<Ctx, "db" | "bot" | "config" | "fetch" | "now">;

type Button = { text: string; callback_data?: string; url?: string; web_app?: { url: string } };
export interface Message {
  text: string;
  keyboard: Button[][];
}

function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return one;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
  return many;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const T = {
  ru: {
    writeAgain: (title: string, who: string) =>
      `✉️ По отклику «${title}»${who} пока тихо: профиль не открывали. Можно вежливо напомнить о себе, это нормально.`,
    followUp: (title: string, link: string | null) =>
      `Здравствуйте! Напоминаю о своём отклике на вакансию «${title}». Вакансия ещё актуальна?${link ? `\nМой профиль: ${link}` : ""}`,
    textBelow: "Текст для сообщения:",
    whatsapp: "💬 Написать в WhatsApp",
    telegram: "✈️ Открыть чат в Telegram",
    post: "↗ Открыть пост",
    no: "Не надо",
    statusCheck: (title: string, who: string) =>
      `❓ Что с откликом на «${title}»${who}? Прошла неделя. Отметьте ответ, и Vacante подскажет следующий шаг.`,
    answerCheck: (title: string, who: string) =>
      `❓ Работодатель ответил на отклик «${title}»${who}? Пригласили — отметьте, и Vacante напомнит о собеседовании.`,
    notYetAnswer: "Пока нет",
    silent: (n: number, title: string, who: string) =>
      `⏳ По отклику «${title}»${who} пока тишина? Многие отвечают через день-два. Чтобы не ждать впустую, вот ` +
      `${n} ${plural(n, "похожая вакансия", "похожие вакансии", "похожих вакансий")} с номером прямо в объявлении: ` +
      "нажмите, и окно отклика откроется сразу.",
    silentInvited: "🎉 Меня уже пригласили",
    contactCheck: (how: string, title: string, who: string) =>
      `📨 Вы ${how} по вакансии «${title}»${who}. Удалось связаться с работодателем?`,
    tried: {
      whatsapp: "открывали WhatsApp",
      telegram: "открывали чат в Telegram",
      call: "звонили",
      hh: "открывали отклик на hh.kz",
      bot: "откликались через бота",
      post: "открывали объявление",
    } as Record<Method, string>,
    contactYes: "✅ Да, отклик отправлен",
    contactNotYet: "Ещё нет",
    openApplication: "📋 Открыть отклик",
    pressedNotYet: "Хорошо. Вакансия осталась в «Мои»: откликнуться можно в любой момент.",
    invited: "🎉 Пригласили",
    rejected: "Отказали",
    silence: "Тишина",
    interviewEve: (day: string, time: string, title: string, who: string) => `📅 ${cap(day)} в ${time} собеседование: «${title}»${who}.`,
    interviewSoon: (time: string, title: string, who: string) => `⏰ Сегодня в ${time} собеседование: «${title}»${who}.`,
    address: (a: string) => `Адрес: ${a}.`,
    map: "🗺 Адрес на карте",
    late: "⏰ Опаздываю",
    move: "🔁 Перенести",
    howWasIt: (title: string, who: string) => `🤝 Как прошло собеседование на «${title}»${who}?`,
    offer: "🎉 Предложили работу",
    wait: "Жду ответа",
    startEve: (title: string, who: string) => `💼 Завтра первый рабочий день: «${title}»${who}.`,
    bring: (medBook: boolean) => `Возьмите удостоверение личности${medBook ? " и санкнижку" : ""}. Удачи!`,
    profile:
      "🎥 Профиль с кружком открывают охотнее. Расскажите о себе за минуту: как вас зовут, кем хотите работать и когда можете выйти.",
    record: "🎥 Записать кружок",
    home:
      "📍 Укажите в профиле, где живёте, это меньше минуты. Что это даст:\n" +
      "• на каждой вакансии будет видно, сколько до неё ехать;\n" +
      "• фильтр «Рядом с домом» и карта покажут работу поблизости;\n" +
      "• в подборке в боте первыми пойдут вакансии рядом с домом;\n" +
      "• работодатель увидит ваш район и поймёт, что вам удобно добираться.\n\n" +
      "Адрес не сохраняем, только точку с точностью до 300–500 метров. Работодатель видит только район.",
    homeSet: "📍 Указать, где живу",
    week: (sent: number, seen: number, invited: number, goal: string) =>
      `📊 Итог прошлой недели: ${sent} ${plural(sent, "отклик", "отклика", "откликов")}` +
      `, ${seen} посмотрели, ${invited} ${plural(invited, "приглашение", "приглашения", "приглашений")}.` +
      `${goal ? `\n${goal}` : ""}\nНовые вакансии уже в ленте.`,
    weeks: (n: number) => `${n} ${plural(n, "неделя", "недели", "недель")}`,
    goalDone: (sent: number, goal: number, streak: string | null) =>
      `🎯 Цель выполнена: ${sent} из ${goal}.${streak ? ` Уже ${streak} подряд!` : ""}`,
    goalNext: (goal: number, kept: boolean) =>
      `🎯 Цель на эту неделю: ${goal} ${plural(goal, "отклик", "отклика", "откликов")}.` +
      `${kept ? " Серия не прервалась: один пропуск в месяц можно." : ""}`,
    goalNow: (sent: number, goal: number, streak: string | null) =>
      `🎯 Цель недели: ${sent} из ${goal}${streak ? ` · 🔥 ${streak} подряд` : ""}`,
    myApps: "📋 Мои отклики",
    feed: "🃏 Листать вакансии",
    digest: (n: number, days: number, roles: string[]) =>
      `🆕 ${days > 1 ? `За ${days} ${plural(days, "день", "дня", "дней")} ` : ""}${n} ${plural(n, "новая вакансия", "новые вакансии", "новых вакансий")} ` +
      `по вашим профессиям: ${roles.join(", ")}.`,
    digestNear: (n: number) => `📍 ${n} из них ближе ${NEAR_KM} км от дома.`,
    digestLine: (title: string, employer: string | undefined, pay: string | undefined, km: number | null) =>
      `• ${[title, employer, pay, km !== null ? `${kmLabel(km)} от дома` : null].filter(Boolean).join(" · ")}`,
    digestMore: (n: number) => `и ещё ${n} в приложении.`,
    digestLiked: (n: number) =>
      `📋 В «Мои» ${n} ${plural(n, "вакансия ждёт", "вакансии ждут", "вакансий ждут")} отклика: откликнуться можно в два касания.`,
    digestAll: "🃏 Все новые вакансии",
    digestMine: "📋 Откликнуться из «Мои»",
    digestOff: "🔕 Не присылать подборку",
    digestOften: "🔔 Присылать чаще",
    digestRare: "Присылать раз в день",
    pause: (n: number) =>
      `⏸ Вы не открывали последние ${n} ${plural(n, "подборку", "подборки", "подборок")} вакансий. Присылать их дальше?\n\n` +
      "Если не ответите, будем присылать раз в неделю три лучшие вакансии с оплатой, пока вы сами не откроете приложение.",
    pauseKeep: "✅ Да, присылать",
    weekly: (n: number, roles: string[]) =>
      `📬 Раз в неделю: ${n} ${plural(n, "лучшая вакансия", "лучшие вакансии", "лучших вакансий")} с оплатой по вашим профессиям ` +
      `(${roles.join(", ")}). Номер работодателя прямо в объявлении.`,
    weeklyNote: "Каждый день подборку больше не присылаем: вы её не открывали. Хотите снова каждый день — нажмите кнопку.",
    weeklyDaily: "🔔 Присылать каждый день",
    hot: "🔥 Новая вакансия по вашей профессии:",
    hotOpen: "Посмотреть и откликнуться",
    custom: (text: string) => `🔔 ${text}`,
    done: "✅ Готово",
    snooze: "⏰ Через час",
    off: "🔕 Не присылать такие",
    // Опрос (survey.ts): один вопрос за волну
    survey: {
      intro: "👋 Один короткий вопрос, ответ поможет сделать Vacante удобнее.",
      questions: {
        not_applied: "Вы сделали профиль, но пока не откликались. Что мешает?",
        applied: "Что помогло бы быстрее получить приглашение?",
        invited: "Вакансия совпала с тем, что сказали на собеседовании?",
        hired: "🎉 Поздравляем с работой! Что больше всего помогло?",
      } as Record<BotSegment, string>,
      answers: {
        none_fit: "Нет подходящих вакансий",
        far: "Далеко от дома",
        pay: "Мало платят",
        how: "Непонятно, как откликнуться",
        shy: "Неловко писать первым",
        look: "Пока просто смотрю",
        more_near: "Больше вакансий рядом",
        answers: "Чтобы работодатели отвечали",
        what_write: "Подсказка, что написать",
        trusted: "Проверенные работодатели",
        profile: "Помощь с профилем",
        ok: "Всё и так хорошо",
        match: "Да, всё совпало",
        terms: "График или условия другие",
        closed: "Вакансию уже закрыли",
        skipped: "Не пошёл на собеседование",
        near: "Вакансии рядом с домом",
        fast: "Быстрый отклик",
        reminders: "Напоминания",
        digest: "Подборка в боте",
        other: "Другое",
      } as Record<string, string>,
      // У «Мало платят» и «Зарплата другая» один код pay: подпись по этапу
      payInvited: "Зарплата другая",
      text: "✍️ Своими словами",
      more: "✍️ Рассказать подробнее",
      off: "🔕 Не спрашивать",
      thanks: (answer: string) => `✓ ${answer}. Спасибо!`,
      offDone: "🔕 Хорошо, больше не спросим.",
      // Начало текста — метка SURVEY_ASK (survey.ts): по ней бот передаёт ответ серверу
      ask: `${SURVEY_ASK.ru}: напишите его одним сообщением, его прочитает команда Vacante.`,
      placeholder: "Ваш ответ",
      got: "🙏 Спасибо, прочитаем!",
      late: "Этот опрос уже закончился. Спасибо!",
    },
    pressedNo: "Хорошо, не будем.",
    pressedOff: "🔕 Такие напоминания больше не придут. Включить их снова можно в профиле.",
    pressedOften: "🔔 Подборка будет приходить 4 раза в день: в 9, 12, 15 и 18 часов.",
    pressedRare: "Подборка будет приходить раз в день, в 10 часов.",
    pressedKeep: "✅ Хорошо, подборка будет приходить дальше.",
    pressedStage: (label: string) => `✓ Отмечено: ${label}.`,
    pressedWait: "✓ Хорошо, ждём ответа.",
    pressedDone: "✅ Готово.",
    pressedSnooze: (when: string) => `⏰ Напомню ${when}.`,
    stale: "Это напоминание уже неактуально.",
    lateText: (name: string, time: string, title: string) =>
      `Здравствуйте! Это ${name}, у меня в ${time} собеседование по вакансии «${title}». Немного опаздываю, буду минут через 15. Извините, пожалуйста!`,
    lateIntro: "Текст для работодателя, его можно скопировать:",
    lateSend: "💬 Отправить в WhatsApp",
    lateAgain: "Текст уже есть в чате выше.",
    noProfile: "Отклики и напоминания хранятся в профиле. Создайте его в приложении, это 2 минуты.",
    createProfile: "👤 Создать профиль",
    appsTitle: "📋 Ваши отклики",
    appsEmpty: "Откликов пока нет. Листайте вакансии и смахивайте вправо те, что нравятся.",
    groups: { interviews: "Собеседования", work: "Работа", waiting: "Ждут ответа" },
    likedCount: (n: number) => `Нравится: ${n}`,
    more: (n: number) => `и ещё ${n}`,
    interviewAt: (when: string) => `собеседование ${when}`,
    startAt: (day: string) => `выход ${day}`,
    openApps: "📋 Открыть отклики",
    remindersTitle: "🔔 Напоминания",
    remindersEmpty: "Напоминаний пока нет. Они появятся, когда вы откликнетесь на вакансии.",
    today: "Сегодня",
    tomorrow: "Завтра",
    later: "Позже",
    openReminders: "🔔 Открыть напоминания",
    kinds: {
      write_again: "Написать ещё раз",
      status_check: "Что с откликом?",
      interview_eve: "Собеседование",
      interview_soon: "Собеседование",
      how_was_it: "Как прошло собеседование?",
      start_eve: "Выход на работу",
      profile: "Записать кружок для профиля",
      home: "Указать, где живёте",
      week: "Итог недели",
      custom: "Своё",
      contact_check: "Удалось связаться?",
      digest: "Новые вакансии",
      survey: "Опрос",
      hot: "Новая вакансия",
    } as Record<Kind, string>,
    stages: {
      liked: "нравится",
      sent: "отправлен",
      seen: "просмотрен",
      invited: "пригласили",
      interview: "собеседование",
      offer: "предложили работу",
      hired: "работаю здесь",
      rejected: "отказ",
      no_answer: "нет ответа",
      not_interested: "уже не интересно",
    } as Record<Stage, string>,
  },
  kk: {
    writeAgain: (title: string, who: string) =>
      `✉️ «${title}»${who} өтінімі бойынша әзірге үнсіз: профильді ашпады. Өзіңізді сыпайы еске салуға болады, бұл қалыпты жағдай.`,
    followUp: (title: string, link: string | null) =>
      `Сәлеметсіз бе! «${title}» бос орнына жіберген өтінімімді еске саламын. Бос орын әлі өзекті ме?${link ? `\nМенің профилім: ${link}` : ""}`,
    textBelow: "Хабарлама мәтіні:",
    whatsapp: "💬 WhatsApp-қа жазу",
    telegram: "✈️ Telegram-да чатты ашу",
    post: "↗ Постты ашу",
    no: "Керек емес",
    statusCheck: (title: string, who: string) =>
      `❓ «${title}»${who} өтінімі қалай? Бір апта өтті. Жауапты белгілеңіз, Vacante келесі қадамды айтады.`,
    answerCheck: (title: string, who: string) =>
      `❓ «${title}»${who} өтінімі бойынша жұмыс беруші жауап берді ме? Шақырса, белгілеңіз: Vacante сұхбат туралы еске салады.`,
    notYetAnswer: "Әзірге жоқ",
    silent: (n: number, title: string, who: string) =>
      `⏳ «${title}»${who} өтінімі бойынша әзірге үнсіз бе? Көбі бір-екі күннен кейін жауап береді. Бекер күтпеу үшін ` +
      `хабарландыруда нөмірі бар ${n} ұқсас бос орын: басыңыз, өтінім терезесі бірден ашылады.`,
    silentInvited: "🎉 Мені шақырып қойды",
    contactCheck: (how: string, title: string, who: string) =>
      `📨 «${title}»${who} бос орны бойынша ${how}. Жұмыс берушімен байланыса алдыңыз ба?`,
    tried: {
      whatsapp: "WhatsApp-ты аштыңыз",
      telegram: "Telegram чатын аштыңыз",
      call: "қоңырау шалдыңыз",
      hh: "hh.kz-тегі өтінімді аштыңыз",
      bot: "бот арқылы өтінім жібердіңіз",
      post: "хабарландыруды аштыңыз",
    } as Record<Method, string>,
    contactYes: "✅ Иә, өтінім жіберілді",
    contactNotYet: "Әлі жоқ",
    openApplication: "📋 Өтінімді ашу",
    pressedNotYet: "Жарайды. Бос орын «Менікі» бөлімінде қалды: өтінімді кез келген уақытта жіберуге болады.",
    invited: "🎉 Шақырды",
    rejected: "Бас тартты",
    silence: "Жауап жоқ",
    interviewEve: (day: string, time: string, title: string, who: string) => `📅 ${cap(day)} сағат ${time}-да сұхбат: «${title}»${who}.`,
    interviewSoon: (time: string, title: string, who: string) => `⏰ Бүгін сағат ${time}-да сұхбат: «${title}»${who}.`,
    address: (a: string) => `Мекенжайы: ${a}.`,
    map: "🗺 Картада ашу",
    late: "⏰ Кешігіп жатырмын",
    move: "🔁 Ауыстыру",
    howWasIt: (title: string, who: string) => `🤝 «${title}»${who} сұхбаты қалай өтті?`,
    offer: "🎉 Жұмыс ұсынды",
    wait: "Жауап күтемін",
    startEve: (title: string, who: string) => `💼 Ертең жұмыстың алғашқы күні: «${title}»${who}.`,
    bring: (medBook: boolean) => `Жеке куәлігіңізді${medBook ? " және санитарлық кітапшаңызды" : ""} ала барыңыз. Сәттілік!`,
    profile:
      "🎥 Бейнехабары бар профильді жиірек ашады. Бір минутта өзіңіз туралы айтыңыз: атыңыз кім, кім болып жұмыс істегіңіз келеді және қашан шыға аласыз.",
    record: "🎥 Бейнехабар жазу",
    home:
      "📍 Профильде қай жерде тұратыныңызды көрсетіңіз, бұл бір минуттан аз уақыт алады. Бұл не береді:\n" +
      "• әр бос орында оған дейін жол қанша екені көрінеді;\n" +
      "• «Үйге жақын» сүзгісі мен карта жақын жердегі жұмысты көрсетеді;\n" +
      "• боттағы іріктемеде алдымен үйге жақын бос орындар келеді;\n" +
      "• жұмыс беруші ауданыңызды көріп, сізге жету оңай екенін түсінеді.\n\n" +
      "Мекенжайды сақтамаймыз, тек 300–500 метр дәлдіктегі нүктені. Жұмыс беруші тек ауданды көреді.",
    homeSet: "📍 Тұратын жерімді көрсету",
    week: (sent: number, seen: number, invited: number, goal: string) =>
      `📊 Өткен аптаның қорытындысы: ${sent} өтінім, ${seen} қаралды, ${invited} шақыру.` +
      `${goal ? `\n${goal}` : ""}\nЖаңа бос орындар лентада.`,
    weeks: (n: number) => `${n} апта`,
    goalDone: (sent: number, goal: number, streak: string | null) =>
      `🎯 Мақсат орындалды: ${sent}/${goal}.${streak ? ` Қатарынан ${streak}!` : ""}`,
    goalNext: (goal: number, kept: boolean) =>
      `🎯 Осы аптаның мақсаты: ${goal} өтінім.${kept ? " Серия үзілмеді: айына бір рет өткізуге болады." : ""}`,
    goalNow: (sent: number, goal: number, streak: string | null) =>
      `🎯 Апта мақсаты: ${sent}/${goal}${streak ? ` · 🔥 қатарынан ${streak}` : ""}`,
    myApps: "📋 Менің өтінімдерім",
    feed: "🃏 Бос орындарды қарау",
    digest: (n: number, days: number, roles: string[]) =>
      `🆕 ${days > 1 ? `Соңғы ${days} күнде мамандықтарыңыз` : "Мамандықтарыңыз"} бойынша ${n} жаңа бос орын: ${roles.join(", ")}.`,
    digestNear: (n: number) => `📍 Оның ${n} — үйден ${NEAR_KM} км-ден жақын.`,
    digestLine: (title: string, employer: string | undefined, pay: string | undefined, km: number | null) =>
      `• ${[title, employer, pay, km !== null ? `үйден ${kmLabel(km)}` : null].filter(Boolean).join(" · ")}`,
    digestMore: (n: number) => `тағы ${n} — қосымшада.`,
    digestLiked: (n: number) => `📋 «Менікі» бөлімінде ${n} бос орын өтінімді күтіп тұр: екі рет басып жіберуге болады.`,
    digestAll: "🃏 Барлық жаңа бос орындар",
    digestMine: "📋 «Менікі» бөлімінен өтінім беру",
    digestOff: "🔕 Іріктемені жібермеу",
    digestOften: "🔔 Жиірек жіберу",
    digestRare: "Күніне бір рет жіберу",
    pause: (n: number) =>
      `⏸ Соңғы ${n} бос орын іріктемесін ашпадыңыз. Оларды әрі қарай жібере берейік пе?\n\n` +
      "Жауап бермесеңіз, қосымшаны өзіңіз ашқанша аптасына бір рет жалақысы көрсетілген үш үздік бос орынды жібереміз.",
    pauseKeep: "✅ Иә, жібере беріңіз",
    weekly: (n: number, roles: string[]) =>
      `📬 Аптасына бір рет: мамандықтарыңыз бойынша (${roles.join(", ")}) жалақысы көрсетілген ${n} үздік бос орын. ` +
      "Жұмыс берушінің нөмірі хабарландыруда.",
    weeklyNote: "Іріктемені күн сайын енді жібермейміз: сіз оны ашпадыңыз. Қайтадан күн сайын алғыңыз келсе, түймені басыңыз.",
    weeklyDaily: "🔔 Күн сайын жіберу",
    hot: "🔥 Мамандығыңыз бойынша жаңа бос орын:",
    hotOpen: "Қарау және өтінім беру",
    custom: (text: string) => `🔔 ${text}`,
    done: "✅ Дайын",
    snooze: "⏰ Бір сағаттан кейін",
    off: "🔕 Мұндайларды жібермеу",
    survey: {
      intro: "👋 Бір қысқа сұрақ, жауабыңыз Vacante-ті ыңғайлы етуге көмектеседі.",
      questions: {
        not_applied: "Профиль жасадыңыз, бірақ әлі өтінім жібермедіңіз. Не кедергі?",
        applied: "Шақыруды тезірек алуға не көмектесер еді?",
        invited: "Бос орын сұхбатта айтылғанмен сәйкес келді ме?",
        hired: "🎉 Жұмысқа орналасуыңызбен құттықтаймыз! Не көбірек көмектесті?",
      } as Record<BotSegment, string>,
      answers: {
        none_fit: "Лайық бос орын жоқ",
        far: "Үйден алыс",
        pay: "Жалақы аз",
        how: "Өтінімді қалай жіберу түсініксіз",
        shy: "Бірінші жазуға ыңғайсыз",
        look: "Әзірге қарап жүрмін",
        more_near: "Жақын жерде көбірек бос орын",
        answers: "Жұмыс берушілер жауап берсе",
        what_write: "Не жазу керегі туралы кеңес",
        trusted: "Тексерілген жұмыс берушілер",
        profile: "Профильге көмек",
        ok: "Бәрі жақсы",
        match: "Иә, бәрі сәйкес",
        terms: "Кесте не шарттар басқа",
        closed: "Бос орын жабылып қалған",
        skipped: "Сұхбатқа бармадым",
        near: "Үйге жақын бос орындар",
        fast: "Жылдам өтінім",
        reminders: "Еске салғыштар",
        digest: "Боттағы іріктеме",
        other: "Басқа",
      } as Record<string, string>,
      payInvited: "Жалақы басқа",
      text: "✍️ Өз сөзіңізбен",
      more: "✍️ Толығырақ айту",
      off: "🔕 Сұрамаңыз",
      thanks: (answer: string) => `✓ ${answer}. Рахмет!`,
      offDone: "🔕 Жарайды, енді сұрамаймыз.",
      ask: `${SURVEY_ASK.kk}: оны бір хабарламамен жазыңыз, оны Vacante командасы оқиды.`,
      placeholder: "Жауабыңыз",
      got: "🙏 Рахмет, оқимыз!",
      late: "Бұл сауалнама аяқталды. Рахмет!",
    },
    pressedNo: "Жарайды, керек емес.",
    pressedOff: "🔕 Мұндай еске салғыштар енді келмейді. Оларды профильде қайта қосуға болады.",
    pressedOften: "🔔 Іріктеме күніне 4 рет келеді: сағат 9, 12, 15 және 18-де.",
    pressedRare: "Іріктеме күніне бір рет, сағат 10-да келеді.",
    pressedKeep: "✅ Жарайды, іріктеме келе береді.",
    pressedStage: (label: string) => `✓ Белгіленді: ${label}.`,
    pressedWait: "✓ Жарайды, жауап күтеміз.",
    pressedDone: "✅ Дайын.",
    pressedSnooze: (when: string) => `⏰ ${when} еске саламын.`,
    stale: "Бұл еске салғыш енді өзекті емес.",
    lateText: (name: string, time: string, title: string) =>
      `Сәлеметсіз бе! Бұл ${name}, «${title}» бос орны бойынша сағат ${time}-да сұхбатым бар. Сәл кешігіп жатырмын, 15 минуттай кейін келемін. Кешіріңізші!`,
    lateIntro: "Жұмыс берушіге арналған мәтін, оны көшіріп алуға болады:",
    lateSend: "💬 WhatsApp-қа жіберу",
    lateAgain: "Мәтін чатта жоғарыда тұр.",
    noProfile: "Өтінімдер мен еске салғыштар профильде сақталады. Оны қосымшада жасаңыз, бұл 2 минут.",
    createProfile: "👤 Профиль жасау",
    appsTitle: "📋 Сіздің өтінімдеріңіз",
    appsEmpty: "Әзірге өтінім жоқ. Бос орындарды қарап, ұнағанын оңға сырғытыңыз.",
    groups: { interviews: "Сұхбаттар", work: "Жұмыс", waiting: "Жауап күтуде" },
    likedCount: (n: number) => `Ұнайды: ${n}`,
    more: (n: number) => `тағы ${n}`,
    interviewAt: (when: string) => `сұхбат ${when}`,
    startAt: (day: string) => `жұмысқа шығу ${day}`,
    openApps: "📋 Өтінімдерді ашу",
    remindersTitle: "🔔 Еске салғыштар",
    remindersEmpty: "Әзірге еске салғыш жоқ. Олар бос орындарға өтінім жібергенде пайда болады.",
    today: "Бүгін",
    tomorrow: "Ертең",
    later: "Кейінірек",
    openReminders: "🔔 Еске салғыштарды ашу",
    kinds: {
      write_again: "Тағы жазу",
      status_check: "Өтінім қалай?",
      interview_eve: "Сұхбат",
      interview_soon: "Сұхбат",
      how_was_it: "Сұхбат қалай өтті?",
      start_eve: "Жұмысқа шығу",
      profile: "Профильге бейнехабар жазу",
      home: "Тұратын жерді көрсету",
      week: "Апта қорытындысы",
      custom: "Өзімдікі",
      contact_check: "Байланыса алдыңыз ба?",
      digest: "Жаңа бос орындар",
      survey: "Сауалнама",
      hot: "Жаңа бос орын",
    } as Record<Kind, string>,
    stages: {
      liked: "ұнайды",
      sent: "жіберілді",
      seen: "қаралды",
      invited: "шақырды",
      interview: "сұхбат",
      offer: "жұмыс ұсынды",
      hired: "осында жұмыс істеймін",
      rejected: "бас тартты",
      no_answer: "жауап жоқ",
      not_interested: "енді қызық емес",
    } as Record<Stage, string>,
  },
};
type Texts = (typeof T)["ru"];

const titleOf = (a: Pick<ApplicationRow, "title" | "title_kk">, lang: Lang) => (lang === "kk" && a.title_kk) || a.title;
const whoOf = (a: Pick<ApplicationRow, "employer">) => (a.employer ? ` (${a.employer})` : "");
const waUrl = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
const cb = (r: { id: number }, action: string) => `r:${r.id}:${action}`;

function appUrl(deps: BotDeps, params: Record<string, string | null | undefined>): string {
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));
  return `${deps.config.siteUrl}/app/?${query}`;
}

/** Приложение по ссылке запуска (app/src/launch.ts): sdg_v_<город>_<id> — вакансия из подборки с меткой «dg». */
const launchUrl = (deps: BotDeps, param: string) => `${deps.config.siteUrl}/app/?${new URLSearchParams({ tgWebAppStartParam: param })}`;

/** Контакт из поста отклика, только сейчас и только для этого сообщения. Не нашёлся — null. */
async function contactOf(deps: BotDeps, a: ApplicationRow): Promise<PostContacts | null> {
  if (!a.source_url || !POST_URL.test(a.source_url)) return null;
  try {
    return await fetchPostContacts(deps.fetch, a.source_url);
  } catch (err) {
    console.warn(`пост ${a.source_url}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/** Кнопка «написать работодателю»: WhatsApp с текстом, чат в Telegram или пост, если контакта нет. */
async function writeButton(deps: BotDeps, a: ApplicationRow, text: string, t: Texts, waLabel: string): Promise<Button | null> {
  const found = a.method === "whatsapp" || a.method === "telegram" || a.method === "call" ? await contactOf(deps, a) : null;
  if (found?.whatsapp && a.method !== "telegram") return { text: waLabel, url: waUrl(found.whatsapp, text) };
  if (found?.telegram && a.method === "telegram") return { text: t.telegram, url: `https://t.me/${found.telegram}` };
  if (found?.whatsapp) return { text: waLabel, url: waUrl(found.whatsapp, text) };
  if (found?.telegram) return { text: t.telegram, url: `https://t.me/${found.telegram}` };
  return a.source_url ? { text: t.post, url: a.source_url } : null;
}

/** Строка о цели в итоге недели: выполнили — с серией, нет — цель на новую неделю, без упрёков. */
function weekGoalLine(t: Texts, g: GoalView): string {
  const streak = (n: number) => (n > 1 ? t.weeks(n) : null);
  if (g.last?.goal && g.last.sent >= g.last.goal) return t.goalDone(g.last.sent, g.last.goal, streak(g.streak));
  if (!g.goal) return "";
  return t.goalNext(g.goal, g.forgiven);
}

/** Сообщение для напоминания. null — отправлять уже нечего. */
/** «2 км», «800 м»: до километра — сотнями метров. */
const kmLabel = (km: number) => (km < 1 ? `${Math.max(100, Math.round(km * 10) * 100)} м` : `${Math.round(km)} км`);
const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Подборка: новые с прошлой подборки (не дальше трёх дней) вакансии по профессиям из профиля и сколько
 * вакансий в «Мои» ждёт отклика. Нечего прислать или лента не открылась — null, подборка отменяется.
 */
async function digestMessage(deps: BotDeps, r: ReminderRow, t: Texts, lang: Lang, now: number): Promise<Message | null> {
  const profile = getProfile(deps.db, r.seeker_id);
  if (!profile?.roles.length) return null;
  const db = deps.db;
  const seeker = db.prepare("SELECT created_at, seen_at, digest_often, digest_ack_at FROM seekers WHERE id = ?").get(r.seeker_id) as
    | { created_at: string; seen_at: string; digest_often: number; digest_ack_at: string | null }
    | undefined;
  if (!seeker) return null;
  // Неоткрытые подборки: дошли после последнего входа в приложение (seen_at пишет GET /me, кнопки подборки открывают
  // приложение) и после «Да, присылать». После DIGEST.pauseAfter таких — один вопрос вместо подборки (text = 'pause'),
  // и до ответа или входа в приложение подборки не уходят
  const quiet = iso(Math.max(Date.parse(seeker.seen_at) || 0, Date.parse(seeker.digest_ack_at ?? "") || 0));
  const unopened = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM reminders WHERE seeker_id = ? AND kind = 'digest' AND id != ? AND message_id IS NOT NULL
           AND sent_at > ? AND coalesce(text, '') != 'pause'`,
      )
      .get(r.seeker_id, r.id, quiet) as { n: number }
  ).n;
  if (unopened >= DIGEST.pauseAfter) {
    const asked = db
      .prepare("SELECT 1 FROM reminders WHERE seeker_id = ? AND kind = 'digest' AND text = 'pause' AND sent_at > ? AND id != ?")
      .get(r.seeker_id, quiet, r.id);
    // На вопрос не ответили: раз в неделю три лучшие вакансии. Молчим совсем только после «Не присылать подборку»
    if (asked) return weeklyMessage(deps, r, t, lang, now, profile);
    db.prepare("UPDATE reminders SET text = 'pause' WHERE id = ?").run(r.id);
    return {
      text: t.pause(DIGEST.pauseAfter),
      keyboard: [[{ text: t.pauseKeep, callback_data: cb(r, "keep") }], [{ text: t.digestOff, callback_data: cb(r, "off") }]],
    };
  }
  // Новые — свежее, чем лента на момент прошлой подборки (migrations/0029_digest_feed.sql), а не время её отправки:
  // вакансия, вышедшая за полчаса до подборки, попадает в ленту позже и иначе пропала бы
  const last = (db
    .prepare(
      `SELECT sent_at AS at, feed_until FROM reminders WHERE seeker_id = ? AND kind = 'digest' AND sent_at IS NOT NULL AND id != ?
       ORDER BY sent_at DESC LIMIT 1`,
    )
    .get(r.seeker_id, r.id) ?? { at: null, feed_until: null }) as { at: string | null; feed_until: string | null };
  const lastSeen = last.feed_until ?? last.at;
  // Первая подборка — о том, что вышло после профиля (но не дальше суток): до него человек листал ленту сам
  const created = Date.parse(seeker.created_at) || now - DAY_MS;
  const since = Math.max(lastSeen ? Date.parse(lastSeen) : Math.max(now - DAY_MS, created), now - 3 * DAY_MS);
  const apps = db.prepare("SELECT vacancy_id, stage, tried_at FROM applications WHERE seeker_id = ?").all(r.seeker_id) as {
    vacancy_id: string;
    stage: Stage;
    tried_at: string | null;
  }[];
  // Попытки без «Да, отправлено» спрашивает «Удалось связаться?», здесь только сохранённые и не тронутые
  const liked = apps.filter((a) => a.stage === "liked" && !a.tried_at).length;
  // Вакансия с Про приходит отдельным сообщением «🔥 Новая вакансия»: уже пришла или ждёт своей очереди
  // (больше трёх за день — на следующее утро) — в подборке её нет, иначе человек получил бы её дважды
  const hot = (
    db.prepare("SELECT key FROM reminders WHERE seeker_id = ? AND kind = 'hot' AND (sent_at IS NOT NULL OR status = 'waiting')").all(r.seeker_id) as {
      key: string;
    }[]
  ).map((h) => h.key.slice(HOT_KEY.length));
  // Ушедшие в «Работодатель молчит» тоже не повторяем: в одном проходе оно идёт раньше подборки
  const similar = (
    db
      .prepare("SELECT text FROM reminders WHERE seeker_id = ? AND kind = 'status_check' AND sent_at IS NOT NULL AND text LIKE ?")
      .all(r.seeker_id, `${SIMILAR_MARK}%`) as { text: string }[]
  ).flatMap((x) => x.text.slice(SIMILAR_MARK.length).split(","));
  let picked: Picked[] = [];
  try {
    const feed = await cityFeed(deps.fetch, deps.config.siteUrl, profile.city, profile.roles, now);
    picked = pickNew(feed, { roles: profile.roles, since, home: profile.home, skip: new Set([...apps.map((a) => a.vacancy_id), ...hot, ...similar]) });
    // Самая свежая вакансия ленты — граница для следующей подборки. Пишется и до отправки: берётся только у отправленных
    const newest = Math.min(now, feed.reduce((m, v) => Math.max(m, Date.parse(v.posted_at) || 0), since));
    db.prepare("UPDATE reminders SET feed_until = ? WHERE id = ?").run(new Date(newest).toISOString(), r.id);
  } catch (err) {
    console.warn(`подборка ${r.id}: лента ${profile.city}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
  if (!picked.length && !liked) return null;
  // Только «В «Мои» ждут отклика», без новых вакансий — не чаще раза в три дня, иначе это одно и то же каждый день
  if (!picked.length && last.at && now - Date.parse(last.at) < 3 * DAY_MS) return null;
  const start = (param: string) => launchUrl(deps, param);
  const lines: string[] = [];
  if (picked.length) {
    const days = Math.min(3, Math.max(1, Math.round((now - since) / DAY_MS)));
    const near = picked.filter((p) => p.km !== null && p.km <= NEAR_KM).length;
    lines.push(t.digest(picked.length, days, profile.roles), ...(near ? [t.digestNear(near)] : []), "");
    for (const { item, km } of picked.slice(0, SHOW)) {
      const title = (lang === "kk" && item.title_kk) || item.title;
      lines.push(t.digestLine(title, item.employer, (lang === "kk" && item.pay_kk) || item.pay, km));
    }
    if (picked.length > SHOW) lines.push(t.digestMore(picked.length - SHOW));
  }
  if (liked) lines.push(...(lines.length ? [""] : []), t.digestLiked(liked));
  // Метка «dg» в ссылке: в статистике видно, сколько пришло в приложение из подборки
  const keyboard: Button[][] = picked.slice(0, SHOW).map(({ item }) => [
    {
      text: short([(lang === "kk" && item.title_kk) || item.title, item.employer].filter(Boolean).join(" · "), 48),
      web_app: { url: start(`sdg_v_${profile.city}_${item.id}`) },
    },
  ]);
  if (picked.length > SHOW) keyboard.push([{ text: t.digestAll, web_app: { url: start(`sdg_c_${profile.city}`) } }]);
  if (liked) keyboard.push([{ text: t.digestMine, web_app: { url: appUrl(deps, { tab: "applications", city: profile.city }) } }]);
  // «🔔 Присылать чаще» — тем, кто открывал приложение после прошлой подборки: им подборка нужна. Кто уже получает
  // чаще, видит «Присылать раз в день»
  const opened = last.at !== null && Date.parse(seeker.seen_at) > Date.parse(last.at);
  if (seeker.digest_often) keyboard.push([{ text: t.digestRare, callback_data: cb(r, "rare") }]);
  else if (opened) keyboard.push([{ text: t.digestOften, callback_data: cb(r, "often") }]);
  keyboard.push([{ text: t.digestOff, callback_data: cb(r, "off") }]);
  return { text: lines.join("\n"), keyboard };
}

/**
 * Недельная подборка (пункт 5 от 21.12) вместо полной тишины после «Присылать дальше?» без ответа: из 204 спрошенных
 * к 21.12 ответили 8, остальные две трети достижимых в боте соискателей подборок не получали. Раз в DIGEST.weekly
 * (с вопроса или прошлой недельной) три лучшие вакансии рядом с оплатой (digest.ts pickWeekly); в reminders.text —
 * 'weekly'. Нечего прислать — null, попробуем на следующий день. Открыл приложение — снова каждый день сама собой.
 */
async function weeklyMessage(deps: BotDeps, r: ReminderRow, t: Texts, lang: Lang, now: number, profile: NonNullable<ReturnType<typeof getProfile>>): Promise<Message | null> {
  const db = deps.db;
  const last = db
    .prepare(
      `SELECT MAX(sent_at) AS at FROM reminders WHERE seeker_id = ? AND kind = 'digest' AND text IN ('pause', 'weekly')
         AND sent_at IS NOT NULL AND id != ?`,
    )
    .get(r.seeker_id, r.id) as { at: string | null };
  // Полсуток запаса: подборка уходит в 10:00 плюс-минус минуты, неделя не должна сдвигаться на восьмой день
  if (last.at && now - Date.parse(last.at) < DIGEST.weekly - DAY_MS / 2) return null;
  const skip = new Set(
    (db.prepare("SELECT vacancy_id FROM applications WHERE seeker_id = ?").all(r.seeker_id) as { vacancy_id: string }[]).map((x) => x.vacancy_id),
  );
  let picked: Picked[];
  try {
    const feed = await cityFeed(deps.fetch, deps.config.siteUrl, profile.city, profile.roles, now);
    picked = pickWeekly(feed, { roles: profile.roles, home: profile.home, skip, now });
  } catch (err) {
    console.warn(`недельная подборка ${r.id}: лента ${profile.city}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
  if (!picked.length) return null;
  db.prepare("UPDATE reminders SET text = 'weekly' WHERE id = ?").run(r.id);
  const lines = [t.weekly(picked.length, profile.roles), ""];
  for (const { item, km } of picked) {
    lines.push(t.digestLine((lang === "kk" && item.title_kk) || item.title, item.employer, (lang === "kk" && item.pay_kk) || item.pay, km));
  }
  lines.push("", t.weeklyNote);
  // Метка «wk» в ссылке: в статистике видно, сколько вернулось в приложение из недельной подборки
  const keyboard: Button[][] = picked.map(({ item }) => [
    {
      text: short([(lang === "kk" && item.title_kk) || item.title, item.employer].filter(Boolean).join(" · "), 48),
      web_app: { url: launchUrl(deps, `swk_v_${profile.city}_${item.id}`) },
    },
  ]);
  keyboard.push([{ text: t.weeklyDaily, callback_data: cb(r, "keep") }], [{ text: t.digestOff, callback_data: cb(r, "off") }]);
  return { text: lines.join("\n"), keyboard };
}

/** Отметка в reminders.text у «Работодатель молчит»: какие вакансии ушли, по ним статистика считает отклики. */
export const SIMILAR_MARK = "similar:";

/**
 * «Работодатель молчит» через сутки после отклика: вместо вопроса «Работодатель ответил?» (на него за две недели
 * ответили 7 из 68) три похожие вакансии с номером прямо в объявлении и кнопки сразу на окно отклика.
 * Похожих нет или лента не открылась — null, и уходит прежний вопрос.
 */
async function silentMessage(deps: BotDeps, r: ReminderRow, a: ApplicationRow, t: Texts, lang: Lang, now: number): Promise<Message | null> {
  const profile = getProfile(deps.db, r.seeker_id);
  const city = a.city || profile?.city;
  if (!city) return null;
  // Сначала та же профессия, что в отклике, остальное — по профессиям из профиля: у вакансии из бота название
  // своими словами («Продавец-консультант в бутик») и с профессиями ленты может не совпасть
  const own = rolesOf(a.title);
  const mine = profile?.roles ?? [];
  const skip = new Set(
    (deps.db.prepare("SELECT vacancy_id FROM applications WHERE seeker_id = ?").all(r.seeker_id) as { vacancy_id: string }[]).map((x) => x.vacancy_id),
  );
  let picked: Picked[];
  try {
    const feed = await cityFeed(deps.fetch, deps.config.siteUrl, city, [...new Set([...own, ...mine])], now);
    const o = { home: city === profile?.city ? profile.home : null, employer: a.employer, now };
    picked = pickSimilar(feed, { ...o, roles: own, skip });
    if (picked.length < SIMILAR && mine.length) {
      const more = pickSimilar(feed, { ...o, roles: mine, skip: new Set([...skip, ...picked.map((p) => p.item.id)]) });
      picked = [...picked, ...more].slice(0, SIMILAR);
    }
  } catch (err) {
    console.warn(`похожие ${r.id}: лента ${city}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
  if (!picked.length) return null;
  deps.db.prepare("UPDATE reminders SET text = ? WHERE id = ?").run(`${SIMILAR_MARK}${picked.map((p) => p.item.id).join(",")}`, r.id);
  const lines = picked.map(({ item, km }) =>
    t.digestLine((lang === "kk" && item.title_kk) || item.title, item.employer, (lang === "kk" && item.pay_kk) || item.pay, km),
  );
  return {
    text: `${t.silent(picked.length, titleOf(a, lang), whoOf(a))}\n\n${lines.join("\n")}`,
    // a_ — сразу окно отклика, метка «sim» — переходы из этого сообщения в статистике приложения
    keyboard: [
      ...picked.map(({ item }) => [
        {
          text: short([(lang === "kk" && item.title_kk) || item.title, item.employer].filter(Boolean).join(" · "), 48),
          web_app: { url: launchUrl(deps, `ssim_a_${city}_${item.id}`) },
        },
      ]),
      [{ text: t.silentInvited, callback_data: cb(r, "invited") }],
      [{ text: t.off, callback_data: cb(r, "off") }],
    ],
  };
}

/** Ключ «🔥 Новой вакансии»: hot:<id вакансии>, одна вакансия приходит человеку один раз. */
const HOT_KEY = "hot:";
/** «🔥 Новых вакансий» в день самое большее: вакансий с Про немного, но и их не должно быть потоком. */
export const HOT_PER_DAY = 3;

/**
 * Вакансии с Про по профессиям человека приходят сразу, не дожидаясь подборки: вышедшие за сутки, но не раньше
 * профиля, кроме тех, что уже есть в его откликах. Ленты городов и профессий digest.ts держит в кеше, поэтому
 * проход раз в пять минут их не перегружает. Наружу о человеке ничего не уходит: только общие файлы ленты.
 */
async function planHot(deps: BotDeps, now: number): Promise<void> {
  if (!inWindow("hot", now)) return;
  const db = deps.db;
  const people = db
    .prepare("SELECT s.id, s.created_at FROM seekers s JOIN profiles p ON p.seeker_id = s.id WHERE s.reminders_bot = 1")
    .all() as { id: number; created_at: string }[];
  const insert = db.prepare(
    `INSERT OR IGNORE INTO reminders (seeker_id, application_id, kind, key, due_at, expires_at, created_at, updated_at)
     VALUES (?, NULL, 'hot', ?, ?, ?, ?, ?)`,
  );
  for (const person of people) {
    if (getSettings(db, person.id).off.includes("digest")) continue;
    const profile = getProfile(db, person.id);
    if (!profile?.roles.length) continue;
    const apps = db.prepare("SELECT vacancy_id, stage FROM applications WHERE seeker_id = ?").all(person.id) as {
      vacancy_id: string;
      stage: Stage;
    }[];
    if (apps.some((a) => a.stage === "hired")) continue;
    let feed: FeedItem[];
    try {
      feed = await cityFeed(deps.fetch, deps.config.siteUrl, profile.city, profile.roles, now);
    } catch {
      continue; // лента не открылась: о ней пишет подборка, а срочную возьмём следующим проходом
    }
    const since = Math.max(now - DAY_MS, Date.parse(person.created_at) || now);
    const skip = new Set(apps.map((a) => a.vacancy_id));
    for (const { item } of pickNew(feed.filter((v) => v.top), { roles: profile.roles, since, home: null, skip })) {
      insert.run(person.id, `${HOT_KEY}${item.id}`, iso(now), iso(now + DAY_MS), iso(now), iso(now));
    }
  }
}

/** «🔥 Новая вакансия»: одна вакансия с Про и кнопка прямо на неё. Закрыли или Про кончился, пока ждала утра, — null. */
async function hotMessage(deps: BotDeps, r: ReminderRow, t: Texts, lang: Lang, now: number): Promise<Message | null> {
  const profile = getProfile(deps.db, r.seeker_id);
  const id = r.key?.startsWith(HOT_KEY) ? r.key.slice(HOT_KEY.length) : null;
  // Подборку выключили, на вакансию уже откликнулись или человек вышел на работу, пока сообщение ждало утра
  // или своей очереди: planReminders такие не отменяет, поэтому проверяем здесь
  if (!profile || !id || getSettings(deps.db, r.seeker_id).off.includes("digest")) return null;
  const busy = deps.db
    .prepare("SELECT 1 FROM applications WHERE seeker_id = ? AND (vacancy_id = ? OR stage = 'hired') LIMIT 1")
    .get(r.seeker_id, id);
  if (busy) return null;
  let item: FeedItem | undefined;
  try {
    item = (await cityFeed(deps.fetch, deps.config.siteUrl, profile.city, profile.roles, now)).find((v) => v.id === id);
  } catch (err) {
    console.warn(`новая вакансия ${r.id}: лента ${profile.city}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
  if (!item?.top) return null;
  const title = (lang === "kk" && item.title_kk) || item.title;
  return {
    text: `${t.hot}\n\n${t.digestLine(title, item.employer, (lang === "kk" && item.pay_kk) || item.pay, distanceTo(profile.home, item))}`,
    // Метка «hot» в ссылке: в статистике видно, сколько пришло в приложение из таких сообщений
    keyboard: [
      [{ text: t.hotOpen, web_app: { url: launchUrl(deps, `shot_v_${profile.city}_${item.id}`) } }],
      [{ text: t.digestOff, callback_data: cb(r, "off") }],
    ],
  };
}

/** Этап в кнопках опроса одной буквой: нажатие сохраняет ответ на тот вопрос, который человек видел. */
const SEG_CODE: Record<BotSegment, string> = { not_applied: "n", applied: "a", invited: "i", hired: "h" };
const SEG_OF = Object.fromEntries(Object.entries(SEG_CODE).map(([s, c]) => [c, s as BotSegment])) as Record<string, BotSegment>;

/** Вопрос опроса: по этапу человека сейчас, ответы кнопками по два в ряд, «Своими словами» и «Не спрашивать». */
function surveyMessage(deps: BotDeps, r: ReminderRow, t: Texts): Message | null {
  if (!getProfile(deps.db, r.seeker_id)) return null;
  const segment = segmentOf(deps.db, r.seeker_id);
  const c = SEG_CODE[segment];
  const label = (code: string) => (code === "pay" && segment === "invited" ? t.survey.payInvited : t.survey.answers[code]!);
  const buttons = BOT_SEGMENTS[segment].map((code) => ({ text: label(code), callback_data: cb(r, `q${c}_${code}`) }));
  const keyboard: Button[][] = [];
  for (let i = 0; i < buttons.length; i += 2) keyboard.push(buttons.slice(i, i + 2));
  keyboard.push([{ text: t.survey.text, callback_data: cb(r, `t${c}`) }], [{ text: t.survey.off, callback_data: cb(r, "off") }]);
  return { text: `${t.survey.intro}\n\n${t.survey.questions[segment]}`, keyboard };
}

export async function render(deps: BotDeps, r: ReminderRow, now: number): Promise<Message | null> {
  const seeker = getSeeker(deps.db, r.seeker_id);
  if (!seeker) return null;
  const lang = seeker.lang;
  const t = T[lang];
  const a = r.application_id ? getApplication(deps.db, r.seeker_id, r.application_id) : undefined;
  if (r.application_id && !a) return null;
  const off = groupOf(r.kind) ? [[{ text: t.off, callback_data: cb(r, "off") }]] : [];
  const mapRow = a?.map ? [{ text: t.map, url: a.map }] : [];
  switch (r.kind) {
    case "write_again": {
      const title = titleOf(a!, lang);
      const code = ensureLink(deps.db, r.seeker_id, a!.id, now);
      const text = t.followUp(title, `${deps.config.profileOrigin}/${code}`);
      const button = await writeButton(deps, a!, text, t, t.whatsapp);
      const copy = button?.url?.startsWith("https://wa.me/") ? "" : `\n\n${t.textBelow}\n${text}`;
      return {
        text: t.writeAgain(title, whoOf(a!)) + copy,
        keyboard: [...(button ? [[button]] : []), [{ text: t.no, callback_data: cb(r, "no") }], ...off],
      };
    }
    case "contact_check":
      // Отклик уже отмечен или попытку сняли, пока напоминание ждало своего часа
      if (a!.stage !== "liked" || !a!.tried_method) return null;
      return {
        text: t.contactCheck(t.tried[a!.tried_method], titleOf(a!, lang), whoOf(a!)),
        keyboard: [
          [{ text: t.contactYes, callback_data: cb(r, "sent") }],
          [
            { text: t.contactNotYet, callback_data: cb(r, "notyet") },
            { text: t.openApplication, web_app: { url: appUrl(deps, { tab: "applications", app: String(a!.id), city: a!.city }) } },
          ],
          ...off,
        ],
      };
    case "status_check":
      // Через сутки рано говорить «Тишина»: сначала похожие вакансии, а если их нет — вопрос, где третья кнопка
      // «Пока нет» стадию не меняет
      if (isDay1(r)) {
        const similar = await silentMessage(deps, r, a!, t, lang, now);
        if (similar) return similar;
        return {
          text: t.answerCheck(titleOf(a!, lang), whoOf(a!)),
          keyboard: [
            [{ text: t.invited, callback_data: cb(r, "invited") }],
            [
              { text: t.rejected, callback_data: cb(r, "rejected") },
              { text: t.notYetAnswer, callback_data: cb(r, "wait") },
            ],
            ...off,
          ],
        };
      }
      return {
        text: t.statusCheck(titleOf(a!, lang), whoOf(a!)),
        keyboard: [
          [{ text: t.invited, callback_data: cb(r, "invited") }],
          [
            { text: t.rejected, callback_data: cb(r, "rejected") },
            { text: t.silence, callback_data: cb(r, "no_answer") },
          ],
          ...off,
        ],
      };
    case "interview_eve":
    case "interview_soon": {
      if (!a!.interview_at) return null;
      const at = Date.parse(a!.interview_at);
      const head =
        r.kind === "interview_soon"
          ? t.interviewSoon(timeLabel(at), titleOf(a!, lang), whoOf(a!))
          : t.interviewEve(dayWord(at, now, lang), timeLabel(at), titleOf(a!, lang), whoOf(a!));
      return {
        text: [head, a!.address ? t.address(a!.address) : ""].filter(Boolean).join("\n"),
        keyboard: [
          ...(mapRow.length ? [mapRow] : []),
          [
            { text: t.late, callback_data: cb(r, "late") },
            { text: t.move, web_app: { url: appUrl(deps, { tab: "applications", app: String(a!.id), city: a!.city }) } },
          ],
          ...off,
        ],
      };
    }
    case "how_was_it":
      return {
        text: t.howWasIt(titleOf(a!, lang), whoOf(a!)),
        keyboard: [
          [{ text: t.offer, callback_data: cb(r, "offer") }],
          [
            { text: t.rejected, callback_data: cb(r, "rejected") },
            { text: t.wait, callback_data: cb(r, "wait") },
          ],
          ...off,
        ],
      };
    case "start_eve": {
      const profile = getProfile(deps.db, r.seeker_id);
      return {
        text: [t.startEve(titleOf(a!, lang), whoOf(a!)), a!.address ? t.address(a!.address) : "", t.bring(!!profile?.med_book)]
          .filter(Boolean)
          .join("\n"),
        keyboard: [...(mapRow.length ? [mapRow] : []), ...off],
      };
    }
    case "profile":
      return { text: t.profile, keyboard: [[{ text: t.record, callback_data: cb(r, "video") }], ...off] };
    case "home": {
      // Пока сообщение ждало, дом могли указать: тогда не шлём
      const profile = getProfile(deps.db, r.seeker_id);
      if (!profile || profile.home) return null;
      // edit=home: приложение сразу открывает «Где вы живёте?», после сохранения — лента с фильтром «Рядом с домом»
      const url = appUrl(deps, { tab: "profile", edit: "home", city: profile.city });
      return { text: t.home, keyboard: [[{ text: t.homeSet, web_app: { url } }], ...off] };
    }
    case "digest":
      return digestMessage(deps, r, t, lang, now);
    case "hot":
      return hotMessage(deps, r, t, lang, now);
    case "survey":
      return surveyMessage(deps, r, t);
    case "week": {
      const monday = weekStart(Date.parse(r.due_at));
      const n = weekNumbers(deps.db, r.seeker_id, iso(monday - 7 * DAY_MS), iso(monday));
      const city = getProfile(deps.db, r.seeker_id)?.city;
      return {
        text: t.week(n.sent, n.seen, n.invited, weekGoalLine(t, goalView(deps.db, r.seeker_id, now))),
        keyboard: [
          [
            { text: t.myApps, web_app: { url: appUrl(deps, { tab: "applications", city }) } },
            { text: t.feed, web_app: { url: appUrl(deps, { city }) } },
          ],
          ...off,
        ],
      };
    }
    case "custom":
      return {
        text: t.custom(r.text ?? ""),
        keyboard: [
          [
            { text: t.done, callback_data: cb(r, "done") },
            { text: t.snooze, callback_data: cb(r, "snooze") },
          ],
        ],
      };
  }
}

const PRIORITY: Record<Kind, number> = {
  interview_soon: 0,
  interview_eve: 1,
  start_eve: 2,
  how_was_it: 3,
  custom: 4,
  // Спросить, ушёл ли отклик, важнее подсказок: человек только что пробовал написать
  contact_check: 5,
  status_check: 6,
  write_again: 7,
  profile: 8,
  // Вопрос опроса раз за волну важнее подборки: подборка придёт и завтра
  survey: 8.5,
  // «Где вы живёте?» спросим и завтра: уступает и откликам, и опросу
  home: 8.7,
  // Подборка и «🔥 Новая вакансия» идут со своими ограничениями (OWN_LIMIT): порядок важен только в одном проходе
  hot: 8.8,
  digest: 9,
  week: 10,
};

// «Работодатель ответил?» через сутки уступает «Написать ещё раз» (тот уже на второй день), но идёт раньше кружка:
// в первый день после отклика — про отклик (разбор откликов 02.12)
const priority = (r: ReminderRow) => (isDay1(r) ? PRIORITY.write_again + 0.5 : PRIORITY[r.kind]);

/** Можно ли отправить напоминание такого типа сейчас: окно 9–21, за два часа до собеседования — с 7:00. */
export function inWindow(kind: Kind, now: number): boolean {
  const h = localHour(now);
  return kind === "interview_soon" ? h >= WINDOW.interviewFrom : h >= WINDOW.from && h < WINDOW.to;
}

/**
 * Подсказки, которые могут подождать: из них в бот уходит одна в день, чтобы второе место
 * осталось собеседованию, первому рабочему дню или своему напоминанию.
 */
const NUDGES: readonly Kind[] = ["status_check", "write_again", "profile", "home", "week", "survey"];

/**
 * Со своими ограничениями: подборка — не чаще своих часов (reminders.ts DIGEST.hours, до четырёх в день),
 * «🔥 Новая вакансия» — до HOT_PER_DAY. Места двух напоминаний дня они не занимают. До 07.12 подборка была
 * подсказкой: одна в день и уступала «Что с откликом?».
 */
const OWN_LIMIT: readonly Kind[] = ["digest", "hot"];

/**
 * Отправляет в бот напоминания, которым пора: по одному человеку, важные первыми, не больше двух
 * в день. Что не прошло по времени или лимиту, ждёт следующего запуска. Возвращает, сколько ушло.
 * Вне правил только напоминание за два часа до собеседования и отложенное: о нём человек попросил сам.
 */
export async function sendDue(deps: BotDeps, now: number): Promise<number> {
  const db = deps.db;
  expire(db, now);
  await planHot(deps, now);
  const due = db
    .prepare(
      `SELECT r.* FROM reminders r JOIN seekers s ON s.id = r.seeker_id
       WHERE r.status = 'waiting' AND r.due_at <= ? AND s.reminders_bot = 1
       ORDER BY r.seeker_id, r.due_at`,
    )
    .all(iso(now)) as unknown as ReminderRow[];
  const bySeeker = new Map<number, ReminderRow[]>();
  for (const r of due) bySeeker.set(r.seeker_id, [...(bySeeker.get(r.seeker_id) ?? []), r]);
  const today = iso(localDayStart(now));
  const counted = db.prepare("SELECT kind FROM reminders WHERE seeker_id = ? AND sent_at >= ? AND kind != 'interview_soon'");
  let total = 0;
  for (const [seekerId, list] of bySeeker) {
    const sent = (counted.all(seekerId, today) as { kind: Kind }[]).map((r) => r.kind);
    let sentToday = sent.filter((k) => !OWN_LIMIT.includes(k)).length;
    let nudgesToday = sent.filter((k) => NUDGES.includes(k)).length;
    let hotToday = sent.filter((k) => k === "hot").length;
    list.sort((a, b) => priority(a) - priority(b) || (a.due_at < b.due_at ? -1 : 1));
    for (const r of list) {
      if (!inWindow(r.kind, now)) continue;
      if (r.kind === "hot" && hotToday >= HOT_PER_DAY) continue;
      const exempt = r.kind === "interview_soon" || r.sent_at !== null || OWN_LIMIT.includes(r.kind);
      const nudge = NUDGES.includes(r.kind);
      if (!exempt && (sentToday >= PER_DAY || (nudge && nudgesToday >= 1))) continue;
      if ((await deliver(deps, r, now)) !== "sent") continue;
      total++;
      if (r.kind === "hot") hotToday++;
      if (exempt) continue;
      sentToday++;
      if (nudge) nudgesToday++;
    }
  }
  return total;
}

/** Отметка об отправке. Если человек успел нажать «Готово» или «Убрать», пока сообщение уходило, стадию не трогаем. */
const markSent = (deps: BotDeps, id: number, at: string, messageId: number | null) =>
  deps.db
    .prepare(
      `UPDATE reminders SET status = CASE WHEN status = 'waiting' THEN 'sent' ELSE status END,
         sent_at = ?, message_id = ?, updated_at = ? WHERE id = ?`,
    )
    .run(at, messageId, at, id);

async function deliver(deps: BotDeps, r: ReminderRow, now: number): Promise<"sent" | "skipped" | "retry"> {
  const db = deps.db;
  const at = iso(now);
  // Пока отправлялись предыдущие, человек мог закрыть это напоминание в приложении
  const current = db.prepare("SELECT status FROM reminders WHERE id = ?").get(r.id) as { status: string } | undefined;
  if (current?.status !== "waiting") return "skipped";
  const message = await render(deps, r, now);
  if (!message) {
    db.prepare("UPDATE reminders SET status = 'dismissed', closed_by = 'system', updated_at = ? WHERE id = ? AND status = 'waiting'").run(
      at,
      r.id,
    );
    return "skipped";
  }
  try {
    const sent = await deps.bot.call<{ message_id: number }>("sendMessage", {
      chat_id: r.seeker_id,
      text: message.text,
      reply_markup: { inline_keyboard: message.keyboard },
      link_preview_options: { is_disabled: true },
    });
    markSent(deps, r.id, at, sent?.message_id ?? null);
    return "sent";
  } catch (err) {
    // Человек заблокировал бота или ни разу его не запускал: повторять бессмысленно, в приложении напоминание есть
    if (err instanceof TelegramError && (err.code === 403 || err.code === 400)) {
      console.warn(`напоминание ${r.id}: ${err.message}`);
      markSent(deps, r.id, at, null);
      return "sent";
    }
    console.warn(`напоминание ${r.id}: повторю позже: ${err instanceof Error ? err.message : err}`);
    return "retry";
  }
}

/** Один проход планировщика: сверить напоминания всех и отправить тех, кому пора. */
export async function runReminders(deps: BotDeps): Promise<number> {
  const now = deps.now();
  planAll(deps.db, now);
  return sendDue(deps, now);
}

/** Планировщик в процессе сервера: раз в 5 минут, проходы не накладываются друг на друга. */
export function startScheduler(deps: BotDeps, everyMs = 5 * 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sent = await runReminders(deps);
      if (sent) console.log(`напоминания: отправлено ${sent}`);
    } catch (err) {
      console.error(`напоминания: ${err instanceof Error ? (err.stack ?? err.message) : err}`);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 10_000);
  const timer = setInterval(tick, everyMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export interface PressHooks {
  /** «Записать кружок»: та же подсказка, что по /start video. */
  videoPrompt(chatId: number, lang: Lang): Promise<unknown>;
}

const STAGE_OF: Record<string, Stage> = { sent: "sent", invited: "invited", rejected: "rejected", no_answer: "no_answer", offer: "offer" };
/** «Опаздываю» открывает пост на t.me: не чаще трёх раз за 10 минут на человека. */
const lateLimit = new RateLimit(3, 10 * 60_000);

/** Нажатие кнопки под напоминанием: r:<id>:<действие>. */
export async function pressReminder(deps: BotDeps, q: TgCallback, hooks: PressHooks): Promise<void> {
  const db = deps.db;
  const now = deps.now();
  const seeker = getSeeker(db, q.from.id);
  const lang: Lang = seeker?.lang ?? (q.from.language_code === "kk" ? "kk" : "ru");
  const t = T[lang];
  const call = async (method: string, body: Record<string, unknown>) => {
    try {
      await deps.bot.call(method, body);
    } catch (err) {
      console.warn(`${method}: ${err instanceof Error ? err.message : err}`);
    }
  };
  const answer = (text?: string) => call("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) });
  // Под сообщением дописываем, что сделано, и убираем кнопки
  const mark = (note: string) =>
    q.message?.text
      ? call("editMessageText", {
          chat_id: q.message.chat.id,
          message_id: q.message.message_id,
          text: `${q.message.text}\n\n${note}`,
          link_preview_options: { is_disabled: true },
        })
      : Promise.resolve();

  const [, rawId = "", action = ""] = (q.data ?? "").split(":");
  const r = seeker ? getReminder(db, seeker.id, Number(rawId)) : undefined;
  // «Не присылать подборку» и «Не присылать такие» под «Где вы живёте?» работают и вечером, когда само напоминание закрылось.
  // На вопрос опроса можно ответить и после срока, а «Рассказать подробнее» — после ответа кнопкой
  const lateOff = (r?.kind === "digest" || r?.kind === "hot" || r?.kind === "home") && action === "off";
  // «Чаще», «Раз в день» и «Да, присылать» под подборкой — тоже в любое время
  const lateDigest = r?.kind === "digest" && (action === "often" || action === "rare" || action === "keep");
  const lateSurvey = r?.kind === "survey" && surveyOpen(r, now);
  if (!r || (!isActive(r, now) && !lateOff && !lateSurvey && !lateDigest)) {
    await answer(t.stale);
    if (q.message) await call("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id });
    return;
  }
  const close = (kind: "done" | "dismiss") => actOn(db, r.seeker_id, r.id, { kind }, now);
  const a = r.application_id ? getApplication(db, r.seeker_id, r.application_id) : undefined;

  const survey = r.kind === "survey" ? /^(q|t)([naih])(?:_(\w+))?$/.exec(action) : null;
  if (survey && SEG_OF[survey[2]!]) {
    const segment = SEG_OF[survey[2]!]!;
    const code = survey[3];
    if (survey[1] === "q" && code) {
      if (!saveAnswer(db, r.seeker_id, segment, code, now)) return void (await answer());
      if (isActive(r, now)) close("done");
      const label = code === "pay" && segment === "invited" ? t.survey.payInvited : t.survey.answers[code]!;
      await answer();
      // Вопрос и выбранный ответ остаются, кнопки сменяются одной: «Рассказать подробнее»
      if (q.message?.text) {
        await call("editMessageText", {
          chat_id: q.message.chat.id,
          message_id: q.message.message_id,
          text: `${q.message.text}\n\n${t.survey.thanks(label)}`,
          reply_markup: { inline_keyboard: [[{ text: t.survey.more, callback_data: cb(r, `t${survey[2]}`) }]] },
        });
      }
    } else if (survey[1] === "t") {
      askText(db, r.seeker_id, segment, now);
      if (isActive(r, now)) close("done");
      await answer();
      if (q.message) await call("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id });
      await call("sendMessage", {
        chat_id: r.seeker_id,
        text: t.survey.ask,
        reply_markup: { force_reply: true, input_field_placeholder: t.survey.placeholder },
      });
    } else await answer();
  } else if (action === "no") {
    close("dismiss");
    await answer();
    await mark(t.pressedNo);
  } else if (action === "notyet" && a) {
    // Попытку снимаем: новая попытка в окне отклика спросит заново
    patchApplication(db, r.seeker_id, a.id, { tried: null }, "seeker", now);
    close("dismiss");
    await answer();
    await mark(t.pressedNotYet);
  } else if (r.kind === "digest" && (action === "often" || action === "rare")) {
    // Подборка остаётся как была, с кнопками вакансий: ответ — всплывающей строкой
    setDigestOften(db, r.seeker_id, action === "often", now);
    await answer(action === "often" ? t.pressedOften : t.pressedRare);
  } else if (r.kind === "digest" && action === "keep") {
    ackDigest(db, r.seeker_id, now);
    if (isActive(r, now)) close("done");
    await answer();
    await mark(t.pressedKeep);
  } else if (action === "off") {
    if (isActive(r, now)) close("dismiss");
    const group = groupOf(r.kind);
    if (group) turnOff(db, r.seeker_id, group, now);
    await answer();
    await mark(r.kind === "survey" ? t.survey.offDone : t.pressedOff);
  } else if (STAGE_OF[action] && a) {
    const stage = STAGE_OF[action]!;
    patchApplication(db, r.seeker_id, a.id, { stage }, "seeker", now);
    close("done");
    planReminders(db, r.seeker_id, now);
    await answer();
    await mark(t.pressedStage(cap(t.stages[stage])));
  } else if (action === "wait") {
    close("done");
    await answer();
    await mark(t.pressedWait);
  } else if (action === "late" && a?.interview_at) {
    if (!lateLimit.take(String(r.seeker_id), now)) return void (await answer(t.lateAgain));
    // Готовый текст «Опаздываю»: номер или чат из поста ищем только сейчас и нигде не храним
    const profile = getProfile(db, r.seeker_id);
    const text = t.lateText(profile?.name ?? seeker!.first_name, timeLabel(Date.parse(a.interview_at)), titleOf(a, lang));
    const button = await writeButton(deps, a, text, t, t.lateSend);
    await answer();
    await call("sendMessage", {
      chat_id: r.seeker_id,
      text: `${t.lateIntro}\n\n${text}`,
      link_preview_options: { is_disabled: true },
      ...(button ? { reply_markup: { inline_keyboard: [[button]] } } : {}),
    });
  } else if (action === "video") {
    close("done");
    await answer();
    await mark(t.pressedDone);
    await hooks.videoPrompt(r.seeker_id, lang);
  } else if (action === "done") {
    close("done");
    await answer();
    await mark(t.pressedDone);
  } else if (action === "snooze") {
    const until = snoozeTime(now);
    actOn(db, r.seeker_id, r.id, { kind: "snooze", until }, now);
    await answer();
    const when = Math.round((localDayStart(until) - localDayStart(now)) / DAY_MS) === 0 ? `в ${timeLabel(until)}` : dateTimeLabel(until, lang);
    await mark(t.pressedSnooze(lang === "kk" ? when.replace(/^в /, "") : when));
  } else {
    await answer();
  }
}

/** Ответ своими словами на сообщение «✍️ Ответ на опрос…»: сохранить и ответить, что прочитаем. */
export function surveyReply(deps: BotDeps, userId: number, text: string, fallbackLang: Lang): string {
  const t = T[getSeeker(deps.db, userId)?.lang ?? fallbackLang];
  return saveText(deps.db, userId, text, deps.now()) ? t.survey.got : t.survey.late;
}

/** Пункт списка: «Официант, Кафе «Луна»». */
const line = (a: Pick<ApplicationRow, "title" | "title_kk" | "employer">, lang: Lang, extra = "") =>
  `• ${titleOf(a, lang)}${a.employer ? `, ${a.employer}` : ""}${extra ? `: ${extra}` : ""}`;

/** /otkliki: отклики по группам, как во вкладке приложения, и кнопка открыть её. */
export function applicationsMessage(deps: BotDeps, userId: number, fallbackLang: Lang): Message {
  const db = deps.db;
  const now = deps.now();
  const seeker = getSeeker(db, userId);
  const lang = seeker?.lang ?? fallbackLang;
  const t = T[lang];
  const profile = seeker ? getProfile(db, userId) : undefined;
  if (!seeker || !profile) {
    return { text: t.noProfile, keyboard: [[{ text: t.createProfile, web_app: { url: appUrl(deps, { tab: "profile" }) } }]] };
  }
  const apps = db.prepare("SELECT * FROM applications WHERE seeker_id = ? ORDER BY updated_at DESC").all(userId) as unknown as ApplicationRow[];
  const open = { text: t.openApps, web_app: { url: appUrl(deps, { tab: "applications", city: profile.city }) } };
  const interviews = apps
    .filter((a) => a.stage === "interview" || a.stage === "invited")
    .sort((x, y) => (x.interview_at ?? "9") < (y.interview_at ?? "9") ? -1 : 1);
  const work = apps.filter((a) => a.stage === "offer" || a.stage === "hired");
  const waiting = apps.filter((a) => a.stage === "sent" || a.stage === "seen");
  const liked = apps.filter((a) => a.stage === "liked").length;
  if (!interviews.length && !work.length && !waiting.length && !liked) return { text: t.appsEmpty, keyboard: [[open]] };
  const section = (title: string, items: ApplicationRow[], extra: (a: ApplicationRow) => string) => {
    if (!items.length) return "";
    const shown = items.slice(0, 5).map((a) => line(a, lang, extra(a)));
    if (items.length > 5) shown.push(`• ${t.more(items.length - 5)}`);
    return `${title}\n${shown.join("\n")}`;
  };
  const when = (ms: number) => `${dayWord(ms, now, lang)}${lang === "kk" ? "," : " в"} ${timeLabel(ms)}`;
  const goal = goalView(db, userId, now);
  const parts = [
    t.appsTitle,
    goal.goal ? t.goalNow(goal.sent, goal.goal, goal.streak ? t.weeks(goal.streak) : null) : "",
    section(t.groups.interviews, interviews, (a) =>
      a.interview_at && Date.parse(a.interview_at) > now - 2 * 3_600_000 ? t.interviewAt(when(Date.parse(a.interview_at))) : t.stages[a.stage],
    ),
    section(t.groups.work, work, (a) => (a.start_at ? t.startAt(dateLabel(Date.parse(`${a.start_at}T12:00:00Z`), lang)) : t.stages[a.stage])),
    section(t.groups.waiting, waiting, (a) => t.stages[a.stage]),
    liked ? t.likedCount(liked) : "",
  ];
  return { text: parts.filter(Boolean).join("\n\n"), keyboard: [[open]] };
}

/** /napominaniya: что ждёт сегодня, завтра и позже, и кнопка открыть вкладку. */
export function remindersMessage(deps: BotDeps, userId: number, fallbackLang: Lang): Message {
  const db = deps.db;
  const now = deps.now();
  const seeker = getSeeker(db, userId);
  const lang = seeker?.lang ?? fallbackLang;
  const t = T[lang];
  const profile = seeker ? getProfile(db, userId) : undefined;
  if (!seeker || !profile) {
    return { text: t.noProfile, keyboard: [[{ text: t.createProfile, web_app: { url: appUrl(deps, { tab: "profile" }) } }]] };
  }
  planReminders(db, userId, now);
  const active = listReminders(db, userId, now).reminders.filter((v) => v.active);
  const open = { text: t.openReminders, web_app: { url: appUrl(deps, { tab: "reminders", city: profile.city }) } };
  if (!active.length) return { text: t.remindersEmpty, keyboard: [[open]] };
  const today = localDayStart(now);
  const label = (v: ReminderView) => {
    const title = v.kind === "custom" ? (v.text ?? "") : t.kinds[v.kind];
    const app = v.application ? `: «${titleOf(v.application, lang)}»` : "";
    return `${title}${app}`;
  };
  const groups: [string, ReminderView[], (ms: number) => string][] = [
    [t.today, active.filter((v) => Date.parse(v.due_at) < today + DAY_MS), (ms) => (ms < now ? "" : timeLabel(ms))],
    [t.tomorrow, active.filter((v) => Date.parse(v.due_at) >= today + DAY_MS && Date.parse(v.due_at) < today + 2 * DAY_MS), timeLabel],
    [t.later, active.filter((v) => Date.parse(v.due_at) >= today + 2 * DAY_MS), (ms) => dateTimeLabel(ms, lang)],
  ];
  const parts = [t.remindersTitle];
  for (const [title, items, time] of groups) {
    if (!items.length) continue;
    const shown = items.slice(0, 6).map((v) => {
      const when = time(Date.parse(v.due_at));
      return `• ${when ? `${when} ` : ""}${label(v)}`;
    });
    if (items.length > 6) shown.push(`• ${t.more(items.length - 6)}`);
    parts.push(`${title}\n${shown.join("\n")}`);
  }
  return { text: parts.join("\n\n"), keyboard: [[open]] };
}
