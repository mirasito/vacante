"""Вакансии hh.kz через официальный API hh (api.hh.ru обслуживает и hh.kz).

Источник выключен, пока не задана переменная HH_SOURCE_ENABLED=true: включаем, когда hh одобрит
приложение vacante.kz. Токен приложения берётся из секрета HH_TOKEN, а если его нет, получается при каждом
запуске по секретам HH_CLIENT_ID и HH_CLIENT_SECRET приложения с dev.hh.ru. Без них запросы идут анонимно.
Если hh отвечает 403, источник пропускает этот запуск с понятным логом, остальной сбор идёт как обычно.

Берём из поисковой выдачи только саму вакансию: название, компанию, зарплату, город, адрес и его точку
на карте, короткое описание и ссылку на hh.kz. Контакты рекрутера не берём и не храним.

Открыта ли ещё вакансия, которой пора уходить с сайта, спрашиваем у hh её карточку (recheck): из ответа читаем
только «в архиве ли» и дату публикации, остальное не смотрим.
"""

from __future__ import annotations

import html
import logging
import os
import re
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

from vacante.geo import city_point
from vacante.models import Vacancy
from vacante.parse import (CITIES, WHITE_COLLAR, _LIMITS, clean_text, detect_city, detect_titles, fingerprint,
                           parse_perks, split_title, works_abroad)

log = logging.getLogger(__name__)

SOURCE = "hh"
API = "https://api.hh.ru"
AREA = "40"  # весь Казахстан
PER_PAGE = 100
DEPTH = 2000  # больше 2000 результатов на один запрос API не отдаёт: такие окна делим по дате
MIN_WINDOW = timedelta(minutes=30)
PAUSE = 0.35  # секунд между запросами
RETRIES = 5
FIRST_RUN = timedelta(days=3)  # при первом запуске берём вакансии за последние три дня
OVERLAP = timedelta(hours=1)  # окно следующего запуска начинается чуть раньше, чтобы ничего не потерять
# Один раз перечитываем выдачу за две недели (столько вакансия живёт на сайте), чтобы уже собранным
# вакансиям достались точки на карте. Новое значение BACKFILL_TAG — ещё одно такое перечитывание
BACKFILL = timedelta(days=14)
BACKFILL_TAG = "points"
USER_AGENT = "vacante.kz/1.0 (+https://vacante.kz)"
# Вакансия hh открыта до 30 дней с последней публикации (store.HH_DAYS), работодатель может закрыть её раньше.
# Общий срок на сайте 14 дней (store.MAX_AGE_DAYS), дольше она остаётся, только пока hh подтверждает, что она
# открыта (store.leaves_at). Проверяем её с RECHECK_AGE от публикации и потом раз в RECHECK_EVERY
RECHECK_AGE = timedelta(days=13)
RECHECK_EVERY = timedelta(days=3)
# Карточек за прогон: прогонов около 25 в сутки, проверок в сутки до ~2500, первыми те, кому раньше уходить
RECHECK_LIMIT = 100
PERIODS = {"MONTH": "month", "SHIFT": "day", "HOUR": "hour"}
_TAG = re.compile(r"<[^>]+>")


class TokenError(Exception):
    """hh не выдал токен приложения: неверные Client Id или Client Secret."""


class Forbidden(Exception):
    """hh ответил 403: нет доступа для нашего приложения или анонимного клиента."""


def enabled() -> bool:
    return os.environ.get("HH_SOURCE_ENABLED", "").strip().lower() in ("1", "true", "yes")


def app_token(client_id: str, client_secret: str, user_agent: str | None = None,
              transport: httpx.BaseTransport | None = None) -> str:
    """Токен приложения hh по Client Id и Client Secret (grant_type=client_credentials)."""
    agent = user_agent or USER_AGENT
    with httpx.Client(base_url=API, transport=transport, timeout=30,
                      headers={"User-Agent": agent, "HH-User-Agent": agent}) as http:
        r = http.post("/token", data={"grant_type": "client_credentials",
                                      "client_id": client_id, "client_secret": client_secret})
    if r.status_code != 200:
        try:
            error = r.json().get("error_description") or r.json().get("error") or ""
        except ValueError:
            error = ""
        raise TokenError(f"hh не выдал токен приложения: {r.status_code} {error}".strip())
    return r.json()["access_token"]


