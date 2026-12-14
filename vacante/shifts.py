"""Смены и подработка: какие вакансии показывать в разделе «Смены».

Отдельных объявлений «смена на завтра» в источниках почти нет, зато много вакансий,
где платят за смену или за час, ежедневно или это прямо подработка. Их и собираем в раздел:
страницы /смены/ на сайте, кнопка «Смены» в приложении и условие подписки в боте.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from vacante.localtime import LOCAL
from vacante.models import Vacancy

# Условие фильтра на сайте и в подписке бота (options.json): то же слово, что и у остальных условий
SHIFT = "Смены и подработка"
# Путь страниц раздела: /smeny/, /almaty/smeny/. Не совпадает ни с одной сферой (vacante.parse.CATEGORIES)
SLUG = "smeny"

# Вид смены → подпись на карточке. Порядок важен: первая подходящая
KINDS = {
    "slot": "Смена на день",
    "part": "Подработка",
    "day": "Оплата за смену",
    "hour": "Почасовая оплата",
    "daily": "Ежедневная оплата",
}


def kind(v: Vacancy) -> str | None:
    """Почему вакансия в разделе «Смены»: slot (смена на конкретный день от работодателя), part, day, hour,
    daily или None, если это обычная работа."""
    if v.shift_date:
        return "slot"
    if v.schedule and "подработка" in v.schedule:
        return "part"
    if v.salary_period in ("day", "hour") and (v.salary_min or v.salary_max):
        return v.salary_period
    if "Ежедневная оплата" in v.perks:
        return "daily"
    return None


WEEKDAYS = {"ru": ["пн", "вт", "ср", "чт", "пт", "сб", "вс"], "kk": ["дс", "сс", "ср", "бс", "жм", "сн", "жс"]}


def day_label(day: str, lang: str = "ru") -> str:
    """«2026-11-07» → «сб, 07.11»."""
    d = date.fromisoformat(day)
    return f"{WEEKDAYS[lang][d.weekday()]}, {d:%d.%m}"


def is_shift(v: Vacancy) -> bool:
    return kind(v) is not None


# График «5/2», «6/1», «7/0»: дни работы / дни отдыха
_PATTERN = re.compile(r"(\d)\s*/\s*(\d)")


def full_week(v: Vacancy) -> bool:
    """Обычная работа на всю неделю, хоть и с оплатой за смену: в графике только 5/2, 6/1, 7/0 и похожие (или
    «полный день»). «6/1, 5/2, 4/4 и др.» с hh.kz — нет: там есть и сменный график. Подработка — никогда."""
    if kind(v) in ("slot", "part"):
        return False
    schedule = (v.schedule or "").lower()
    if "полный день" in schedule:
        return True
    pairs = [(int(w), int(r)) for w, r in _PATTERN.findall(schedule)]
    return bool(pairs) and all(w >= 5 and w + r == 7 for w, r in pairs)


def tier(v: Vacancy) -> int:
    """Порядок в разделе «Смены» (разбор UX 14.12: из ChatGPT приходят за подработкой, а первыми стояли 5/2 и 6/1
    с пересчётом «₸/день»): 0 — смена на день, 1 — подработка и почасовая, 2 — оплата за смену или каждый день
    при сменном графике, 3 — полная неделя с оплатой за смену."""
    k = kind(v)
    if k == "slot":
        return 0
    if k in ("part", "hour"):
        return 1
    return 3 if full_week(v) else 2


def ordered(items: list[Vacancy]) -> list[Vacancy]:
    """Список раздела: смены на конкретный день первыми (ближайшие раньше), дальше подработка, сменный график,
    полная неделя в конце (tier); внутри — как было («🔥 Срочно», новизна)."""
    return sorted(items, key=lambda v: (tier(v), v.shift_date or ""))


# Фильтр «Сегодня–завтра» на страницах раздела: смена на эти дни или в объявлении прямо «на сегодня», «на завтра»
SOON = "Сегодня или завтра"
_SOON_TEXT = re.compile(
    r"(?i)(?:\bна|\bв)\s+(?:сегодня|завтра)\b|(?:выход|выйти|приступ\w*|начать)\s+(?:с\s+)?(?:сегодня|завтра)\b"
    r"|\b(?:сегодня|завтра)\s+(?:нужн|требу|выход)|в\s+день\s+обращения"
)


def soon(v: Vacancy, today: date) -> bool:
    """Можно выйти сегодня или завтра: смена от работодателя на эти дни или так сказано в объявлении о подработке."""
    if v.shift_date:
        return v.shift_date in (today.isoformat(), (today + timedelta(days=1)).isoformat())
    return is_shift(v) and bool(_SOON_TEXT.search(v.text or ""))


def perks(v: Vacancy, today: date | None = None) -> list[str]:
    """Условия вакансии вместе с «Смены и подработка»: по ним фильтр сайта и подписки бота. С today — ещё
    «Сегодня или завтра» для фильтра раздела на сайте (в подписку бота не идёт)."""
    out = [*v.perks, SHIFT] if is_shift(v) else list(v.perks)
    if today is not None and soon(v, today):
        out.append(SOON)
    return out


def upcoming(vacancies: list[Vacancy], now: datetime, hours: int = 36, days: int = 1) -> list[Vacancy]:
    """Что предложить сейчас: смены на день от работодателей на сегодня и ближайшие days дней,
    потом свежие (за hours часов) вакансии с оплатой за смену, почасовой и подработкой."""
    today = now.astimezone(LOCAL).date()
    last = (today + timedelta(days=days)).isoformat()
    cutoff = (now - timedelta(hours=hours)).isoformat()
    slots = [v for v in vacancies if v.shift_date and today.isoformat() <= v.shift_date <= last]
    rest = [v for v in vacancies if not v.shift_date and is_shift(v) and v.posted_at >= cutoff]
    return ordered(slots) + sorted(rest, key=lambda v: v.posted_at, reverse=True)
