"""Статический сайт-каталог из data/vacancies.json.

Страницы: главная, город, город + сфера (для поиска «работа официантом Алматы»),
карточка вакансии, sitemap.xml и robots.txt. Плюс админка /admin/ для владельца (см. site/admin.py).
"""

from __future__ import annotations

import csv
import html
import io
import json
import re
import shutil
import tomllib
import zlib
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from math import cos, radians
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote, urlparse

import yaml
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup, escape

from vacante import channels, closed, launch, shifts
from vacante import venues as venue_store
from vacante.direct import BOT_USERNAME, FORM_URL, POST_URL
from vacante.geo import CENTRES, MAP_WORTHY, distance_km
from vacante.localtime import LOCAL
from vacante.models import Vacancy
from vacante.parse import CATEGORIES, CITIES
from vacante.site import appfeed, i18n
from vacante.site.admin import admin_data, seal_admin
from vacante.store import EMPLOYER_DAYS, days_on_site, load_vacancies

HERE = Path(__file__).parent
# Для фильтра «Зарплата от …»: смены и часы пересчитываем в полный месяц.
PER_MONTH = {"month": 1, "day": 22, "hour": 176}
# Условия, по которым можно отфильтровать список; «С зарплатой» проверяется отдельно.
FILTER_PERKS = ["Без опыта", "Питание", "Развозка", "Жильё", "Ежедневная оплата", "Можно студентам", "Официально", shifts.SHIFT]


def employer_prices(wrangler: Path = HERE.parents[1] / "bot" / "wrangler.toml") -> dict | None:
    """Тарифы для страницы «Работодателям» из настроек бота (bot/wrangler.toml), чтобы цены были в одном месте."""
    try:
        env = tomllib.loads(wrangler.read_text("utf-8")).get("vars", {})
        packs = [dict(zip(("count", "price", "days"), map(int, p.strip().split(":"))))
                 for p in str(env.get("PACKS", "")).split(",") if p.strip()]
        return {"post": int(env["POST_PRICE"]), "pro": int(env["BOOST_PRICE"]), "days": int(env["BOOST_DAYS"]),
                "shift_pro": int(env["SHIFT_BOOST_PRICE"]), "packs": packs,
                "instagram": str(env.get("INSTAGRAM", "")).strip()}
    except (OSError, KeyError, ValueError, tomllib.TOMLDecodeError):
        return None


NUMBERS_FRESH = timedelta(days=2)


# Порядок в списках (пункт 4 от 21.12): «Срочно» первыми, дальше по свежести с поправкой на то, ответит ли
# работодатель. Пост без прямого контакта (только ссылка на пост, OLX) смотрится на сутки старше, hh.kz — на двое:
# там откликаются только с аккаунтом hh, а к нему уходило 45% всех переходов при ответах в разы реже. Работодатель,
# который открывал профили из откликов или приглашал, смотрится на сутки моложе. Ни одна вакансия не пропадает,
# меняется только место в списке
RANK_NO_DIRECT = timedelta(days=1)
RANK_HH = timedelta(days=2)
RANK_RESPONSIVE = timedelta(days=1)
RESPONSIVE_FRESH = timedelta(days=3)
DIRECT_CONTACTS = {"whatsapp", "phone", "telegram"}


def responsive_ids(data_dir: Path, now: datetime) -> set[str]:
    """Вакансии отвечающих работодателей (data/responsive.json, vacante.crm_sync). Старше трёх суток — не верим:
    сервер давно не отвечал, и порядок идёт просто по свежести и контактам."""
    try:
        raw = json.loads((data_dir / "responsive.json").read_text("utf-8"))
        if now - datetime.fromisoformat(raw["updated_at"]) > RESPONSIVE_FRESH:
            return set()
        return {str(v) for v in raw["vacancies"]}
    except (OSError, ValueError, KeyError, TypeError):
        return set()


def rank_key(v: Vacancy, now: datetime, responsive: set[str]) -> tuple[bool, datetime]:
    """Ключ сортировки списков: (не «Срочно», «как будто опубликована»). Меньше — выше."""
    at = datetime.fromisoformat(v.posted_at)
    if v.source == "hh":
        at -= RANK_HH
    elif v.source != "bot" and not v.shift_date and not DIRECT_CONTACTS & set(v.contact):
        at -= RANK_NO_DIRECT
    if v.id in responsive:
        at += RANK_RESPONSIVE
    return (not v.is_top(now), -at.timestamp())


def employer_numbers(data_dir: Path, vacancies: int, now: datetime) -> dict | None:
    """Живые цифры для «Работодателям» (разбор UX 14.12): вакансий на сайте сейчас и с сервера (data/numbers.json,
    vacante.crm_sync) переходы к работодателям за 7 дней, прямые контакты, анкеты соискателей. Подписчики подборок
    в боте — из bot.json. Цифры сервера старше двух суток не показываем: значит, он давно не отвечал."""
    try:
        raw = json.loads((data_dir / "numbers.json").read_text("utf-8"))
        fresh = now - datetime.fromisoformat(raw["updated_at"]) <= NUMBERS_FRESH
        server = {k: int(raw[k]) for k in ("clicks", "direct", "reached", "profiles")} if fresh else None
    except (OSError, ValueError, KeyError, TypeError):
        server = None
    if not server or not server["clicks"]:
        return None
    try:
        bot = json.loads((data_dir / "bot.json").read_text("utf-8"))
        subscribers = sum(int(c.get("active") or 0) for c in bot.get("subscribers", []))
    except (OSError, ValueError, TypeError, AttributeError):
        subscribers = 0
    return {"vacancies": vacancies, "subscribers": subscribers, **server}


# Реквизиты исполнителя для публичной оферты: пустые поля страница не показывает
COMPANY_DEFAULTS = {"name": "ТОО «Vacante»", "name_kk": "«Vacante» ЖШС", "email": "vacante.kz@gmail.com",
                    "telegram": "@vacantekz_bot"}
# Редакция оферты: меняйте дату вместе с текстом vacante/site/templates/oferta.html
OFERTA_EDITION = date(2026, 12, 1)
MONTHS_RU = ("января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября",
             "ноября", "декабря")
MONTHS_KK = ("қаңтардағы", "ақпандағы", "наурыздағы", "сәуірдегі", "мамырдағы", "маусымдағы", "шілдедегі",
             "тамыздағы", "қыркүйектегі", "қазандағы", "қарашадағы", "желтоқсандағы")


def company_details(path: Path = HERE.parents[1] / "config" / "company.yaml") -> dict:
    """Реквизиты для оферты из config/company.yaml; без файла — только название и контакты."""
    try:
        found = yaml.safe_load(path.read_text("utf-8")) or {}
    except (OSError, yaml.YAMLError):
        found = {}
    details = {k: str(v).strip() for k, v in found.items() if v is not None}
    return {**COMPANY_DEFAULTS, **{k: v for k, v in details.items() if v}}


def telegram_channels(data_dir: Path) -> dict[str, str]:
    """Работающие свои каналы vacante по городам: кнопка подписки на страницах города."""
    return channels.links(data_dir)

# Ссылки «Ещё вакансии» на поиск hh.kz и рубрику «Работа» OLX: переход на их сайт ко всем вакансиям города
# (часть вакансий hh и OLX мы и сами собираем: vacante/sources/hh.py и olx.py).
# Коды городов hh из справочника api.hh.ru/areas/40, адреса городов OLX из olx.kz/sitemap-locations.xml;
# для остальных городов ссылка ведёт на весь Казахстан.
HH_AREAS = {"almaty": 160, "astana": 159, "aktobe": 154, "atyrau": 153, "semey": 185, "ust-kamenogorsk": 194,
            "taraz": 187}
OLX_CITIES = {"astana": "astana", "atyrau": "atyrau", "aktau": "aktau_5633", "kostanay": "kostanay",
              "petropavlovsk": "petropavlovsk"}
# Запрос в поиск hh.kz для сферы (синтаксис hh: OR между словами)
HH_QUERIES = {"horeca": "официант OR повар OR бармен OR бариста", "retail": "продавец OR кассир",
              "warehouse": "кладовщик OR грузчик OR комплектовщик", "delivery": "курьер OR водитель",
              "service": "уборщица OR горничная OR мойщик", "construction": "разнорабочий OR строитель",
              "callcenter": "оператор колл-центра"}