# hh выдаёт новый токен приложения не чаще раза в несколько минут, иначе отвечает 403 «app token refresh too
# early». В одном задании GitHub Actions его просят сбор, проверка открытых вакансий (recheck) и CRM работодателей
# (crm_sync), поэтому выданный токен помним: в памяти процесса и в файле во временной папке задания (RUNNER_TEMP,
# она есть только на сервере GitHub Actions и пропадает вместе с заданием)
_issued: dict[str, str] = {}


def _token_file() -> Path | None:
    temp = os.environ.get("RUNNER_TEMP", "").strip()
    return Path(temp) / "hh-app-token" if temp else None


def token_from_env(transport: httpx.BaseTransport | None = None) -> str | None:
    """HH_TOKEN, иначе токен по HH_CLIENT_ID и HH_CLIENT_SECRET (один на задание: _issued), иначе None
    (анонимные запросы)."""
    if token := os.environ.get("HH_TOKEN", "").strip():
        return token
    client_id = os.environ.get("HH_CLIENT_ID", "").strip()
    client_secret = os.environ.get("HH_CLIENT_SECRET", "").strip()
    if not (client_id and client_secret):
        return None
    if client_id not in _issued:
        path = _token_file()
        if path is not None and path.is_file() and (saved := path.read_text("utf-8").strip()):
            _issued[client_id] = saved
        else:
            _issued[client_id] = app_token(client_id, client_secret, os.environ.get("HH_USER_AGENT") or None, transport)
            if path is not None:
                path.touch(mode=0o600)
                path.write_text(_issued[client_id], "utf-8")
    return _issued[client_id]


def make_client(token: str | None = None, user_agent: str | None = None) -> httpx.Client:
    agent = user_agent or USER_AGENT
    headers = {"User-Agent": agent, "HH-User-Agent": agent}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return httpx.Client(base_url=API, headers=headers, timeout=30)


def get(client: httpx.Client, path: str, params: dict, sleep: Callable[[float], None] = time.sleep) -> dict:
    """GET с паузой и повторами на 429 и 5xx. 403 — Forbidden, остальное — httpx.HTTPStatusError."""
    for attempt in range(RETRIES):
        sleep(PAUSE)
        r = client.get(path, params=params)
        if r.status_code == 200:
            return r.json()
        if r.status_code == 403:
            raise Forbidden(r.text[:200])
        if r.status_code in (429, 500, 502, 503, 504) and attempt < RETRIES - 1:
            sleep(2 ** attempt * 2)
            continue
        r.raise_for_status()
    raise httpx.HTTPError("hh: повторы закончились")


def search(client: httpx.Client, date_from: datetime, date_to: datetime,
           sleep: Callable[[float], None] = time.sleep) -> list[dict]:
    """Все вакансии Казахстана за окно. Окно, где больше 2000 результатов, делится пополам по дате."""
    # host=hh.kz: ссылки alternate_url ведут на hh.kz, а не на hh.ru
    params = {"area": AREA, "host": "hh.kz", "order_by": "publication_time", "per_page": PER_PAGE, "page": 0,
              "date_from": date_from.isoformat(timespec="seconds"), "date_to": date_to.isoformat(timespec="seconds")}
    first = get(client, "/vacancies", params, sleep)
    found = first.get("found", 0)
    if found > DEPTH and date_to - date_from > MIN_WINDOW:
        middle = date_from + (date_to - date_from) / 2
        return search(client, date_from, middle, sleep) + search(client, middle, date_to, sleep)
    items = list(first.get("items", []))
    for page in range(1, first.get("pages", 1)):
        items += get(client, "/vacancies", dict(params, page=page), sleep).get("items", [])
    if found > DEPTH:
        log.warning("hh: в окне %s–%s %s вакансий, забрано %s", date_from, date_to, found, len(items))
    return items


