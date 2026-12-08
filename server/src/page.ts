// Страница профиля для работодателя: p.vacante.kz/<код>. Открывается в любом браузере без входа.
// Превью ссылки в WhatsApp и Telegram без имени и данных анкеты: «Профиль кандидата в Vacante»,
// а если соискатель сам включил галочку, ещё фото (или кадр кружка) и «▶ Видео 0:42», и Telegram
// может проиграть сам кружок прямо в превью.
// Поисковики страницу не индексируют, сторонних скриптов и Метрики на ней нет.
import type { Ctx } from "./app.ts";
import type { Db } from "./db.ts";
import {
  answerable,
  employerAnswer,
  getApplication,
  lastEmployerAnswer,
  markSeen,
  type Answer,
  type ApplicationRow,
} from "./applications.ts";
import { html, raw, type Html } from "./html.ts";
import { HttpError, route, type Reply, type Request, type Route } from "./http.ts";
import {
  cityName,
  employmentLabel,
  experienceLabel,
  jobTermLabel,
  languagesLabel,
  medLabel,
  payLabel,
  phoneLabel,
  skillLabel,
  startLabel,
  type Lang,
} from "./labels.ts";
import { isLooking, type Profile } from "./profile.ts";
import { RateLimit } from "./limits.ts";
import { sendNews } from "./notify.ts";
import {
  CODE_RE,
  findLink,
  getPhoto,
  getProfile,
  getSeeker,
  getVideo,
  iso,
  profileUpdatedAt,
  recordView,
  type Link,
  type Video,
} from "./seekers.ts";
import { dateTimeLabel, DAY_MS, fromLocal, localDay, toLocalInput } from "./time.ts";
import { duration, fileReply } from "./video.ts";
import {
  addMessage,
  canMark,
  cleanMessage,
  futureSlots,
  listMessages,
  markAttended,
  markRead,
  MAX_MESSAGE,
  MAX_UNANSWERED,
  reliability,
  unanswered,
  type Message,
} from "./v2.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Логотип «.вакантэ» прямо в странице (data:), чтобы не ослаблять CSP. Нет файла — просто текст. */
function logoData(name: string): string | null {
  try {
    return `data:image/png;base64,${readFileSync(new URL(`../assets/${name}`, import.meta.url)).toString("base64")}`;
  } catch {
    return null;
  }
}
const LOGO = { dark: logoData("logo-dark.png"), light: logoData("logo-light.png") };

/** Программы, которые открывают ссылку ради превью или индекса, а не человек. */
const PREVIEW_BOT =
  /bot|crawl|spider|preview|whatsapp|facebookexternalhit|facebot|vkshare|viber|skypeuripreview|slack|discord|embedly|yandex|google-|bingpreview|curl|wget|python|httpx|okhttp|java\//i;

export const isPreviewBot = (ua: string | undefined) => !ua || PREVIEW_BOT.test(ua);

