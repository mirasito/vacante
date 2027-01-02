"""Числа из ветки data для отчёта Мирасу (vacante/report.py): новые вакансии по источникам и городам, посты в своих
каналах по городам и источникам, подписчики каналов (Мирас 08.12: «источник для новых постов сколько взяли с hh.kz,
сколько с тг каналов, сколько из других источников… по городам сколько каждый день постов сделано… сводку по тг
каналам новые подписчики отписки»).

Новые вакансии — разница двух снимков ветки data: последний коммит до начала периода и последний до конца (полночь
по Казахстану). Вакансия, которая появилась и ушла внутри периода, в разницу не попадёт: за день таких единицы.
Посты — счётчики автопостинга по дням (posted.json → counts, с 08.12), за дни до них — новые id опубликованных. Подписчики: сколько сейчас (getChatMemberCount), пришли и ушли — счётчики бота (D1 channel_members, бот
получает chat_member от Telegram), а за дни до счётчиков — разница с утренним замером охвата (posted.json reach).
"""
from __future__ import annotations

import os
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from vacante.report import Numbers, Period

REPO = os.environ.get("GITHUB_REPOSITORY", "mirasito/vacante")
BRANCH = "data"
# Источник вакансии (поле source) → ключ в отчёте; посты в каналах узнаём по началу id
SOURCES = ("telegram", "hh", "bot", "olx")
# Посты: те же источники и digest — подборка списком (несколько вакансий одним постом)
POST_KINDS = (*SOURCES, "digest")
PREFIXES = {"hh-": "hh", "bot-": "bot", "olx-": "olx"}


def key(city: str | None) -> str:
    """Город → часть ключа «ключ|число»: только [a-z0-9_]."""
    return (city or "none").replace("-", "_")


def posted_source(vacancy_id: str) -> str:
    return next((src for prefix, src in PREFIXES.items() if vacancy_id.startswith(prefix)), "telegram")


def boundary(day: date) -> datetime:
    """Полночь дня по Казахстану (UTC+5) в UTC."""
    return datetime(day.year, day.month, day.day, tzinfo=UTC) - timedelta(hours=5)


class Snapshots:
    """Файлы ветки data на момент времени: id коммита из API GitHub, сам файл с raw.githubusercontent.com."""

    def __init__(self, client: httpx.Client, token: str = "", repo: str = REPO) -> None:
        self.client, self.repo = client, repo
        self.headers = {"Authorization": f"Bearer {token}"} if token else {}
        self.shas: dict[str, str | None] = {}
        self.files: dict[tuple[str, str], object] = {}

    def sha_at(self, when: datetime) -> str | None:
        iso = when.strftime("%Y-%m-%dT%H:%M:%SZ")
        if iso not in self.shas:
            r = self.client.get(f"https://api.github.com/repos/{self.repo}/commits", headers=self.headers,
                                params={"sha": BRANCH, "until": iso, "per_page": 1})
            if r.status_code != 200:
                raise RuntimeError(f"GitHub {r.status_code}: {r.text[:200]}")
            rows = r.json()
            self.shas[iso] = rows[0]["sha"] if rows else None
        return self.shas[iso]

    def raw(self, sha: str, name: str) -> object:
        # Репозиторий открытый: файл отдаётся без ключа; с ключом — на случай, если его закроют
        url = f"https://raw.githubusercontent.com/{self.repo}/{sha}/{name}"
        r = self.client.get(url)
        if r.status_code == 404 and self.headers:
            r = self.client.get(url, headers=self.headers)
        if r.status_code != 200:
            raise RuntimeError(f"ветка data {name} {r.status_code}")
        return r.json()

    def vacancies(self, sha: str) -> tuple[set[str], dict[str, tuple[str, str]]]:
        """Все id снимка (с теми, что склеены в другие карточки) и новые-кандидаты: id → (источник, город).
        Целиком файл (16 МБ) не держим: только то, что нужно для разницы."""
        cache = (sha, "vacancies")
        if cache not in self.files:
            known: set[str] = set()
            info: dict[str, tuple[str, str]] = {}
            for v in self.raw(sha, "vacancies.json"):  # type: ignore[union-attr]
                known.add(v["id"])
                known.update(v.get("merged_ids") or [])
                info[v["id"]] = (v.get("source") or "telegram", v.get("city") or "")
            self.files[cache] = (known, info)
        return self.files[cache]  # type: ignore[return-value]

    def json(self, sha: str, name: str) -> object:
        if (sha, name) not in self.files:
            self.files[(sha, name)] = self.raw(sha, name)
        return self.files[(sha, name)]


