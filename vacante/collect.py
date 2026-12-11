"""Один проход сбора: каналы → разбор → склейка дублей → сохранение."""

from __future__ import annotations

import hashlib
import logging
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

import httpx
import yaml

from vacante import direct as direct_jobs
from vacante import closed, contacts, geocode, optout, parse, quality
from vacante.journal import Journal
from vacante.models import RawPost, Vacancy
from vacante.parse import explain, split_title
from vacante.sources import hh, olx, telegram
from vacante.store import MAX_AGE_DAYS, expire, fold, load_state, load_vacancies, merge, save_state, save_vacancies

log = logging.getLogger(__name__)


def parser_version() -> str:
    """Меняется при любой правке правил разбора или поиска контактов: тогда каналы перечитываются."""
    rules = Path(parse.__file__).read_bytes() + Path(contacts.__file__).read_bytes()
    return hashlib.sha1(rules).hexdigest()[:12]


def with_contact(vacancy: Vacancy, post: RawPost, secret: bytes | None = None) -> Vacancy:
    """Виды контактов и отпечаток номера берём из исходного поста: в сохранённом тексте номеров и ссылок уже нет."""
    vacancy.contact = contacts.kinds(post.text, post.links, post.channel)
    vacancy.phone_key = contacts.phone_key(post.text, post.links, post.channel, secret)
    return vacancy


def load_channels(config_path: Path) -> list[dict]:
    config = yaml.safe_load(config_path.read_text("utf-8"))
    return [c for c in config["channels"] if c.get("enabled", True)]


def disabled_channels(config_path: Path) -> set[str]:
    """Каналы с enabled: false: их уже собранные карточки с сайта уходят сразу, а не через две недели."""
    config = yaml.safe_load(config_path.read_text("utf-8"))
    return {c["username"].lower() for c in config["channels"] if not c.get("enabled", True)}


def reparse(vacancies: list[Vacancy], cities: dict[str, str | None],
            dropped: dict[str, str] | None = None) -> list[Vacancy]:
    """Заново разбирает сохранённые карточки, чтобы улучшения разбора доходили и до уже собранных вакансий.

    Разбирается сохранённый (очищенный) текст. id, дата и склейки с повторами остаются прежними,
    а карточки, которые новый разбор не считает вакансиями, уходят (их причины пишутся в dropped).
    """
    result = []
    for old in vacancies:
        channel, _, post_id = old.id.rpartition("-")
        raw = RawPost(old.source, channel, int(post_id), old.source_url, old.text,
                      datetime.fromisoformat(old.posted_at), cities.get(channel, old.city))
        new, reason = explain(raw)
        if new is None:
            if dropped is not None:
                dropped[old.id] = reason
            continue
        new.posted_at, new.fingerprint, new.also_seen_in = old.posted_at, old.fingerprint, old.also_seen_in
        new.merged_ids = old.merged_ids
        new.contact = old.contact  # из очищенного текста контакты не узнать, они были в исходном посте
        new.phone_key = old.phone_key
        new.top_until = old.top_until  # «Про» из кабинета работодателя: срок обновляет apply_boosts
        result.append(new)
    return result


def apply_boosts(vacancies: list[Vacancy], boosts: dict[str, str], now: datetime) -> int:
    """«Про», оплаченный в кабинете работодателя на сайте (bot/src/xpro.js, таблица ext_boosts): вакансия из канала,
    hh или OLX до этого срока первая в списке города с «🔥 Срочно», не уходит с сайта по возрасту и выходит в канал
    с закрепом (vacante.autopost). Ищем по id карточки и по id склеенных с ней (store.fold). У вакансий из бота свой
    срок (direct). Возвращает, сколько вакансий сейчас с таким Про."""
    count = 0
    for v in vacancies:
        if v.source == direct_jobs.SOURCE:
            continue
        v.top_until = max((boosts[i] for i in (v.id, *v.merged_ids) if i in boosts),
                          key=datetime.fromisoformat, default=None)
        count += v.is_top(now)
    return count


