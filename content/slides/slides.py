"""Слайдшоу vacante из своих данных: 6 кадров на русском и казахском для TikTok (фото-пост) и Instagram (карусель).

Кадры по схеме, которая лучше всего работает у слайдшоу приложений: 1 хук (герой vacante и чужое мнение, которое
мы проверяем), 2 что сравниваем, 3 цифры, 4 поворот, 5 vacante, 6 подписка и вопрос в комментарии. Цифры — медианы
зарплат, которые обещают работодатели в вакансиях на vacante.kz (те же правила, что у страницы /zarplaty/).

python content/slides/slides.py DATA_DIR OUT_DIR [ТЕМА ...] [--date 2026-12-08]

ТЕМА: compare:курьер:повар · cities:повар · city:astana · shifts. Без темы — тема дня из ротации (pick).
В OUT_DIR кладёт specs.json (кадры для render.mjs) и caption-<id>-<lang>.txt (подписи к посту).
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from vacante.models import Vacancy
from vacante.site import build, i18n
from vacante.store import load_vacancies

ASTANA = timezone(timedelta(hours=5))
NBSP = " "
LANGS = ("ru", "kk")
# Сколько вакансий с месячной оплатой нужно профессии, чтобы о ней говорить: в стране и в одном городе
MIN_COUNTRY, MIN_CITY = 10, 5
# Пары для «кто зарабатывает больше». Порядок внутри пары не важен: хук всегда приписывает другу ошибочное мнение
PAIRS = [("Курьер", "Повар"), ("Официант", "Продавец-консультант"), ("Сварщик", "Электрик"),
         ("Водитель", "Кладовщик"), ("Бармен", "Официант"), ("Автомеханик", "Слесарь"),
         ("Торговый представитель", "Администратор"), ("Монтажник", "Строитель"), ("Пекарь", "Повар"),
         ("Курьер", "Водитель"), ("Сборщик заказов", "Кладовщик"), ("Массажист", "Парикмахер")]
# Профессии для «где платят больше всего» и города для «топ зарплат города»
CITY_PROFS = ["Повар", "Водитель", "Официант", "Продавец-консультант", "Кладовщик", "Электрик", "Курьер",
              "Администратор", "Слесарь", "Торговый представитель"]
CITY_TOPS = ["almaty", "astana", "shymkent", "karaganda", "aktobe", "pavlodar", "atyrau", "ust-kamenogorsk"]


def money(n: int) -> str:
    return f"{n:,}".replace(",", NBSP) + NBSP + "₸"


def plural(n: int, one: str, few: str, many: str) -> str:
    """1 вакансия, 2 вакансии, 5 вакансий."""
    if n % 10 == 1 and n % 100 != 11:
        return one
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return few
    return many


def how_much_more(hi: int, lo: int, lang: str) -> str:
    """«в 2 раза больше» от полутора раз, иначе «на 25% больше»; по-казахски «2 есе көп», «25% көп»."""
    ratio = hi / lo
    if ratio >= 1.5:
        r = f"{round(ratio * 2) / 2:g}".replace(".", ",")
        return f"{r} есе көп" if lang == "kk" else f"в {r} раза больше"
    pct = round((hi - lo) * 100 / lo)
    return f"{pct}% көп" if lang == "kk" else f"на {pct}% больше"


def vac_count(n: int, lang: str) -> str:
    if lang == "kk":
        return f"{n} вакансия"
    return f"{n} {plural(n, 'вакансия', 'вакансии', 'вакансий')}"


def prof_name(name: str, lang: str) -> str:
    return i18n.TITLES_KK.get(name, name) if lang == "kk" else name


def tag(s: str) -> str:
    """Хэштег из названия: «Продавец-консультант» → «продавецконсультант»."""
    return "".join(ch for ch in s.lower() if ch.isalnum())


def low(s: str) -> str:
    return s[:1].lower() + s[1:]


MONTHS_KK = ("қаңтар", "ақпан", "наурыз", "сәуір", "мамыр", "маусым", "шілде", "тамыз", "қыркүйек", "қазан",
             "қараша", "желтоқсан")


def date_label(day: date, lang: str) -> str:
    if lang == "kk":
        return f"{day.day} {MONTHS_KK[day.month - 1]} {day.year}"
    return f"{day.day} {build.MONTHS_RU[day.month - 1]} {day.year}"


@dataclass
class Stats:
    """Медианы зарплат: по профессии в стране, по профессии в каждом городе, оплата за смену."""
    day: date
    country: dict[str, tuple[int, int, int, int]] = field(default_factory=dict)  # профессия → (n, медиана, q1, q3)
    cities: dict[str, dict[str, tuple[int, int, int, int]]] = field(default_factory=dict)  # город → профессия → …
    shifts: dict[str, tuple[int, int, int, int]] = field(default_factory=dict)
    shift_cities: dict[str, int] = field(default_factory=dict)  # город → вакансий с оплатой за смену


def collect(vacancies: list[Vacancy], day: date) -> Stats:
    by_prof: dict[str, list[Vacancy]] = defaultdict(list)
    by_city: dict[str, dict[str, list[Vacancy]]] = defaultdict(lambda: defaultdict(list))
    stats = Stats(day)
    for v in vacancies:
        for slug in build.professions_of(v):
            name = build.PROFESSIONS[slug]
            by_prof[name].append(v)
            if v.city:
                by_city[v.city][name].append(v)
        if v.city and build.pay_of(v, "day"):
            stats.shift_cities[v.city] = stats.shift_cities.get(v.city, 0) + 1
    for name, items in by_prof.items():
        if (s := build.pay_stats(items)) and s[0] >= MIN_COUNTRY:
            stats.country[name] = s
        if (s := build.pay_stats(items, "day")) and s[0] >= MIN_COUNTRY:
            stats.shifts[name] = s
    for city, profs in by_city.items():
        rows = {name: s for name, items in profs.items() if (s := build.pay_stats(items)) and s[0] >= MIN_CITY}
        if rows:
            stats.cities[city] = rows
    return stats


def bars(rows: list[tuple[str, int, str]], unit: str, accent: int = 0) -> dict:
    """Кадр с полосками: rows — (подпись, число, подпись под ней)."""
    return {"rows": [{"label": label, "value": value, "text": money(value), "note": note} for label, value, note in rows],
            "unit": unit, "accent": accent}


def frames_common(lang: str, teaser: str, cards: list[tuple[str, str, str]]) -> tuple[dict, dict]:
    """Кадры 5 и 6. cards — три карточки в телефоне: (должность, город, зарплата)."""
    cards_json = [{"title": t, "where": w, "pay": p} for t, w, p in cards[:3]]
    if lang == "kk":
        app = {"kind": "app", "cards": cards_json, "title": "Жалақысы көрсетілген барлық вакансия — бір лентада",
               "text": "Қала, мамандық, үйге жақын — сүзгімен табыңыз", "cta": "vacante.kz"}
        follow = {"kind": "follow", "title": f"Жазылыңыз: ертең — {teaser}",
                  "text": "Қалаңызды пікірге жазыңыз — келесі шығарылым сол туралы", "cta": "Сілтеме профильде"}
    else:
        app = {"kind": "app", "cards": cards_json, "title": "Все вакансии с зарплатой — в одной ленте",
               "text": "Город, профессия, рядом с домом — найди за минуту", "cta": "vacante.kz"}
        follow = {"kind": "follow", "title": f"Подпишись: завтра — {teaser}",
                  "text": "Напиши свой город в комментариях — следующий выпуск про него", "cta": "Ссылка в профиле"}
    return app, follow


def source_line(lang: str, day: date) -> str:
    if lang == "kk":
        return f"vacante.kz вакансияларындағы жалақы медианасы, {date_label(day, lang)}"
    return f"Медиана зарплат в вакансиях vacante.kz, {date_label(day, lang)}"


@dataclass
class Show:
    id: str
    lang: str
    frames: list[dict]
    caption: str


def caption(lang: str, hook: str, day: date, tags: list[str]) -> str:
    if lang == "kk":
        body = (f"{hook}\n\nЖұмыс берушілер vacante.kz вакансияларында уәде еткен жалақы, "
                f"{date_label(day, lang)}. Барлық вакансия — профильдегі сілтемеде.")
    else:
        body = (f"{hook}\n\nЗарплаты, которые обещают работодатели в вакансиях vacante.kz, "
                f"{date_label(day, lang)}. Все вакансии — по ссылке в профиле.")
    return body + "\n\n" + " ".join("#" + t for t in tags[:5])  # Instagram с декабря 2025 берёт не больше 5 хэштегов


def compare(stats: Stats, a: str, b: str, lang: str, teaser: str) -> Show | None:
    """Кто зарабатывает больше: друг уверен в том, кто на деле получает меньше."""
    if a not in stats.country or b not in stats.country:
        return None
    hi, lo = sorted((a, b), key=lambda p: -stats.country[p][1])
    (n_hi, m_hi, q1_hi, q3_hi), (n_lo, m_lo, _, _) = stats.country[hi], stats.country[lo]
    if m_hi == m_lo:
        return None
    H, L = prof_name(hi, lang), prof_name(lo, lang)
    more = how_much_more(m_hi, m_lo, lang)
    cities = sorted(((c, rows[hi]) for c, rows in stats.cities.items() if hi in rows), key=lambda x: -x[1][1])[:5]
    if lang == "kk":
        hook = f"Досым: «{L} көбірек табады». Мен вакансияларды тексердім"
        setup = {"kind": "setup", "title": f"{H} әлде {low(L)}: кім көп табады?",
                 "lines": [f"{H}: жалақысы бар {vac_count(n_hi, lang)}", f"{L}: жалақысы бар {vac_count(n_lo, lang)}"],
                 "text": "Жұмыс берушілер вакансияда уәде ететін сома"}
        nums = {"kind": "bars", "title": "Айына қанша төлейді", **bars(
            [(H, m_hi, vac_count(n_hi, lang)), (L, m_lo, vac_count(n_lo, lang))], "медиана, ₸/ай"),
                "bubble": f"{H} {more}!", "source": source_line(lang, stats.day)}
        twist_title = f"{H}: қай қалада көп төлейді"
        range_title = f"{H}: вакансиялардың жартысы"
        range_text = f"{money(q1_hi)} мен {money(q3_hi)} аралығында"
        bubble2 = "Қалаға байланысты!"
    else:
        hook = f"Друг: «{L} зарабатывает больше». Я проверил вакансии"
        setup = {"kind": "setup", "title": f"{H} или {low(L)}: кто зарабатывает больше?",
                 "lines": [f"{H}: {vac_count(n_hi, lang)} с зарплатой", f"{L}: {vac_count(n_lo, lang)} с зарплатой"],
                 "text": "Сравниваю то, что работодатели обещают в вакансиях"}
        nums = {"kind": "bars", "title": "Сколько платят в месяц", **bars(
            [(H, m_hi, vac_count(n_hi, lang)), (L, m_lo, vac_count(n_lo, lang))], "медиана, ₸ в месяц"),
                "bubble": f"{H} — {more}!", "source": source_line(lang, stats.day)}
        twist_title = f"{H}: где платят больше всего"
        range_title = f"{H}: половина вакансий"
        range_text = f"от {money(q1_hi)} до {money(q3_hi)}"
        bubble2 = "Зависит от города!"
    if len(cities) >= 3:
        twist = {"kind": "bars", "title": twist_title, **bars(
            [(build.city_name(c, lang), s[1], vac_count(s[0], lang)) for c, s in cities], nums["unit"]),
                 "bubble": bubble2, "source": source_line(lang, stats.day)}
    else:
        twist = {"kind": "range", "title": range_title, "big": range_text, "bubble": bubble2,
                 "source": source_line(lang, stats.day)}
    app, follow = frames_common(lang, teaser, [(H, build.city_name(c, lang), money(st[1])) for c, st in cities]
                                or [(H, build.city_name(None, lang), money(m_hi))])
    frames = [{"kind": "hook", "bubble": hook, "mouth": "talk", "arms": "phone"}, setup, nums, twist, app, follow]
    tags = (["жұмыс", "вакансия", "жалақы", "қазақстан"] if lang == "kk" else ["работа", "вакансии", "зарплата", "казахстан"])
    tags.append(tag(prof_name(hi, lang)))
    sid = f"compare-{build.slugify(hi)}-{build.slugify(lo)}"
    return Show(sid, lang, frames, caption(lang, hook, stats.day, tags))


def prof_cities(stats: Stats, prof: str, lang: str, teaser: str) -> Show | None:
    """Где профессия зарабатывает больше всего: города от большей медианы к меньшей."""
    cities = sorted(((c, rows[prof]) for c, rows in stats.cities.items() if prof in rows), key=lambda x: -x[1][1])
    if len(cities) < 3 or prof not in stats.country:
        return None
    P = prof_name(prof, lang)
    s_hi, s_lo = cities[0][1], cities[-1][1]
    diff = s_hi[1] - s_lo[1]
    if diff <= 0:
        return None
    if lang == "kk":
        hook = f"Досым: «{P} барлық жерде бірдей табады». Мен вакансияларды тексердім"
        setup = {"kind": "setup", "title": f"{P}: қай қалада көп төлейді?",
                 "lines": [f"Қазақстан бойынша {vac_count(stats.country[prof][0], lang)}", f"{len(cities)} қала"],
                 "text": "Жұмыс берушілер вакансияда уәде ететін сома"}
        nums_title, unit, bubble = "Айына қанша төлейді", "медиана, ₸/ай", f"Айырмасы {money(diff)}!"
        twist = {"kind": "range", "title": f"{P}: Қазақстан бойынша вакансиялардың жартысы",
                 "big": f"{money(stats.country[prof][2])} мен {money(stats.country[prof][3])} аралығында",
                 "bubble": "Сүзгімен ең жақсысын таңда", "source": source_line(lang, stats.day)}
    else:
        hook = f"Друг: «{P} везде получает одинаково». Я проверил вакансии"
        setup = {"kind": "setup", "title": f"{P}: в каком городе платят больше?",
                 "lines": [f"{vac_count(stats.country[prof][0], lang)} по Казахстану", f"{len(cities)} {plural(len(cities), 'город', 'города', 'городов')}"],
                 "text": "Сравниваю то, что работодатели обещают в вакансиях"}
        nums_title, unit, bubble = "Сколько платят в месяц", "медиана, ₸ в месяц", f"Разница {money(diff)}!"
        twist = {"kind": "range", "title": f"{P}: половина вакансий по стране",
                 "big": f"от {money(stats.country[prof][2])} до {money(stats.country[prof][3])}",
                 "bubble": "Выбирай лучшие по фильтру", "source": source_line(lang, stats.day)}
    # на графике должны быть оба края разницы: пять лучших городов и самый низкий
    shown = cities if len(cities) <= 6 else cities[:5] + cities[-1:]
    nums = {"kind": "bars", "title": nums_title, **bars(
        [(build.city_name(c, lang), s[1], vac_count(s[0], lang)) for c, s in shown], unit),
            "bubble": bubble, "source": source_line(lang, stats.day)}
    app, follow = frames_common(lang, teaser, [(P, build.city_name(c, lang), money(st[1])) for c, st in cities])
    frames = [{"kind": "hook", "bubble": hook, "mouth": "talk", "arms": "phone"}, setup, nums, twist, app, follow]
    tags = (["жұмыс", "вакансия", "жалақы", "қазақстан"] if lang == "kk" else ["работа", "вакансии", "зарплата", "казахстан"])
    tags.append(tag(prof_name(prof, lang)))
    return Show(f"cities-{build.slugify(prof)}", lang, frames, caption(lang, hook, stats.day, tags))


def city_top(stats: Stats, city: str, lang: str, teaser: str) -> Show | None:
    """Топ зарплат рабочих профессий в городе и где больше всего вакансий."""
    rows = stats.cities.get(city, {})
    if len(rows) < 5:
        return None
    top = sorted(rows.items(), key=lambda x: -x[1][1])[:5]
    many = sorted(rows.items(), key=lambda x: -x[1][0])[:5]
    name = build.city_name(city, lang)
    if lang == "kk":
        where = i18n.CITIES_KK_IN.get(city, name)
        hook = f"Көршім: «{where} жақсы жұмыс жоқ». Мен вакансияларды тексердім"
        setup = {"kind": "setup", "title": f"{where} жалақы: шындығында қандай?",
                 "lines": [f"{len(rows)} мамандық", "Жалақысы көрсетілген вакансиялар ғана"],
                 "text": "Жұмыс берушілер вакансияда уәде ететін сома"}
        t1, t2, unit, b1, b2 = (f"{name}: ең жоғары 5 жалақы", f"{name}: ең көп вакансия", "медиана, ₸/ай",
                                "Жұмыс бар!", "Бұл жерде таңдау көп")
    else:
        where = build._locative(city)
        hook = f"Сосед: «В {where} нормальной работы нет». Я проверил вакансии"
        setup = {"kind": "setup", "title": f"Зарплаты в {where}: как на самом деле?",
                 "lines": [f"{len(rows)} {plural(len(rows), 'профессия', 'профессии', 'профессий')}", "Только вакансии с зарплатой"],
                 "text": "Сравниваю то, что работодатели обещают в вакансиях"}
        t1, t2, unit, b1, b2 = (f"{name}: 5 самых высоких зарплат", f"{name}: больше всего вакансий", "медиана, ₸ в месяц",
                                "Работа есть!", "Тут выбор больше всего")
    nums = {"kind": "bars", "title": t1, **bars([(prof_name(p, lang), s[1], vac_count(s[0], lang)) for p, s in top], unit),
            "bubble": b1, "source": source_line(lang, stats.day)}
    twist = {"kind": "bars", "title": t2, **bars([(prof_name(p, lang), s[1], vac_count(s[0], lang)) for p, s in many], unit),
             "bubble": b2, "source": source_line(lang, stats.day)}
    app, follow = frames_common(lang, teaser, [(prof_name(p, lang), name, money(st[1])) for p, st in top])
    frames = [{"kind": "hook", "bubble": hook, "mouth": "talk", "arms": "phone"}, setup, nums, twist, app, follow]
    tags = (["жұмыс", "вакансия", "жалақы"] if lang == "kk" else ["работа", "вакансии", "зарплата"])
    tags += [tag(name), tag(("жұмыс" if lang == "kk" else "работа") + name)]
    return Show(f"city-{city}", lang, frames, caption(lang, hook, stats.day, tags))


def shifts(stats: Stats, lang: str, teaser: str) -> Show | None:
    """Оплата за смену: сколько платят в день и в каких городах больше всего смен."""
    if len(stats.shifts) < 5:
        return None
    top = sorted(stats.shifts.items(), key=lambda x: -x[1][1])[:6]
    cities = sorted(stats.shift_cities.items(), key=lambda x: -x[1])[:5]
    total = sum(stats.shift_cities.values())
    best, (_, best_m, _, _) = top[0]
    if best_m <= 10_000:  # хук спорит с «больше 10 000 не платят» — без такой цифры теме нечего показать
        return None
    if lang == "kk":
        hook = "Досым: «Ауысымға 10 000 ₸-ден артық төлемейді». Мен вакансияларды тексердім"
        setup = {"kind": "setup", "title": "Ауысымдық жұмыс: қанша төлейді?",
                 "lines": [f"Ауысым үшін төлемі бар {vac_count(total, lang)}", "Әр шыққан ауысымға төлем"],
                 "text": "Жұмыс берушілер вакансияда уәде ететін сома"}
        t1, unit1, b1 = "Ауысымға қанша төлейді", "медиана, ₸/ауысым", f"{prof_name(best, lang)}: ауысымға {money(best_m)}!"
        t2, b2 = "Ауысым қай қалада көп", "Өз қалаңды тексер"
        city_rows = [(build.city_name(c, lang), n, "") for c, n in cities]
    else:
        hook = "Друг: «За смену больше 10 000 ₸ не платят». Я проверил вакансии"
        setup = {"kind": "setup", "title": "Работа по сменам: сколько платят?",
                 "lines": [f"{vac_count(total, lang)} с оплатой за смену", "Платят за каждый выход"],
                 "text": "Сравниваю то, что работодатели обещают в вакансиях"}
        t1, unit1, b1 = "Сколько платят за смену", "медиана, ₸ за смену", f"{best}: {money(best_m)} за смену!"
        t2, b2 = "Где больше всего смен", "Проверь свой город"
        city_rows = [(build.city_name(c, lang), n, "") for c, n in cities]
    nums = {"kind": "bars", "title": t1, **bars([(prof_name(p, lang), s[1], vac_count(s[0], lang)) for p, s in top], unit1),
            "bubble": b1, "source": source_line(lang, stats.day)}
    twist = {"kind": "bars", "title": t2, "rows": [{"label": label, "value": n, "text": vac_count(n, lang), "note": ""}
                                                   for label, n, _ in city_rows],
             "unit": "вакансия" if lang == "kk" else "вакансий с оплатой за смену", "accent": 0, "bubble": b2,
             "source": source_line(lang, stats.day)}
    per = "ауысымға" if lang == "kk" else "за смену"
    app, follow = frames_common(lang, teaser, [(prof_name(p, lang), build.city_name(None, lang), f"{money(st[1])} {per}")
                                               for p, st in top])
    frames = [{"kind": "hook", "bubble": hook, "mouth": "talk", "arms": "phone"}, setup, nums, twist, app, follow]
    tags = ["жұмыс", "ауысым", "күнделіктітөлем", "жалақы", "қазақстан"] if lang == "kk" else \
        ["работа", "подработка", "оплатакаждыйдень", "смены", "казахстан"]
    return Show("shifts", lang, frames, caption(lang, hook, stats.day, tags))


TEASERS = {"ru": {"compare": "кто зарабатывает больше", "cities": "где платят больше всего", "city": "зарплаты твоего города",
                  "shifts": "сколько платят за смену"},
           "kk": {"compare": "кім көп табады", "cities": "қай қалада көп төлейді", "city": "сенің қалаңның жалақысы",
                  "shifts": "ауысымға қанша төлейді"}}


def topics(stats: Stats) -> list[str]:
    """Все темы, на которые сейчас хватает данных, в порядке ротации: сравнение, город профессии, город; смены — реже."""
    out = []
    pairs = [f"compare:{a}:{b}" for a, b in PAIRS if a in stats.country and b in stats.country]
    profs = [f"cities:{p}" for p in CITY_PROFS if len([1 for rows in stats.cities.values() if p in rows]) >= 3]
    cities = [f"city:{c}" for c in CITY_TOPS if len(stats.cities.get(c, {})) >= 5]
    for i in range(max(len(pairs), len(profs), len(cities))):
        for group in (pairs, profs, cities):
            if i < len(group):
                out.append(group[i])
        if i % 4 == 3 and len(stats.shifts) >= 5:
            out.append("shifts")
    # оставляем только темы, из которых правда получается слайдшоу (например, у пары не одинаковые медианы)
    return [t for t in out if make(stats, t, "ru")]


def pick(stats: Stats, day: date, per_day: int = 2) -> list[str]:
    """Темы дня: по кругу, сдвиг на per_day каждый день, так соседние дни не повторяются."""
    pool = topics(stats)
    if not pool:
        return []
    start = (day.toordinal() * per_day) % len(pool)
    return [pool[(start + i) % len(pool)] for i in range(min(per_day, len(pool)))]


def make(stats: Stats, topic: str, lang: str, next_topic: str | None = None) -> Show | None:
    kind, *args = topic.split(":")
    teaser = TEASERS[lang][(next_topic or topic).split(":")[0]]
    if kind == "compare":
        return compare(stats, args[0], args[1], lang, teaser)
    if kind == "cities":
        return prof_cities(stats, args[0], lang, teaser)
    if kind == "city":
        return city_top(stats, args[0], lang, teaser)
    if kind == "shifts":
        return shifts(stats, lang, teaser)
    raise ValueError(f"нет такой темы: {topic}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("data_dir", type=Path)
    ap.add_argument("out_dir", type=Path)
    ap.add_argument("topics", nargs="*")
    ap.add_argument("--date", type=date.fromisoformat, default=datetime.now(ASTANA).date())
    ap.add_argument("--langs", default=",".join(LANGS))
    args = ap.parse_args(argv)
    stats = collect(load_vacancies(args.data_dir), args.date)
    chosen = args.topics or pick(stats, args.date)
    nxt = pick(stats, args.date + timedelta(days=1))[:1]  # первая тема завтрашнего дня — её анонсирует кадр 6
    args.out_dir.mkdir(parents=True, exist_ok=True)
    specs = []
    for topic in chosen:
        for lang in args.langs.split(","):
            show = make(stats, topic, lang, nxt[0] if nxt else None)
            if not show:
                print(f"::warning title=Слайдшоу::мало данных для темы {topic}")
                break
            specs.append({"id": show.id, "lang": lang, "frames": show.frames})
            (args.out_dir / f"caption-{show.id}-{lang}.txt").write_text(show.caption + "\n", "utf-8")
    (args.out_dir / "specs.json").write_text(json.dumps(specs, ensure_ascii=False, indent=1), "utf-8")
    print(f"слайдшоу: {len(specs)} ({', '.join(chosen)})")
    return 0 if specs else 1


if __name__ == "__main__":
    sys.exit(main())
