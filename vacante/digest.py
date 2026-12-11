"""Подборки новых вакансий подписчикам бота @vacantekz_bot.

Подписки (город, сферы, условия) хранит сам бот в Cloudflare D1, код бота лежит в bot/.
Каждый час после сбора берём вакансии, которых не было при прошлом запуске, и каждому
подписчику отправляем подходящие одним сообщением. Ночью не пишем: накопленное уйдёт утром.
Какие вакансии уже разосланы, хранится в digest.json рядом с вакансиями.
"""

from __future__ import annotations

import html
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import httpx

from vacante import launch, shifts, tg
from vacante.localtime import LOCAL
from vacante.models import Vacancy
from vacante.site.build import bot_item, monthly_pay
from vacante.store import load_vacancies

log = logging.getLogger(__name__)

SEND_HOURS = range(8, 22)  # с 8:00 до 21:59 по времени Казахстана
MAX_ITEMS = 10  # вакансий в одном сообщении, остальные на сайте
SALARY = "salary"  # условие «С зарплатой» в подписке
# Утренняя подборка смен тем, кто подписан на «Смены и подработка»: раз в день в этот час
MORNING_HOUR = 8

Sender = Callable[[int, str, list], None]


class Blocked(Exception):
    """Пользователь остановил бота или удалил чат: больше ему не пишем."""


@dataclass
class Subscription:
    chat_id: int
    city: str | None
    categories: list[str]
    perks: list[str]
    min_pay: int

    @classmethod
    def from_row(cls, row: dict) -> Subscription:
        return cls(int(row["chat_id"]), row.get("city") or None,
                   [c for c in (row.get("categories") or "").split(",") if c],
                   [p for p in (row.get("perks") or "").split("|") if p], int(row.get("min_pay") or 0))


def matches(sub: Subscription, v: Vacancy) -> bool:
    """«С зарплатой» — обязательное условие, остальные отмеченные условия — любое из них.
    До 2026-11-17 требовались все сразу: подписчик, отметивший 8 условий, не получал ничего."""
    pay = monthly_pay(v) or 0
    wanted = [p for p in sub.perks if p != SALARY]
    perks = shifts.perks(v) if wanted else []
    return ((not sub.city or v.city == sub.city)
            and (not sub.categories or v.category in sub.categories)
            and pay >= sub.min_pay
            and (SALARY not in sub.perks or pay > 0)
            and (not wanted or any(p in perks for p in wanted)))


def format_digest(hits: list[Vacancy], base_url: str) -> str:
    head = "🆕 Новая вакансия для вас" if len(hits) == 1 else f"🆕 Новые вакансии для вас: {len(hits)}"
    parts = [head] + [bot_item(v, base_url, "sub") for v in hits[:MAX_ITEMS]]
    if len(hits) > MAX_ITEMS:
        parts.append(f"Остальные {len(hits) - MAX_ITEMS} на сайте, кнопка ниже.")
    return "\n\n".join(parts)


def format_morning(hits: list[Vacancy], base_url: str, city: str | None) -> str:
    head = f"☀️ Доброе утро! Смены и подработка на сегодня: {len(hits)}"
    parts = [head] + [bot_item(v, base_url, "morning")
                      + (f"\n📅 Смена: {shifts.day_label(v.shift_date)}, {v.shift_time}" if v.shift_date else "")
                      for v in hits[:MAX_ITEMS]]
    # Ссылка с метками utm длинная, поэтому в сообщении она под коротким адресом, как в подборке смен канала
    where = f"{city}/{shifts.SLUG}" if city else shifts.SLUG
    url = launch.utm(f"{base_url}/{where}/", "bot", "morning", city)
    parts.append(f'Все смены: <a href="{html.escape(url)}">vacante.kz/{where}</a>')
    return "\n\n".join(parts)


def morning(sub: Subscription, vacancies: list[Vacancy], now: datetime) -> list[Vacancy]:
    """Смены для утренней подборки подписчика: сегодня и завтра от работодателей, свежие за сутки."""
    if shifts.SHIFT not in sub.perks:
        return []
    return [v for v in shifts.upcoming(vacancies, now, hours=24, days=1) if matches(sub, v)]