def _salary(item: dict) -> tuple[int | None, int | None, str | None]:
    s = item.get("salary_range") or item.get("salary")
    if not s or s.get("currency") != "KZT":
        return None, None, None
    period = PERIODS.get(((s.get("mode") or {}).get("id") or "MONTH").upper())
    if period is None:  # вахта и прочее: оплату не с чем сравнить
        return None, None, None
    lo, hi = _LIMITS[period]
    low, high = (v if isinstance(v, int) and lo <= v <= hi else None for v in (s.get("from"), s.get("to")))
    if low is None and high is None:
        return None, None, None
    return low, high, period


_ADDRESS_IN_NAME = re.compile(
    r"\s*\((?=[^()]*(?:\bул\b|улиц|\bпр\b|пр-т|проспект|\bмкр\b|микрорайон|\bд\.|\bтрц\b|\bтц\b|\bбц\b|\bжк\b|көше|даңғыл|шоссе|"
    r"переул))[^()]*\)", re.I)


def _text(item: dict) -> str:
    snippet = item.get("snippet") or {}
    parts = []
    for key, label in (("responsibility", "Обязанности"), ("requirement", "Требования")):
        if value := snippet.get(key):
            parts.append(f"{label}: {html.unescape(_TAG.sub('', value)).strip()}")
    return clean_text("\n".join(parts))


_DAYS = re.compile(r"\d+/\d+")
_HOURS = re.compile(r"\d+\s*час(?:а|ов)?", re.I)
_VAGUE = ("Другое", "По договорённости", "По договоренности")


def tidy_schedule(text: str | None) -> str | None:
    """Список графиков hh покороче: без повторов и «Другое», «По договорённости» только если больше ничего нет,
    из длинных списков первые варианты. «6/1, 5/2, 4/4, 4/3, 3/3, 2/2, 1/3, Другое, 24 часа, 12 часов, 8 часов,
    По договорённости, Другое» → «6/1, 5/2, 4/4 и др., 24 часа, 12 часов»."""
    if not text:
        return text
    parts = list(dict.fromkeys(p.strip() for p in text.split(",") if p.strip()))
    clear = [p for p in parts if p not in _VAGUE and p != "подработка"]
    if not clear:
        return text if len(parts) <= 1 else ", ".join(dict.fromkeys(p for p in parts if p not in ("Другое",))) or text
    days = [p for p in clear if _DAYS.fullmatch(p)]
    hours = [p for p in clear if _HOURS.fullmatch(p)]
    rest = [p for p in clear if p not in days and p not in hours]
    out = days[:3] + (["и др."] if len(days) > 3 else []) + rest + hours[:2]
    tidy = ", ".join(out).replace(", и др.", " и др.")
    return tidy + (", подработка" if "подработка" in parts else "")


def _schedule(item: dict) -> str | None:
    """График: старое поле schedule или новые work_schedule_by_days («5/2») и working_hours («8 часов»),
    плюс «подработка» при частичной занятости."""
    parts = [((item.get("schedule") or {}).get("name") or "").strip()]
    if not parts[0]:
        parts = [(x or {}).get("name", "").strip() for key in ("work_schedule_by_days", "working_hours")
                 for x in item.get(key) or []]
    # Частичная занятость: в раздел «Смены и подработка» (vacante.shifts)
    if (item.get("employment") or {}).get("id") == "part" or (item.get("employment_form") or {}).get("id") == "PART":
        parts.append("подработка")
    return tidy_schedule(", ".join(p for p in parts if p)) or None


def _address(item: dict, city: str) -> str | None:
    raw = ((item.get("address") or {}).get("raw") or "").strip()
    name = CITIES[city][0]
    if raw.lower().startswith(name.lower()):
        raw = raw[len(name):].lstrip(" ,")
    return raw or None


def rough_point(address: str | None) -> bool:
    """Точка hh по адресу без номера дома — примерная: hh ставит её в центр города, района или села, в середину
    улицы. В одной точке центра Астаны их было 62, и у каждой «рядом, в пределах 1 км, ещё 86 вакансий»."""
    return not re.search(r"\d", address or "")