FEED_SIZE = 300
# Сколько карточек в самой странице списка. Остальные лежат рядом в cards.json и подгружаются,
# когда человек ищет, фильтрует или жмёт «Показать ещё»: страница города с тысячами карточек
# весила мегабайты, телефон её долго открывал, а Google не дочитывал.
PAGE_SIZE = 50
# Страница профессии в городе («Официант: вакансии в Алматы») появляется от стольких вакансий
PROFESSION_MIN = 3
# Слишком общие названия, по ним страницу не делаем
PROFESSION_SKIP = {"Сотрудник", "Рабочий", "Оператор"}
# Страница «Зарплаты» (/zarplaty/): медианы по профессиям для СМИ, ChatGPT и тех, кто сравнивает предложения.
# По всей стране (в месяц и за смену) профессия попадает в таблицу от SALARY_COUNTRY_MIN вакансий с такой оплатой,
# в городе от пяти (pay_stats); город получает свою таблицу, когда в ней набирается SALARY_CITY_ROWS профессий
SALARY_PATH = "zarplaty"
SALARY_COUNTRY_MIN = 10
SALARY_CITY_ROWS = 3
# Похожих вакансий внизу страницы вакансии
SIMILAR = 6
# Текст объявления без работодателя, с которого оно идёт в Google Jobs как «confidential» (job_posting_ld)
CONFIDENTIAL_TEXT = 200
# Что показываем Google (декабрь 2026). С 11 ноября Google почти перестал заходить на сайт и держит в индексе около
# пятой части страниц карты сайта; 70 из 71 проверенной вакансии из каналов он не открывал ни разу. 60% карты сайта
# были страницами вакансий hh: короткий (~300 знаков) кусок объявления, которое Google и так знает с hh.kz, и ещё
# сотни списков на 3–9 вакансий. Такие страницы тянут вниз оценку всего сайта и съедают его скромный обход.
# Людям и остальным поисковикам (Bing, а через него ChatGPT) они по-прежнему открыты: закрываем их только от
# Google (<meta name="googlebot" content="noindex, follow">) и не кладём в sitemap.xml, который читает Google.
# Полная карта для IndexNow — sitemap-all.xml.
GOOGLE_HH = False
# Сфера, профессия или смены в городе идут в Google, когда в списке столько вакансий или больше
GOOGLE_LIST_MIN = 10
# Область города для адреса в разметке JobPosting (addressRegion): Search Console просит её у каждой вакансии.
# Алматы, Астана и Шымкент — города республиканского значения, сами себе регион. Семей с 2022 года центр
# Абайской области, Талдыкорган — Жетысуской
REGIONS = {"almaty": "Алматы", "astana": "Астана", "shymkent": "Шымкент", "karaganda": "Карагандинская область",
           "aktobe": "Актюбинская область", "atyrau": "Атырауская область", "aktau": "Мангистауская область",
           "pavlodar": "Павлодарская область", "ust-kamenogorsk": "Восточно-Казахстанская область",
           "semey": "Абайская область", "kostanay": "Костанайская область", "uralsk": "Западно-Казахстанская область",
           "taraz": "Жамбылская область", "turkestan": "Туркестанская область",
           "petropavlovsk": "Северо-Казахстанская область", "kyzylorda": "Кызылординская область",
           "kokshetau": "Акмолинская область", "taldykorgan": "Жетысуская область"}
# Общий почтовый индекс города (postalCode в той же разметке): индекс отделения по адресу вакансии из текста
# не узнать, а общий город называет верно
POSTAL_CODES = {"almaty": "050000", "astana": "010000", "shymkent": "160000", "karaganda": "100000",
                "aktobe": "030000", "atyrau": "060000", "aktau": "130000", "pavlodar": "140000",
                "ust-kamenogorsk": "070000", "semey": "071400", "kostanay": "110000", "uralsk": "090000",
                "taraz": "080000", "turkestan": "161200", "petropavlovsk": "150000", "kyzylorda": "120000",
                "kokshetau": "020000", "taldykorgan": "040000"}
# График «5/2», «2/2», «6/1», «1/2»: постоянная работа по графику. «15/15» и «30/30» — вахта, ей тип не ставим
_WORK_DAYS = re.compile(r"(?<![\d/])[1-7]/[1-7](?![\d/])")
_WORK_HOURS = re.compile(r"(\d{1,2})\s*час")
# Смена короче стольких часов — неполный день («5/2, 4 часа»)
FULL_DAY_HOURS = 6
# Ключ IndexNow: публичный, лежит файлом в корне сайта (vacante/indexnow.py)
INDEXNOW_KEY = "5f0c2a7e9b3d4c18a6e1f7d2b9c4a3e8"
# Сколько первых символов текста объявления попадает в поиск на странице списка: страница
# содержит все вакансии города, и полный текст каждой сделал бы её слишком тяжёлой для телефона.
SEARCH_TEXT = 300
# Подтверждение сайта в Google Search Console и Яндекс Вебмастере (метатеги) и счётчик
# Яндекс Метрики. Значения публичные, они всё равно видны в коде страницы.
SITE_TAGS = {"google_verification": "GQjMSgo5pc-ADt2n0s-GBlVU9kMnuA9jWIZo2WQAejA",
             "yandex_verification": "5e4790f22ea3db3f", "metrika_id": "113822258"}
_MAP_WORTHY = MAP_WORTHY
# Подложка карты вакансий (static/map.js): стандартные растровые тайлы OpenStreetMap. Бесплатно и без ключа, по правилам
# operations.osmfoundation.org/policies/tiles: подпись «© OpenStreetMap» на самой карте, только те тайлы, что человек
# смотрит (без скачивания впрок), Referer браузера не прячем. Адрес здесь, а не в скрипте: если OSM попросит уйти,
# меняем одну строку на другой источник тайлов
MAP_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
# «Рядом ещё N вакансий» на странице вакансии: в этом радиусе от её точки, км
NEARBY_KM = 1.0


def money(value: int) -> str:
    return f"{value:,}".replace(",", " ")


def _range(lo: int | None, hi: int | None, unit: str, lang: str) -> str:
    """«от 200 000 ₸/мес» по-русски, «200 000 ₸/ай бастап» по-казахски."""
    if lo is not None and lo == hi:
        return f"{money(lo)} {unit}"  # hh пишет «19 000 – 19 000»
    if lo is not None and hi is not None:
        return f"{money(lo)} – {money(hi)} {unit}"
    if lang == "kk":
        return f"{money(lo)} {unit} бастап" if lo is not None else f"{money(hi)} {unit} дейін"
    return f"от {money(lo)} {unit}" if lo is not None else f"до {money(hi)} {unit}"


def salary_label(v: Vacancy, lang: str = "ru") -> str | None:
    if v.salary_min is None and v.salary_max is None:
        return None
    return _range(v.salary_min, v.salary_max, f"₸/{i18n.PERIOD[lang][v.salary_period]}", lang)


def monthly_pay(v: Vacancy) -> int | None:
    top = v.salary_max or v.salary_min
    return top * PER_MONTH[v.salary_period] if top else None


def sort_pay(v: Vacancy) -> int | None:
    """По чему сортирует «По зарплате»: нижняя граница в месяц. По верхней первыми шли продажи
    «500 000 – 5 000 000 ₸» с процентом, а это не то, что человек получит наверняка."""
    low = v.salary_min or v.salary_max
    return low * PER_MONTH[v.salary_period] if low else None


def monthly_label(v: Vacancy, lang: str = "ru") -> str | None:
    """Оплата за смену или час в пересчёте на месяц, чтобы сравнивать с месячными: «≈ 264 000 ₸/мес»."""
    if v.salary_period in (None, "month") or (v.salary_min is None and v.salary_max is None):
        return None
    k = PER_MONTH[v.salary_period]
    lo = v.salary_min * k if v.salary_min is not None else None
    hi = v.salary_max * k if v.salary_max is not None else None
    return "≈ " + _range(lo, hi, f"₸/{i18n.PERIOD[lang]['month']}", lang)


def search_text(v: Vacancy, lang: str = "ru") -> str:
    """По чему ищет строка поиска на странице списка: должность, заведение, условия и начало текста.
    На казахской версии ещё казахское название и условия: ищут и «даяшы», и «официант».
    Должность отделена « | »: слова для исправления опечаток (static/typos.js) берутся только из должностей,
    иначе «сиделка» в городе без сиделок исправляется на «сделка» из текста объявления."""
    titles = [v.title, i18n.title(v, lang)] if lang == "kk" else [v.title]
    rest = [" ".join(i18n.perk(p, lang) for p in v.perks)] if lang == "kk" else []
    parts = [*rest, v.employer or "", v.schedule or "", v.address or "", " ".join(v.perks), v.text[:SEARCH_TEXT]]
    return (" ".join(titles) + " | " + " ".join(parts)).lower()


def plural(n: int, one: str, few: str, many: str, lang: str = "ru") -> str:
    if lang == "kk":
        return i18n.UI.get(one, one)  # по-казахски после числа единственное число: «5 вакансия»
    if n % 10 == 1 and n % 100 != 11:
        return one
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return few
    return many


def twogis_url(v: Vacancy) -> str | None:
    """Поиск адреса в 2ГИС, чтобы сразу понять, где это. Только для адресов с домом или ТЦ."""
    city = venue_store.TWOGIS_CITIES.get(v.city or "")
    if not city or not v.address or not _MAP_WORTHY.search(v.address):
        return None
    query = re.sub(r"\s*\([^)]*\)?|…", "", v.address).strip(" ,")
    return f"https://2gis.kz/{city}/search/{quote(query)}"


def bot_item(v: Vacancy, base_url: str, campaign: str) -> str:
    """Вакансия в подборке бота (HTML-разметка Telegram). Её же бот берёт из feed.json для первых примеров.
    campaign — в каком сообщении она стоит (launch.utm): sub, morning или examples."""
    e = html.escape
    page = launch.utm(f"{base_url}/v/{v.id}/", "bot", campaign, v.city)
    lines = [f'<b><a href="{e(page)}">{e(v.title)}</a></b>' + (f" · {e(v.employer)}" if v.employer else "")]
    facts = [f"💰 {e(s)}" for s in [salary_label(v)] if s] + ([f"🕒 {e(v.schedule)}"] if v.schedule else [])
    if facts:
        lines.append(" · ".join(facts))
    lines.append(f"📍 {e(city_name(v.city))}" + (f", {e(v.address)}" if v.address else ""))
    # Одна ссылка отклика: окно отклика в приложении, откуда человек пишет работодателю с профилем.
    # У вакансий от работодателей и смен свой отклик через бота, им ссылка не нужна
    if url := launch.apply_link(v, "bot"):
        lines.append(f'<a href="{e(url)}">✉️ Откликнуться</a>')
    return "\n".join(lines)


