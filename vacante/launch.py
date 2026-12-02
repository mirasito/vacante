"""Ссылка запуска мини-приложения: t.me/vacantekz_bot?startapp=<параметр>.

Telegram передаёт приложению одно значение до 64 символов из латиницы, цифр, «_» и «-», поэтому
источник перехода, город и вакансия собраны в одну строку. Разбирает её приложение (app/src/launch.ts),
и обе стороны должны понимать один формат:

    [s<метка>_] v_<город>_<id вакансии>   карточка вакансии (заголовки в подборке, старые ссылки)
    [s<метка>_] a_<город>_<id вакансии>   сразу окно отклика на вакансию (кнопки «Откликнуться», «С профилем»)
    [s<метка>_] c_<город>                 лента города

Метка источника — до 8 строчных букв и цифр («tg» — свои каналы). В городе нет «_», поэтому «_» после
него однозначен, а id вакансии идёт до конца строки и может содержать и «_», и «-».

Ссылки из Telegram на страницы сайта (кнопка «Подробнее» под постом, подборки бота) несут метки utm,
их ставит utm() в конце модуля.
"""

from __future__ import annotations

import os
import re
from urllib.parse import urlencode, urlsplit, urlunsplit

from vacante import direct
from vacante.models import Vacancy

MAX = 64  # предел Telegram для startapp
OWN_CHANNELS = "tg"  # метка источника для постов в своих каналах
SOURCE = re.compile(r"[a-z0-9]{1,8}")
CITY = re.compile(r"[a-z-]{2,30}")
VACANCY = re.compile(r"[A-Za-z0-9_-]+")


def start_param(*, source: str | None = None, city: str | None = None, vacancy_id: str | None = None,
                apply: bool = False) -> str | None:
    """Параметр для ссылки или None, если он не поместится в ссылку или в нём недопустимый символ.

    apply — ссылка стоит под словом «Откликнуться»: приложение открывает сразу окно отклика, а не карточку.
    """
    if not city or not CITY.fullmatch(city):
        return None
    if source is not None and not SOURCE.fullmatch(source):
        return None
    if vacancy_id is not None and not VACANCY.fullmatch(vacancy_id):
        return None
    body = f"{'a' if apply else 'v'}_{city}_{vacancy_id}" if vacancy_id is not None else f"c_{city}"
    param = f"s{source}_{body}" if source else body
    return param if len(param) <= MAX else None


def app_link(param: str) -> str:
    return f"https://t.me/{direct.BOT_USERNAME}?startapp={param}"


# Сайт: веб-версия того же приложения (vacante.kz/app), параметр запуска — в адресе, как его передаёт Telegram
SITE_URL = (os.environ.get("SITE_URL") or "https://vacante.kz").rstrip("/")
WEB = "web"


def open_link(param: str, source: str) -> str:
    """Ссылка запуска для кнопки: с сайта (метка web…) — веб-версия приложения на самом сайте, без перехода
    в Telegram; из каналов и бота — мини-приложение в Telegram. С сайта в Telegram доходила треть нажавших
    меньше (27.11–02.12: 264 нажатия, 173 открытия), а 96% визитов сайта с телефона, из браузера."""
    if source.startswith(WEB):
        return f"{SITE_URL}/app/?{urlencode({'tgWebAppStartParam': param})}"
    return app_link(param)


# Сервер в Казахстане: там контакты работодателей из постов и переход /go/<вакансия>/<вид> (server/src/go.ts)
GO_URL = (os.environ.get("SERVER_URL") or "https://api.vacante.kz").rstrip("/")
# id вакансии из канала: <канал>-<номер поста>. Только для них сервер умеет найти исходный пост
CHANNEL_ID = re.compile(r"[A-Za-z]\w{3,31}-\d{1,10}", re.ASCII)
# Вид контакта в исходном посте → вид перехода на сервере
GO_KINDS = {"whatsapp": "wa", "phone": "call", "telegram": "tg"}