def _point(item: dict, city: str) -> tuple[float | None, float | None]:
    """Точка, которую hh ставит по адресу работодателя, если она в городе вакансии."""
    address = item.get("address") or {}
    return city_point(city, address.get("lat"), address.get("lng")) or (None, None)


def to_vacancy(item: dict) -> Vacancy | None:
    """Вакансия из поисковой выдачи или None, если она не для vacante.kz (офис, другой город, не рабочая)."""
    name = (item.get("name") or "").strip()
    titles = detect_titles(name)
    if not name or not titles or WHITE_COLLAR.search(name.lower()):
        return None
    city = detect_city((item.get("area") or {}).get("name") or "", None)
    if city is None:
        return None
    text = _text(item) or name
    if works_abroad(f"{name}\n{text}".lower()):
        return None  # работа в Турции, Москве и т.п., хотя регион вакансии на hh казахстанский
    salary_min, salary_max, period = _salary(item)
    schedule = _schedule(item)
    published = datetime.fromisoformat(item["published_at"]).astimezone(timezone.utc)
    # «Сату менеджер/Менеджер по продажам»: на сайте и в каналах по-русски, казахское для казахской версии
    # «Пекарь (ул. Карла Маркса, 9)»: адрес в названии делает заголовки страниц длинными и разными только адресом,
    # а адрес и так есть на странице отдельной строкой
    title, title_kk = split_title(_ADDRESS_IN_NAME.sub("", name[:1].upper() + name[1:]).strip() or name)
    lat, lon = _point(item, city)
    address = _address(item, city)
    return Vacancy(
        id=f"{SOURCE}-{item['id']}",
        title=title,
        title_kk=title_kk,
        category=titles[0][1],
        city=city,
        salary_min=salary_min,
        salary_max=salary_max,
        salary_period=period,
        schedule=schedule,
        perks=parse_perks(f"{name}\n{text}"),
        employer=((item.get("employer") or {}).get("name") or "").strip() or None,
        text=text,
        source=SOURCE,
        source_url=item["alternate_url"],
        posted_at=published.isoformat(),
        fingerprint=fingerprint(f"{name}\n{text}"),
        address=address,
        lat=lat,
        lon=lon,
        approx=lat is not None and rough_point(address),
        geo=SOURCE if lat is not None else None,
        employer_hh=str((item.get("employer") or {}).get("id") or "") or None,
    )


def client_from_env() -> httpx.Client | None:
    """Клиент hh с токеном приложения из секретов; None (с понятным логом), если токен получить не удалось."""
    try:
        token = token_from_env()
    except TokenError as exc:
        log.warning("%s. Проверьте секреты HH_CLIENT_ID и HH_CLIENT_SECRET, источник пропускает этот запуск", exc)
        return None
    except httpx.HTTPError as exc:
        log.warning("hh: токен приложения не получен (%s), источник пропускает этот запуск", type(exc).__name__)
        return None
    return make_client(token, os.environ.get("HH_USER_AGENT") or None)


def due_for_recheck(vacancies: list[Vacancy], now: datetime, limit: int = RECHECK_LIMIT) -> list[Vacancy]:
    """Вакансии hh, которые пора проверить: старше RECHECK_AGE и без подтверждения за RECHECK_EVERY.
    Первыми — опубликованные раньше: им раньше уходить с сайта."""
    due = [v for v in vacancies if v.source == SOURCE and now - datetime.fromisoformat(v.posted_at) >= RECHECK_AGE
           and (v.checked_at is None or now - datetime.fromisoformat(v.checked_at) >= RECHECK_EVERY)]
    return sorted(due, key=lambda v: v.posted_at)[:limit]


def card(client: httpx.Client, vacancy_id: str, sleep: Callable[[float], None] = time.sleep) -> str | None:
    """Открыта ли вакансия на hh: дата её публикации (UTC, ISO), если открыта; None, если она в архиве или удалена.
    Из карточки читаем только archived и published_at."""
    try:
        data = get(client, f"/vacancies/{vacancy_id.removeprefix(SOURCE + '-')}", {"host": "hh.kz"}, sleep)
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in (404, 410):
            return None
        raise
    if data.get("archived"):
        return None
    return datetime.fromisoformat(data["published_at"]).astimezone(timezone.utc).isoformat()


