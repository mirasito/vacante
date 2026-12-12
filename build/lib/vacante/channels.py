"""Свои Telegram-каналы vacante по городам и какие из них уже работают.

Список каналов — в config/own_channels.yaml. Новый канал включается сам: раз в час автопостинг
спрашивает Telegram (getChatMember), админ ли бот в канале и может ли публиковать, и записывает ответ
в channels.json ветки data. По этому файлу сайт показывает кнопку подписки, а сбор кладёт вакансии
города в очередь агента-модератора.

Частный канал (без публичного имени: у аккаунта Telegram без Premium не больше 10 публичных ссылок)
задаётся числовым id. Для кнопки подписки бот один раз создаёт в нём свою ссылку-приглашение
(createChatInviteLink) и хранит её в channels.json.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import yaml

from vacante import tg

log = logging.getLogger(__name__)

CONFIG = Path("config/own_channels.yaml")
STATE = "channels.json"
# Ещё не заработавший канал проверяем каждый час, работающий — раз в сутки (если бота сняли с админов)
RECHECK_OFF = timedelta(minutes=55)
RECHECK_ON = timedelta(hours=24)

# Проверка канала: True — бот админ и может публиковать, False — нет, None — не удалось узнать
Checker = Callable[[str], "bool | None"]
# Ссылка-приглашение в частный канал или None, если не удалось создать
Inviter = Callable[[str], "str | None"]
INVITE_NAME = "vacante.kz"  # название ссылки бота в списке приглашений канала


def load(config: Path = CONFIG) -> dict[str, dict]:
    """Город → {"chat": "@username" или id частного канала «-100…», "always": bool, "only": сфера или None}."""
    if not config.exists():  # запуск не из корня репозитория
        return {"astana": {"chat": "@vacanteastana", "always": True, "only": None},
                "almaty": {"chat": "@vacantealmaty", "always": True, "only": "horeca"}}
    raw = yaml.safe_load(config.read_text("utf-8"))["channels"]
    return {city: {"chat": str(c["id"]) if c.get("id") else "@" + c["username"].lstrip("@"),
                   "always": bool(c.get("always")), "only": c.get("only")}
            for city, c in raw.items()}


def private(chat: str) -> bool:
    """Частный канал: адрес — числовой id, а не @username."""
    return not chat.startswith("@")


ALL = load()


def sphere(city: str, channels: dict[str, dict] | None = None) -> str | None:
    """Сфера, которой посвящён канал города («horeca» у Алматы), или None, если канал обо всех вакансиях."""
    return ((ALL if channels is None else channels).get(city) or {}).get("only")


def _read(data_dir: Path) -> dict:
    try:
        return json.loads((data_dir / STATE).read_text("utf-8"))
    except (OSError, ValueError):
        return {}


def live(data_dir: Path, channels: dict[str, dict] | None = None) -> dict[str, str]:
    """Работающие каналы: город → адрес для Bot API (@username или id частного канала)."""
    channels = ALL if channels is None else channels
    state = _read(data_dir)
    return {city: c["chat"] for city, c in channels.items()
            if c["always"] or state.get(c["chat"], {}).get("live")}


def public(data_dir: Path, channels: dict[str, dict] | None = None) -> dict[str, str]:
    """Как показать работающий канал людям: город → «@username» или ссылка-приглашение частного канала.
    Частный канал, для которого ссылки ещё нет, не показываем."""
    state = _read(data_dir)
    out = {}
    for city, chat in live(data_dir, channels).items():
        shown = state.get(chat, {}).get("link") if private(chat) else chat
        if shown:
            out[city] = shown
    return out


def links(data_dir: Path, channels: dict[str, dict] | None = None) -> dict[str, str]:
    """Кнопка подписки на сайте: город → https://t.me/username или ссылка-приглашение."""
    return {city: shown if shown.startswith("http") else f"https://t.me/{shown.lstrip('@')}"
            for city, shown in public(data_dir, channels).items()}


def refresh(data_dir: Path, check: Checker, now: datetime, channels: dict[str, dict] | None = None,
            invite: Inviter | None = None) -> dict[str, str]:
    """Проверяет каналы, которым пора, сохраняет channels.json и возвращает работающие.
    invite: создаёт ссылку-приглашение в работающий частный канал, если её ещё нет."""
    channels = ALL if channels is None else channels
    state = _read(data_dir)
    changed = False
    for city, c in channels.items():
        prev = state.get(c["chat"], {})
        if not c["always"]:
            wait = RECHECK_ON if prev.get("live") else RECHECK_OFF
            if not prev.get("checked_at") or now - datetime.fromisoformat(prev["checked_at"]) >= wait:
                ok = check(c["chat"])
                if ok is not None:  # None: Telegram не ответил, оставляем как было
                    if ok and not prev.get("live"):
                        log.info("канал %s (%s) заработал", c["chat"], city)
                    state[c["chat"]] = prev = {
                        "city": city, "live": ok, "checked_at": now.isoformat(timespec="seconds"),
                        **({"since": prev.get("since") or now.isoformat(timespec="seconds")} if ok else {}),
                        **({"link": prev["link"]} if prev.get("link") else {})}
                    changed = True
        wants_link = invite and private(c["chat"]) and (c["always"] or prev.get("live")) and not prev.get("link")
        if wants_link and (link := invite(c["chat"])):
            state[c["chat"]] = {**prev, "city": city, "link": link}
            changed = True
    if changed:
        (data_dir / STATE).write_text(json.dumps(state, ensure_ascii=False, indent=1) + "\n", "utf-8")
    return live(data_dir, channels)


def telegram_checker(client: httpx.Client, token: str) -> Checker:
    bot_id = int(token.split(":", 1)[0])

    def check(chat: str) -> bool | None:
        try:
            r = client.post(tg.url(token, "getChatMember"),
                            data={"chat_id": chat, "user_id": bot_id})
        except httpx.HTTPError:
            return None
        if r.status_code in (400, 403):  # канала нет или бот в нём не состоит
            return False
        if r.status_code != 200:
            return None
        member = r.json().get("result", {})
        return member.get("status") == "administrator" and bool(member.get("can_post_messages"))
    return check


def telegram_inviter(client: httpx.Client, token: str) -> Inviter:
    """Своя ссылка-приглашение бота в частный канал: дополнительная, ссылки владельца не трогает."""
    def invite(chat: str) -> str | None:
        try:
            r = client.post(tg.url(token, "createChatInviteLink"), data={"chat_id": chat, "name": INVITE_NAME})
        except httpx.HTTPError:
            return None
        if r.status_code != 200:
            log.warning("ссылка-приглашение в %s: %s", chat, r.text[:200])
            return None
        return r.json().get("result", {}).get("invite_link")
    return invite