def buttons(sub: Subscription, base_url: str, campaign: str = "sub") -> list:
    """campaign — под каким сообщением кнопки (launch.utm): sub — часовая подборка, morning — утренние смены."""
    site = launch.utm(f"{base_url}/{sub.city}/" if sub.city else f"{base_url}/", "bot", campaign, sub.city)
    rows = [[{"text": "Все вакансии на сайте", "url": site}, {"text": "⚙️ Настроить", "callback_data": "settings"}]]
    # Приложение со свайпами открывается внутри Telegram (кнопка web_app), Telegram пускает туда только https
    if base_url.startswith("https://"):
        app = f"{base_url}/app/?city={sub.city}" if sub.city else f"{base_url}/app/"
        rows.insert(0, [{"text": "🃏 Листать свайпами", "web_app": {"url": app}}])
    return rows


def run(data_dir: Path, base_url: str, subscriptions: Callable[[], list[Subscription]], send: Sender,
        now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    base_url = base_url.rstrip("/")
    vacancies = load_vacancies(data_dir)
    state_path = data_dir / "digest.json"
    stats = {"new": 0, "sent": 0, "failed": 0, "blocked": []}
    state = json.loads(state_path.read_text("utf-8")) if state_path.exists() else {}
    if state:
        if now.astimezone(LOCAL).hour not in SEND_HOURS:
            return stats
        seen = set(state["seen"])
        today = now.astimezone(LOCAL).date().isoformat()
        if now.astimezone(LOCAL).hour >= MORNING_HOUR and state.get("morning") != today:
            state["morning"] = today
            _morning(vacancies, subscriptions(), base_url, send, now, stats)
        new = sorted((v for v in vacancies if v.id not in seen), key=lambda v: v.posted_at, reverse=True)
        stats["new"] = len(new)
        for sub in subscriptions() if new else []:  # без новых вакансий базу не трогаем
            hits = [v for v in new if matches(sub, v)]
            if not hits:
                continue
            try:
                send(sub.chat_id, format_digest(hits, base_url), buttons(sub, base_url))
            except Blocked:
                stats["blocked"].append(sub.chat_id)
            except (httpx.HTTPError, RuntimeError) as exc:
                log.warning("подборка %s: %s", sub.chat_id, tg.error_text(exc))
                stats["failed"] += 1
            else:
                stats["sent"] += 1
    # При первом запуске просто запоминаем, что уже есть: старые вакансии не рассылаем
    state["seen"] = sorted(v.id for v in vacancies)
    state_path.write_text(json.dumps(state) + "\n", "utf-8")
    return stats


def _morning(vacancies: list[Vacancy], subs: list[Subscription], base_url: str, send: Sender, now: datetime,
             stats: dict) -> None:
    for sub in subs:
        hits = morning(sub, vacancies, now)
        if not hits:
            continue
        try:
            send(sub.chat_id, format_morning(hits, base_url, sub.city), buttons(sub, base_url, "morning"))
        except Blocked:
            stats["blocked"].append(sub.chat_id)
        except (httpx.HTTPError, RuntimeError) as exc:
            log.warning("утренние смены %s: %s", sub.chat_id, tg.error_text(exc))
            stats["failed"] += 1
        else:
            stats["morning"] = stats.get("morning", 0) + 1


def shift_funnel(query: Callable[[str, list | None], list[dict]]) -> dict:
    """Воронка смен из базы бота для админки: всего и за последние 7 дней.

    posted — отправлены на проверку, live — опубликованы сейчас, asked — нажали «Беру смену»,
    confirmed — работодатель подтвердил (включая потом отменивших), cancelled — сами отменили,
    came / missed — отметки «пришёл / не пришёл», subscribers — активные подписчики на смены."""
    out = {}
    for name, since in (("all", "1970-01-01"), ("week", None)):
        cut = "datetime('now', '-7 days')" if since is None else f"'{since}'"
        jobs = query("SELECT COUNT(*) AS posted, COALESCE(SUM(status = 'approved'), 0) AS live, "
                     f"COALESCE(SUM(status IN ('approved', 'closed')), 0) AS published FROM jobs "
                     f"WHERE kind = 'shift' AND status != 'draft' AND created_at >= {cut}", None)[0]
        apps = query("SELECT COUNT(*) AS asked, COALESCE(SUM(a.status IN ('confirmed', 'cancelled')), 0) AS confirmed, "
                     "COALESCE(SUM(a.status = 'cancelled'), 0) AS cancelled, COALESCE(SUM(a.attended = 1), 0) AS came, "
                     "COALESCE(SUM(a.attended = 0), 0) AS missed FROM applications a JOIN jobs j ON j.id = a.job_id "
                     f"WHERE j.kind = 'shift' AND a.created_at >= {cut}", None)[0]
        out[name] = {k: int(v or 0) for k, v in {**jobs, **apps}.items()}
    out["subscribers"] = int(query("SELECT COUNT(*) AS n FROM subscribers WHERE active = 1 AND perks LIKE ?",
                                   [f"%{shifts.SHIFT}%"])[0]["n"])
    return out


class D1:
    """Запросы к базе бота в Cloudflare D1 через REST API."""

    def __init__(self, client: httpx.Client, account_id: str, api_token: str, name: str = "vacante-bot"):
        self.client = client
        self.base = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/d1/database"
        self.headers = {"Authorization": f"Bearer {api_token}"}
        self.name = name
        self._id: str | None = None

    def database_id(self) -> str | None:
        if self._id is None:
            r = self.client.get(self.base, params={"name": self.name}, headers=self.headers)
            r.raise_for_status()
            found = [db["uuid"] for db in r.json()["result"] if db["name"] == self.name]
            self._id = found[0] if found else None
        return self._id

    def query(self, sql: str, params: list | None = None) -> list[dict]:
        r = self.client.post(f"{self.base}/{self.database_id()}/query", headers=self.headers,
                             json={"sql": sql, "params": params or []})
        r.raise_for_status()
        data = r.json()
        if not data.get("success", True):
            raise RuntimeError(f"D1: {data.get('errors')}")
        return data["result"][0]["results"]

    def subscriptions(self) -> list[Subscription]:
        rows = self.query("SELECT chat_id, city, categories, perks, min_pay FROM subscribers WHERE active = 1")
        return [Subscription.from_row(row) for row in rows]

    def subscriber_counts(self) -> list[dict]:
        """Подписчики по городам для админки, без chat_id: [{city, total, active}]."""
        return self.query("SELECT city, COUNT(*) AS total, SUM(active) AS active FROM subscribers GROUP BY city")

    def approved_jobs(self) -> list[dict]:
        """Вакансии от работодателей, одобренные модератором и не закрытые (vacante.direct)."""
        # SELECT *: новые поля (смены, миграция 0006) появляются без правки запроса
        return self.query("SELECT * FROM jobs WHERE status = 'approved'")

    def ext_boosts(self) -> dict[str, str]:
        """«Про», оплаченный в кабинете работодателя на сайте для вакансии из канала, hh или OLX (bot/src/xpro.js):
        id вакансии → до когда (ISO 8601, UTC). Только идущие сейчас."""
        rows = self.query("SELECT vacancy_id, until FROM ext_boosts WHERE until > datetime('now')")
        return {r["vacancy_id"]: datetime.fromisoformat(r["until"]).replace(tzinfo=timezone.utc).isoformat()
                for r in rows}

    def review_queue(self) -> list[dict]:
        """Что ждёт агента-модератора: вакансии на проверке, опубликованные модератором и ждущие оплаты без оформления."""
        return self.query("SELECT id, status, reviewed_at, created_at, city, title, company, salary, schedule, address, "
                          "details FROM jobs WHERE status = 'pending' OR (status IN ('approved', 'payment') AND reviewed_at IS NULL) "
                          "ORDER BY id")

    def job_counts(self) -> dict:
        """Для админки: вакансии от работодателей по статусам и число откликов."""
        counts = {row["status"]: int(row["n"]) for row in
                  self.query("SELECT status, COUNT(*) AS n FROM jobs WHERE status != 'draft' GROUP BY status")}
        counts["applications"] = int(self.query("SELECT COUNT(*) AS n FROM applications")[0]["n"])
        try:  # оплаты «🔥 Срочно» и размещения (миграции 0005, 0007)
            paid = self.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM payments "
                              "WHERE status = 'confirmed'")[0]
            counts["paid"], counts["revenue"] = int(paid["n"]), int(paid["total"])
        except (httpx.HTTPError, RuntimeError):
            pass
        try:  # смены (миграция 0006): воронка «разместили → попросились → взяли → пришли», всего и за 7 дней
            counts["shifts"] = shift_funnel(self.query)
        except (httpx.HTTPError, RuntimeError):
            pass
        return counts

    def deactivate(self, chat_ids: list[int]) -> None:
        for chat_id in chat_ids:
            self.query("UPDATE subscribers SET active = 0, updated_at = datetime('now') WHERE chat_id = ?", [chat_id])


def telegram_sender(client: httpx.Client, token: str) -> Sender:
    def send(chat_id: int, text: str, keyboard: list) -> None:
        r = client.post(tg.url(token, "sendMessage"), json={
            "chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True,
            "reply_markup": {"inline_keyboard": keyboard},
        })
        time.sleep(0.05)  # лимит Telegram: не больше 30 сообщений в секунду
        if r.status_code == 403:
            raise Blocked(chat_id)
        tg.check(r)
    return send