# Подписи кнопок отклика на карточке сайта (переводятся в шаблоне)
REPLY_LABELS = {"whatsapp": "💬 Написать в WhatsApp", "phone": "📞 Позвонить", "telegram": "✈️ Написать в Telegram",
                "apply": "Откликнуться в приложении"}


def app_replies(v: Vacancy) -> list[tuple[str, str, str | None]]:
    """Кнопки отклика через приложение для карточки сайта: [(подпись, ссылка, вид нажатия для счётчика)].
    Вид «app» у кнопки в мини-приложение (static/via.js). У прямых кнопок связи вида нет: их нажатия сервер
    считает сам, на переходе /go/."""
    return [(REPLY_LABELS[kind], url, "app" if kind == "apply" else None)
            for kind, url in launch.reply_buttons(v, "web")]


def age_label(posted_at: str, now: datetime, lang: str = "ru") -> str:
    days = (now.date() - datetime.fromisoformat(posted_at).date()).days
    if days <= 0:
        return i18n.t(lang, "сегодня")
    if days == 1:
        return i18n.t(lang, "вчера")
    return i18n.t(lang, "{days} дн. назад", days=days)


def more_links(city: str | None, category: str | None = None) -> list[tuple[str, str]]:
    """Куда ещё посмотреть вакансии этого города: [(название, адрес)]."""
    hh = f"https://hh.kz/search/vacancy?area={HH_AREAS.get(city or '', 40)}"
    if category in HH_QUERIES:
        hh += "&text=" + quote(HH_QUERIES[category])
    olx = "https://www.olx.kz/rabota/" + (f"{OLX_CITIES[city]}/" if city in OLX_CITIES else "")
    return [("hh.kz", hh), ("OLX", olx)]


def city_name(slug: str | None, lang: str = "ru") -> str:
    if lang == "kk":
        return i18n.CITIES_KK.get(slug or "", "Қазақстан")
    return CITIES[slug][0] if slug in CITIES else "Казахстан"


def category_name(cat: str, lang: str = "ru") -> str:
    return i18n.CATEGORIES_KK[cat] if lang == "kk" else CATEGORIES[cat]


def _env(lang: str = "ru") -> Environment:
    """Шаблоны для одного языка: все подписи, города, сферы и зарплаты выходят на нём."""
    env = Environment(
        loader=FileSystemLoader(HERE / "templates"),
        autoescape=select_autoescape(["html", "xml"]),
        trim_blocks=True,
        lstrip_blocks=True,
    )
    env.globals.update(city_name=lambda slug: city_name(slug, lang), city_in=lambda slug: city_in(slug, lang),
                       cat_name=lambda c: category_name(c, lang),
                       salary_label=lambda v: salary_label(v, lang), twogis_url=twogis_url,
                       app_replies=app_replies, profile_link=lambda v: launch.profile_link(v, "web"),
                       monthly_pay=monthly_pay, sort_pay=sort_pay, monthly_label=lambda v: monthly_label(v, lang),
                       search_text=lambda v: search_text(v, lang), money=money, perks_of=shifts.perks,
                       shift_day=lambda v: shifts.day_label(v.shift_date, lang),
                       SHIFTS=shifts.SLUG, SOON=shifts.SOON, BOT_USERNAME=BOT_USERNAME, shift_post_url=f"https://t.me/{BOT_USERNAME}?start=smena_site",
                       FILTER_PERKS=FILTER_PERKS, PAGE_SIZE=PAGE_SIZE, employer_url=POST_URL, instagram_url=instagram_url,
                       # С казахских страниц форма открывается на казахском (?lang=kk), раньше всегда была русской
                       form_url=FORM_URL.replace("?tab=post&", "?tab=post&lang=kk&") if lang == "kk" else FORM_URL,
                       site_name=site_name, more_links=more_links, initial=initial, lang=lang, LANGS=i18n.LANGS,
                       LANG_NAME=i18n.LANG_NAME, t=lambda text, **kw: i18n.t(lang, text, **kw),
                       title=lambda v: i18n.title(v, lang), perk=lambda p: i18n.perk(p, lang),
                       # Сервер, куда static/via.js отправляет нажатия на кнопки отклика
                       api_url=launch.GO_URL, MAP_TILES=MAP_TILES,
                       # Центры городов: на карте города остальные города стоят метками со ссылкой на их карту
                       CITY_CENTRES=CENTRES)
    env.filters["plural"] = lambda n, *forms: plural(n, *forms, lang=lang)
    env.filters["tenge"] = lambda n: f"{money(n)} ₸"
    env.filters["num"] = money
    env.filters["iconize"] = iconize
    env.filters["toc"] = toc
    env.globals["icon"] = icon
    return env


def lang_path(lang: str, path: str) -> str:
    """Путь страницы на языке: «almaty/horeca» → «kk/almaty/horeca», главная «» → «kk»."""
    return "/".join(p for p in (i18n.PREFIX[lang], path) if p)


# Фон заглушки вместо аватара, когда сфера неизвестна: на всех белая буква не ниже 4.5:1
INITIAL_COLORS = ["#4F6FA3", "#3E7D70", "#9E5F45", "#7A5BA3", "#7D6630", "#4C7A49", "#A24A68", "#5A6E7D"]


def initial(name: str, category: str | None = None) -> tuple[str, str]:
    """Заглушка аватара: первая буква названия (без кавычек и «ТОО») и цвет. Цвет — сферы вакансии, как в
    приложении (--cat-* в дизайн-системе), без сферы — постоянный для этого названия."""
    clean = venue_store.key(name, None).split(":", 1)[1]
    letter = next((c for c in clean if c.isalnum()), "•").upper()
    if category in CATEGORIES:
        return letter, f"var(--cat-{category})"
    return letter, INITIAL_COLORS[zlib.crc32(clean.encode()) % len(INITIAL_COLORS)]


# Значки вместо эмодзи (design-system/vacante/MASTER.md): эмодзи выглядят по-разному на каждом телефоне и не
# красятся в цвет текста. Линии 24×24 в стиле Lucide (лицензия ISC), цвет — currentColor
ICONS = {
    "flame": '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 '
             '3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3.4.3 1.6 1.4 2.9 2.5 2.9z"/>',
    "zap": '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    "map": '<path d="M14.1 5.1 9.9 3a2 2 0 0 0-1.8 0L3.6 5.3A1 1 0 0 0 3 6.2v13.2a1 1 0 0 0 1.4.9l3.7-1.9a2 2 0 0 1 '
           '1.8 0l4.2 2.1a2 2 0 0 0 1.8 0l4.5-2.3a1 1 0 0 0 .6-.9V4.6a1 1 0 0 0-1.4-.9l-3.7 1.9a2 2 0 0 1-1.8 0z"/>'
           '<path d="M15 5.8v15M9 3.2v15"/>',
    "pin": '<path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0"/>'
           '<circle cx="12" cy="10" r="3"/>',
    "phone": '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 '
             '4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3'
             'a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
    "chat": '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/>',
    "send": '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    "user": '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    "clipboard": '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6'
                 'a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
    "star": '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
    "plus": '<path d="M12 5v14M5 12h14"/>',
    "key": '<path d="M2.6 18.4A2 2 0 0 0 2 19.8V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1'
           'a1 1 0 0 1 1-1h.2a2 2 0 0 0 1.4-.6l.8-.8a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r="1"/>',
    "shield": '<path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 '
              '6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    "check": '<path d="M20 6 9 17l-5-5"/>',
    "minus": '<path d="M5 12h14"/>',
    "pencil": '<path d="M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8l-1.3 4.4a.5.5 0 0 0 .6.6l4.4-1.3'
              'a2 2 0 0 0 .8-.5z"/><path d="m15 5 4 4"/>',
    "eye": '<path d="M2.1 12.3a1 1 0 0 1 0-.7 10.8 10.8 0 0 1 19.8 0 1 1 0 0 1 0 .7 10.8 10.8 0 0 1-19.8 0"/>'
           '<circle cx="12" cy="12" r="3"/>',
    "card": '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
}
# Эмодзи в начале подписи → значок. Подписи с эмодзи остаются в переводах и в боте, где эмодзи уместны
EMOJI_ICONS = {"🔥": "flame", "⚡": "zap", "🗺": "map", "📍": "pin", "📞": "phone", "💬": "chat", "✈️": "send",
               "👤": "user", "📋": "clipboard", "★": "star", "＋": "plus",
               "🔑": "key"}


def icon(name: str) -> Markup:
    return Markup(f'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">{ICONS[name]}</svg>')


def iconize(label: str) -> Markup:
    """«🔥 Срочно» → значок огня и «Срочно». Подпись без эмодзи в начале остаётся как есть (экранированной)."""
    for emoji, name in EMOJI_ICONS.items():
        if label.startswith(emoji):
            return icon(name) + " " + escape(label[len(emoji):].lstrip("\ufe0f").lstrip())
    return escape(label)