const T = {
  ru: {
    title: "Профиль кандидата в Vacante",
    previewText: "Откройте ссылку, чтобы посмотреть профиль кандидата.",
    previewVideo: (length: string) => `▶ Видео ${length} · Профиль кандидата`,
    previewVideoText: "Откройте ссылку, чтобы посмотреть кружок и профиль кандидата.",
    candidate: "Профиль кандидата",
    wants: "Хочет работать",
    experience: "Опыт",
    employment: "График",
    pay: "Зарплата",
    start: "Может выйти",
    languages: "Языки",
    documents: "Документы",
    about: "О себе",
    looking: "Ищет работу сейчас",
    trial: "Выйдет на пробную смену",
    jobs: "Опыт работы",
    skills: "Умеет",
    contact: "Связаться",
    showPhone: "Показать телефон",
    call: "Позвонить",
    noPhone: "Кандидат не оставил телефон. Ответьте ему в том чате, откуда пришла ссылка.",
    hello: (name: string) => `Здравствуйте, ${name}! Увидели ваш профиль в Vacante.`,
    gone: "Ссылка больше не работает",
    goneText: "Кандидат выключил эту ссылку или удалил профиль.",
    aboutTitle: "Что такое Vacante",
    aboutText:
      "Vacante — бесплатный сервис поиска работы в Казахстане. Кандидаты откликаются на вакансии со своим профилем: опыт, график, зарплата и короткое видео. Вам не нужно ничего устанавливать: профиль открывается по ссылке.",
    // С 27.11 бесплатного размещения нет (тарифы от 1 000 ₸, vacante-monetization)
    post: "Получать таких кандидатов — разместить вакансию",
    postNote: "Вакансию заполняете в Telegram-боте за пару минут, размещение от 1 000 ₸. Отклики приходят вам в Telegram.",
    updated: "Профиль обновлён",
    other: "Қазақша",
    watch: "▶ Смотреть кружок",
    forVacancy: (title: string) => `Отклик на вакансию «${title}»`,
    answerTitle: "Ответить кандидату",
    answerAgain: "Изменить ответ",
    when: "Дата и время собеседования, если уже знаете",
    invite: "Пригласить на собеседование",
    reject: "Не подходит",
    answerNote: "Кандидат сразу получит ваш ответ в Telegram.",
    invited: (when: string) => `✅ Вы пригласили кандидата на собеседование${when ? `: ${when}` : ""}.`,
    rejected: "Вы ответили «Не подходит».",
    badDate: "Проверьте дату: она уже прошла или слишком далеко.",
    slots: "Кандидату удобно",
    slot: (when: string) => `Пригласить: ${when}`,
    orOther: "Или своё время",
    cancelled: "Кандидат предупредил, что не сможет прийти. Предложите другое время.",
    attendTitle: "Кандидат пришёл на собеседование?",
    came: "Пришёл",
    missed: "Не пришёл",
    attendNote: "Отметка влияет на надёжность кандидата в Vacante.",
    attendDone: (yes: boolean) => (yes ? "Вы отметили: кандидат пришёл." : "Вы отметили: кандидат не пришёл."),
    chat: "Переписка",
    you: "Вы",
    write: "Написать кандидату",
    send: "Отправить",
    chatNote: "Кандидат получит сообщение в Telegram и ответит здесь же. Откройте эту ссылку снова, чтобы увидеть ответ.",
    tooMany: "Дождитесь ответа кандидата.",
    level: { bronze: "Бронза", silver: "Серебро", gold: "Золото" } as Record<string, string>,
    reliable: (level: string, came: number) => `Надёжность: ${level} · пришёл на ${came} собеседован${came % 10 === 1 && came % 100 !== 11 ? "ие" : came % 10 >= 2 && came % 10 <= 4 && (came % 100 < 12 || came % 100 > 14) ? "ия" : "ий"}`,
  },
  kk: {
    title: "Vacante-дегі үміткер профилі",
    previewText: "Үміткердің профилін көру үшін сілтемені ашыңыз.",
    previewVideo: (length: string) => `▶ Бейнехабар ${length} · Үміткер профилі`,
    previewVideoText: "Үміткердің бейнехабары мен профилін көру үшін сілтемені ашыңыз.",
    candidate: "Үміткер профилі",
    wants: "Қалайтын жұмысы",
    experience: "Тәжірибе",
    employment: "Кесте",
    pay: "Жалақы",
    start: "Жұмысқа шыға алады",
    languages: "Тілдер",
    documents: "Құжаттар",
    about: "Өзі туралы",
    looking: "Қазір жұмыс іздеп жүр",
    trial: "Сынақ ауысымына шығады",
    jobs: "Жұмыс тәжірибесі",
    skills: "Қолынан келеді",
    contact: "Байланысу",
    showPhone: "Телефонды көрсету",
    call: "Қоңырау шалу",
    noPhone: "Үміткер телефон қалдырмаған. Сілтеме келген чатта жауап беріңіз.",
    hello: (name: string) => `Сәлеметсіз бе, ${name}! Vacante-де профиліңізді көрдік.`,
    gone: "Сілтеме енді жұмыс істемейді",
    goneText: "Үміткер бұл сілтемені өшірді немесе профилін жойды.",
    aboutTitle: "Vacante деген не",
    aboutText:
      "Vacante — Қазақстандағы тегін жұмыс іздеу сервисі. Үміткерлер бос орындарға өз профилімен өтінім береді: тәжірибе, кесте, жалақы және қысқа бейне. Ештеңе орнатудың қажеті жоқ: профиль сілтеме арқылы ашылады.",
    post: "Осындай үміткерлерді алу — бос орынды орналастыру",
    postNote: "Бос орынды Telegram-ботта бірнеше минутта толтырасыз, орналастыру 1 000 ₸-ден. Өтінімдер сізге Telegram-ға келеді.",
    updated: "Профиль жаңартылды",
    other: "Русский",
    watch: "▶ Бейнехабарды көру",
    forVacancy: (title: string) => `«${title}» бос орнына өтінім`,
    answerTitle: "Үміткерге жауап беру",
    answerAgain: "Жауапты өзгерту",
    when: "Сұхбаттың күні мен уақыты, егер белгілі болса",
    invite: "Сұхбатқа шақыру",
    reject: "Сәйкес келмейді",
    answerNote: "Үміткер жауабыңызды бірден Telegram-да алады.",
    invited: (when: string) => `✅ Сіз үміткерді сұхбатқа шақырдыңыз${when ? `: ${when}` : ""}.`,
    rejected: "Сіз «Сәйкес келмейді» деп жауап бердіңіз.",
    badDate: "Күнін тексеріңіз: ол өтіп кеткен немесе тым алыс.",
    slots: "Үміткерге ыңғайлы",
    slot: (when: string) => `Шақыру: ${when}`,
    orOther: "Немесе басқа уақыт",
    cancelled: "Үміткер келе алмайтынын ескертті. Басқа уақыт ұсыныңыз.",
    attendTitle: "Үміткер сұхбатқа келді ме?",
    came: "Келді",
    missed: "Келмеді",
    attendNote: "Белгі үміткердің Vacante-дегі сенімділігіне әсер етеді.",
    attendDone: (yes: boolean) => (yes ? "Сіз белгіледіңіз: үміткер келді." : "Сіз белгіледіңіз: үміткер келмеді."),
    chat: "Хат алмасу",
    you: "Сіз",
    write: "Үміткерге жазу",
    send: "Жіберу",
    chatNote: "Үміткер хабарды Telegram-да алып, осында жауап береді. Жауапты көру үшін сілтемені қайта ашыңыз.",
    tooMany: "Үміткердің жауабын күтіңіз.",
    level: { bronze: "Қола", silver: "Күміс", gold: "Алтын" } as Record<string, string>,
    reliable: (level: string, came: number) => `Сенімділік: ${level} · ${came} сұхбатқа келді`,
  },
};