def run(config_path: Path, data_dir: Path, max_age_days: int = MAX_AGE_DAYS, fetch=telegram.fetch_channel,
        now: datetime | None = None, direct: list[Vacancy] | None = None, from_hh=hh.collect,
        locate=None, from_olx=olx.collect, check_hh=hh.recheck, boosts: dict[str, str] | None = None) -> dict:
    """direct: одобренные вакансии от работодателей из бота (vacante.direct). None значит, что базу бота
    прочитать не удалось или её нет: тогда такие вакансии на сайте остаются как были.
    boosts: «Про» из кабинета работодателя для вакансий из каналов, hh и OLX: id → до когда (apply_boosts).
    None — базу бота не прочитать: сроки остаются как были.
    from_hh: новые вакансии hh.kz (vacante.sources.hh), None — источник выключен или недоступен.
    from_olx: новые вакансии OLX.kz (vacante.sources.olx), None — источник выключен или OLX не отдал данные.
    check_hh: открыты ли ещё на hh сохранённые вакансии hh, которым пора уходить (vacante.sources.hh.recheck):
    {id: дата публикации или None, если закрыта}; None — источник выключен или hh недоступен.
    locate: точки по адресам для вакансий без точки (vacante.geocode.locate); None — без них, как в тестах."""
    now = now or datetime.now(timezone.utc)
    channels = load_channels(config_path)
    state = load_state(data_dir)
    last_ids: dict[str, int] = state.setdefault("last_post_id", {})
    journal = Journal.load(data_dir)
    # Журнала ещё нет или правила разбора поменялись: перечитываем каналы за все две недели,
    # чтобы в журнале была полная картина, а посты, отброшенные старыми правилами, получили
    # второй шанс. Уже собранные посты при этом не задваиваются: склейка узнаёт их по id.
    version = parser_version()
    # Текстов отброшенных постов ещё нет (rejected.json): тоже перечитываем, чтобы агенту-технологу было что смотреть.
    rejected = quality.load_rejected(data_dir)
    rescan = journal is None or rejected is None or state.get("parser") != version
    rejected = rejected or {}
    state["parser"] = version
    journal = journal or Journal()
    stats = {"channels": len(channels), "failed": 0, "posts": 0, "vacancies": 0}
    incoming = []
    secret = contacts.phone_secret()
    with telegram.make_client() as client:
        for ch in channels:
            name = ch["username"]
            try:
                posts = fetch(client, name, ch.get("city"), since_id=0 if rescan else last_ids.get(name, 0),
                              max_age_days=max_age_days)
            except httpx.HTTPError as exc:
                log.warning("канал %s: %s", name, exc)
                stats["failed"] += 1
                journal.checked(name, ch.get("city"), now, error=type(exc).__name__)
                continue
            except telegram.NoFeed:
                log.warning("канал %s: на t.me/s нет ленты постов", name)
                stats["failed"] += 1
                journal.checked(name, ch.get("city"), now, error="нет ленты: превью выключено или канал сменил адрес")
                continue
            journal.checked(name, ch.get("city"), now, posts=len(posts))
            stats["posts"] += len(posts)
            for post in posts:
                vacancy, reason = explain(post)
                journal.add(post, vacancy, reason)
                if vacancy:
                    incoming.append(with_contact(vacancy, post, secret))
                else:
                    item = quality.rejected_item(post, reason)
                    rejected[item["id"]] = item
            if posts:
                last_ids[name] = max(last_ids.get(name, 0), *(p.post_id for p in posts))
    journal.channels = {c["username"]: journal.channels[c["username"]] for c in channels}  # убранные из конфига уходят
    stats["vacancies"] = len(incoming)
    if (hh_vacancies := from_hh(state, now)) is not None:
        stats["hh"] = len(hh_vacancies)
        incoming += hh_vacancies
    if (olx_vacancies := from_olx(state, now)) is not None:
        stats["olx"] = len(olx_vacancies)
        incoming += olx_vacancies
    incoming.sort(key=lambda v: v.posted_at)
    cities = {ch["username"].lower(): ch.get("city") for ch in channels}
    dropped: dict[str, str] = {}
    saved = load_vacancies(data_dir)
    # Графики hh, сохранённые до hh.tidy_schedule, приводим к короткому виду (повтор ничего не меняет)
    for v in saved:
        if v.source == hh.SOURCE and v.schedule:
            v.schedule = hh.tidy_schedule(v.schedule)
    from_bot = [v for v in saved if v.source == direct_jobs.SOURCE]
    if direct is not None:
        # Закрытые работодателем уходят, новые одобренные приходят. Склейки с повторами
        # из каналов сохраняем: такие повторы сами больше не приходят.
        previous = {v.id: v for v in from_bot}
        for v in direct:
            if v.id in previous:
                v.also_seen_in, v.merged_ids = previous[v.id].also_seen_in, previous[v.id].merged_ids
                v.posted_at = max(v.posted_at, previous[v.id].posted_at)
        from_bot = direct
        stats["direct"] = len(direct)
    # Правилами заново разбираем только посты из каналов: у вакансий hh поля уже разложены по полочкам
    off = disabled_channels(config_path)
    existing = reparse([v for v in saved if v.source == "telegram" and v.id.rpartition("-")[0].lower() not in off],
                       cities, dropped)
    from_hh_saved = [v for v in saved if v.source == hh.SOURCE]
    from_olx_saved = [v for v in saved if v.source == olx.SOURCE]
    for v in from_hh_saved:
        if v.title_kk is None:  # сохранённые до разделения двуязычных названий
            v.title, v.title_kk = split_title(v.title)
        if v.lat is not None and v.geo is None:  # точки, сохранённые до поля geo, поставил hh
            v.geo = hh.SOURCE
    # Вакансии hh, которым пора уходить по общему сроку: открытые на hh остаются (store.leaves_at), закрытые уходят
    # сейчас и попадают в архив закрытых, как у кого вышел срок
    closed_on_hh: set[str] = set()
    if (checked := check_hh(from_hh_saved, now)) is not None:
        still_open = 0
        for v in from_hh_saved:
            if v.id not in checked:
                continue
            if (published := checked[v.id]) is None:
                closed_on_hh.add(v.id)
            else:
                v.checked_at = now.isoformat()
                v.posted_at = max(v.posted_at, published)
                still_open += 1
        # Работодатель закрыл на hh объявление карточки, а склеенное с ним (store.merge, store.fold) ещё открыто:
        # вакансия остаётся, пока открыто хоть одно
        twins = {v.id: hh.twin_ids(v) for v in from_hh_saved if v.id in closed_on_hh}
        stubs = [replace(v, id=t, checked_at=None) for v in from_hh_saved for t in twins.get(v.id, [])]
        if stubs and (again := check_hh(stubs, now)):
            for v in from_hh_saved:
                if open_twins := [at for t in twins.get(v.id, []) if (at := again.get(t))]:
                    closed_on_hh.discard(v.id)
                    v.checked_at = now.isoformat()
                    v.posted_at = max(v.posted_at, *open_twins)
                    still_open += 1
        stats["hh_checked"] = {"open": still_open, "closed": len(closed_on_hh)}
    # Вакансии от работодателей первыми: повтор той же вакансии из канала склеится с ними, а не наоборот
    merged = merge(from_bot + existing + from_hh_saved + from_olx_saved, incoming)
    if boosts is not None:
        # До снятия по возрасту: оплаченная вакансия остаётся на сайте весь срок Про
        stats["pro"] = apply_boosts(merged, boosts, now)
    # Работодатели, попросившие убрать вакансии (config/opt_out.yaml): уходят с сайта, в архив закрытых не попадают
    if rules := optout.load(config_path.parent):
        kept = [v for v in merged if not optout.blocked(v, rules)]
        stats["opt_out"] = len(merged) - len(kept)
        merged = kept
    vacancies = [v for v in expire(merged, max_age_days, now) if v.id not in closed_on_hh]
    # Точка hh без номера дома — примерная (центр города или района): и у сохранённых раньше вакансий hh
    for v in vacancies:
        if v.geo == hh.SOURCE and v.lat is not None and hh.rough_point(v.address):
            v.approx = True
    if locate is not None:
        # Точку из OpenStreetMap каждый прогон ставит заново кеш геокодера: посты из каналов и так разбираются
        # заново, а сохранённым вакансиям hh и от работодателей так доходит пересчёт точки в кеше
        for v in vacancies:
            if v.geo == geocode.SOURCE:
                v.lat = v.lon = v.geo = None
                v.approx = False
        stats["geocode"] = locate(vacancies, data_dir, now)
    # Одна вакансия одного работодателя под разными текстами — одна карточка (store.fold). После геокодера:
    # по точкам видно, одно это место или разные филиалы
    live = vacancies
    vacancies, folded = fold(vacancies, {v.id for v in saved})
    stats["folded"] = len(folded)
    journal.settle(vacancies, dropped, max_age_days, now)
    for v in saved:
        if v.id in dropped:
            rejected[v.id] = quality.dropped_item(v, dropped[v.id])
    save_vacancies(data_dir, vacancies)
    save_state(data_dir, state)
    journal.save(data_dir)
    quality.save_rejected(data_dir, rejected, journal.posts)
    # Архив для страницы 404 (vacante.closed): помним только тех, у кого вышел срок или кого закрыл работодатель
    # Склеенные fold не закрыты: их страницы ведут на оставшуюся карточку
    stats["closed"] = closed.update(data_dir, closed.leavers(saved, merged, live, direct), vacancies,
                                    set(cities), now)
    stats["total"] = len(vacancies)
    return stats
