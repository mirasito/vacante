"""Хранилище вакансий: JSON-файлы в папке данных (в CI это ветка data)."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from vacante.direct import SOURCE as EMPLOYER_SOURCE
from vacante.models import Vacancy
from vacante.parse import word_set

NEAR_DUPLICATE = 0.85  # доля общих слов, начиная с которой два поста считаем одной вакансией
# Тот же пост с чуть другим набором профессий в заголовке («Кассир, Бариста» и «Бариста»): общая профессия и почти
# весь текст общий. Разные вакансии одного заведения по одному шаблону («Пекарь» и «Официант») профессий не делят
SAME_POST = 0.9
# Сколько дней вакансия живёт на сайте (expire). По этому же числу страница вакансии называет Google
# срок объявления: validThrough в разметке JobPosting (vacante/site/build.py)
MAX_AGE_DAYS = 14
# Вакансия, которую работодатель разместил сам (через бота, сайт или кабинет), живёт дольше: Базовый тариф обещает
# 30 дней на сайте и в приложении (страница «Работодателям», бот, публичная оферта /oferta/)
EMPLOYER_DAYS = 30
# Вакансия hh.kz: на hh она открыта до 30 дней с последней публикации, работодатель может закрыть её раньше.
# Дольше MAX_AGE_DAYS она остаётся у нас, только пока hh подтверждает, что она открыта (Vacancy.checked_at,
# vacante.sources.hh.recheck): каждое подтверждение держит её ещё CHECKED_DAYS, но не дольше HH_DAYS от публикации.
# Раньше все они уходили через 14 дней, хотя на hh были открыты: в декабре 2026 больше половины заходов Google
# на наши 404 приходилось на такие страницы, а из 10 наших объявлений в Google Jobs 9 были вакансиями hh
HH_SOURCE = "hh"  # vacante.sources.hh.SOURCE
HH_DAYS = 30
CHECKED_DAYS = 4


def load_vacancies(data_dir: Path) -> list[Vacancy]:
    path = data_dir / "vacancies.json"
    if not path.exists():
        return []
    return [Vacancy.from_dict(v) for v in json.loads(path.read_text("utf-8"))]


def save_vacancies(data_dir: Path, vacancies: list[Vacancy]) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    vacancies = sorted(vacancies, key=lambda v: v.posted_at, reverse=True)
    payload = json.dumps([v.to_dict() for v in vacancies], ensure_ascii=False, indent=1)
    (data_dir / "vacancies.json").write_text(payload + "\n", "utf-8")


def load_state(data_dir: Path) -> dict:
    path = data_dir / "state.json"
    return json.loads(path.read_text("utf-8")) if path.exists() else {"last_post_id": {}}


def save_state(data_dir: Path, state: dict) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "state.json").write_text(json.dumps(state, ensure_ascii=False, indent=1) + "\n", "utf-8")


def _jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def merge(existing: list[Vacancy], incoming: list[Vacancy]) -> list[Vacancy]:
    """Добавляет новые вакансии, склеивая повторы одной и той же вакансии из разных каналов.

    У повтора остаётся первая карточка: её ссылка-источник, а ссылки повторов уходят в
    also_seen_in. Дата берётся самая свежая: повторная публикация значит, что место ещё открыто.
    """
    result = list(existing)
    by_id = {v.id: v for v in result}
    by_fp = {v.fingerprint: v for v in result}
    words = {v.id: word_set(v.text) for v in result}
    for new in incoming:
        if new.id in by_id:
            # Пост перечитали заново: сохранённой до поиска контактов карточке достаются его контакты
            known = by_id[new.id]
            if known.id == new.id and new.source == "olx":
                known.contact = new.contact
            if known.id == new.id and not known.contact and new.contact:
                known.contact = new.contact
            # Сохранённой раньше вакансии hh достаётся id работодателя на hh (для карточки компании в CRM)
            if known.id == new.id and new.employer_hh and not known.employer_hh:
                known.employer_hh = new.employer_hh
            # hh отдал вакансию ещё раз (перечитывание за две недели): точка на карте берётся свежая
            if known.id == new.id and new.lat is not None:
                known.lat, known.lon, known.geo, known.approx = new.lat, new.lon, new.geo, new.approx
            # Работодатель поднял вакансию на hh (или объявление на OLX): дата публикации новая, как у повторов ниже,
            # значит место ещё открыто
            if known.id == new.id and new.posted_at > known.posted_at:
                known.posted_at = new.posted_at
            continue
        twin = by_fp.get(new.fingerprint)
        if twin is None:
            new_words = word_set(new.text)
            for old in result:
                if old.city != new.city:
                    continue
                # Другой набор профессий клеим, только если один целиком входит в другой: «Бариста» и «Бариста,
                # Кассир» — один пост, а «Бариста, Повар» и «Бариста, Кассир» — две разные вакансии
                old_roles, new_roles = set(old.title.split(", ")), set(new.title.split(", "))
                if old.title != new.title and not (old_roles <= new_roles or new_roles <= old_roles):
                    continue
                similar = _jaccard(words[old.id], new_words)
                if similar >= (NEAR_DUPLICATE if old.title == new.title else SAME_POST):
                    twin = old
                    break
        if twin is not None:
            # В повторе профессий больше: карточке достаются его название и текст, иначе лишняя профессия
            # пропала бы из фильтров и страниц профессий (они смотрят на название)
            if set(new.title.split(", ")) > set(twin.title.split(", ")):
                twin.title, twin.title_kk, twin.text = new.title, new.title_kk, new.text
                words[twin.id] = word_set(twin.text)
                by_fp[new.fingerprint] = twin
            if new.source_url != twin.source_url and new.source_url not in twin.also_seen_in:
                twin.also_seen_in.append(new.source_url)
            twin.posted_at = max(twin.posted_at, new.posted_at)
            by_id[new.id] = twin
            continue
        result.append(new)
        by_id[new.id] = new
        by_fp[new.fingerprint] = new
        words[new.id] = word_set(new.text)
    return result


def days_on_site(v: Vacancy, max_age_days: int = MAX_AGE_DAYS) -> int:
    """Сколько дней от публикации вакансия может прожить на сайте: от работодателя — EMPLOYER_DAYS, с hh — HH_DAYS
    (если hh подтверждает, что она открыта: leaves_at), но не меньше общего срока."""
    return max(max_age_days, {EMPLOYER_SOURCE: EMPLOYER_DAYS, HH_SOURCE: HH_DAYS}.get(v.source, max_age_days))


def leaves_at(v: Vacancy, max_age_days: int = MAX_AGE_DAYS) -> datetime:
    """Когда вакансия уходит с сайта (без «🔥 Срочно»). Вакансия hh живёт дольше общего срока, только пока hh
    подтверждает, что она открыта: CHECKED_DAYS от последнего подтверждения, но не дольше HH_DAYS от публикации."""
    posted = datetime.fromisoformat(v.posted_at)
    if v.source != HH_SOURCE:
        return posted + timedelta(days=days_on_site(v, max_age_days))
    until = posted + timedelta(days=max_age_days)
    if v.checked_at:
        confirmed = datetime.fromisoformat(v.checked_at) + timedelta(days=CHECKED_DAYS)
        until = max(until, min(confirmed, posted + timedelta(days=days_on_site(v, max_age_days))))
    return until


def expire(vacancies: list[Vacancy], max_age_days: int, now: datetime | None = None) -> list[Vacancy]:
    now = now or datetime.now(timezone.utc)
    # Оплаченное «🔥 Срочно» держит вакансию на сайте, даже если она старше срока
    return [v for v in vacancies if leaves_at(v, max_age_days) >= now or v.is_top(now)]