const STYLE = raw(`
:root{--bg:#f4f6f7;--card:#fff;--ink:#1B2023;--quiet:#5C666C;--line:#E3E6E8;--accent:#1B2023;--on-accent:#fff;--brand:#0A8CA8;--pill:#E8F7FB}
@media (prefers-color-scheme:dark){:root{--bg:#1B2023;--card:#22292D;--ink:#F2F5F6;--quiet:#A3ADB3;--line:#323B40;--accent:#8AF0FF;--on-accent:#1B2023;--brand:#8AF0FF;--pill:#263A40}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
main{max-width:520px;margin:0 auto;padding:16px}
header{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
.logo{font-weight:900;font-size:20px;letter-spacing:-.5px;color:var(--ink);text-decoration:none;display:inline-flex}
.logo img{height:26px;width:auto;display:block}.logo .on-dark{display:none}
@media (prefers-color-scheme:dark){.logo .on-light{display:none}.logo .on-dark{display:block}}
.lang{color:var(--quiet);font-size:14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:20px}
.kicker{color:var(--quiet);font-size:13px;text-transform:uppercase;letter-spacing:.04em;margin:0 0 12px}
.who{display:flex;gap:16px;align-items:center;margin-bottom:16px}
.avatar{width:84px;height:84px;border-radius:50%;background:var(--pill);display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:800;color:var(--brand);flex:none;overflow:hidden;text-decoration:none}
.avatar img{width:100%;height:100%;object-fit:cover;object-position:50% 30%;display:block}
.circle{display:block;position:relative;width:220px;height:220px;margin:0 auto 18px;border-radius:50%;overflow:hidden;background:#101012;text-decoration:none}
.circle img{width:100%;height:100%;object-fit:cover;display:block}
.play{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);background:rgba(0,0,0,.62);color:#fff;font-weight:700;font-size:15px;border-radius:999px;padding:6px 14px;white-space:nowrap}
h1{font-size:26px;line-height:1.15;margin:0}.lead{font-weight:700;font-size:17px;margin:4px 0 0}.place{color:var(--quiet);margin:2px 0 0}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 0}.chip{background:var(--pill);border-radius:12px;padding:4px 10px;font-weight:600}
dl{margin:0}dt{color:var(--quiet);font-size:13px;margin-top:10px}dd{margin:0;font-weight:600}
.facts{display:grid;grid-template-columns:1fr 1fr;gap:14px 16px;margin-top:18px}.facts dt{margin-top:0}
.about{white-space:pre-line;font-weight:400;margin:0}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 4px}
.tag{border:1px solid var(--line);border-radius:999px;padding:5px 12px;font-weight:600;font-size:14px;line-height:1.3}
.tag.live{border-color:transparent;background:#e6f6ec;color:#12683a}.tag.live::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:#1f9d57;margin-right:7px;vertical-align:1px}
@media (prefers-color-scheme:dark){.tag.live{background:#173a27;color:#8fe3b0}.tag.live::before{background:#4fd18a}}
h2{font-size:13px;font-weight:400;color:var(--quiet);margin:16px 0 6px}
.jobs{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.jobs li{border-left:3px solid var(--brand);padding-left:12px}.jobs b{display:block;font-size:17px}.jobs span{color:var(--quiet);font-size:15px}
.contact{margin-top:20px;display:flex;flex-wrap:wrap;gap:8px}
.btn{flex:1 1 auto;display:block;text-align:center;background:var(--accent);color:var(--on-accent);text-decoration:none;font-weight:700;padding:14px 16px;border-radius:14px;border:0;font-size:16px}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.phone{font-size:22px;font-weight:800;width:100%;margin:4px 0}
.note{color:var(--quiet);font-size:14px}
.us{margin-top:12px}.us h2{font-size:18px;font-weight:700;color:var(--ink);margin:0 0 6px}.us p{margin:0 0 12px}.us .note{margin:10px 0 0}
.answer{margin-top:20px;padding-top:16px;border-top:1px solid var(--line)}
.field{display:block;margin:0 0 4px}.field span{display:block;color:var(--quiet);font-size:13px;margin-bottom:6px}
.field input{width:100%;font:inherit;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
button.btn{cursor:pointer;font-family:inherit}
.done{background:var(--pill);border-radius:14px;padding:12px 14px;font-weight:600;margin:16px 0 0}
.error{color:#d33;font-weight:600}
.slots{display:flex;flex-direction:column;gap:8px;margin:0 0 12px}
.badge{display:inline-block;background:var(--pill);border-radius:12px;padding:4px 10px;font-weight:700;font-size:14px;margin:0 0 12px}
.msgs{display:flex;flex-direction:column;gap:8px;margin:0 0 12px}
.msg{max-width:85%;border-radius:16px;padding:8px 12px;white-space:pre-line}
.msg.them{background:var(--pill);align-self:flex-start}.msg.me{background:var(--accent);color:var(--on-accent);align-self:flex-end}
.msg small{display:block;opacity:.7;font-size:12px;margin-top:2px}
textarea{width:100%;font:inherit;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--bg);color:var(--ink);min-height:84px;resize:vertical}
`);

