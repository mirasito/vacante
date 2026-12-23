// Быстрое размещение: работодатель вставляет текст вакансии или ссылку на неё (hh.kz, пост в Telegram),
// бот сам раскладывает её по вопросам анкеты и спрашивает только то, чего не нашёл.
// Разбор текста здесь без сети, чтобы всё проверялось тестами; ссылки открывает fetchPasted.
import { DETAILS_MAX } from "./details.js";
import options from "./options.json" with { type: "json" };

// Описание не режем на 1000 знаках, как раньше: длинное сокращает агент-модератор (details.js)
const MAX = { title: 80, company: 80, salary: 80, schedule: 80, address: 120, details: DETAILS_MAX };

// Города: и «Алматы», и «в Алмате», «Астане», «Караганде», «Усть-Каменогорске», англ. названия hh
const CITY_WORDS = [
  ["almaty", /алмат|almaty/i], ["astana", /астан|нур-султан|astana/i], ["shymkent", /шымкент|чимкент|shymkent/i],
  ["karaganda", /караганд|қарағанд|karaganda/i], ["aktobe", /актобе|ақтөбе|aktobe/i], ["atyrau", /атырау|atyrau/i],
  ["uralsk", /уральск|орал(?![а-яё])|oral|uralsk/i], ["semey", /семей|semey/i], ["ust-kamenogorsk", /усть-каменогорск|өскемен|oskemen/i],
  ["petropavlovsk", /петропавловск|petropavl/i], ["turkestan", /туркестан|түркістан/i], ["kostanay", /костанай|қостанай|kostanay/i],
  ["pavlodar", /павлодар|pavlodar/i], ["aktau", /актау|ақтау|aktau/i], ["kokshetau", /кокшета|көкшета|kokshetau/i],
  ["taraz", /тараз|taraz/i], ["taldykorgan", /талдыкорган|талдықорған|taldykorgan/i], ["kyzylorda", /кызылорд|қызылорд|kyzylorda/i],
];
const CITIES = new Set(options.cities.map(([slug]) => slug));

// Подписи полей в объявлениях: «Зарплата: …», «З/п — …», «График работы: …»
const LABELS = {
  title: /^(?:вакансия|должность|требуется|требуются|ищем|ищу|нужен|нужна|нужны|в поиске|позиция)(?![а-яёa-z])[\s:–—-]*/i,
  company: /^(?:компания|заведение|работодатель|организация|место работы)(?![а-яёa-z])[\s:–—-]*/i,
  salary: /^(?:зарплата|заработная плата|з\/п|зп|оплата|оклад|ставка|доход)(?![а-яёa-z])[\s:–—-]*/i,
  schedule: /^(?:график(?: работы)?|режим работы|время работы|смены?)(?![а-яёa-z])[\s:–—-]*/i,
  address: /^(?:адрес|место|локация|где)(?![а-яёa-z])[\s:–—-]*/i,
};
const MONEY = /\d[\d\s.,]*\s*(?:₸|тг|тенге|тыс|т\.|k(?![a-z])|к(?![а-яё])|000)/i;
const SCHEDULE = /\b\d\s*\/\s*\d\b|(?<![а-яё])с\s*\d{1,2}(?:[:.]\d{2})?\s*до\s*\d{1,2}|\d{1,2}[:.]\d{2}\s*[-–—]\s*\d{1,2}[:.]\d{2}|сменн|вахт|полный день|неполный день/i;
const ADDRESS = /(?:(?<![а-яё])(?:ул\.|улиц|пр\.|проспект|мкр|микрорайон|тц(?![а-яё])|трц(?![а-яё])|бц(?![а-яё])|д\.\s*\d))/i;
const COMPANY = /(?:(?<![а-яё])(?:тоо|ип|ао)\s+["«]?[^\n,.]{2,40}|(?<![а-яё])(?:кафе|ресторан|кофейн[яюи]|бар|магазин|супермаркет|пекарн[яюи]|салон|отель|гостиниц[аеу]|сеть|склад|компани[яиюей])\s+["«][^"»\n]{2,40}["»])/i;
const PHONE = /(?:\+?[78][\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2})|(?:wa\.me\/\d+)/gi;
const LINK = /https?:\/\/\S+|t\.me\/\S+|@[A-Za-z0-9_]{4,}/g;
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu;

