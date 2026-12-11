"""Хранилище вакансий: JSON-файлы в папке данных (в CI это ветка data)."""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from vacante.direct import SOURCE as EMPLOYER_SOURCE
from vacante.geo import distance_km
from vacante.models import Vacancy
from vacante.parse import word_set
from vacante.venues import key as employer_key

NEAR_DUPLICATE = 0.85  # доля общих слов, начиная с которой два поста считаем одной вакансией
# Тот же пост с чуть другим набором профессий в заголовке («Кассир, Бариста» и «Бариста»): общая профессия и почти
# весь текст общий. Разные вакансии одного заведения по одному шаблону («Пекарь» и «Официант») профессий не делят
SAME_POST = 0.9
# Один работодатель, одна должность, один город — одна вакансия, даже если объявление переписали: другой заголовок,
# зарплата, адрес. Hella Good Taxi за четыре часа 28.11.2026 дал в @rabota4almaty три разных текста «Водитель»
# (общих слов 37–52%), склейка по тексту их не узнала, и на сайте стояли три карточки (vacante.store.fold).
# Разные места — точки дальше SAME_EMPLOYER_FAR_KM — это разные филиалы сети (Magnum на двух складах), и тогда
# вакансия одна, только если и текст общий хотя бы наполовину
SAME_EMPLOYER_FAR_KM = 1.5
SAME_EMPLOYER_FAR_TEXT = 0.5
# Номер в объявлениях больше чем SHARED_NUMBER_TITLES разных должностей или больше чем SHARED_NUMBER_CARDS карточек —
# номер канала (подпись поста) или кадрового агентства: по нему не склеиваем (store.fold)
SHARED_NUMBER_TITLES = 3
SHARED_NUMBER_CARDS = 10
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
    # Карточки, которые fold склеил с другой: пост пришёл снова (hh, перечитывание каналов) — это та же карточка
    for v in result:
        for old_id in v.merged_ids:
            by_id.setdefault(old_id, v)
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
            # и отпечаток номера (карточки, собранные до отпечатков, получают его при перечитывании каналов)
            if known.id == new.id and new.phone_key:
                known.phone_key = new.phone_key
            # Сохранённой раньше вакансии hh достаётся id работодателя на hh (для карточки компании в CRM)
            if known.id == new.id and new.employer_hh and not known.employer_hh:
                known.employer_hh = new.employer_hh
            # hh отдал вакансию ещё раз (перечитывание за две недели): точка на карте берётся свежая
            if known.id == new.id and new.lat is not None:
                known.lat, known.lon, known.geo, known.approx = new.lat, new.lon, new.geo, new.approx
            # Работодатель поднял вакансию на hh (или объявление на OLX): дата публикации новая, как у повторов ниже,
            # значит место ещё открыто
            if new.posted_at > known.posted_at:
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
            # Номер повтора нужен склейке по номеру (fold): следующее переписанное объявление найдётся по нему
            twin.phone_key = twin.phone_key or new.phone_key
            by_id[new.id] = twin
            continue
        result.append(new)
        by_id[new.id] = new
        by_fp[new.fingerprint] = new
        words[new.id] = word_set(new.text)
    return result


def _exact(v: Vacancy) -> bool:
    return v.lat is not None and v.lon is not None and not v.approx


def _same_job(a: Vacancy, b: Vacancy, words: dict[str, set[str]]) -> bool:
    """Одна ли это вакансия у одного работодателя в одном городе (ключ работодателя совпал, см. fold)."""
    # Профессии те же, или одна карточка целиком входит в другую («Повар» и «Повар, Бариста»), как в merge
    a_roles, b_roles = set(a.title.split(", ")), set(b.title.split(", "))
    if not (a_roles <= b_roles or b_roles <= a_roles):
        return False
    # Точки нет или она примерная — место неизвестно, считаем тем же
    if not (_exact(a) and _exact(b) and distance_km((a.lat, a.lon), (b.lat, b.lon)) > SAME_EMPLOYER_FAR_KM):
        return True
    for v in (a, b):
        if v.id not in words:
            words[v.id] = word_set(v.text)
    return _jaccard(words[a.id], words[b.id]) >= SAME_EMPLOYER_FAR_TEXT


def _shared_numbers(vacancies: list[Vacancy]) -> set[str]:
    """Отпечатки номеров, по которым склеивать нельзя: номер стоит в объявлениях многих разных должностей. Это номер
    канала в подписи поста или кадрового агентства, он общий у разных работодателей."""
    titles: dict[str, set[str]] = defaultdict(set)
    cards: dict[str, int] = defaultdict(int)
    for v in vacancies:
        if v.phone_key:
            titles[v.phone_key].add(v.title)
            cards[v.phone_key] += 1
    return {k for k in titles if len(titles[k]) > SHARED_NUMBER_TITLES or cards[k] > SHARED_NUMBER_CARDS}