/** Что показать в превью ссылки сверх «Профиль кандидата в Vacante». */
interface Preview {
  title?: string;
  text?: string;
  image?: { url: string; width?: number; height?: number };
  /** Адрес кружка: Telegram проигрывает его прямо в превью, WhatsApp показывает только картинку. */
  video?: string;
}

/** WhatsApp не показывает в превью картинку тяжелее ~300 КБ. */
export const PREVIEW_MAX_BYTES = 300_000;
/** Кружок квадратный: из размера Telegram берёт пропорции и величину плеера в превью. */
const CIRCLE_SIDE = 640;

/**
 * Картинка и кружок для превью. Картинка крупная, чтобы Telegram поставил её во всю ширину, а не
 * значком сбоку. Кружок описан теми же метками, по которым Telegram проигрывает видео других сайтов.
 */
function mediaMeta({ image, video }: Preview): Html | "" {
  if (!image && !video) return "";
  return html`${
    image
      ? html`<meta property="og:image" content="${image.url}">
<meta property="og:image:type" content="image/jpeg">
${image.width && image.height ? html`<meta property="og:image:width" content="${image.width}">
<meta property="og:image:height" content="${image.height}">
` : ""}`
      : ""
  }${
    video
      ? html`<meta property="og:video" content="${video}">
<meta property="og:video:secure_url" content="${video}">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="${CIRCLE_SIDE}">
<meta property="og:video:height" content="${CIRCLE_SIDE}">
<meta property="twitter:player:stream" content="${video}">
<meta property="twitter:player:stream:content_type" content="video/mp4">
<meta property="twitter:player:width" content="${CIRCLE_SIDE}">
<meta property="twitter:player:height" content="${CIRCLE_SIDE}">
`
      : ""
  }<meta property="twitter:card" content="${video ? "player" : "summary_large_image"}">
`;
}

function page(lang: Lang, body: Html, other?: string, preview: Preview = {}): string {
  const t = T[lang];
  return html`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>${t.title}</title>
<meta property="og:title" content="${preview.title ?? t.title}">
<meta property="og:description" content="${preview.text ?? t.previewText}">
<meta property="og:site_name" content="Vacante">
${mediaMeta(preview)}<style>${STYLE}</style>
</head>
<body><main>
<header><a class="logo" href="https://vacante.kz" aria-label="vacante.kz">${LOGO.dark && LOGO.light ? html`<img class="on-light" src="${LOGO.dark}" alt="вакантэ"><img class="on-dark" src="${LOGO.light}" alt="">` : "vacante"}</a>${other ? html`<a class="lang" href="${other}">${t.other}</a>` : ""}</header>
${body}
</main></body>
</html>`.value;
}