def reply_buttons(v: Vacancy, source: str) -> list[tuple[str, str]]:
    """Кнопки отклика на вакансию из чужого источника: [(вид, ссылка)].

    У вакансии из канала с контактами в посте — прямые кнопки «whatsapp», «phone», «telegram»: ссылка ведёт
    на сервер, а он сразу отправляет человека в чат WhatsApp с готовым текстом, на звонок или в Telegram.
    Сами номера хранятся только на сервере, в открытые данные сайта они не попадают. У остальных
    (hh.kz, OLX, пост без контактов) одна кнопка «apply»: окно отклика на вакансию в мини-приложении.
    source — откуда кнопка, для счётчика нажатий: «web» — сайт, «tg» — свои каналы, «bot» — подборки бота.
    Пусто, если отклик идёт иначе: вакансия от работодателя или смена на день.
    """
    if v.source == direct.SOURCE or v.shift_date or not v.city:
        return []
    kinds = [k for k in GO_KINDS if k in v.contact]
    if kinds and v.source == "telegram" and CHANNEL_ID.fullmatch(v.id) and SOURCE.fullmatch(source):
        query = urlencode({"s": source, "t": (v.title or "")[:80]})
        return [(kind, f"{GO_URL}/go/{v.id}/{GO_KINDS[kind]}?{query}") for kind in kinds]
    param = start_param(source=source, city=v.city, vacancy_id=v.id, apply=True)
    return [("apply", open_link(param, source))] if param else []


def apply_link(v: Vacancy, source: str) -> str | None:
    """Единственная кнопка «Откликнуться» под вакансией в Telegram (свои каналы, подборки бота): окно отклика
    в мини-приложении. Решение Мираса от 16.11.2026: прямых кнопок WhatsApp, звонка и Telegram под постом нет,
    человек пишет работодателю из приложения, с профилем и ссылкой на него. На сайте прямые кнопки остаются
    (reply_buttons): там человек может быть без Telegram. None — отклик идёт иначе (вакансия от работодателя,
    смена на день) или ссылка не помещается в 64 знака Telegram.
    """
    if v.source == direct.SOURCE or v.shift_date or not v.city:
        return None
    param = start_param(source=source, city=v.city, vacancy_id=v.id, apply=True)
    return app_link(param) if param else None


def profile_link(v: Vacancy, source: str) -> str | None:
    """Ссылка «откликнуться с профилем» рядом с прямыми кнопками связи: отклик на эту вакансию в мини-приложении.

    Прямые кнопки ведут к работодателю мимо приложения, поэтому рядом с ними всегда есть путь, где человек
    за минуту делает профиль и отклик уходит со ссылкой на него. None, если прямых кнопок нет (тогда кнопка
    отклика и так ведёт в приложение) или ссылка не помещается в 64 знака Telegram. Метка источника —
    source + «pf»: воронка видит, откуда пришли за профилем.
    """
    if not any(kind != "apply" for kind, _ in reply_buttons(v, source)):
        return None
    param = start_param(source=source + "pf", city=v.city, vacancy_id=v.id, apply=True)
    # Профиль делают в Telegram (на сайте вход тоже через бота), поэтому и с сайта — сразу в Telegram
    return app_link(param) if param else None


def utm(url: str, medium: str, campaign: str, city: str | None = None) -> str:
    """Ссылка на страницу сайта, которая уходит в Telegram, с метками utm: без них Метрика считает такой
    переход прямым заходом и не видит, что человек пришёл из своего канала или из бота.

    medium — «channel» (пост в своём канале) или «bot» (сообщение бота @vacantekz_bot). campaign — что это
    за сообщение: post (кнопка под постом вакансии), digest (утренняя подборка канала), shifts (подборка смен
    в канале), sub (часовая подборка подписчику), morning (утренние смены подписчику), examples (примеры сразу
    после подписки), у объявления в каналах — его имя (vacante.announce). city — город, если он известен.
    Только для ссылок, которые уходят в Telegram: на самом сайте, в sitemap и в лентах приложения адреса
    остаются без меток. У ссылок запуска мини-приложения (startapp) своя метка источника, им utm не нужен.
    """
    params = {"utm_source": "telegram", "utm_medium": medium, "utm_campaign": campaign}
    if city:
        params["utm_content"] = city
    parts = urlsplit(url)
    # У адреса могут быть свои параметры и якорь: метки идут после параметров и перед якорем
    return urlunsplit(parts._replace(query="&".join(q for q in (parts.query, urlencode(params)) if q)))
