"""Отчёт Мирасу в личку от бота @vacantekz_bot: каждый день за вчера, по понедельникам за прошлую неделю,
первого числа за прошлый месяц (Мирас 07.12: «единую аналитику полную и каждый день, неделю, месяц отчёт в личку»).

Сайт (Яндекс Метрика), приложение и соискатели (сервер в Казахстане), как пользуются приложением (карта, лента,
свайпы, карточки — server/src/usage.ts), бот и работодатели (Cloudflare D1), поиск (Google Search Console, Bing),
новые вакансии и посты по источникам и городам, свои Telegram-каналы (ветка data, vacante/report_data.py). Рядом с
главными числами — изменение к прошлому такому же периоду: день сравнивается с тем же днём неделю назад (будни и
выходные разные), неделя с прошлой, месяц с прошлым. С 08.12 отчёт уходит альбомом картинок
(vacante/report_images.py, Мирас: «все картинками делай»); текст ниже печатается в журнал при проверке.

Кому: модератор бота (таблица admins), который владеет каналом vacante (статус creator в Telegram). Номер его
чата нигде не хранится: бот находит его при каждой отправке. Источник, который не ответил, в отчёте отмечен
«нет данных», остальное уходит как есть.

    python -m vacante.report [auto|day|week|month] [--send] [--out <папка>]

Без --send отчёт только печатается (проверка в ветке), а с --out <папка> картинки ещё и сохраняются. Цифры в журнале — те же сводные числа, что печатают
workflow «Статистика» и «Метрика»: без имён, телефонов и id.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import httpx

TZ = timezone(timedelta(hours=5))  # Казахстан, без перехода на летнее время
ROOT = Path(__file__).resolve().parents[1]
REPORT_SQL = ROOT / "server" / "deploy" / "report.sql"
METRIKA_API = "https://api-metrika.yandex.net/stat/v1/data"
METRIKA_COUNTER = os.environ.get("METRIKA_COUNTER", "113822258")
CHANNELS = os.environ.get("CHANNELS", "@vacanteastana,@vacantealmaty")

# С этого дня сайт пишет в Метрику открытие карты (параметр визита ui=map): раньше чисел нет
SITE_MAP_SINCE = date(2026, 12, 8)

WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"]
WEEKDAYS_FULL = ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"]
MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября",
          "ноября", "декабря"]
MONTHS_NOM = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь",
              "ноябрь", "декабрь"]

Numbers = dict[str, float]


@dataclass(frozen=True)
class Period:
    kind: str  # day, week, month
    start: date
    end: date  # включительно

    def previous(self) -> Period:
        """С чем сравнивать: день — тот же день неделю назад, неделя — прошлая, месяц — прошлый."""
        if self.kind == "day":
            return Period("day", self.start - timedelta(days=7), self.end - timedelta(days=7))
        if self.kind == "week":
            return Period("week", self.start - timedelta(days=7), self.end - timedelta(days=7))
        last = self.start - timedelta(days=1)
        return Period("month", last.replace(day=1), last)

    @property
    def days(self) -> int:
        return (self.end - self.start).days + 1

    def title(self) -> str:
        if self.kind == "day":
            return f"за {WEEKDAYS[self.start.weekday()]}, {self.start.day} {MONTHS[self.start.month - 1]}"
        if self.kind == "week":
            return f"за неделю {short(self.start)} – {short(self.end)}"
        return f"за {MONTHS_NOM[self.start.month - 1]} {self.start.year}"

    def versus(self) -> str:
        return {"day": "к тому же дню неделю назад", "week": "к прошлой неделе", "month": "к прошлому месяцу"}[self.kind]


def short(d: date) -> str:
    return f"{d.day:02d}.{d.month:02d}"


def due(today: date, kind: str = "auto") -> list[Period]:
    """Какие отчёты пора отправить сегодня: вчерашний день всегда, неделя по понедельникам, месяц первого числа."""
    yesterday = today - timedelta(days=1)
    day = Period("day", yesterday, yesterday)
    week = Period("week", today - timedelta(days=today.weekday() + 7), today - timedelta(days=today.weekday() + 1))
    last = today.replace(day=1) - timedelta(days=1)
    month = Period("month", last.replace(day=1), last)
    if kind == "day":
        return [day]
    if kind == "week":
        return [week]
    if kind == "month":
        return [month]
    out = [day]
    if today.weekday() == 0:
        out.append(week)
    if today.day == 1:
        out.append(month)
    return out


# ---------- сервер: sqlite3 -readonly по ssh ----------

def report_sql(period: Period, template: str | None = None) -> str:
    sql = template if template is not None else REPORT_SQL.read_text()
    return sql.replace(":from", f"'{period.start.isoformat()}'").replace(":to", f"'{period.end.isoformat()}'")


def parse_kv(text: str) -> Numbers:
    """Строки «ключ|число» из report.sql. Пустое число — 0, строка (дата) пропускается, кроме usage_since."""
    out: Numbers = {}
    for line in text.splitlines():
        key, sep, value = line.partition("|")
        if not sep or not re.fullmatch(r"[a-z0-9_]+", key):
            continue
        if key == "usage_since":
            out[key] = float(date.fromisoformat(value).toordinal()) if value else 0.0
            continue
        try:
            out[key] = float(value) if value.strip() else 0.0
        except ValueError:
            continue
    return out


def ssh_runner(host: str, keys: str) -> Callable[[str], str]:
    def run(sql: str) -> str:
        r = subprocess.run(
            ["ssh", "-i", f"{keys}/deploy_ed25519", "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes",
             "-o", "ConnectTimeout=20", "-o", f"UserKnownHostsFile={keys}/known_hosts", "-o", "StrictHostKeyChecking=yes",
             f"root@{host}", "sqlite3 -readonly /var/lib/vacante/vacante.db"],
            input=sql, capture_output=True, text=True, timeout=120, check=False)
        if r.returncode != 0:
            # sqlite3 идёт дальше после ошибки в одном запросе (например, таблицы ещё нет до выкладки сервера):
            # остальные числа берём, об ошибке предупреждаем
            if not r.stdout.strip():
                raise RuntimeError(f"sqlite3 вернул {r.returncode}: {r.stderr.strip()[:300]}")
            print(f"::warning title=Отчёт::сервер: часть чисел не посчиталась: {r.stderr.strip()[:300]}")
        return r.stdout
    return run


# ---------- бот: Cloudflare D1 ----------

def utc_bounds(period: Period) -> tuple[str, str]:
    """Границы периода по Казахстану в UTC, как D1 пишет datetime('now'): «ГГГГ-ММ-ДД ЧЧ:ММ:СС»."""
    a = datetime.combine(period.start, datetime.min.time(), TZ).astimezone(UTC)
    b = datetime.combine(period.end + timedelta(days=1), datetime.min.time(), TZ).astimezone(UTC)
    return a.strftime("%Y-%m-%d %H:%M:%S"), b.strftime("%Y-%m-%d %H:%M:%S")


BOT_QUERIES = {
    "subs_new": "SELECT COUNT(*) AS n FROM subscribers WHERE created_at >= ?1 AND created_at < ?2",
    # Подписка была включена и выключилась в периоде: /stop (setup stopped) или бот заблокирован (подборка
    # выключает таких сама, setup остаётся done)
    "subs_lost": "SELECT COUNT(*) AS n FROM subscribers WHERE active = 0 AND setup IN ('done', 'stopped') "
                 "AND updated_at >= ?1 AND updated_at < ?2",
    "subs_active": "SELECT coalesce(SUM(active), 0) AS n FROM subscribers",
    "emp_started": "SELECT COUNT(DISTINCT employer_chat) AS n FROM jobs WHERE created_at >= ?1 AND created_at < ?2",
    "jobs_started": "SELECT COUNT(*) AS n FROM jobs WHERE created_at >= ?1 AND created_at < ?2",
    "jobs_approved": "SELECT COUNT(*) AS n FROM jobs WHERE approved_at >= ?1 AND approved_at < ?2",
    "paid": "SELECT COUNT(*) AS n FROM payments WHERE status = 'confirmed' AND decided_at >= ?1 AND decided_at < ?2",
    "paid_sum": "SELECT coalesce(SUM(amount), 0) AS n FROM payments WHERE status = 'confirmed' "
                "AND decided_at >= ?1 AND decided_at < ?2",
    "bot_apps": "SELECT COUNT(*) AS n FROM applications WHERE created_at >= ?1 AND created_at < ?2",
    "form_open": "SELECT coalesce(SUM(n), 0) AS n FROM form_events WHERE step = 'open' AND day BETWEEN ?3 AND ?4",
    # Анкеты в боте, брошенные на первом экране: ничего не прислали и вопросов не выбрали (с 23.12 первый экран —
    # «Пришлите объявление одним сообщением», bot/src/employer.js firstScreen)
    "kpi_first_drop": "SELECT COUNT(*) AS n FROM jobs WHERE created_at >= ?1 AND created_at < ?2 "
                      "AND status = 'draft' AND step = 'city' AND title IS NULL",
}


def bot_numbers(query: Callable[[str, list], list[dict]], period: Period) -> Numbers:
    a, b = utc_bounds(period)
    out: Numbers = {}
    params = [a, b, period.start.isoformat(), period.end.isoformat()]
    for key, sql in BOT_QUERIES.items():
        # D1 принимает ровно столько значений, сколько номеров ?N в запросе (до самого большого)
        used = max((int(i) for i in re.findall(r"\?(\d)", sql)), default=0)
        rows = query(sql, params[:used])
        out[key] = float((rows[0] if rows else {}).get("n") or 0)
    return out


# ---------- Яндекс Метрика ----------

def metrika_numbers(client: httpx.Client, token: str, period: Period) -> Numbers:
    def data(metrics: str, **params) -> dict:
        r = client.get(METRIKA_API, headers={"Authorization": f"OAuth {token}"},
                       params={"ids": METRIKA_COUNTER, "date1": period.start.isoformat(), "date2": period.end.isoformat(),
                               "metrics": metrics, "accuracy": "full", "limit": 100, **params})
        if r.status_code != 200:
            raise RuntimeError(f"Метрика {r.status_code}: {r.text[:200]}")
        return r.json()

    out: Numbers = {}
    totals = data("ym:s:visits,ym:s:users").get("totals", [0, 0])
    out["site_visits"], out["site_users"] = float(totals[0]), float(totals[1])
    for row in data("ym:s:users", dimensions="ym:s:lastTrafficSource").get("data", []):
        out[f"src_{row['dimensions'][0].get('id') or 'other'}"] = float(row["metrics"][0])
    chatgpt = data("ym:s:users", filters="ym:s:lastUTMSource=~'chatgpt|openai'").get("totals", [0])
    out["src_chatgpt"] = float(chatgpt[0])
    for row in data("ym:s:users", dimensions="ym:s:lastSearchEngineRoot").get("data", []):
        d = row["dimensions"][0]
        if "google" in f"{d.get('id', '')} {d.get('name', '')}".lower():
            out["src_google"] = out.get("src_google", 0.0) + float(row["metrics"][0])
    # Параметры визитов (via.js, list.html): ui=map — открыли карту, contact — нажали кнопку связи
    for row in data("ym:s:users", dimensions="ym:s:paramsLevel1,ym:s:paramsLevel2").get("data", []):
        level1 = row["dimensions"][0].get("name")
        level2 = row["dimensions"][1].get("name")
        if level1 == "ui" and level2 == "map":
            out["site_map_users"] = float(row["metrics"][0])
    for row in data("ym:s:users", dimensions="ym:s:paramsLevel1").get("data", []):
        if row["dimensions"][0].get("name") == "contact":
            out["site_contact_users"] = float(row["metrics"][0])
    pages = data("ym:pv:pageviews,ym:pv:users", filters="ym:pv:URLPath=~'^/(kk/)?v/'").get("totals", [0, 0])
    out["site_vacancy_views"], out["site_vacancy_users"] = float(pages[0]), float(pages[1])
    return out


# ---------- поиск: Google Search Console и Bing ----------

def google_numbers(client: httpx.Client, period: Period) -> Numbers:
    from vacante import searchping

    account = searchping.service_account()
    if not account:
        raise RuntimeError("нет секрета GSC_SERVICE_ACCOUNT")
    auth = {"Authorization": f"Bearer {searchping.google_token(client, account)}"}
    prop = searchping._property(client, auth)
    base = f"https://searchconsole.googleapis.com/webmasters/v3/sites/{quote(prop, safe='')}"
    start = period.end - timedelta(days=6) if period.kind == "day" else period.start
    r = client.post(f"{base}/searchAnalytics/query", headers=auth,
                    json={"startDate": start.isoformat(), "endDate": period.end.isoformat(),
                          "dimensions": ["date"], "dataState": "all", "rowLimit": 400})
    if r.status_code != 200:
        raise RuntimeError(f"Google {r.status_code}: {r.text[:200]}")
    rows = [(x["keys"][0], float(x.get("clicks", 0)), float(x.get("impressions", 0))) for x in r.json().get("rows", [])]
    return search_numbers("google", period, rows)


def search_numbers(name: str, period: Period, rows: list[tuple[str, float, float]]) -> Numbers:
    """Показы и клики поиска. Поисковики отдают данные с задержкой в день-два, поэтому в дневном отчёте —
    последний день, который уже есть (из недели до вчера), а в недельном и месячном — сумма и сколько дней есть."""
    if period.kind == "day":
        if not rows:
            return {}
        last = max(rows)
        return {f"{name}_date": float(date.fromisoformat(last[0]).toordinal()), f"{name}_clicks": last[1],
                f"{name}_impressions": last[2]}
    inside = [r for r in rows if period.start.isoformat() <= r[0] <= period.end.isoformat()]
    return {f"{name}_clicks": sum(r[1] for r in inside), f"{name}_impressions": sum(r[2] for r in inside),
            f"{name}_days": float(len({r[0] for r in inside}))}


def bing_numbers(client: httpx.Client, key: str, period: Period) -> Numbers:
    from vacante import bing

    api = bing.Bing(client, key)
    url, _ = bing.site_url(api.get("GetUserSites"))
    start = period.end - timedelta(days=6) if period.kind == "day" else period.start
    rows = [(bing.day(r.get("Date")), float(r.get("Clicks") or 0), float(r.get("Impressions") or 0))
            for r in api.get("GetRankAndTrafficStats", siteUrl=url) or []]
    rows = [r for r in rows if start.isoformat() <= r[0] <= period.end.isoformat()]
    return search_numbers("bing", period, rows)


# ---------- текст ----------

def num(x: float) -> str:
    """1 234 — с пробелом между тысячами; дробное — с запятой и одним знаком."""
    if abs(x - round(x)) < 0.05:
        return f"{round(x):,}".replace(",", " ")
    return f"{x:,.1f}".replace(",", " ").replace(".", ",")


def pct(part: float, whole: float) -> str:
    if not whole:
        return "—"
    share = 100 * part / whole
    return f"{share:.0f}%" if share >= 10 or share == 0 else f"{share:.1f}%".replace(".", ",")


def delta(now: float, before: float | None) -> str:
    """« (+12%)» к прошлому периоду; без сравнения, если раньше было пусто."""
    if before is None or before <= 0:
        return ""
    change = round(100 * (now - before) / before)
    return f" ({'+' if change > 0 else ''}{change}%)" if change else " (=)"


# Показатели доработок из отчёта UX 14.12 (https://claude.ai/artifact/SRKQVsavb7jiCSsePySGtc): было — неделя 07–13.12,
# цель — к 28.12. Мирас 14.12: «что будет доказательством того, что все правильно сделали … замерим». Только в недельном
# отчёте: за день чисел мало. Строка: название, значение (None — данных нет), было, цель, больше — лучше, единица
def kpi_lines(cur: Numbers) -> list[str]:
    g = cur.get

    def share(part: str, whole: str) -> float | None:
        return 100 * g(part, 0) / g(whole) if g(whole) else None

    def value(key: str) -> float | None:
        return g(key) if key in cur else None

    contacts = g("clicks_direct", 0) + g("clicks_hh", 0) + g("clicks_other", 0)
    rows = [
        ("Оплаты работодателей", value("paid"), "2", 5, True, ""),
        ("Отклики с профилем", value("applied"), "95", 150, True, ""),
        ("Заблокировали бота", value("bot_blocked_people"), "22", 10, False, ""),
        ("Прошли экран согласия", share("kpi_consent_passed", "kpi_consent_reached"), "56%", 75, True, "%"),
        ("«Когда выйти» в новых анкетах", share("kpi_start_filled", "profiles_new"), "10%", 60, True, "%"),
        ("Приглашений на 100 откликов", share("emp_invited", "applied"), "3,5", 7, True, ""),
        ("Отклики из «похожих вакансий»", value("kpi_sim_applied"), "0", 10, True, ""),
        ("Действия после просмотра профиля", 100 * (g("kpi_pf_clicks", 0) + g("emp_invited", 0)) / g("emp_views")
         if g("emp_views") and "kpi_pf_clicks" in cur else None, "6%", 15, True, "%"),
        ("Переходы на hh.kz из всех", 100 * g("clicks_hh", 0) / contacts if contacts else None, "42%", 35, False, "%"),
        ("Работодатели открыли кабинет p.vacante.kz/e/", value("cab_open"), "1", 15, True, ""),
        # Пункты от 23.12: база — неделя 14–20.12
        ("Бросили анкету на первом шаге", share("kpi_first_drop", "jobs_started") if "kpi_first_drop" in cur else None,
         "56%", 30, False, "%"),
        ("«Ещё в похожие» после отклика: открыли WhatsApp", value("kpi_more_clicks"), "0", 30, True, ""),
        ("Вернулись в приложение после недельной подборки", share("kpi_weekly_back", "kpi_weekly_sent"), "0%", 5, True, "%"),
    ]
    out = []
    for name, v, base, target, up, unit in rows:
        if v is None:
            continue
        ok = v >= target if up else v <= target
        out.append(f"{'✅' if ok else '⏳'} {name}: {num(v)}{unit} (было {base}, цель {'' if up else 'не больше '}{num(target)}{unit})")
    return out


def app_people(n: Numbers, period: Period) -> tuple[float, str]:
    """Люди в приложении за период: с 07.12 — все виды запуска (usage), раньше — только Telegram (воронка)."""
    since = n.get("usage_since") or 0
    if since and since <= period.start.toordinal():
        return n.get("u_app_people", 0), "usage"
    return n.get("app_people", 0), "funnel"


def compose(period: Period, cur: Numbers, prev: Numbers, missing: list[str]) -> str:
    g = cur.get
    lines = [f"<b>📊 Vacante {period.title()}</b>", f"<i>в скобках — {period.versus()}</i>", ""]

    # Люди
    lines.append("<b>Люди</b>")
    if "site_users" in cur:
        users = g("site_users", 0)
        src = []
        if users:
            # Заходы из ChatGPT (метка utm) Метрика считает прямыми: вычитаем их, чтобы доли не перекрывались
            direct = max(0.0, g("src_direct", 0) - g("src_chatgpt", 0))
            for value, name in ((g("src_chatgpt", 0), "ChatGPT"), (g("src_google", 0), "Google"), (direct, "прямые и Telegram")):
                if value:
                    src.append(f"{name} {pct(value, users)}")
        lines.append(f"Сайт: {num(users)} чел.{delta(users, prev.get('site_users'))}, визитов {num(g('site_visits', 0))}"
                     + (f" · {', '.join(src)}" if src else ""))
    if "app_people" in cur:
        people, how = app_people(cur, period)
        before, how_before = app_people(prev, period.previous())
        split = ""
        if how == "usage":
            parts = [f"{name} {num(g(f'u_app_{key}_people', 0))}"
                     for key, name in (("tg", "Telegram"), ("web", "браузер"), ("native", "Android"))
                     if g(f"u_app_{key}_people")]
            split = f": {', '.join(parts)}" if parts else ""
        lines.append(f"Приложение: {num(people)} чел.{delta(people, before if how == how_before else None)}{split}")
    if "subs_active" in cur:
        lines.append(f"Бот: подписка у {num(g('subs_active', 0))}, новых {num(g('subs_new', 0))}, "
                     f"выключили {num(g('subs_lost', 0))}")
    subs = [k for k in cur if k.startswith("ch_") and k.endswith("_subs")]
    if subs:
        nets = [cur[k.replace("_subs", "_net")] for k in subs if k.replace("_subs", "_net") in cur]
        net = sum(nets)
        lines.append(f"Каналы: подписчиков {num(sum(cur[k] for k in subs))}"
                     + (f", за период {'+' if net > 0 else ''}{num(net)}" if nets else ""))
    lines.append("")

    # Вакансии и посты (ветка data)
    if "vac_new" in cur:
        names = (("telegram", "Telegram"), ("hh", "hh.kz"), ("bot", "работодатели"), ("olx", "OLX"))
        lines.append("<b>Вакансии</b>")
        lines.append(f"Новые: {num(g('vac_new', 0))}{delta(g('vac_new', 0), prev.get('vac_new'))} ("
                     + ", ".join(f"{name} {num(g(f'vac_src_{k}', 0))}" for k, name in names) + ")")
        lines.append(f"Постов в каналах: {num(g('posts', 0))}{delta(g('posts', 0), prev.get('posts'))} ("
                     + ", ".join(f"{name} {num(g(f'posts_src_{k}', 0))}" for k, name in names) + ")")
        lines.append("")

    # Соискатели
    if "profiles_new" in cur:
        lines.append("<b>Соискатели</b>")
        lines.append(f"Профили: +{num(g('profiles_new', 0))}{delta(g('profiles_new', 0), prev.get('profiles_new'))}, "
                     f"всего {num(g('profiles_total', 0))}, фото +{num(g('photos_new', 0))}")
        lines.append(f"Отклики с профилем: {num(g('applied', 0))}{delta(g('applied', 0), prev.get('applied'))} "
                     f"от {num(g('applied_people', 0))} чел., без профиля {num(g('sent_plain', 0))}"
                     + (f", в боте {num(g('bot_apps', 0))}" if g("bot_apps") else ""))
        lines.append(f"Работодатели: открыли профиль {num(g('emp_opened', 0))}, телефон {num(g('emp_phone', 0))}, "
                     f"пригласили {num(g('emp_invited', 0))}, отказали {num(g('emp_rejected', 0))}"
                     + (f", наняли {num(g('hired', 0))}" if g("hired") else ""))
        contacts = g("clicks_direct", 0) + g("clicks_hh", 0) + g("clicks_other", 0)
        before_contacts = sum(prev.get(k, 0) for k in ("clicks_direct", "clicks_hh", "clicks_other")) if prev else None
        lines.append(f"Переходы к работодателям: {num(contacts)}{delta(contacts, before_contacts)} "
                     f"(WhatsApp и звонок {num(g('clicks_direct', 0))}, hh.kz {num(g('clicks_hh', 0))}, "
                     f"другое {num(g('clicks_other', 0))}) по {num(g('clicks_vacancies', 0))} вакансиям")
        lines.append(f"Бот соискателям: ушло {num(g('bot_sent', 0))} (подборок {num(g('bot_digests', 0))}), "
                     f"не дошло {num(g('bot_undelivered_people', 0))} чел., заблокировали {num(g('bot_blocked_people', 0))}")
        lines.append("")

    # Как пользуются приложением
    if g("u_app_people"):
        base = g("u_app_people", 0)
        avg = lambda k, p: num(g(k, 0) / g(p, 0)) if g(p) else "—"
        lines.append(f"<b>Как пользуются приложением</b> (из {num(base)} чел.)")
        lines.append(f"Лента: {num(g('u_feed_people', 0))} ({pct(g('u_feed_people', 0), base)}), "
                     f"в среднем {avg('u_feed_actions', 'u_feed_people')} карточек; "
                     f"листали дальше первого экрана {num(g('u_scroll_people', 0))} ({pct(g('u_scroll_people', 0), base)})")
        lines.append(f"Свайпом («тиндер»): {num(g('u_swipe_people', 0))} ({pct(g('u_swipe_people', 0), base)}), "
                     f"свайпов {num(g('u_swipe_actions', 0))}; сердечком {num(g('u_save_people', 0))}, "
                     f"скрыли кнопкой {num(g('u_hide_people', 0))}")
        lines.append(f"Открыли вакансию целиком: {num(g('u_details_people', 0))} ({pct(g('u_details_people', 0), base)}), "
                     f"в среднем {avg('u_details_actions', 'u_details_people')}")
        lines.append(f"Карта: {num(g('u_map_people', 0))} ({pct(g('u_map_people', 0), base)}), "
                     f"открыли вакансию с карты {num(g('u_map_open_people', 0))}")
        lines.append(f"Фильтры {num(g('u_filters_people', 0))} ({pct(g('u_filters_people', 0), base)}), "
                     f"«Рядом с домом» {num(g('u_near_people', 0))}, "
                     f"окно отклика {num(g('u_apply_people', 0))} ({pct(g('u_apply_people', 0), base)})")
        since = g("usage_since")
        if since and since > period.start.toordinal():
            lines.append(f"<i>считается с {short(date.fromordinal(int(since)))}</i>")
        lines.append("")

    # Сайт
    if "site_users" in cur:
        users = g("site_users", 0)
        lines.append("<b>Сайт</b>")
        site = []
        if period.end >= SITE_MAP_SINCE:
            since = f", считается с {short(SITE_MAP_SINCE)}" if period.start < SITE_MAP_SINCE else ""
            site.append(f"карта {num(g('site_map_users', 0))} чел. ({pct(g('site_map_users', 0), users)}{since})")
        if g("site_vacancy_users"):
            site.append(f"вакансий открыто {num(g('site_vacancy_views', 0))}, в среднем "
                        f"{num(g('site_vacancy_views', 0) / g('site_vacancy_users', 1))} на человека")
        if g("site_contact_users"):
            site.append(f"нажали контакт {num(g('site_contact_users', 0))} чел. ({pct(g('site_contact_users', 0), users)})")
        if site:
            joined = "; ".join(site)
            lines.append(joined[:1].upper() + joined[1:])
            lines.append("")
        else:
            lines.pop()

    # Работодатели и деньги
    if "jobs_started" in cur:
        lines.append("<b>Работодатели и деньги</b>")
        lines.append(f"Начали вакансию: {num(g('jobs_started', 0))} от {num(g('emp_started', 0))} чел., "
                     f"опубликовано {num(g('jobs_approved', 0))}, форма на сайте открыта {num(g('form_open', 0))}")
        lines.append(f"Оплат: {num(g('paid', 0))} на {num(g('paid_sum', 0))} ₸")
        lines.append("")

    # Письма работодателям в WhatsApp: куда дошли после письма (воронка, отчёт UX 14.12, пункт 5)
    if "wa_letters" in cur:
        lines.append("<b>Письма работодателям</b>")
        lines.append(f"Ушло {num(g('wa_letters', 0))}, ответили {num(g('wa_replied', 0))}, «нет» {num(g('wa_stopped', 0))} → "
                     f"открыли кабинет {num(g('cab_open', 0))}, вошли {num(g('cab_login', 0))}, "
                     f"сводку включили {num(g('cab_digest', 0))} → «Поднять в топ» открыли {num(g('cab_pro_open', 0))}, "
                     f"«Я оплатил» {num(g('cab_pro_claimed', 0))}, оплачено {num(g('cab_pro_paid', 0))}")
        lines.append("")

    # Показатели доработок: раз в неделю
    if period.kind == "week":
        kpis = kpi_lines(cur)
        if kpis:
            lines.append("<b>Доработки: показатели</b> <i>(цель к 28.12)</i>")
            lines += kpis
            lines.append("")

    # Поиск
    search = []
    for key, name in (("google", "Google"), ("bing", "Bing")):
        if f"{key}_impressions" not in cur:
            continue
        if period.kind == "day":
            when = f" за {short(date.fromordinal(int(g(f'{key}_date', 0))))}" if g(f"{key}_date") else ""
            lag = ""
        else:
            days = g(f"{key}_days", 0)
            when, lag = "", ("" if days >= period.days else f", данные за {num(days)} из {period.days} дн.")
        search.append(f"{name}{when}: показов {num(g(f'{key}_impressions', 0))}"
                      f"{delta(g(f'{key}_impressions', 0), prev.get(f'{key}_impressions'))}, "
                      f"кликов {num(g(f'{key}_clicks', 0))}{lag}")
    if search:
        lines.append("<b>Поиск</b>")
        lines += search
        lines.append("")

    if missing:
        lines.append(f"<i>Нет данных: {', '.join(missing)}</i>")
    return "\n".join(lines).strip()


# ---------- кому и как отправить ----------

def owner_chat(client: httpx.Client, token: str, admins: list[int], channels: list[str]) -> int | None:
    """Модератор бота, который владеет каналом vacante (creator): это Мирас. Номер не хранится."""
    from vacante import tg

    for chat in admins:
        for channel in channels:
            r = client.get(tg.url(token, "getChatMember"), params={"chat_id": channel, "user_id": chat})
            if r.status_code == 200 and r.json().get("result", {}).get("status") == "creator":
                return chat
    return None


def send(client: httpx.Client, token: str, chat: int, text: str) -> None:
    from vacante import tg

    r = client.post(tg.url(token, "sendMessage"),
                    json={"chat_id": chat, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True})
    tg.check(r)


def caption(period: Period, missing: list[str]) -> str:
    out = f"<b>📊 Vacante {period.title()}</b>"
    return out + (f"\n<i>Нет данных: {', '.join(missing)}</i>" if missing else "")


def send_album(client: httpx.Client, token: str, chat: int, images: list[bytes], text: str) -> None:
    """Картинки одним альбомом (до 10), подпись под первой. Одна картинка — обычным фото."""
    import json

    from vacante import tg

    if len(images) == 1:
        r = client.post(tg.url(token, "sendPhoto"), data={"chat_id": chat, "caption": text, "parse_mode": "HTML"},
                        files={"photo": ("report.png", images[0], "image/png")})
        tg.check(r)
        return
    media = [{"type": "photo", "media": f"attach://p{i}", **({"caption": text, "parse_mode": "HTML"} if i == 0 else {})}
             for i in range(len(images[:10]))]
    files = {f"p{i}": (f"report-{i + 1}.png", png, "image/png") for i, png in enumerate(images[:10])}
    r = client.post(tg.url(token, "sendMediaGroup"), data={"chat_id": chat, "media": json.dumps(media)}, files=files,
                    timeout=120)
    tg.check(r)


# ---------- сборка ----------

def collect(period: Period, sources: dict[str, Callable[[Period], Numbers]]) -> tuple[Numbers, list[str]]:
    out: Numbers = {}
    missing: list[str] = []
    for name, fn in sources.items():
        try:
            out.update(fn(period))
        except Exception as exc:  # noqa: BLE001 — один упавший источник не должен останавливать отчёт
            from vacante import tg

            print(f"::warning title=Отчёт::{name}: {tg.error_text(exc) if isinstance(exc, RuntimeError) else type(exc).__name__}")
            missing.append(name)
    return out, missing


def main(argv: list[str]) -> None:
    kind = next((a for a in argv if a in ("auto", "day", "week", "month")), "auto")
    really = "--send" in argv
    today = datetime.now(TZ).date()
    periods = due(today, kind)

    with httpx.Client(timeout=60) as client:
        sources: dict[str, Callable[[Period], Numbers]] = {}
        host, keys = os.environ.get("SERVER_HOST", ""), os.environ.get("KEYS", "")
        if host and keys:
            run = ssh_runner(host, keys)
            template = REPORT_SQL.read_text()
            sources["сервер"] = lambda p: parse_kv(run(report_sql(p, template)))
        d1 = None
        if os.environ.get("CLOUDFLARE_API_TOKEN"):
            from vacante.digest import D1

            d1 = D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"])
            sources["бот"] = lambda p: bot_numbers(lambda sql, params: d1.query(sql, params), p)
        if os.environ.get("METRIKA_TOKEN"):
            sources["Метрика"] = lambda p: metrika_numbers(client, os.environ["METRIKA_TOKEN"], p)
        if os.environ.get("GSC_SERVICE_ACCOUNT"):
            sources["Google"] = lambda p: google_numbers(client, p)
        if os.environ.get("BING_WEBMASTER_KEY"):
            sources["Bing"] = lambda p: bing_numbers(client, os.environ["BING_WEBMASTER_KEY"], p)

        snap = None
        if os.environ.get("REPORT_DATA", "1") != "0":
            from vacante.report_data import Snapshots, data_numbers

            snap = Snapshots(client, os.environ.get("GITHUB_TOKEN", ""))
            sources["вакансии и посты"] = lambda p: data_numbers(snap, p)
        token = os.environ.get("TELEGRAM_BOT_TOKEN", "")

        reports: list[tuple[Period, str, list[bytes], str]] = []
        for period in periods:
            cur, missing = collect(period, sources)
            prev, _ = collect(period.previous(), sources)
            if snap is not None:
                cur.update(channels(client, token, snap, period, d1, missing))
            images: list[bytes] = []
            try:
                from vacante import report_images

                images = report_images.render(period, cur, prev, missing)
            except Exception as exc:  # noqa: BLE001 — без картинок уйдёт текст
                print(f"::warning title=Отчёт::картинки не нарисовались: {type(exc).__name__}: {exc}")
            reports.append((period, compose(period, cur, prev, missing), images, caption(period, missing)))

        out_dir = next((argv[i + 1] for i, a in enumerate(argv[:-1]) if a == "--out"), None)
        if out_dir:
            Path(out_dir).mkdir(parents=True, exist_ok=True)
            for period, _, images, _ in reports:
                for i, png in enumerate(images, 1):
                    (Path(out_dir) / f"{period.kind}-{period.start.isoformat()}-{i}.png").write_bytes(png)
        if not really:
            for _, text, images, _ in reports:
                print(text, end=f"\n(картинок: {len(images)})\n\n")
            return
        if not token or d1 is None:
            sys.exit("Нет TELEGRAM_BOT_TOKEN или доступа к базе бота: некому отправить")
        admins = [int(r["chat_id"]) for r in d1.query("SELECT chat_id FROM admins")]
        chat = owner_chat(client, token, admins, [c.strip() for c in CHANNELS.split(",") if c.strip()])
        if chat is None:
            sys.exit("Среди модераторов бота нет владельца канала vacante: отчёт некому отправить")
        for _, text, images, head in reports:
            if images:
                try:
                    send_album(client, token, chat, images, head)
                    continue
                except (RuntimeError, httpx.HTTPError) as exc:
                    from vacante import tg

                    print(f"::warning title=Отчёт::альбом не ушёл, отправляю текстом: {tg.error_text(exc)}")
            send(client, token, chat, text)
        print(f"Отправлено отчётов: {len(reports)} ({', '.join(p.kind for p, _, _, _ in reports)})")


def channels(client: httpx.Client, token: str, snap, period: Period, d1, missing: list[str]) -> Numbers:
    """Свои Telegram-каналы (только за текущий период: подписчики — сколько сейчас)."""
    from vacante import tg
    from vacante.report_data import channel_numbers

    def count(chat: str) -> int | None:
        if not token:
            return None
        try:
            r = client.get(tg.url(token, "getChatMemberCount"), params={"chat_id": chat})
            return int(r.json()["result"]) if r.status_code == 200 else None
        except (httpx.HTTPError, KeyError, ValueError):
            return None

    def members(p: Period) -> tuple[dict[str, tuple[float, float]], date | None]:
        rows = d1.query("SELECT lower(chat) AS chat, SUM(joined) AS j, SUM(gone) AS g FROM channel_members "
                        "WHERE day BETWEEN ?1 AND ?2 GROUP BY lower(chat)", [p.start.isoformat(), p.end.isoformat()])
        first = d1.query("SELECT MIN(day) AS d FROM channel_members")
        since = date.fromisoformat(first[0]["d"]) if first and first[0].get("d") else None
        # В журнал: с какого дня бот считает подписки (Telegram шлёт chat_member только после allowed_updates)
        print(f"Каналы: бот считает подписки {'с ' + since.isoformat() if since else 'ещё ни одной не получил'}")
        return {r["chat"]: (float(r["j"] or 0), float(r["g"] or 0)) for r in rows}, since

    try:
        return channel_numbers(snap, period, datetime.now(UTC), count, members if d1 is not None else None)
    except Exception as exc:  # noqa: BLE001 — каналы не должны останавливать отчёт
        print(f"::warning title=Отчёт::каналы: {tg.error_text(exc) if isinstance(exc, RuntimeError) else type(exc).__name__}")
        missing.append("каналы")
        return {}


if __name__ == "__main__":
    main(sys.argv[1:])