function langOf(req: Request): Lang {
  const q = req.query.get("lang");
  if (q === "kk" || q === "ru") return q;
  return /^kk|,\s*kk/i.test(req.header("accept-language") ?? "") ? "kk" : "ru";
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

function profileBody(
  ctx: Ctx,
  link: Link,
  p: Profile,
  video: Video | undefined,
  photo: boolean,
  lang: Lang,
  showPhone: boolean,
  updatedAt: string,
  application?: { title: string; answer: Html },
  badge?: string,
  now = Date.now(),
): Html {
  const t = T[lang];
  // Значки под именем: то, по чему управляющий решает за секунду, звать ли на пробную смену
  const med = medLabel(p, lang);
  const tags = [
    isLooking(p, now) ? html`<span class="tag live">${t.looking}</span>` : "",
    p.trial ? html`<span class="tag">${t.trial}</span>` : "",
    med ? html`<span class="tag">${med}</span>` : "",
    badge ? html`<span class="tag">${badge}</span>` : "",
  ];
  const driver = p.driver ? (lang === "kk" ? "жүргізуші куәлігі" : "водительские права") : null;
  const place = [cityName(p.city, lang), p.district].filter(Boolean).join(", ");
  const facts: [string, string | null][] = [
    // Общий опыт одной строкой нужен, только пока человек не назвал, где работал
    [t.experience, p.jobs.length ? null : experienceLabel(p, lang)],
    [t.employment, employmentLabel(p, lang)],
    [t.pay, payLabel(p, lang)],
    [t.start, startLabel(p, lang)],
    [t.languages, p.languages.length ? languagesLabel(p, lang) : null],
    [t.documents, driver],
  ];
  const phoneUrl = `/${link.code}?phone=1${lang === "kk" ? "&lang=kk" : ""}#contact`;
  const wa = p.phone ? `https://wa.me/${p.phone.slice(1)}?text=${encodeURIComponent(t.hello(p.name))}` : "";
  const contact = !p.phone
    ? html`<p class="note">${t.noPhone}</p>`
    : showPhone
      ? html`<p class="phone">${phoneLabel(p.phone)}</p>
<a class="btn" href="tel:${p.phone}">${t.call}</a><a class="btn ghost" href="${wa}">WhatsApp</a>`
      : html`<a class="btn" href="${phoneUrl}" rel="nofollow">${t.showPhone}</a>`;
  return html`<section class="card">
<p class="kicker">${application ? t.forVacancy(application.title) : t.candidate}</p>
${video?.file ? circle(link.code, video, t.watch) : ""}
<div class="who">${
    photo
      ? html`<a class="avatar" href="/${link.code}/photo.jpg"><img src="/${link.code}/photo.jpg" alt="${p.name}"></a>`
      : html`<div class="avatar" aria-hidden="true">${initials(p.name)}</div>`
  }
<div><h1>${p.name}</h1><p class="lead">${p.roles.join(" · ")}</p><p class="place">${place}</p></div></div>
${tags.some(Boolean) ? html`<div class="tags">${tags}</div>` : ""}
${p.jobs.length ? html`<h2>${t.jobs}</h2>
<ul class="jobs">${p.jobs.map((j) => html`<li><b>${j.role}</b><span>${j.place} · ${jobTermLabel(j.term, lang)}</span></li>`)}</ul>` : ""}
${p.skills.length ? html`<h2>${t.skills}</h2>
<div class="chips">${p.skills.map((id) => html`<span class="chip">${skillLabel(id, lang)}</span>`)}</div>` : ""}
${facts.some(([, value]) => value) ? html`<dl class="facts">
${facts.map(([label, value]) => (value ? html`<div><dt>${label}</dt><dd>${value}</dd></div>` : ""))}
</dl>` : ""}
${p.about ? html`<h2>${t.about}</h2><p class="about">${p.about}</p>` : ""}
<div class="contact" id="contact">${contact}</div>
${application?.answer ?? ""}
<p class="note">${t.updated}: ${updatedAt.slice(0, 10).split("-").reverse().join(".")}</p>
</section>
<section class="card us">
<h2>${t.aboutTitle}</h2>
<p>${t.aboutText}</p>
<a class="btn" href="/${link.code}/post" rel="nofollow">${t.post}</a>
<p class="note">${t.postNote}</p>
</section>`;
}

/**
 * Кружок без скриптов: обложка в круге, нажатие открывает видео встроенным плеером браузера.
 * Так он работает и во встроенных браузерах WhatsApp и Telegram.
 */
function circle(code: string, video: Video, watch: string): Html {
  return html`<a class="circle" href="/${code}/video.mp4">${video.poster ? html`<img src="/${code}/poster.jpg" alt="">` : ""}<span class="play">${watch} · ${duration(video.duration)}</span></a>`;
}

/**
 * Ответ работодателя без скриптов: обычная форма с полем даты и двумя кнопками.
 * Время в поле — время Казахстана, как на телефоне работодателя.
 */
function answerBlock(code: string, app: ApplicationRow, last: { stage: string } | undefined, lang: Lang, now: number, error: boolean): Html {
  const t = T[lang];
  const slots = futureSlots(app, now);
  const done =
    last?.stage === "rejected"
      ? html`<p class="done">${t.rejected}</p>`
      : last && (last.stage === "invited" || last.stage === "interview")
        ? html`<p class="done">${t.invited(app.interview_at ? dateTimeLabel(Date.parse(app.interview_at), lang) : "")}</p>`
        : "";
  if (!answerable(app.stage)) return html`${done}${attendBlock(code, app, lang, now)}`;
  const action = `/${code}/answer${lang === "kk" ? "?lang=kk" : ""}`;
  const value = app.interview_at && Date.parse(app.interview_at) > now ? toLocalInput(Date.parse(app.interview_at)) : "";
  return html`${done}${attendBlock(code, app, lang, now)}<form class="answer" id="answer" method="post" action="${action}">
<p class="kicker">${done ? t.answerAgain : t.answerTitle}</p>
${app.cancelled_at && !app.interview_at ? html`<p class="done">${t.cancelled}</p>` : ""}
${error ? html`<p class="error">${t.badDate}</p>` : ""}
${slots.length ? html`<p class="note">${t.slots}</p><div class="slots">${slots.map((s) => html`<button class="btn ghost" name="slot" value="${s}">${t.slot(dateTimeLabel(Date.parse(s), lang))}</button>`)}</div>` : ""}
<label class="field"><span>${slots.length ? t.orOther : t.when}</span><input type="datetime-local" name="at" value="${value}" min="${toLocalInput(now)}" max="${toLocalInput(now + 90 * DAY_MS)}"></label>
<div class="contact"><button class="btn" name="answer" value="invite">${t.invite}</button><button class="btn ghost" name="answer" value="reject">${t.reject}</button></div>
<p class="note">${t.answerNote}</p>
</form>`;
}

/** «Пришёл / не пришёл» после начала собеседования. */
function attendBlock(code: string, app: ApplicationRow, lang: Lang, now: number): Html | "" {
  if (!canMark(app, now)) return "";
  const t = T[lang];
  if (app.attended_by === "employer") return html`<p class="done">${t.attendDone(app.attended === "yes")}</p>`;
  return html`<form class="answer" method="post" action="/${code}/attended${lang === "kk" ? "?lang=kk" : ""}">
<p class="kicker">${t.attendTitle}</p>
<div class="contact"><button class="btn" name="attended" value="yes">${t.came}</button><button class="btn ghost" name="attended" value="no">${t.missed}</button></div>
<p class="note">${t.attendNote}</p>
</form>`;
}

/** Переписка с кандидатом без скриптов: сообщения и обычная форма. */
function chatBlock(code: string, messages: Message[], lang: Lang, error: string | null): Html {
  const t = T[lang];
  const time = (at: string) => dateTimeLabel(Date.parse(at), lang);
  return html`<form class="answer" id="chat" method="post" action="/${code}/message${lang === "kk" ? "?lang=kk" : ""}">
<p class="kicker">${messages.length ? t.chat : t.write}</p>
${messages.length ? html`<div class="msgs">${messages.map((m) => html`<div class="msg ${m.by === "employer" ? "me" : "them"}">${m.text}<small>${m.by === "employer" ? `${t.you} · ` : ""}${time(m.at)}</small></div>`)}</div>` : ""}
${error === "many" ? html`<p class="error">${t.tooMany}</p>` : ""}
<textarea name="text" maxlength="${MAX_MESSAGE}" required aria-label="${t.write}"></textarea>
<div class="contact"><button class="btn" name="send" value="1">${t.send}</button></div>
<p class="note">${t.chatNote}</p>
</form>`;
}

/**
 * Превью ссылки, когда соискатель сам включил «Показывать фото и кружок в превью ссылки»: фото или
 * кадр кружка, длина кружка и сам кружок для Telegram. Имени и данных анкеты в превью нет и с галочкой.
 */
function previewOf(ctx: Ctx, link: Link, video: Video | undefined, lang: Lang): Preview {
  if (!getSeeker(ctx.db, link.seeker_id)?.preview_at) return {};
  const t = T[lang];
  const base = `${ctx.config.profileOrigin}/${link.code}`;
  // Новое фото или кружок — новый адрес картинки, иначе мессенджер покажет прежнюю из своего кэша
  const version = (at: string) => Math.floor(Date.parse(at) / 1000).toString(36);
  const photo = getPhoto(ctx.db, link.seeker_id);
  const frame = video?.file && video.poster ? `${base}/poster.jpg?v=${version(video.recorded_at)}` : null;
  // Тяжёлое фото из прежнего приложения WhatsApp не покажет: тогда лучше кадр кружка
  const image =
    photo && (photo.size <= PREVIEW_MAX_BYTES || !frame)
      ? { url: `${base}/photo.jpg?v=${version(photo.uploaded_at)}`, width: photo.width, height: photo.height }
      : frame
        ? { url: frame }
        : undefined;
  return video?.file
    ? {
        title: t.previewVideo(duration(video.duration)),
        text: t.previewVideoText,
        image,
        video: `${base}/video.mp4?v=${version(video.recorded_at)}`,
      }
    : { image };
}

function gone(lang: Lang): Reply {
  const t = T[lang];
  return {
    status: 404,
    html: page(lang, html`<section class="card"><h1>${t.gone}</h1><p class="note">${t.goneText}</p></section>`),
  };
}

/** Нажатия «разместить вакансию» на страницах профилей за дни from…to: в том же виде, что нажатия кнопок связи. */
export function postClicks(db: Db, from: string, to: string): { day: string; source: string; kind: string; n: number }[] {
  const rows = db.prepare("SELECT day, n FROM post_clicks WHERE day BETWEEN ? AND ? ORDER BY day DESC").all(from, to) as {
    day: string;
    n: number;
  }[];
  return rows.map((r) => ({ day: r.day, source: "page", kind: "post", n: Number(r.n) }));
}

export function pageRoutes(ctx: Ctx): Route[] {
  const limit = new RateLimit();
  const clientOf = (req: Request) => (req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || "local";

  const media = (req: Request, kind: "file" | "poster" | "photo", type: string): Reply => {
    const now = ctx.now();
    const client = clientOf(req);
    if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
    const code = req.params.code ?? "";
    const link = CODE_RE.test(code) ? findLink(ctx.db, code, now) : undefined;
    const name = !link
      ? undefined
      : kind === "photo"
        ? getPhoto(ctx.db, link.seeker_id)?.file
        : getVideo(ctx.db, link.seeker_id)?.[kind];
    if (!name) {
      limit.take(client, now, 4);
      throw new HttpError(404, "Нет файла");
    }
    return fileReply(req, join(ctx.config.videosDir, name), type);
  };

  return [
    route("GET", "profile", "/", () => ({ status: 302, headers: { Location: ctx.config.siteUrl } })),
    route("GET", "profile", "/robots.txt", () => ({
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: Buffer.from("User-agent: *\nDisallow: /\n"),
    })),

    // Кружок, обложка и фото по той же ссылке: выключили ссылку или удалили файл — его больше нет.
    // Просмотром не считаются, это делает сама страница
    route("GET", "profile", "/:code/video.mp4", (req) => media(req, "file", "video/mp4")),
    route("GET", "profile", "/:code/poster.jpg", (req) => media(req, "poster", "image/jpeg")),
    route("GET", "profile", "/:code/photo.jpg", (req) => media(req, "photo", "image/jpeg")),

    // «Разместить вакансию бесплатно» на странице профиля: считаем нажатие числом, без имён, и ведём
    // в бота. Метка post_pf говорит боту, что работодатель пришёл со страницы профиля кандидата:
    // тёплым контактом в CRM становится только тот, кто дошёл до бота
    route("GET", "profile", "/:code/post", (req) => {
      const now = ctx.now();
      if (!limit.take(clientOf(req), now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const code = req.params.code ?? "";
      if (!CODE_RE.test(code)) throw new HttpError(404, "Не найдено");
      if (req.method !== "HEAD" && !isPreviewBot(req.header("user-agent"))) {
        ctx.db
          .prepare("INSERT INTO post_clicks (day, n) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1")
          .run(localDay(now));
      }
      return { status: 302, headers: { Location: `https://t.me/${ctx.config.botUsername}?start=post_pf` } };
    }),

    // Ответ работодателя кнопкой: кандидат сразу получает сообщение, стадия отклика меняется сама
    route("POST", "profile", "/:code/answer", async (req) => {
      const lang = langOf(req);
      const client = clientOf(req);
      const now = ctx.now();
      if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const code = req.params.code ?? "";
      const link = CODE_RE.test(code) ? findLink(ctx.db, code, now) : undefined;
      if (!link?.application_id) {
        limit.take(client, now, 4);
        return gone(lang);
      }
      const back = (extra: Record<string, string> = {}): Reply => {
        const query = new URLSearchParams({ ...(lang === "kk" ? { lang } : {}), ...extra }).toString();
        return { status: 303, headers: { Location: `/${code}${query ? `?${query}` : ""}#answer` } };
      };
      const form = await req.form();
      // Кнопка удобного времени — тоже приглашение
      const kind = form.get("slot") ? "invite" : form.get("answer");
      if (kind !== "invite" && kind !== "reject") return back();
      let at: string | null = null;
      const raw = (form.get("at") ?? "").trim();
      const slot = form.get("slot") ?? "";
      const app = getApplication(ctx.db, link.seeker_id, link.application_id);
      if (kind === "invite" && app && futureSlots(app, now).includes(slot)) {
        at = slot;
      } else if (kind === "invite" && raw) {
        const ms = fromLocal(raw);
        // Собеседование не в прошлом (час на то, что форму заполняли не спеша) и не дальше трёх месяцев
        if (ms === null || ms < now - 3_600_000 || ms > now + 90 * DAY_MS) return back({ error: "date" });
        at = iso(ms);
      }
      const answer: Answer = kind === "invite" ? { kind: "invite", at } : { kind: "reject" };
      const changed = employerAnswer(ctx.db, link.seeker_id, link.application_id, answer, now);
      if (changed) ctx.background(sendNews(ctx, kind, changed));
      return back();
    }),

    // «Пришёл / не пришёл»: после начала собеседования
    route("POST", "profile", "/:code/attended", async (req) => {
      const lang = langOf(req);
      const now = ctx.now();
      const client = clientOf(req);
      if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const code = req.params.code ?? "";
      const link = CODE_RE.test(code) ? findLink(ctx.db, code, now) : undefined;
      const app = link?.application_id ? getApplication(ctx.db, link.seeker_id, link.application_id) : undefined;
      if (!app) {
        limit.take(client, now, 4);
        return gone(lang);
      }
      const value = (await req.form()).get("attended");
      if (value === "yes" || value === "no") markAttended(ctx.db, app, value, "employer", now);
      return { status: 303, headers: { Location: `/${code}${lang === "kk" ? "?lang=kk" : ""}#answer` } };
    }),

    // Сообщение кандидату: он получит его в Telegram и ответит в приложении
    route("POST", "profile", "/:code/message", async (req) => {
      const lang = langOf(req);
      const now = ctx.now();
      const client = clientOf(req);
      if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const code = req.params.code ?? "";
      const link = CODE_RE.test(code) ? findLink(ctx.db, code, now) : undefined;
      const app = link?.application_id ? getApplication(ctx.db, link.seeker_id, link.application_id) : undefined;
      if (!app) {
        limit.take(client, now, 4);
        return gone(lang);
      }
      const back = (extra = "") => ({
        status: 303,
        headers: { Location: `/${code}?${new URLSearchParams({ ...(lang === "kk" ? { lang } : {}), ...(extra ? { error: extra } : {}) })}#chat` },
      });
      let text: string;
      try {
        text = cleanMessage((await req.form()).get("text"));
      } catch {
        return back();
      }
      if (unanswered(ctx.db, app.id, "employer") >= MAX_UNANSWERED) return back("many");
      addMessage(ctx.db, app.id, "employer", text, now);
      ctx.background(sendNews(ctx, "message", app, text));
      return back();
    }),

    route("GET", "profile", "/:code", (req) => {
      const lang = langOf(req);
      const client = clientOf(req);
      const now = ctx.now();
      if (!limit.take(client, now)) throw new HttpError(429, "Слишком много запросов, попробуйте через минуту");
      const code = req.params.code ?? "";
      const link = CODE_RE.test(code) ? findLink(ctx.db, code, now) : undefined;
      const profile = link && getProfile(ctx.db, link.seeker_id);
      if (!link || !profile) {
        // Неудачная попытка стоит дороже: так перебор кодов упрётся в ограничение за секунды
        limit.take(client, now, 4);
        return gone(lang);
      }
      const t = T[lang];
      const video = getVideo(ctx.db, link.seeker_id);
      const preview = previewOf(ctx, link, video, lang);
      // Превью ссылки и проверки HEAD не считаются просмотром и не видят данных анкеты
      if (req.method === "HEAD" || isPreviewBot(req.header("user-agent"))) {
        return {
          html: page(lang, html`<section class="card"><h1>${t.title}</h1><p class="note">${t.previewText}</p></section>`, undefined, preview),
        };
      }
      const showPhone = req.query.get("phone") === "1" && !!profile.phone;
      // Ссылка отклика: работодатель открыл профиль — отклик «Просмотрен», а кандидату пишет бот
      const app = link.application_id ? getApplication(ctx.db, link.seeker_id, link.application_id) : undefined;
      if (app && markSeen(ctx.db, app.id, now)) ctx.background(sendNews(ctx, "seen", app));
      const cookies = req.header("cookie") ?? "";
      const viewed = cookies.includes(`v_${code}=1`);
      const phoned = cookies.includes(`p_${code}=1`);
      const setCookies: string[] = [];
      // «Показать телефон» по ссылке отклика: работодатель, скорее всего, сейчас позвонит. Бот пишет об этом
      // один раз на отклик: смотрим, открывали ли номер по этому отклику раньше, до записи нового просмотра
      const phoneNews =
        showPhone && !!app && !ctx.db.prepare("SELECT 1 FROM views WHERE application_id = ? AND phone_shown = 1 LIMIT 1").get(app.id);
      if (!viewed || (showPhone && !phoned)) {
        recordView(ctx.db, {
          seeker_id: link.seeker_id,
          link_code: code,
          application_id: link.application_id,
          viewer: app?.employer ?? null,
          phone: showPhone,
          now,
        });
        if (phoneNews && app) ctx.background(sendNews(ctx, "phone", app));
      }
      // Одно открытие в полдня с одного телефона, чтобы обновление страницы не считалось новым просмотром
      const cookie = (name: string) => `${name}_${code}=1; Max-Age=43200; Path=/${code}; Secure; HttpOnly; SameSite=Lax`;
      if (!viewed) setCookies.push(cookie("v"));
      if (showPhone && !phoned) setCookies.push(cookie("p"));
      const updatedAt = profileUpdatedAt(ctx.db, link.seeker_id) ?? "";
      const other = `/${code}?lang=${lang === "kk" ? "ru" : "kk"}`;
      const fresh = app && getApplication(ctx.db, link.seeker_id, app.id);
      if (fresh) markRead(ctx.db, fresh.id, "seeker", now);
      const application = fresh
        ? {
            title: (lang === "kk" && fresh.title_kk) || fresh.title,
            answer: html`${answerBlock(code, fresh, lastEmployerAnswer(ctx.db, fresh.id), lang, now, req.query.get("error") === "date")}${chatBlock(code, listMessages(ctx.db, fresh.id), lang, req.query.get("error"))}`,
          }
        : undefined;
      const rel = reliability(ctx.db, link.seeker_id);
      const badge = rel.level ? t.reliable(t.level[rel.level]!, rel.attended) : undefined;
      const photo = !!getPhoto(ctx.db, link.seeker_id);
      return {
        html: page(lang, profileBody(ctx, link, profile, video, photo, lang, showPhone, updatedAt, application, badge, now), other, preview),
        headers: {
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
          ...(setCookies.length ? { "Set-Cookie": setCookies } : {}),
        },
      };
    }),
  ];
}