def toc(body: str, label: str) -> Markup:
    """Оглавление длинного текста (оферта, политика): у каждого <h2> якорь p1, p2…, перед первым — ряд ссылок на
    разделы, чтобы работодатель с вопросом про возврат сразу нашёл пункт. Меньше трёх разделов — без оглавления."""
    heads: list[str] = []

    def anchor(m: re.Match) -> str:
        heads.append(m.group(1))
        return f'<h2 id="p{len(heads)}">{m.group(1)}</h2>'

    body = re.sub(r"<h2>(.*?)</h2>", anchor, str(body))
    if len(heads) < 3:
        return Markup(body)
    links = "".join(f'<li><a href="#p{n}">{re.sub(r"<[^>]+>", "", h)}</a></li>' for n, h in enumerate(heads, 1))
    nav = f'<nav class="toc" aria-label="{escape(label)}"><p>{escape(label)}</p><ul>{links}</ul></nav>\n'
    first = body.index('<h2 id="p1">')
    return Markup(body[:first] + nav + body[first:])


def instagram_url(venue: dict | None) -> str | None:
    return f"https://www.instagram.com/{venue['instagram']}/" if venue and venue.get("instagram") else None


def site_name(url: str) -> str:
    """«https://www.dinofest.kz/» → «dinofest.kz», «https://taplink.cc/dinofest» → «taplink.cc/dinofest»."""
    parts = urlparse(url)
    return (parts.netloc.removeprefix("www.") + parts.path).rstrip("/")


_TRANSLIT = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяәғқңөұүһі",
                     ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s",
                      "t", "u", "f", "h", "c", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya", "a", "g", "k", "n",
                      "o", "u", "u", "h", "i"]))


def slugify(text: str) -> str:
    """«Оператор колл-центра» → «operator-koll-centra»: адрес страницы профессии латиницей."""
    out = "".join(_TRANSLIT.get(c, c) for c in text.lower())
    return re.sub(r"[^a-z0-9]+", "-", out).strip("-")


# Профессии для страниц «Официант: вакансии в Алматы»: должности, которые знает разбор (у них есть казахский перевод)
PROFESSIONS = {slugify(name): name for name in i18n.TITLES_KK if name not in PROFESSION_SKIP}


def professions_of(v: Vacancy) -> list[str]:
    """Слаги профессий вакансии: «Повар холодного цеха» попадает и к поварам, «Продавец-кассир» и к продавцам."""
    parts = [p.strip().lower() for p in v.title.split(",")]
    found = []
    for slug, name in PROFESSIONS.items():
        low = name.lower()
        if any(p == low or p.startswith(low + " ") or p.startswith(low + "-") for p in parts):
            found.append(slug)
    return found


def profession_heading(slug: str, city: str, lang: str) -> str:
    """«Официант: вакансии в Алматы» / «Даяшы: Алматыдағы жұмыс»."""
    name = PROFESSIONS[slug]
    if lang == "kk":
        return f"{i18n.TITLES_KK[name]}: {city_heading(city, lang)}"
    return f"{name}: вакансии в {_locative(city)}"


def valid_through(v: Vacancy) -> datetime:
    """До какого времени страница вакансии будет на сайте: срок хранения от публикации (store.expire),
    оплаченное «🔥 Срочно» держит её дольше, а смена на конкретный день уходит, когда этот день прошёл."""
    until = datetime.fromisoformat(v.posted_at) + timedelta(days=days_on_site(v))
    if v.top_until:
        until = max(until, datetime.fromisoformat(v.top_until))
    if v.shift_date:
        until = min(until, datetime.combine(date.fromisoformat(v.shift_date) + timedelta(days=1), time.min, LOCAL))
    return until


def employment_type(v: Vacancy) -> str | None:
    """Тип занятости для Google Jobs, только когда он ясен. Смена на конкретный день — TEMPORARY, «подработка» —
    PART_TIME. Дальше по графику: «5/2», «2/2», «6/1» и т. п. — FULL_TIME, а при смене короче FULL_DAY_HOURS часов
    («5/2, 4 часа») — PART_TIME. Оплата за смену или час сама по себе ничего не говорит: у многих таких вакансий
    график 2/2 или 5/2, и это обычная постоянная работа. Вахта, «свободный» и «по договорённости» — без типа."""
    kind = shifts.kind(v)
    if kind in ("slot", "part"):
        return {"slot": "TEMPORARY", "part": "PART_TIME"}[kind]
    schedule = (v.schedule or "").lower()
    if "вахт" in schedule or not _WORK_DAYS.search(schedule):
        return None
    hours = [int(h) for h in _WORK_HOURS.findall(schedule)]
    return "PART_TIME" if hours and max(hours) < FULL_DAY_HOURS else "FULL_TIME"


def salary_value(v: Vacancy) -> dict | None:
    """Зарплата для baseSalary.value. Вилка — minValue и maxValue, одно число («250 000», «от 250 000») — value:
    Google Jobs показывает его как сумму и не жалуется на пустой maxValue. «До 300 000» остаётся maxValue:
    выдавать верх вилки за саму зарплату было бы неправдой."""
    if not (v.salary_min or v.salary_max):
        return None
    value: dict = {"@type": "QuantitativeValue", "unitText": {"month": "MONTH", "day": "DAY", "hour": "HOUR"}[v.salary_period]}
    if v.salary_min and v.salary_max and v.salary_min != v.salary_max:
        value.update(minValue=v.salary_min, maxValue=v.salary_max)
    elif v.salary_min:
        value["value"] = v.salary_min
    else:
        value["maxValue"] = v.salary_max
    return value


def job_posting_ld(v: Vacancy, base_url: str, venue: dict | None = None) -> str | None:
    """Разметка JobPosting для Google Jobs. Google требует работодателя; если он не назван, Google разрешает
    «confidential», но такое объявление размечаем, только когда в нём есть суть: город, зарплата и текст
    не короче CONFIDENTIAL_TEXT знаков. Короткие посты без работодателя и зарплаты в Google Jobs не нужны."""
    if not v.employer and not (v.city and (v.salary_min or v.salary_max) and len(v.text) >= CONFIDENTIAL_TEXT):
        return None
    posted = datetime.fromisoformat(v.posted_at)
    address = {"@type": "PostalAddress", "addressLocality": city_name(v.city), "addressCountry": "KZ"}
    if v.city in REGIONS:
        address["addressRegion"] = REGIONS[v.city]
    if v.city in POSTAL_CODES:
        address["postalCode"] = POSTAL_CODES[v.city]
    if v.address:
        address["streetAddress"] = v.address
    place: dict = {"@type": "Place", "address": address}
    if v.lat is not None and v.lon is not None and not v.approx:
        place["geo"] = {"@type": "GeoCoordinates", "latitude": v.lat, "longitude": v.lon}
    data = {
        "@context": "https://schema.org/",
        "@type": "JobPosting",
        "title": v.title,
        # Описание в HTML: текст экранируем, переносы строк — <br>
        "description": html.escape(v.text).replace("\n", "<br>"),
        "identifier": {"@type": "PropertyValue", "name": "vacante.kz", "value": v.id},
        "datePosted": posted.date().isoformat(),
        # Не дольше, чем живёт страница: иначе Google считает объявление открытым, а по ссылке уже 404
        "validThrough": valid_through(v).isoformat(),
        "hiringOrganization": {"@type": "Organization", "name": v.employer or "confidential"},
        "jobLocation": place,
        "url": f"{base_url}/v/{v.id}/",
    }
    if v.schedule:
        data["workHours"] = v.schedule
    if employment := employment_type(v):
        data["employmentType"] = employment
    if venue and venue.get("avatar"):
        data["hiringOrganization"]["logo"] = f"{base_url}/{venue_store.AVATARS}/{venue['avatar']}"
    if same := [u for u in (instagram_url(venue), venue and venue.get("website")) if u]:
        data["hiringOrganization"]["sameAs"] = same[0] if len(same) == 1 else same
    if value := salary_value(v):
        data["baseSalary"] = {"@type": "MonetaryAmount", "currency": "KZT", "value": value}
    return ld_json(data)


# data-поля карточки нужны странице, только когда карточки лежат в самом HTML; в cards.json они в отдельных полях
_DATA_ATTRS = re.compile(r' data-[a-z]+="[^"]*"')


def pay_of(v: Vacancy, period: str = "month") -> int | None:
    """Оплата вакансии одним числом, середина вилки, если она названа за period; иначе None."""
    if v.salary_period != period or not (v.salary_min or v.salary_max):
        return None
    return ((v.salary_min or v.salary_max) + (v.salary_max or v.salary_min)) // 2


def pay_stats(items: list[Vacancy], period: str = "month") -> tuple[int, int, int, int] | None:
    """Свои данные о зарплатах для страницы списка: (сколько вакансий, медиана, нижняя и верхняя четверть)
    в тенге в месяц. Только вакансии с месячной оплатой: смены и часы в пересчёте исказили бы картину.
    period="day" — то же по вакансиям с оплатой за смену, в тенге за смену (раздел «Подработка и смены»)."""
    pays = sorted(pay for pay in (pay_of(v, period) for v in items) if pay)
    if len(pays) < 5:
        return None
    digits = -3 if period == "month" else -2  # месячные суммы округляем до тысяч, оплату за смену до сотен
    pick = lambda share: round(pays[min(len(pays) - 1, int(len(pays) * share))], digits)  # noqa: E731
    return len(pays), pick(0.5), pick(0.25), pick(0.75)


def pay_level(pay: int, median: int) -> str:
    """Зарплата вакансии рядом с медианой похожих: отличие до 10% в любую сторону — «на уровне»."""
    if pay * 10 > median * 11:
        return "выше медианы"
    if pay * 10 < median * 9:
        return "ниже медианы"
    return "на уровне медианы"