const clean = (s) => String(s ?? "").replace(EMOJI, "").replace(/[*_~`#]+/g, "").replace(/[ \t]+/g, " ").trim();
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Город по тексту: slug или null. */
export function findCity(text) {
  for (const [slug, re] of CITY_WORDS) if (CITIES.has(slug) && re.test(text)) return slug;
  return null;
}

// Объявление одним абзацем («Требуется бариста в кофейню «Зерно», Астана. Зарплата 250 000 тг. График 2/2…»)
// режем на предложения, а «…, оплата 12 000 тг» — по запятой перед подписью поля. Иначе весь абзац уходил
// в «Зарплату», а должности не было. Точки сокращений («ул. Абая», «тыс. тг») предложение не заканчивают,
// а «250 000 тг. График 2/2» заканчивает: после «тг.» с большой буквы идёт новое поле
// Запятая между цифрами («250,000 тг», «1,5 млн») — часть суммы, по ней не режем
const SENTENCE = /(?<!(?:^|[\s(])(?:ул|пр|просп|пр-т|д|мкр|г|т|тыс|им|кв|оф|р-н|обл|пос|корп|стр|мин|макс|вкл|т\.е|т\.к)\.)(?<=[.!?;])\s+(?=[«"„А-ЯЁA-ZӘҒҚҢӨҰҮҺІ0-9])/u;
const CLAUSE = /(?:(?<!\d),|,(?!\d))\s*(?=(?:оплата|зарплата|заработная плата|з\/п|зп|оклад|ставка|график|режим работы|адрес|жалақы|кесте)(?![а-яёa-zәғқңөұүһі])|[^,]*\d[\d\s]*\s*(?:₸|тг|тенге|теңге|тыс)(?![а-яё])|\s*\d\s*\/\s*\d(?!\d))/i;
const LONG_LINE = 30;
const split = (line) => (line.length > LONG_LINE ? line.split(SENTENCE) : [line])
  .flatMap((part) => part.split(CLAUSE)).map((part) => part.trim()).filter(Boolean);

// Объявление одной строкой в ответ на «Пришлите объявление одним сообщением», бывает и без запятых:
// «Нужен повар Астана 250000», «Нужна уборщица 2/2 Шымкент 150 тыс». Режем перед суммой, чтобы должность и оплата
// легли в свои поля (запятые режет split). Только короткое сообщение в одну строку: в многострочных объявлениях
// строки уже разложены по полям
const ONE_LINE_MAX = 200;
const BEFORE_MONEY = /(?<!\d)\s+(?=(?:(?:зарплата|заработная плата|з\/п|зп|оплата|оклад|ставка|доход)[\s:–—-]*)?(?:от\s+|до\s+)?\d[\d\s]*(?:₸|тг|тенге|теңге|тыс|000|к(?![а-яё]))(?![\d/]))/iu;
const PAY_UNIT = /^(?:за|в|на)?\s*(?:смену|день|месяц|час|сутки|ауысым\S*|күн\S*|ай\S*|сағат\S*)[\s:,–—-]*$/i;
const oneLine = (text) => (line) => {
  if (text.includes("\n") || text.length > ONE_LINE_MAX) return [line];
  // «Зарплата 200 000» — сумма при своей подписи, её не отрываем
  if (Object.values(LABELS).some((re) => re !== LABELS.title && re.test(line))) return [line];
  const at = line.search(BEFORE_MONEY);
  // «ауысымына 15 000 ₸», «в день 15 000»: перед суммой не должность, а за что платят
  if (at > 0 && PAY_UNIT.test(line.slice(0, at))) return [line];
  return at > 0 ? [line.slice(0, at).replace(/[\s,]+$/, ""), line.slice(at).trim()] : [line];
};

// Город в конце должности («Повар Астана», «Грузчик в Алматы») — это поле «Город», не часть должности
const CITY_TAIL = new RegExp(
  `[\\s,–—-]+(?:(?:в|во|г\\.?|город)\\s*)?(?:${CITY_WORDS.map(([, re]) => re.source).join("|")})[\\p{L}-]*[\\s.,!]*$`, "iu");

const CITY_ANY = new RegExp(`(?:${CITY_WORDS.map(([, re]) => re.source).join("|")})[\\p{L}-]*`, "giu");
/** Сообщение — только город: «Алматы», «в Астане», «г. Шымкент». */
export const onlyCity = (text) =>
  !!findCity(text) && !/\p{L}{2,}|\d/u.test(String(text).replace(CITY_ANY, "").replace(/(?<!\p{L})(?:в|во|г|город)(?!\p{L})/giu, ""));

// «В кафе «Арман» требуется повар»: должность после слова «требуется» в середине предложения, место — до него
const INLINE_TITLE = /^(?:(?:в|во)\s+(.{2,50}?)\s+)?(?:срочно\s+)?(?:требуется|требуются|нужен|нужна|нужны|ищем|ищет)\s+(.{2,60})$/i;
// По-казахски должность перед словом: «Аспаз керек», «Даяшылар қажет»
const KK_TITLE = /^(?:срочно\s+|шұғыл\s+)?(.{2,40}?)\s+(?:керек|қажет)(?=[\s!.,]|$)/i;

/** Текст объявления → поля анкеты, которые удалось найти (остальные не возвращаются). */
export function parseVacancy(raw) {
  const text = String(raw ?? "").replace(/\r/g, "");
  const lines = text.split("\n").map(clean).filter(Boolean).flatMap(split).flatMap(oneLine(text));
  const out = {};
  // Строки, которые уже разложены по полям: в «Подробности» их не повторяем
  const used = new Set();
  let softSalary = null;
  const take = (field, value, line) => {
    let v = clean(value).replace(/^[\s:–—-]+|[\s.,;!:]+$/g, "");
    // «12 000 тг, Алматы»: город в конце уходит в поле «Город», а не в зарплату или должность
    if (field !== "address" && field !== "details") v = v.replace(/,\s*[^,]*$/, (tail) => (findCity(tail) && !/\d/.test(tail) ? "" : tail));
    if (field === "title" && out.title == null) {
      v = v.replace(CITY_TAIL, "");
      // «Уборщица 2/2», «Повар сменный график»: график из должности — в поле «График»
      const sm = SCHEDULE.exec(v);
      if (sm && sm.index > 2) {
        if (out.schedule == null) out.schedule = cut(v.slice(sm.index).replace(/[\s.,;!:]+$/, ""), MAX.schedule);
        v = v.slice(0, sm.index).replace(/[\s,(–—-]+$/, "");
      }
    }
    if (v && out[field] == null) {
      out[field] = cut(field === "title" ? upper(v) : v, MAX[field]);
      // Обрезанную строку оставляем и в подробностях, чтобы хвост не потерялся
      if (line !== undefined && v.length <= MAX[field]) used.add(line);
    }
  };
  // Строки с подписью: «Зарплата: 250 000 ₸»
  for (const line of lines) {
    for (const [field, re] of Object.entries(LABELS)) {
      if (re.test(line)) {
        let rest = line.replace(re, "");
        // «Нужен грузчик на склад, Алматы»: город после запятой в должность не берём
        if (field === "title") rest = rest.replace(/,\s*[^,]*$/, (tail) => (findCity(tail) ? "" : tail));
        // «Кассир в компанию «Арман» 200 000 тг»: деньги в той же строке — это зарплата, не должность
        const pay = field === "title" && MONEY.exec(rest);
        if (pay && pay.index > 2) {
          const from = /(?:^|\s)(?:от|до)\s*$/i.exec(rest.slice(0, pay.index));
          take("salary", rest.slice(from ? from.index : pay.index));
          rest = rest.slice(0, pay.index).replace(/[\s,(–—-]*(?:от|до|зп|з\/п|зарплата|оплата)?[\s:,(–—-]*$/i, "");
        }
        // «Оплата каждый день» без суммы — не зарплата, если сумма есть в другой строке: решим после поиска сумм
        if (field === "salary" && !/\d/.test(rest)) softSalary ??= { rest, line };
        else if (rest && !(field === "title" && rest.length > 60)) take(field, rest, line);
        break;
      }
    }
  }
  // «В кафе «Арман» требуется повар»: подписи в начале нет, должность в середине предложения
  if (out.title == null) {
    for (const line of lines) {
      const m = INLINE_TITLE.exec(line.replace(/[!.]+$/, ""));
      const kk = !m && KK_TITLE.exec(line);
      if (kk) {
        take("title", kk[1], line);
        break;
      }
      if (!m) continue;
      take("title", m[2].replace(/,\s*[^,]*$/, (tail) => (findCity(tail) ? "" : tail)), line);
      if (m[1] && out.company == null && !findCity(m[1])) take("company", m[1]);
      break;
    }
  }
  // Без подписей: деньги, график, адрес и название заведения по виду строки
  for (const line of lines) {
    if (used.has(line)) continue;
    if (out.salary == null && MONEY.test(line)) take("salary", line, line);
    else if (out.schedule == null && SCHEDULE.test(line) && line.length <= 80) take("schedule", line, line);
    else if (out.address == null && ADDRESS.test(line) && line.length <= 120) take("address", line, line);
  }
  // «Зарплата: договорная»: суммы нигде нет, подпись без цифр и есть зарплата
  if (out.salary == null && softSalary) take("salary", softSalary.rest, softSalary.line);
  // «Требуется официант в кафе «Арман», Астана, ул. Кенесары 40»: адрес в конце строки, из которой уже взяли
  // должность. Раньше он терялся: строка целиком считалась разобранной и в подробности тоже не попадала
  if (out.address == null) {
    for (const line of lines) {
      const at = line.search(ADDRESS);
      if (at > 0 && used.has(line)) {
        take("address", line.slice(at));
        break;
      }
    }
  }
  const company = COMPANY.exec(text);
  if (company) take("company", company[0], lines.find((l) => clean(company[0]).replace(/[\s.,;!:]+$/, "") === l.replace(/[\s.,;!:]+$/, "")));
  // Должность: первая короткая строка, если подписи не было
  if (out.title == null) {
    const first = lines.find((l) => !/^(?:срочно|внимание|вакансия)[!.:\s]*$/i.test(l));
    const t = first && first.replace(/^(?:срочно[!.,:\s]*)/i, "").replace(LABELS.title, "");
    if (t && t.length <= 60 && !MONEY.test(t)) take("title", t, first);
  }
  // «СРОЧНО!» и строка «Требуется официант в кафе …», из которой взяли должность, тоже уже разобраны
  for (const l of lines) {
    if (/^(?:срочно|внимание|вакансия)[!.:\s]*$/i.test(l) || (out.title && LABELS.title.test(l) && l.toLowerCase().includes(out.title.toLowerCase()))) used.add(l);
  }
  // «Официант в кафе «Зерно»» → должность «Официант», заведение отдельно
  if (out.title && out.company && out.title.toLowerCase().includes(out.company.toLowerCase())) {
    const t = out.title.slice(0, out.title.toLowerCase().indexOf(out.company.toLowerCase())).replace(/\s+(?:в|во|на|для)\s*$/i, "").trim();
    if (t) out.title = upper(t.replace(/[\s,.:–—-]+$/, ""));
  }
  // «в кофейню «Зерно»» → «кофейня «Зерно»»: заведение в именительном падеже (после того, как из должности его убрали)
  if (out.company) {
    out.company = out.company.replace(/^(кофейн|пекарн|столов|кондитерск|гостиниц|компани|закусочн|бургерн|шаурмичн|чайхан|аптек)(ю|ую|у)(?![а-яё])/i,
      (_, stem, end) => stem + (/^(столов|кондитерск|закусочн|бургерн|шаурмичн)$/i.test(stem) ? "ая" : end === "у" ? "а" : "я"));
  }
  const city = findCity(text);
  if (city) out.city = city;
  // Подробности: весь текст без телефонов и ссылок — отклики придут в бот
  const details = lines.filter((l) => !used.has(l)).join("\n").replace(PHONE, "").replace(LINK, "")
    .split("\n").map((l) => l.replace(/[\s,;]+$/, "").trim())
    // «Звоните: +7…» без номера и ссылки остаётся пустой подписью
    .filter((l) => l && !/^(?:звоните|звонить|пишите|писать|тел\.?|телефон|контакты|whats ?app|ватсап|вацап|обращаться)(?:\s+(?:по номеру|в whats ?app|в телеграм|сюда))?[\s:.,-]*$/i.test(l))
    .join("\n").trim();
  if (details.length >= 12) out.details = cut(details, MAX.details);
  return out;
}

/** Похоже ли сообщение на вставленную вакансию, а не на ответ на вопрос. */
export const looksPasted = (text) => {
  const t = String(text ?? "").trim();
  return !!pasteUrl(t) || t.length >= 60 || t.split("\n").filter((l) => l.trim()).length >= 3;
};

/** Ссылка на вакансию, которую бот умеет открыть: hh или пост в публичном Telegram-канале. */
export function pasteUrl(text) {
  const hh = /(?:https?:\/\/)?(?:[\w-]+\.)?hh\.(?:kz|ru)\/vacancy\/(\d+)/i.exec(text);
  if (hh) return { kind: "hh", id: hh[1] };
  const tg = /(?:https?:\/\/)?t\.me\/(?:s\/)?([A-Za-z0-9_]{4,})\/(\d+)/i.exec(text);
  if (tg) return { kind: "tg", channel: tg[1], post: tg[2] };
  const other = /https?:\/\/\S+/i.exec(text);
  return other && String(text).trim() === other[0] ? { kind: "other" } : null;
}

const stripHtml = (html) => String(html ?? "")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|li|div|h\d)>/gi, "\n").replace(/<li[^>]*>/gi, "• ")
  .replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&quot;/g, "\"").replace(/&#39;|&#039;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\n\s*\n+/g, "\n").trim();

function money(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Вакансия из официального API hh → поля анкеты. */
export function fromHh(v) {
  const out = {};
  if (v.name) out.title = cut(clean(v.name), MAX.title);
  if (v.employer?.name) out.company = cut(clean(v.employer.name), MAX.company);
  const s = v.salary;
  if (s && (s.from || s.to)) {
    const cur = s.currency === "KZT" || !s.currency ? "₸" : s.currency;
    const range = s.from && s.to ? `${money(s.from)}–${money(s.to)}` : s.from ? `от ${money(s.from)}` : `до ${money(s.to)}`;
    out.salary = `${range} ${cur} в месяц`;
  }
  const schedule = [v.schedule?.name, ...(v.work_schedule_by_days || []).map((d) => d.name)].filter(Boolean)[0];
  if (schedule) out.schedule = cut(clean(schedule), MAX.schedule);
  if (v.address?.raw) out.address = cut(clean(v.address.raw), MAX.address);
  const city = findCity(`${v.area?.name || ""} ${v.address?.city || ""}`);
  if (city) out.city = city;
  const details = stripHtml(v.description);
  if (details) out.details = cut(details, MAX.details);
  return out;
}

const PERIOD_WORDS = { MONTH: "в месяц", DAY: "за смену", HOUR: "в час", WEEK: "в неделю" };

/** Вакансия со страницы vacante.kz (разметка JobPosting) → поля анкеты. */
export function fromJobPosting(ld) {
  const out = {};
  if (ld.title) out.title = cut(clean(ld.title), MAX.title);
  const company = ld.hiringOrganization?.name;
  if (company) out.company = cut(clean(company), MAX.company);
  const v = ld.baseSalary?.value;
  const lo = v?.minValue ?? (v?.value && !v?.maxValue ? v.value : null), hi = v?.maxValue ?? null;
  if (lo || hi) {
    const cur = !ld.baseSalary.currency || ld.baseSalary.currency === "KZT" ? "₸" : ld.baseSalary.currency;
    const range = lo && hi && lo !== hi ? `${money(lo)}–${money(hi)}` : lo ? `от ${money(lo)}` : `до ${money(hi)}`;
    out.salary = `${range} ${cur} ${PERIOD_WORDS[v.unitText] || "в месяц"}`;
  }
  if (ld.workHours) out.schedule = cut(clean(ld.workHours), MAX.schedule);
  const place = ld.jobLocation?.address || {};
  if (place.streetAddress) out.address = cut(clean(place.streetAddress), MAX.address);
  const city = findCity(`${place.addressLocality || ""} ${place.addressRegion || ""}`);
  if (city) out.city = city;
  const details = stripHtml(ld.description);
  if (details) out.details = cut(details, MAX.details);
  return out;
}

/** Разметка JobPosting из HTML страницы вакансии или null. */
export function jobPostingOf(html) {
  for (const m of String(html).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const ld = JSON.parse(m[1]);
      if (ld?.["@type"] === "JobPosting") return ld;
    } catch {
      // не JSON: следующая разметка
    }
  }
  return null;
}

/** Открывает ссылку и возвращает поля анкеты или null, если открыть не вышло.
 * Вакансию hh сначала ищем у себя: сбор уже положил её на vacante.kz/v/hh-<id>/ с разметкой JobPosting.
 * Анонимно API hh с 2025 года отвечает 403, поэтому без этого ссылки hh в форме не открывались. */
export async function fetchPasted(url, fetchFn = fetch, site = "https://vacante.kz") {
  try {
    if (url.kind === "hh") {
      const page = await fetchFn(`${site}/v/hh-${url.id}/`).catch(() => null);
      const ld = page?.ok ? jobPostingOf(await page.text()) : null;
      if (ld) return fromJobPosting(ld);
      const r = await fetchFn(`https://api.hh.ru/vacancies/${url.id}`, {
        headers: { "HH-User-Agent": "vacante.kz/1.0 (bot)", "User-Agent": "vacante.kz/1.0 (bot)" },
      });
      return r.ok ? fromHh(await r.json()) : null;
    }
    if (url.kind === "tg") {
      const r = await fetchFn(`https://t.me/${url.channel}/${url.post}?embed=1&mode=tme`);
      if (!r.ok) return null;
      const html = await r.text();
      const m = /class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html);
      return m ? parseVacancy(stripHtml(m[1])) : null;
    }
  } catch (err) {
    console.warn(`paste ${url.kind}: ${err}`);
  }
  return null;
}