def data_numbers(snap: Snapshots, period: Period) -> Numbers:
    """Новые вакансии (vac_*) и посты в своих каналах (posts_*) за период: по источникам и городам."""
    a = snap.sha_at(boundary(period.start))
    b = snap.sha_at(boundary(period.end + timedelta(days=1)))
    if not a or not b:
        raise RuntimeError("нет снимка ветки data на начало или конец периода")
    out: Numbers = {"vac_new": 0.0, "posts": 0.0}
    for src in SOURCES:
        out[f"vac_src_{src}"] = 0.0
    for kind in POST_KINDS:
        out[f"posts_src_{kind}"] = 0.0
    if a == b:
        return out
    old, _ = snap.vacancies(a)
    _, now = snap.vacancies(b)
    for vid, (src, city) in now.items():
        if vid in old:
            continue
        out["vac_new"] += 1
        out[f"vac_src_{src}"] = out.get(f"vac_src_{src}", 0.0) + 1
        out[f"vac_city_{key(city)}"] = out.get(f"vac_city_{key(city)}", 0.0) + 1
    before = snap.json(a, "posted.json")
    after = snap.json(b, "posted.json")
    start = boundary(period.start).isoformat()
    for city, state in after.items():  # type: ignore[union-attr]
        if not isinstance(state, dict):
            continue
        if (state.get("counts_since") or "9") <= start:
            # Счётчики вышедших постов (vacante/autopost.count_post) шли весь период
            kinds: dict[str, float] = {}
            for day, row in (state.get("counts") or {}).items():
                if period.start.isoformat() <= day <= period.end.isoformat():
                    for kind, n in row.items():
                        kinds[kind] = kinds.get(kind, 0.0) + n
        else:
            # До счётчиков: новые id в списке опубликованных. Подборка добавляет туда несколько id, повтор «Срочно» —
            # ни одного, так что это примерно
            seen = set((before.get(city) or {}).get("ids") or [])  # type: ignore[union-attr]
            kinds = {}
            for i in state.get("ids") or []:
                if i not in seen:
                    kinds[posted_source(i)] = kinds.get(posted_source(i), 0.0) + 1
        total = sum(kinds.values())
        out[f"posts_city_{key(city)}"] = total
        out["posts"] += total
        for kind, n in kinds.items():
            out[f"posts_src_{kind}"] = out.get(f"posts_src_{kind}", 0.0) + n
    return out


def channel_numbers(snap: Snapshots, period: Period, now: datetime,
                    count: Callable[[str], int | None],
                    members: Callable[[Period], tuple[dict[str, tuple[float, float]], date | None]] | None) -> Numbers:
    """Свои каналы по городам: подписчиков сейчас (ch_<город>_subs), пришли и ушли за период (_joined, _gone,
    по счётчикам бота, если они шли весь период), изменение (_net) и просмотров на пост (_views, утренний замер)."""
    head = snap.sha_at(now)
    if not head:
        raise RuntimeError("нет снимка ветки data")
    from vacante import channels as own

    state = snap.json(head, "channels.json")
    posted = snap.json(head, "posted.json")
    # Работающие каналы, как у автопостинга (vacante/channels.live): из config/own_channels.yaml, у кого не always —
    # по отметке live в channels.json
    live = {c["chat"]: city for city, c in own.load().items()
            if c["always"] or (state.get(c["chat"]) or {}).get("live")}  # type: ignore[union-attr]
    counted: dict[str, tuple[float, float]] = {}
    since: date | None = None
    if members is not None:
        try:
            counted, since = members(period)
        except Exception as exc:  # noqa: BLE001 — без счётчиков остаётся разница замеров
            print(f"::warning title=Отчёт::каналы: счётчиков подписок нет ({type(exc).__name__})")
    full = since is not None and since < period.start  # счётчик шёл с начала периода
    out: Numbers = {}
    for chat, city in live.items():
        k = key(city)
        reach = [r for r in ((posted.get(city) or {}).get("reach") or []) if isinstance(r, dict)]  # type: ignore[union-attr]
        subs = count(chat)
        if subs is None and reach:
            subs = reach[-1].get("subscribers")
        if subs is None:
            continue
        out[f"ch_{k}_subs"] = float(subs)
        joined, gone = counted.get(chat.lower(), (0.0, 0.0))
        if full:
            out[f"ch_{k}_joined"], out[f"ch_{k}_gone"] = joined, gone
            out[f"ch_{k}_net"] = joined - gone
        else:
            # Утренний замер в первый день периода: подписчики сейчас минус тогда
            first = next((r for r in reach if r.get("on") == period.start.isoformat()), None)
            if first and first.get("subscribers") is not None:
                out[f"ch_{k}_net"] = float(subs - first["subscribers"])
        views = [r["views"] for r in reach
                 if r.get("views") is not None and period.start.isoformat() <= r.get("on", "") <= (period.end + timedelta(days=1)).isoformat()]
        if views:
            out[f"ch_{k}_views"] = sum(views) / len(views)
    out["ch_counted"] = 1.0 if full else 0.0
    if since is not None:
        out["ch_since"] = float(since.toordinal())
    return out