def salary_rows(groups: dict[str, list[Vacancy]], period: str = "month",
                least: int = 5) -> list[tuple[str, int, int, int, int]]:
    """Строки таблицы на странице «Зарплаты»: (слаг профессии, по скольким вакансиям, медиана, нижняя и верхняя
    четверть), от большей медианы к меньшей. Профессия, где вакансий с такой оплатой меньше least, не попадает."""
    rows = [(prof, *stats) for prof, items in groups.items()
            if (stats := pay_stats(items, period)) and stats[0] >= least]
    return sorted(rows, key=lambda r: (-r[2], -r[1], r[0]))


def salary_csv(country: list, cities: list, shift_rows: list) -> str:
    """Те же таблицы одним CSV для тех, кто цитирует данные (BOM, чтобы Excel открыл кириллицу)."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Где", "Профессия", "Оплата", "Вакансий", "Медиана, ₸", "Нижняя четверть, ₸",
                     "Верхняя четверть, ₸"])
    blocks = [("Казахстан", "в месяц", country)] + [(city_name(slug), "в месяц", rows) for slug, rows in cities]
    blocks.append(("Казахстан", "за смену", shift_rows))
    for where, period, rows in blocks:
        for prof, n, median, low, high in rows:
            writer.writerow([where, PROFESSIONS[prof], period, n, median, low, high])
    return "\ufeff" + buf.getvalue()


def salary_date(day: date, lang: str) -> str:
    """Дата данных на странице «Зарплаты»: «7 декабря 2026 года» / «2026 жылғы 7 желтоқсандағы»."""
    if lang == "kk":
        return f"{day.year} жылғы {day.day} {MONTHS_KK[day.month - 1]}"
    return f"{day.day} {MONTHS_RU[day.month - 1]} {day.year} года"


def salary_ld(base_url: str, lang: str, total: int, shift_total: int, day: date) -> str:
    """Разметка Dataset: страница с данными о зарплатах для Google Dataset Search и других, кто ищет данные."""
    if lang == "kk":
        name = "Қазақстандағы жұмысшы мамандықтарының жалақысы"
        about = (f"vacante.kz сайтындағы айлық төлемі бар {total} белсенді вакансия бойынша мамандықтар мен "
                 "қалалардағы жалақы медианасы және төменгі, жоғарғы ширек, ауысым үшін төлемі бар "
                 f"{shift_total} вакансия бойынша ауысым ақысы. Деректер әр сағат сайын жаңарады: Telegram-арналардағы "
                 "және hh.kz сайтындағы хабарландырулар, жұмыс берушілер уәде еткен жалақы.")
    else:
        name = "Зарплаты рабочих профессий в Казахстане"
        about = (f"Медиана, нижняя и верхняя четверть зарплаты по профессиям и городам по {total} активным вакансиям "
                 f"с месячной оплатой на vacante.kz и оплата за смену по {shift_total} вакансиям. Обновляется каждый "
                 "час: объявления из Telegram-каналов и с hh.kz, зарплата, которую обещает работодатель.")
    return ld_json({
        "@context": "https://schema.org", "@type": "Dataset", "name": name, "description": about,
        "url": f"{base_url}/{lang_path(lang, SALARY_PATH)}/", "inLanguage": lang, "isAccessibleForFree": True,
        "dateModified": day.isoformat(), "spatialCoverage": {"@type": "Place", "name": "Казахстан"},
        "creator": {"@type": "Organization", "name": "vacante.kz", "url": base_url + "/"},
        "variableMeasured": ["Медиана зарплаты, ₸ в месяц", "Оплата за смену, ₸"],
        "distribution": [{"@type": "DataDownload", "encodingFormat": "text/csv",
                          "contentUrl": f"{base_url}/{SALARY_PATH}/zarplaty.csv"}],
    })


def fresh_counts(items: list[Vacancy], now: datetime) -> tuple[int, int]:
    """Сколько вакансий списка опубликовано за последние сутки и за три дня."""
    ages = [now - datetime.fromisoformat(v.posted_at) for v in items]
    return sum(age < timedelta(days=1) for age in ages), sum(age < timedelta(days=3) for age in ages)


def fresh_line(day: int, three: int, now: datetime, lang: str) -> str | None:
    """Строка под заголовком списка: когда он собран (время Казахстана) и сколько в нём новых вакансий за сутки
    и за три дня (fresh_counts). Дата числом, а не «сегодня»: страницу читают и из кеша поисковика, спустя дни.
    Новых за три дня нет — строки нет: «0 новых» читателю ничего не говорит."""
    if not three:
        return None
    local = now.astimezone(LOCAL)
    values = {"date": f"{local:%d.%m}", "time": f"{local:%H:%M}", "day": day, "three": three,
              "new": plural(day or three, "новая вакансия", "новые вакансии", "новых вакансий", lang)}
    if not day:
        return i18n.t(lang, "Обновлено {date} в {time}: {three} {new} за три дня.", **values)
    if day == three:
        return i18n.t(lang, "Обновлено {date} в {time}: {day} {new} за сутки.", **values)
    return i18n.t(lang, "Обновлено {date} в {time}: {day} {new} за сутки, {three} за три дня.", **values)


def ld_json(data: dict | list) -> str:
    """JSON-LD для <script>: < > & внутри текста как \\u-коды, тогда ни «</script>», ни «<!--<script>»
    из названия работодателя не сломают страницу (раньше экранировалось только «</»)."""
    text = json.dumps(data, ensure_ascii=False)
    return text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def breadcrumbs_ld(items: list[tuple[str, str]]) -> str:
    """Хлебные крошки для Google: [(название, полный адрес)]."""
    return ld_json({"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i, "name": name, "item": url} for i, (name, url) in enumerate(items, 1)]})


def site_ld(base_url: str, lang: str) -> str:
    """Сайт и организация на главной: название в выдаче и логотип."""
    home = base_url + ("/kk/" if lang == "kk" else "/")
    return ld_json([
        {"@context": "https://schema.org", "@type": "WebSite", "name": "vacante.kz", "url": home,
         "inLanguage": lang},
        {"@context": "https://schema.org", "@type": "Organization", "name": "vacante.kz", "url": base_url + "/",
         "logo": f"{base_url}/static/icon-512.png",
         "sameAs": ["https://t.me/vacantealmaty", "https://t.me/vacanteastana", f"https://t.me/{BOT_USERNAME}"]},
    ])


def map_point(v: Vacancy) -> list:
    """Точка вакансии для карты на странице списка (static/map.js): [широта, долгота, 1 — точка примерная].
    Без точки — пустой список: в cards.json строка просто короче, а на карте вакансии нет."""
    if v.lat is None or v.lon is None:
        return []
    return [round(v.lat, 4), round(v.lon, 4)] + ([1] if v.approx else [])


def nearby_counts(items: list[Vacancy], km: float = NEARBY_KM) -> dict[str, int]:
    """Сколько других вакансий с точкой не дальше km от точки каждой вакансии: строка «Рядом ещё N вакансий» на её
    странице. Примерные точки (середина улицы) не считаем ни с какой стороны: «рядом» с ними ничего не значит.
    Сетка по ~1 км, чтобы не сравнивать каждую вакансию города с каждой."""
    step = km / 111  # градусов широты в km; по долготе клетка уже, поэтому смотрим соседей шире
    grid: dict[tuple[int, int], list[Vacancy]] = defaultdict(list)
    exact = [v for v in items if v.lat is not None and v.lon is not None and not v.approx]
    for v in exact:
        grid[(int(v.lat // step), int(v.lon // step))].append(v)
    counts: dict[str, int] = {}
    for v in exact:
        gy, gx = int(v.lat // step), int(v.lon // step)
        reach = 1 + int(1 / max(0.2, cos(radians(v.lat))))  # клеток по долготе на km
        n = 0
        for dy in (-1, 0, 1):
            for dx in range(-reach, reach + 1):
                for o in grid.get((gy + dy, gx + dx), ()):
                    if o is not v and distance_km((v.lat, v.lon), (o.lat, o.lon)) <= km:
                        n += 1
        counts[v.id] = n
    return counts


def closed_parts(archive: dict[str, dict], live: set[str], written: set[str]) -> dict[int, dict[str, list[str]]]:
    """Архив закрытых вакансий (vacante.closed) частями для страницы 404: {номер части: {id: [название,
    казахское название, если оно другое, город, страница списка]}}. Страница списка — лучшая из тех, что есть
    в этой сборке (written): профессия в городе, иначе сфера в городе, иначе город, иначе пусто.
    Вакансий, которые сейчас на сайте (live), в частях нет."""
    parts: dict[int, dict[str, list[str]]] = defaultdict(dict)
    for key, item in archive.items():
        if key in live:
            continue
        city = item["city"] if item["city"] in CITIES else ""
        named = SimpleNamespace(title=item["title"], title_kk=item.get("title_kk"))  # всё, что нужно названию и профессиям
        places = [f"{city}/{prof}" for prof in professions_of(named)] + [f"{city}/{item['category']}", city]
        title_kk = i18n.title(named, "kk")
        parts[closed.shard(key)][key] = [item["title"], title_kk if title_kk != item["title"] else "", city,
                                         next((p for p in places if p in written), "") if city else ""]
    return parts


DIRECT_ALTS = 3


def direct_alternatives(v: Vacancy, items: list) -> list:
    """На hh.kz откликаются только своим аккаунтом hh. Под его кнопкой — похожие вакансии той же сферы города
    с номером прямо в посте (WhatsApp или телефон), чтобы без аккаунта откликнуться сразу (разбор UX 14.12).
    items — сфера города, как для «Похожих»: Про первыми, дальше новые. «Другое» не сфера: по нему не подбираем."""
    if v.source != "hh" or v.category == "other":
        return []
    direct = [o for o in items if o.id != v.id and o.source == "telegram" and {"whatsapp", "phone"} & set(o.contact)]
    return direct[:DIRECT_ALTS]


MORE_ALTS = 3


def more_alternatives(v: Vacancy, items: list) -> list[tuple[Vacancy, str]]:
    """«Отправить такое же сообщение ещё в похожие» сразу после отклика (пункт 3 от 21.12: из «похожих» за неделю
    откликнулись один раз). Вакансии той же сферы города из каналов с WhatsApp в посте, Про первыми, дальше новые,
    и ссылка /go/…/wa на каждую: одно нажатие — чат с работодателем и тем же готовым текстом. Метка s=more —
    сервер считает такие переходы отдельно. У hh.kz свой список похожих (direct_alternatives), смена на день и
    вакансия от работодателя откликаются иначе. [(вакансия, ссылка)]"""
    if v.source in ("hh", "bot") or v.shift_date or v.category == "other":
        return []
    out = []
    for o in items:
        if o.id == v.id or o.shift_date or "whatsapp" not in o.contact:
            continue
        wa = dict(launch.reply_buttons(o, "more")).get("whatsapp")
        if wa:
            out.append((o, wa))
        if len(out) == MORE_ALTS:
            break
    return out


def similar_of(items: list, i: int, k: int = SIMILAR) -> list:
    """«Похожие» для items[i] из той же сферы города (список от новых к старым): соседи по времени, по два с каждой
    стороны, и два прыжка на треть и две трети списка. Раньше все вакансии ссылались на одни и те же шесть новейших,
    и до старых поисковый робот не доходил: страницы списков показывают только новые карточки. Так на каждую
    вакансию ведут ссылки с соседей, а прыжки укорачивают путь к любой из них."""
    n = len(items)
    if n <= k + 1:
        return [o for j, o in enumerate(items) if j != i]
    near = k - 2
    newer = min(i, near // 2)
    older = min(n - 1 - i, near - newer)
    newer = min(i, near - older)
    picked = list(range(i - newer, i)) + list(range(i + 1, i + 1 + older))
    for step in (n // 3, 2 * n // 3):
        j = (i + step) % n
        while j == i or j in picked:
            j = (j + 1) % n
        picked.append(j)
    return [items[j] for j in picked]


GONE_OPEN = 5


def gone_open(items: list[Vacancy]) -> list[list[str]]:
    """Открытые вакансии для страницы 404 (top.json рядом со страницей списка): по ссылке на закрытую вакансию
    она сразу показывает пять открытых из того же списка, а не только ссылку на него. В декабре 2026 треть
    переходов из ChatGPT на вакансии вела на уже закрытые (ChatGPT помнит вакансии дольше, чем они живут).
    Порядок — как в списке (rank_key: Про первыми, потом свежие, где ответят); смены на день не берём: их берут
    в боте. [[id, название, казахское название или "", работодатель, зарплата, зарплата по-казахски или ""]]"""
    rows = []
    for v in items:
        if v.shift_date:
            continue
        title_kk, pay, pay_kk = i18n.title(v, "kk"), salary_label(v) or "", salary_label(v, "kk") or ""
        rows.append([v.id, v.title, title_kk if title_kk != v.title else "", v.employer or "", pay,
                     pay_kk if pay_kk != pay else ""])
        if len(rows) == GONE_OPEN:
            break
    return rows


def gone_data(root: str) -> str:
    """Данные для скрипта страницы 404: тексты на обоих языках (0 — русский, 1 — казахский) и города в форме «где»;
    под пустым ключом — вся страна, для ссылки на главную. bot — подписка на подборку города в Telegram,
    metrika — номер счётчика для параметра gone (show — показали открытые вакансии, open — открыли одну из них)."""
    texts = ["Вакансия «{title}» в {where} закрыта", "Вакансия «{title}» закрыта", "Похожие вакансии в {where}",
             "Работа в {where}", "Открытые вакансии в {where}", "Получать новые вакансии в Telegram"]
    return ld_json({"root": root, "shards": closed.SHARDS, "bot": BOT_USERNAME, "metrika": SITE_TAGS["metrika_id"],
                    "texts": [[i18n.t(lang, text) for text in texts] for lang in i18n.LANGS],
                    "cities": {slug: [city_in(slug or None, lang) for lang in i18n.LANGS] for slug in ("", *CITIES)}})


def build(data_dir: Path, out: Path, base_url: str = "https://vacante.kz", now: datetime | None = None,
          admin_password: str | None = None) -> int:
    now = now or datetime.now(timezone.utc)
    base_url = base_url.rstrip("/")
    # Оплаченные «🔥 Срочно» первыми во всех списках, дальше по новизне с поправкой на ответ работодателя (rank_key)
    responsive = responsive_ids(data_dir, now)
    vacancies = sorted(load_vacancies(data_dir), key=lambda v: rank_key(v, now, responsive))
    venues = venue_store.load(data_dir)
    tg_channels = telegram_channels(data_dir)
    envs = {lang: _env(lang) for lang in i18n.LANGS}
    # root: путь сайта без домена, чтобы ссылки работали и на vacante.kz, и на <user>.github.io/vacante;
    # home: начало ссылок на страницы этого языка (/kk для казахской версии)
    root = urlparse(base_url).path.rstrip("/")
    # Условия для фильтров сайта: с «Сегодня или завтра» по сегодняшнему дню в Казахстане (vacante.shifts.soon)
    local_today = now.astimezone(LOCAL).date()

    def perks_now(v: Vacancy) -> list[str]:
        return shifts.perks(v, local_today)

    for lang, lang_env in envs.items():
        lang_env.globals.update(age=lambda v, lang=lang: age_label(v.posted_at, now, lang), base_url=base_url,
                                channel_sphere=channels.sphere, perks_of=perks_now,
                                top=lambda v: v.is_top(now), root=root,
                                home=root + (f"/{i18n.PREFIX[lang]}" if i18n.PREFIX[lang] else ""),
                                venue=lambda v: venue_store.lookup(venues, v), **SITE_TAGS)
    env = envs["ru"]

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    shutil.copytree(HERE / "static", out / "static")
    # Браузеры и роботы сами спрашивают /favicon.ico; PNG под этим именем они понимают
    shutil.copyfile(HERE / "static" / "favicon-32.png", out / "favicon.ico")
    if (data_dir / venue_store.AVATARS).is_dir():
        shutil.copytree(data_dir / venue_store.AVATARS, out / venue_store.AVATARS)
    # Пути страниц без языка, дата их изменения, языки, которые идут в sitemap (обычно русская и казахская),
    # и открыта ли страница для Google (GOOGLE_HH, GOOGLE_LIST_MIN)
    pages: list[tuple[str, str, tuple[str, ...], bool]] = []
    today = now.date().isoformat()

    def write(path: str, template: str, lastmod: str = today, ru_only: bool = False, google: bool = True,
              **ctx) -> None:
        """Страница на всех языках: русская по path, казахская по kk/path. В ctx значения или функции от языка.
        ru_only: казахская версия есть для людей, но каноническая у неё русская, и в sitemap идёт только русская.
        google=False: страница закрыта от Google (noindex для googlebot) и есть только в sitemap-all.xml."""
        for lang, lang_env in envs.items():
            full = lang_path(lang, path)
            target = out / full / "index.html" if full else out / "index.html"
            target.parent.mkdir(parents=True, exist_ok=True)
            values = {k: v(lang) if callable(v) else v for k, v in ctx.items()}
            target.write_text(lang_env.get_template(template).render(path=full, page=path, ru_only=ru_only,
                                                                     google_hidden=not google, **values), "utf-8")
        pages.append((path, lastmod, ("ru",) if ru_only else tuple(envs), google))

    card_cache: dict[tuple[str, str], list] = {}

    def card_row(v: Vacancy, lang: str) -> list:
        """Карточка для cards.json: id, готовый HTML без data-полей и поля, по которым фильтрует страница."""
        key = (lang, v.id)
        if key not in card_cache:
            card = _DATA_ATTRS.sub("", envs[lang].get_template("_card.html").render(v=v))
            card_cache[key] = [v.id, card, v.posted_at, monthly_pay(v) or 0, v.category, "|".join(perks_now(v)),
                               search_text(v, lang), *map_point(v)]
        return card_cache[key]

    def write_list(path: str, items: list[Vacancy], shared: str | None = None, **ctx) -> None:
        """Страница списка: первые PAGE_SIZE карточек в HTML, весь список в cards.json.
        Страницы внутри города (сфера, профессия, смены) берут карточки из cards.json города (shared)
        и показывают из него только свои id: так одна карточка не лежит на сайте пять раз."""
        if len(items) <= PAGE_SIZE:
            src, ids = "", ""
        elif shared is not None:
            src = lambda lang: f"{root}/{lang_path(lang, shared)}/cards.json"  # noqa: E731
            ids = " ".join(v.id for v in items)
        else:
            src = lambda lang: f"{root}/{lang_path(lang, path)}/".replace("//", "/") + "cards.json"  # noqa: E731
            ids = ""
            for lang in envs:
                full = lang_path(lang, path)
                (out / full if full else out).mkdir(parents=True, exist_ok=True)
                ((out / full if full else out) / "cards.json").write_text(
                    json.dumps([card_row(v, lang) for v in items], ensure_ascii=False, separators=(",", ":")), "utf-8")
        day, three = fresh_counts(items, now)
        # Главная, города и все смены открыты всегда; списки внутри города — когда в них хватает вакансий
        google = "/" not in path or len(items) >= GOOGLE_LIST_MIN
        if ctx.get("shifts_page"):
            # Сколько в разделе подработки, сменного графика и полной недели (порядок списка, shifts.tier) и
            # сколько можно выйти сегодня–завтра: кнопка фильтра только если такие есть
            tiers = [shifts.tier(v) for v in items]
            ctx.update(shift_tiers=(tiers.count(0) + tiers.count(1), tiers.count(2), tiers.count(3)),
                       soon_count=sum(1 for v in items if shifts.soon(v, local_today)))
        write(path, "list.html", google=google, vacancies=items, total=len(items), cards=src, ids=ids,
              stats=pay_stats(items), shift_stats=pay_stats(items, "day") if ctx.get("shifts_page") else None,
              fresh=lambda lang: fresh_line(day, three, now, lang), **ctx)
        # Открытые вакансии этого списка для страницы 404 закрытой вакансии (gone_open): один файл на оба языка
        if path:
            (out / path / "top.json").write_text(json.dumps(gone_open(items), ensure_ascii=False,
                                                            separators=(",", ":")), "utf-8")

    by_city: dict[str, list[Vacancy]] = defaultdict(list)
    for v in vacancies:
        if v.city:
            by_city[v.city].append(v)
    city_counts = sorted(((slug, len(items)) for slug, items in by_city.items()), key=lambda x: -x[1])
    shift_cities = {slug for slug, items in by_city.items() if any(shifts.is_shift(v) for v in items)}
    # Профессии по городам: {город: {слаг: [вакансии]}}, только где вакансий хватает на страницу
    by_prof: dict[str, dict[str, list[Vacancy]]] = {}
    for slug, items in by_city.items():
        found: dict[str, list[Vacancy]] = defaultdict(list)
        for v in items:
            for prof in professions_of(v):
                found[prof].append(v)
        by_prof[slug] = dict(sorted(((k, vs) for k, vs in found.items() if len(vs) >= PROFESSION_MIN),
                                    key=lambda kv: -len(kv[1])))

    def prof_of(v: Vacancy) -> str | None:
        """Страница профессии этой вакансии, если она есть: для крошек и ссылок."""
        return next((p for p in professions_of(v) if p in by_prof.get(v.city or "", {})), None)

    for lang, lang_env in envs.items():
        lang_env.globals.update(shift_cities=shift_cities, all_cities=city_counts, prof_of=prof_of,
                                prof_name=lambda slug, lang=lang: (i18n.TITLES_KK[PROFESSIONS[slug]] if lang == "kk"
                                                                    else PROFESSIONS[slug]))

    # Фильтры и сортировка работают в браузере по всему списку (cards.json), в HTML только первые карточки
    write_list("", vacancies, heading=lambda lang: city_heading(None, lang),
               city=None, category=None, city_counts=city_counts, category_counts=_category_counts(vacancies),
               channels=tg_channels, ld=lambda lang: site_ld(base_url, lang))

    for slug, items in by_city.items():
        professions = [(p, len(vs)) for p, vs in by_prof[slug].items()]
        write_list(slug, items, heading=lambda lang: city_heading(slug, lang),
                   city=slug, category=None, city_counts=city_counts, category_counts=_category_counts(items),
                   channels=tg_channels, professions=professions)
        by_cat: dict[str, list[Vacancy]] = defaultdict(list)
        for v in items:
            by_cat[v.category].append(v)
        for cat, cat_items in by_cat.items():
            write_list(f"{slug}/{cat}", cat_items, slug,
                       heading=lambda lang: category_heading(cat, slug, lang),
                       city=slug, category=cat, city_counts=city_counts,
                       category_counts=_category_counts(items), channels=tg_channels)
        for prof, prof_items in by_prof[slug].items():
            write_list(f"{slug}/{prof}", prof_items, slug, heading=lambda lang: profession_heading(prof, slug, lang),
                       city=slug, category=None, profession=prof, city_counts=city_counts,
                       category_counts=_category_counts(prof_items), channels=tg_channels, professions=professions)
        # «Подработка и смены в Алматы»: оплата за смену или час, ежедневная оплата, подработка (vacante.shifts)
        shift_items = shifts.ordered([v for v in items if shifts.is_shift(v)])
        if shift_items:
            write_list(f"{slug}/{shifts.SLUG}", shift_items, slug, heading=lambda lang: shifts_heading(slug, lang),
                       city=slug, category=None, shifts_page=True,
                       city_counts=city_counts, category_counts=_category_counts(shift_items), channels=tg_channels)

    all_shifts = shifts.ordered([v for v in vacancies if shifts.is_shift(v)])
    write_list(shifts.SLUG, all_shifts, heading=lambda lang: shifts_heading(None, lang),
               city=None, category=None, shifts_page=True, city_counts=city_counts,
               category_counts=_category_counts(all_shifts), channels=tg_channels)

    # «Зарплаты»: медианы по профессиям по всей стране, по городам и оплата за смену, рядом тот же CSV
    all_prof: dict[str, list[Vacancy]] = defaultdict(list)
    for v in vacancies:
        for prof in professions_of(v):
            all_prof[prof].append(v)
    salary_country = salary_rows(all_prof, least=SALARY_COUNTRY_MIN)
    salary_cities = [(slug, rows) for slug, _ in city_counts
                     if len(rows := salary_rows(by_prof[slug])) >= SALARY_CITY_ROWS]
    salary_shifts = salary_rows(all_prof, "day", least=SALARY_COUNTRY_MIN)
    # Сколько вакансий за таблицами: с месячной оплатой и отдельно с оплатой за смену (их в месячном числе нет)
    salary_total = sum(1 for v in vacancies if pay_of(v))
    salary_shift_total = sum(1 for v in vacancies if pay_of(v, "day"))
    local_day = now.astimezone(LOCAL).date()
    write(SALARY_PATH, "salaries.html", country=salary_country, cities=salary_cities, shift_rows=salary_shifts,
          total=salary_total, shift_total=salary_shift_total, as_of=lambda lang: salary_date(local_day, lang),
          ld=lambda lang: salary_ld(base_url, lang, salary_total, salary_shift_total, local_day))
    (out / SALARY_PATH / "zarplaty.csv").write_text(salary_csv(salary_country, salary_cities, salary_shifts), "utf-8")

    # Политика конфиденциальности: на неё ссылаются подвал сайта и страница приложения в Google Play
    write("privacy", "privacy.html")
    # Как искать вакансии через Claude и ChatGPT: публичная инструкция, её адрес стоит в карточке в каталоге Claude
    write("claude-chatgpt", "assistants.html", assistant_cities=list(CITIES))
    # Страница для работодателей: где выйдет вакансия, как придут отклики, сколько стоит. На неё ведёт кнопка в шапке
    prices = employer_prices()
    write("rabotodatelyam", "employers.html", channels=tg_channels, prices=prices,
          numbers=employer_numbers(data_dir, len(vacancies), now), find_cities=[slug for slug, _ in city_counts])
    # Публичная оферта для работодателей: на неё ссылаются подвал, «Работодателям», шаг оплаты в приложении и в боте
    write("oferta", "oferta.html", lastmod=OFERTA_EDITION.isoformat(), prices=prices, post_days=EMPLOYER_DAYS,
          company=company_details(),
          edition_ru=f"{OFERTA_EDITION.day} {MONTHS_RU[OFERTA_EDITION.month - 1]} {OFERTA_EDITION.year} года",
          edition_kk=f"{OFERTA_EDITION.year} жылғы {OFERTA_EDITION.day} {MONTHS_KK[OFERTA_EDITION.month - 1]}")

    by_city_cat: dict[tuple[str | None, str], list[Vacancy]] = defaultdict(list)
    place_in: dict[str, int] = {}  # место вакансии в списке её сферы города
    for v in vacancies:
        place_in[v.id] = len(by_city_cat[(v.city, v.category)])
        by_city_cat[(v.city, v.category)].append(v)
    # Медиана месячной зарплаты по профессии в городе и по сфере в городе: с ней страница вакансии сравнивает свою
    prof_pay = {(city, prof): pay_stats(items) for city, found in by_prof.items() for prof, items in found.items()}
    cat_pay = {key: pay_stats(items) for key, items in by_city_cat.items()}

    def pay_note(v: Vacancy) -> tuple[str, bool, int, int, str] | None:
        """Строка о медиане на странице вакансии: (страница списка, профессия ли это, по скольким вакансиям медиана,
        сама медиана, где рядом с ней зарплата вакансии). Сравниваем с той же профессией в городе, а где таких
        вакансий с месячной зарплатой меньше пяти — со сферой. «Другое» не сфера: с ним не сравниваем."""
        pay = pay_of(v)
        if not pay or not v.city:
            return None
        prof = next((p for p in professions_of(v) if prof_pay.get((v.city, p))), None)
        stats = prof_pay[(v.city, prof)] if prof else cat_pay[(v.city, v.category)] if v.category != "other" else None
        return (prof or v.category, bool(prof), stats[0], stats[1], pay_level(pay, stats[1])) if stats else None

    nearby = nearby_counts(vacancies)
    for v in vacancies:
        # Разметка для Google Jobs только на русской странице: одна вакансия — одно объявление
        job = job_posting_ld(v, base_url, venue_store.lookup(venues, v))
        similar = similar_of(by_city_cat[(v.city, v.category)], place_in[v.id])
        write(f"v/{v.id}", "vacancy.html", lastmod=v.posted_at[:10], ru_only=True, google=google_vacancy(v, job),
              v=v, similar=similar, channels=tg_channels, direct_alts=direct_alternatives(v, by_city_cat[(v.city, v.category)]),
              more_alts=more_alternatives(v, by_city_cat[(v.city, v.category)]),
              pay_note=pay_note(v), job=lambda lang: job if lang == "ru" else None, nearby=nearby.get(v.id, 0),
              crumbs=lambda lang, v=v: vacancy_crumbs(v, base_url, lang, prof_of(v)))

    # Карточки, склеенные с другой как та же вакансия того же работодателя (store.fold): их старые адреса (посты
    # наших каналов, сообщения работодателям, поиск) ведут на оставшуюся карточку. В sitemap их нет
    written = {path for path, *_ in pages}
    for v in vacancies:
        for old_id in v.merged_ids:
            if f"v/{old_id}" in written or not _SAFE_ID.fullmatch(old_id):
                continue
            for lang in envs:
                target = out / lang_path(lang, f"v/{old_id}") / "index.html"
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(redirect_page(f"{base_url}/v/{v.id}/", f"{root}/{lang_path(lang, f'v/{v.id}')}/"),
                                  "utf-8")

    # Страница 404 и архив закрытых вакансий для неё: по ссылке на ушедшую вакансию она называет её и ведёт к похожим
    parts = closed_parts(closed.load(data_dir), {v.id for v in vacancies}, {path for path, *_ in pages})
    if parts:
        (out / "closed").mkdir()
    for number, rows in parts.items():
        (out / "closed" / f"{number}.json").write_text(
            json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":")), "utf-8")
    (out / "404.html").write_text(env.get_template("404.html").render(path="404", page="404", gone=gone_data(root)),
                                  "utf-8")
    # Свежие вакансии для бота: по ним он показывает первые примеры сразу после подписки. Больше html из этого
    # файла никуда не идёт (bot/src/logic.js, examples), поэтому ссылки в нём помечены как «examples»
    feed = [{"id": v.id, "city": v.city, "category": v.category, "perks": shifts.perks(v), "pay": monthly_pay(v) or 0,
             "html": bot_item(v, base_url, "examples")} for v in vacancies[:FEED_SIZE]]
    # channels: свои каналы по городам (город → @канал или ссылка-приглашение частного), бот пишет работодателю, в каком канале выйдет вакансия
    (out / "feed.json").write_text(json.dumps({"vacancies": feed, "channels": channels.public(data_dir)},
                                              ensure_ascii=False), "utf-8")
    # Лента приложения со свайпами (app/ в репозитории): вакансии по городам
    appfeed.write(out, vacancies, base_url, now, venues)
    # Админка: не в sitemap и закрыта от индексации. Данные только зашифрованные паролем владельца,
    # страница сама спрашивает пароль и расшифровывает их. Без пароля данных нет вовсе.
    (out / "admin").mkdir()
    (out / "admin" / "index.html").write_text(env.get_template("admin.html").render(path="admin", page="admin"),
                                              "utf-8")
    if admin_password:
        for name, box in seal_admin(admin_data(data_dir, vacancies, tg_channels, now), admin_password).items():
            (out / "admin" / name).write_text(json.dumps(box), "utf-8")
    (out / "robots.txt").write_text(robots_txt(base_url, root), "utf-8")
    # sitemap.xml — то, что ждём в индексе Google (его отправляет seo.yml, на него ссылается robots.txt);
    # sitemap-all.xml — все страницы: по ней update.yml находит новые и снятые адреса для IndexNow (Bing и др.)
    sitemap = env.get_template("sitemap.xml")
    (out / "sitemap.xml").write_text(sitemap.render(pages=[p for p in pages if p[3]], lang_path=lang_path), "utf-8")
    (out / "sitemap-all.xml").write_text(sitemap.render(pages=pages, lang_path=lang_path), "utf-8")
    # IndexNow (Bing, Yandex и др.): файл с ключом в корне подтверждает, что адреса присылаем мы (vacante/indexnow.py)
    (out / f"{INDEXNOW_KEY}.txt").write_text(INDEXNOW_KEY, "utf-8")
    if base_url.startswith("https://") and "github.io" not in base_url:
        (out / "CNAME").write_text(base_url.removeprefix("https://") + "\n", "utf-8")
    return len(pages) * len(i18n.LANGS)


_SAFE_ID = re.compile(r"[A-Za-z0-9_-]+")


def redirect_page(canonical: str, href: str) -> str:
    """Страница-переход на другую вакансию: поисковики её не индексируют, браузер сразу уходит по href."""
    canonical, href = html.escape(canonical), html.escape(href)
    return ('<!DOCTYPE html>\n<html lang="ru"><head><meta charset="utf-8"><title>vacante.kz</title>'
            f'<meta name="robots" content="noindex"><link rel="canonical" href="{canonical}">'
            f'<meta http-equiv="refresh" content="0; url={href}"></head>'
            f'<body><a href="{href}">{href}</a></body></html>\n')


def google_vacancy(v: Vacancy, job: str | None) -> bool:
    """Открыта ли страница вакансии для Google: только с разметкой объявления (известен работодатель или текст
    подробный, job_posting_ld) и не копия hh.kz, пока GOOGLE_HH выключен."""
    return job is not None and (GOOGLE_HH or v.source != "hh")


def robots_txt(base_url: str, root: str = "") -> str:
    """robots.txt. Казахские страницы вакансий (/kk/v/…) поисковикам не нужны: текст на них тот же русский,
    каноническая — русская страница, в карте сайта их нет (PR #198). Но списки на казахском ссылаются на них,
    и в ноябре 2026 треть обходов Google уходила на эти копии, а пятая часть его заходов на 404 — на их
    закрытые адреса. Закрываем их от обхода, чтобы Google тратил обход на русские страницы вакансий.
    Казахские списки (города, сферы, профессии) остаются открытыми: это свои страницы с hreflang."""
    return (f"User-agent: *\nAllow: /\nDisallow: {root}/{i18n.PREFIX['kk']}/v/\n"
            f"Sitemap: {base_url}/sitemap.xml\n")


def vacancy_crumbs(v: Vacancy, base_url: str, lang: str, prof: str | None) -> str:
    """Крошки вакансии для Google: Вакансии › Город › Профессия или сфера › Вакансия."""
    home = base_url + ("/kk" if lang == "kk" else "")
    items = [(i18n.t(lang, "Вакансии"), home + "/")]
    if v.city:
        items.append((city_name(v.city, lang), f"{home}/{v.city}/"))
        if prof:
            name = PROFESSIONS[prof]
            items.append((i18n.TITLES_KK[name] if lang == "kk" else name, f"{home}/{v.city}/{prof}/"))
        else:
            items.append((category_name(v.category, lang), f"{home}/{v.city}/{v.category}/"))
    items.append((i18n.title(v, lang), f"{home}/v/{v.id}/"))
    return breadcrumbs_ld(items)


def _category_counts(items: list[Vacancy]) -> list[tuple[str, int]]:
    counts: dict[str, int] = defaultdict(int)
    for v in items:
        counts[v.category] += 1
    return sorted(counts.items(), key=lambda x: -x[1])


_LOCATIVE = {"almaty": "Алматы", "astana": "Астане", "shymkent": "Шымкенте", "karaganda": "Караганде",
             "aktobe": "Актобе", "atyrau": "Атырау", "aktau": "Актау", "pavlodar": "Павлодаре",
             "ust-kamenogorsk": "Усть-Каменогорске", "semey": "Семее", "kostanay": "Костанае",
             "uralsk": "Уральске", "taraz": "Таразе", "turkestan": "Туркестане",
             "petropavlovsk": "Петропавловске", "kyzylorda": "Кызылорде",
             "kokshetau": "Кокшетау", "taldykorgan": "Талдыкоргане"}


def _locative(slug: str | None) -> str:
    """Город в предложном падеже, для «в …»: «Астане». Без города — «Казахстане»."""
    return _LOCATIVE.get(slug, city_name(slug)) if slug in CITIES else "Казахстане"


def city_in(slug: str | None, lang: str = "ru") -> str:
    """Город в форме «где», в текстах это {where}: «(в) Астане» по-русски, «Астанадағы» по-казахски."""
    if lang == "kk":
        return i18n.CITIES_KK_IN.get(slug, city_name(slug, lang)) if slug in CITIES else "Қазақстандағы"
    return _locative(slug)


def city_heading(slug: str | None, lang: str) -> str:
    """«Работа в Алматы» / «Алматыдағы жұмыс»; без города — заголовок главной: «Работа в Казахстане»."""
    return i18n.t(lang, "Работа в {where}", where=city_in(slug, lang))


def shifts_heading(slug: str | None, lang: str) -> str:
    """«Подработка и смены в Алматы» / «Алматыдағы қосымша жұмыс және ауысымдар»."""
    if lang == "kk":
        return f"{city_in(slug, lang)} қосымша жұмыс және ауысымдар"
    return f"Подработка и смены в {_locative(slug)}"


def category_heading(cat: str, slug: str, lang: str) -> str:
    """«Кафе и рестораны: работа в Алматы» / «Кафе мен мейрамханалар: Алматыдағы жұмыс»."""
    if lang == "kk":
        return f"{category_name(cat, lang)}: {city_heading(slug, lang)}"
    return f"{CATEGORIES[cat]}: работа в {_locative(slug)}"
