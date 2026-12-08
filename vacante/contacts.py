"""Какими способами можно откликнуться на пост из канала: WhatsApp, звонок, Telegram.

Сами номера и имена в открытые данные не попадают: разбор вырезает их из текста (parse.clean_text).
Здесь только виды контактов и отпечаток номера (phone_key). По ним сайт, каналы и приложение показывают нужные кнопки, а номер
берёт из исходного поста и хранит сервер в Казахстане (server/src/go.ts, server/src/contacts.ts).
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re

# Те же номера, что вырезает разбор: +7 701 123 45 67, 8(701)1234567, 701-123-45-67
# Цифра вплотную до или после — это не номер, а сумма: «237000 - 237000 ₸»
PHONE = re.compile(r"(?<!\d)(?:\+?[78][\s(-]*)?\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)")
WHATSAPP = re.compile(r"whats\s?app|watsap|ватс?ап|вацап|уатсап|вотсап|wa\.me/|api\.whatsapp\.com/send", re.I)
# @hr_almaty или t.me/hr_almaty: человек или бот, которому можно написать
USERNAME = re.compile(r"(?:(?<![\w.@/])@|(?:https?://)?t\.me/)([A-Za-z]\w{3,31})(?![\w/])")
# Строки-подписи каналов («Подписывайтесь @almaty_jobs», «По вопросам рекламы @admin»): не контакт работодателя
PROMO = re.compile(r"подпис|разместить ваканси|размещени\w* ваканси|реклам|наш канал|поделись|жазыл", re.I)

KINDS = ("whatsapp", "phone", "telegram")


def kinds(text: str, links: list[str] | tuple[str, ...] = (), channel: str = "") -> list[str]:
    """Виды контактов в посте по порядку KINDS. links — адреса ссылок поста (в тексте их не видно)."""
    lines = [line for line in text.splitlines() if not PROMO.search(line)]
    body = "\n".join(lines)
    hrefs = [h for h in links if not h.lower().startswith(("https://t.me/" + channel.lower() + "/", "tg://"))] if channel else list(links)
    found = set()
    if WHATSAPP.search(body) or any(re.search(r"wa\.me/|api\.whatsapp\.com/send", h, re.I) for h in hrefs):
        found.add("whatsapp")
    if PHONE.search(body) or any(h.lower().startswith("tel:") or re.search(r"wa\.me/\d", h) for h in hrefs):
        found.add("phone")
    names = {m.group(1).lower() for m in USERNAME.finditer(body)}
    names |= {m.group(1).lower() for h in hrefs for m in [re.match(r"https?://t\.me/([A-Za-z]\w{3,31})/?$", h)] if m}
    names.discard(channel.lower())
    names -= {"s", "share", "joinchat", "addlist", "proxy", "vacantekz_bot"}
    if names:
        found.add("telegram")
    return [k for k in KINDS if k in found]


def phone_secret(token: str | None = None) -> bytes | None:
    """Секрет для отпечатков номеров: из токена бота (TELEGRAM_BOT_TOKEN), его знает только сбор. Нет токена —
    нет и отпечатков."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN") if token is None else token
    if not token or not token.strip():
        return None
    return hmac.new(token.strip().encode(), b"vacante-phone-key", hashlib.sha256).digest()


def phone_key(text: str, links: list[str] | tuple[str, ...] = (), channel: str = "",
              secret: bytes | None = None) -> str | None:
    """Отпечаток первого номера поста (те же номера, что видит kinds): HMAC от 10 цифр номера с секретом
    phone_secret, 12 знаков. По нему store.fold узнаёт переписанные объявления одного человека, даже когда
    работодатель не назван. Сам номер по отпечатку без секрета не восстановить. None — номера или секрета нет."""
    if not secret:
        return None
    body = "\n".join(line for line in text.splitlines() if not PROMO.search(line))
    hrefs = [h for h in links if h.lower().startswith("tel:") or re.search(r"wa\.me/\d", h)]
    for found in [m.group(0) for m in PHONE.finditer(body)] + hrefs:
        digits = re.sub(r"\D", "", found)
        if len(digits) == 11 and digits[0] in "78":
            digits = digits[1:]
        if len(digits) == 10:
            return hmac.new(secret, digits.encode(), hashlib.sha256).hexdigest()[:12]
    return None