def _fold_keys(v: Vacancy, shared: set[str]) -> list[str]:
    keys = [employer_key(v.employer.strip(), v.city)] if (v.employer or "").strip() else []
    if v.phone_key and v.phone_key not in shared:
        keys.append(f"tel:{v.city}:{v.phone_key}")
    return keys


def _employer_of(v: Vacancy) -> str | None:
    return employer_key(v.employer.strip(), v.city) if (v.employer or "").strip() else None


def fold(vacancies: list[Vacancy], known: set[str]) -> tuple[list[Vacancy], list[Vacancy]]:
    """Склеивает карточки одной вакансии одного работодателя: тот же город и должность и тот же работодатель
    (vacante.venues.key) или номер в посте (phone_key; работодатели при этом не должны различаться), а разные
    места — см. SAME_EMPLOYER_FAR_KM. Возвращает (оставшиеся карточки в прежнем порядке, склеенные).

    Остаётся карточка от работодателя (бот, сайт, кабинет), потом та, что уже была на сайте (known — id прошлого
    прогона), потом самая ранняя. Две карточки от работодателей не склеиваются: каждую он разместил и оплатил сам.
    Склеенная уходит в also_seen_in оставшейся, как повтор в merge. Если у неё уже была страница на сайте (id в
    known), id идёт в merged_ids: страница становится переходом на оставшуюся (vacante.site.build), а merge
    узнаёт этот пост, когда он придёт снова. Точки по адресам ставит геокодер, поэтому fold идёт после него.
    """
    order = sorted(vacancies, key=lambda v: (v.source != EMPLOYER_SOURCE, v.id not in known, v.posted_at, v.id))
    shared = _shared_numbers(vacancies)
    by_key: dict[str, list[Vacancy]] = defaultdict(list)
    # Работодатель оставшейся карточки: её собственный или первый названный среди склеенных с ней. Карточка без
    # работодателя, склеенная по номеру с «Zara», уже не примет «Mango» с тем же номером (агентство)
    employer_of: dict[str, str | None] = {}
    words: dict[str, set[str]] = {}
    gone: set[str] = set()
    folded = []
    for v in order:
        keys = _fold_keys(v, shared) if v.city else []
        name = _employer_of(v)

        def fits(o: Vacancy) -> bool:
            if o.source == v.source == EMPLOYER_SOURCE:
                return False
            # Работодатели не противоречат: совпадают или хотя бы один не назван (тогда говорит номер)
            if name and employer_of[o.id] and name != employer_of[o.id]:
                return False
            return _same_job(o, v, words)

        twin = next((o for k in keys for o in by_key[k] if fits(o)), None)
        if twin is None:
            employer_of[v.id] = name
            for k in keys:
                by_key[k].append(v)
            continue
        employer_of[twin.id] = employer_of[twin.id] or name
        # Как в merge: у карточки название и текст той, где профессий больше. Текст работодателя не трогаем
        if twin.source != EMPLOYER_SOURCE and set(v.title.split(", ")) > set(twin.title.split(", ")):
            twin.title, twin.title_kk, twin.text = v.title, v.title_kk, v.text
            words.pop(twin.id, None)
        for url in (v.source_url, *v.also_seen_in):
            if url != twin.source_url and url not in twin.also_seen_in:
                twin.also_seen_in.append(url)
        for old_id in ([v.id] if v.id in known else []) + v.merged_ids:
            if old_id not in twin.merged_ids:
                twin.merged_ids.append(old_id)
        twin.posted_at = max(twin.posted_at, v.posted_at)
        # Оплаченный в кабинете «Про» склеенной карточки переходит к оставшейся (vacante.collect.apply_boosts)
        if v.top_until and (twin.top_until is None
                            or datetime.fromisoformat(v.top_until) > datetime.fromisoformat(twin.top_until)):
            twin.top_until = v.top_until
        # Номер склеенной карточки теперь знает и оставшаяся: по нему найдутся следующие повторы
        twin.phone_key = twin.phone_key or v.phone_key
        for k in _fold_keys(twin, shared):
            if twin not in by_key[k]:
                by_key[k].append(twin)
        gone.add(v.id)
        folded.append(v)
    kept = [v for v in vacancies if v.id not in gone]
    # Карточка снова своя (разбор поменял работодателя или должность): у неё опять своя страница, не переход
    live = {v.id for v in kept}
    for v in kept:
        v.merged_ids = [i for i in v.merged_ids if i not in live]
    return kept, folded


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