_VACANCY_URL = re.compile(r"https?://(?:www\.)?hh\.(?:kz|ru)/vacancy/(\d+)")


def twin_ids(v: Vacancy) -> list[str]:
    """id других объявлений hh, склеенных с карточкой как та же вакансия (store.merge, store.fold). Работодатель
    может закрыть одно и оставить открытым другое: тогда вакансия остаётся (collect.run)."""
    found = [i for i in v.merged_ids if i.startswith(SOURCE + "-")]
    found += [f"{SOURCE}-{m.group(1)}" for url in v.also_seen_in if (m := _VACANCY_URL.match(url))]
    return [i for i in dict.fromkeys(found) if i != v.id]


def recheck(vacancies: list[Vacancy], now: datetime, client: httpx.Client | None = None,
            sleep: Callable[[float], None] = time.sleep) -> dict[str, str | None] | None:
    """Открыты ли ещё на hh вакансии, которым пора проверки (due_for_recheck): {id: дата публикации на hh или
    None, если вакансию закрыли}. Вакансии, про которые hh не ответил, в ответ не попадают: они живут по общему
    сроку. None — источник выключен или hh недоступен с самого начала."""
    if not enabled():
        return None
    due = due_for_recheck(vacancies, now)
    if not due:
        return {}
    own = client is None
    if own and (client := client_from_env()) is None:
        return None
    found: dict[str, str | None] = {}
    try:
        for v in due:
            found[v.id] = card(client, v.id, sleep)
    except Forbidden as exc:
        log.warning("hh: доступ к карточкам запрещён (403), проверено %s из %s. Ответ hh: %s", len(found), len(due), exc)
    except httpx.HTTPError as exc:
        log.warning("hh: %s, проверено %s из %s", exc if isinstance(exc, httpx.HTTPStatusError) else type(exc).__name__,
                    len(found), len(due))
    finally:
        if own:
            client.close()
    log.info("hh: проверили %s вакансий, открыты %s, закрыты %s", len(found),
             sum(at is not None for at in found.values()), sum(at is None for at in found.values()))
    return found


def collect(state: dict, now: datetime, client: httpx.Client | None = None,
            sleep: Callable[[float], None] = time.sleep) -> list[Vacancy] | None:
    """Новые вакансии hh с прошлого запуска. None, если источник выключен или hh недоступен (403, сеть)."""
    if not enabled():
        return None
    own = client is None
    if own and (client := client_from_env()) is None:
        return None
    last = state.get("hh_checked_at")
    date_from = datetime.fromisoformat(last) - OVERLAP if last else now - FIRST_RUN
    if last and state.get("hh_backfill") != BACKFILL_TAG:
        date_from = min(date_from, now - BACKFILL)
        log.info("hh: перечитываем выдачу за %s дн., чтобы у собранных вакансий были точки", BACKFILL.days)
    try:
        items = search(client, date_from, now, sleep)
    except Forbidden as exc:
        log.warning("hh: доступ запрещён (403), источник пропускает этот запуск. Проверьте секрет HH_TOKEN "
                    "и одобрение приложения на dev.hh.ru. Ответ hh: %s", exc)
        return None
    except httpx.HTTPError as exc:
        log.warning("hh: %s, источник пропускает этот запуск", exc if isinstance(exc, httpx.HTTPStatusError)
                    else type(exc).__name__)
        return None
    finally:
        if own:
            client.close()
    state["hh_checked_at"] = now.isoformat()
    state["hh_backfill"] = BACKFILL_TAG
    vacancies = {v.id: v for v in map(to_vacancy, items) if v is not None}
    log.info("hh: %s вакансий в выдаче, %s подходят, у %s есть точка", len(items), len(vacancies),
             sum(v.lat is not None for v in vacancies.values()))
    return list(vacancies.values())