// Файл или фото объявления в анкете: PDF, Word (.docx), текстовый файл, фото или скриншот.
// Текст из него достаёт сервер (server/src/extract.ts), дальше он разбирается как вставленный.
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
const FILE_TYPES = /^(?:application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|text\/plain|image\/(?:jpeg|png|webp))$/;
const FILE_EXT = /\.(?:pdf|docx|txt|jpe?g|png|webp)$/i;
export const FILE_KIND_ERROR = "Такой файл не прочитать. Пришлите PDF, Word (.docx), фото или скриншот объявления, или вставьте текст сообщением.";
export const FILE_SIZE_ERROR = "Файл слишком большой: до 8 МБ. Пришлите фото или PDF поменьше, или вставьте текст сообщением.";

/** Файл из сообщения: { file_id, mime, name }, { error } для неподходящего файла или null, если файла нет. */
export function fileOf(m) {
  if (Array.isArray(m?.photo) && m.photo.length) {
    // Telegram присылает несколько размеров одного фото, последний — самый крупный
    const fit = m.photo.filter((p) => !p.file_size || p.file_size <= MAX_FILE_BYTES);
    const best = fit[fit.length - 1];
    return best ? { file_id: best.file_id, mime: "image/jpeg", name: "" } : { error: FILE_SIZE_ERROR };
  }
  const d = m?.document;
  if (!d) return null;
  if (!FILE_TYPES.test(String(d.mime_type || "").toLowerCase()) && !FILE_EXT.test(d.file_name || "")) return { error: FILE_KIND_ERROR };
  if ((d.file_size || 0) > MAX_FILE_BYTES) return { error: FILE_SIZE_ERROR };
  return { file_id: d.file_id, mime: d.mime_type || "", name: d.file_name || "" };
}
