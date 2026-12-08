"""Мультик дня модераторам vacante в Telegram: ролики RU и KZ и подписи к постам (нажать — скопируется).

python content/cartoon/send_tg.py OUT_DIR          OUT_DIR/ru и OUT_DIR/kk после make.sh: cartoon.mp4, cover.jpg, caption.txt
python content/cartoon/send_tg.py note "ТЕКСТ"     короткое сообщение (серии на сегодня нет, сборка упала)
Нужны секреты TELEGRAM_BOT_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN и установленный пакет vacante.
"""
from __future__ import annotations

import html
import json
import os
import sys
from pathlib import Path

import httpx

from vacante import tg

LANG_NAMES = {"ru": "RU", "kk": "KZ"}


def videos(out: Path) -> list[tuple[str, Path]]:
    """(язык, папка ролика): сначала RU, потом KZ."""
    return [(lang, out / lang) for lang in LANG_NAMES if (out / lang / "cartoon.mp4").exists()]


def intro(out: Path) -> str:
    tl = json.loads((out / "ru" / "timeline.json").read_text("utf-8"))
    date = tl["id"][:10]
    return (f"Мультик дня на {date[8:10]}.{date[5:7]}: «{tl['title']}». Ниже ролики на русском и казахском, под каждым "
            "подпись к посту — нажмите, чтобы скопировать. Выложите в Instagram Reels и TikTok.")


def main() -> None:
    from vacante.__main__ import _moderator_chats
    from vacante.digest import D1

    token = os.environ["TELEGRAM_BOT_TOKEN"]
    note = sys.argv[1] == "note"
    todo = [] if note else videos(Path(sys.argv[1]))
    sent = 0
    with httpx.Client(timeout=180) as client:
        chats = _moderator_chats(D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"]))
        for chat in chats:
            try:
                tg.check(client.post(tg.url(token, "sendMessage"), data={
                    "chat_id": chat, "text": " ".join(sys.argv[2:]) if note else intro(Path(sys.argv[1]))}))
                for lang, d in todo:
                    files = {"video": ("cartoon.mp4", (d / "cartoon.mp4").read_bytes(), "video/mp4")}
                    if (d / "cover.jpg").exists():
                        files["thumbnail"] = ("cover.jpg", (d / "cover.jpg").read_bytes(), "image/jpeg")
                    tg.check(client.post(tg.url(token, "sendVideo"), data={
                        "chat_id": chat, "caption": f"Мультик дня · {LANG_NAMES[lang]}", "supports_streaming": "true",
                        "width": 1080, "height": 1920}, files=files))
                    cap = (d / "caption.txt").read_text("utf-8").strip() if (d / "caption.txt").exists() else ""
                    if cap:
                        tg.check(client.post(tg.url(token, "sendMessage"), data={
                            "chat_id": chat, "text": f"<code>{html.escape(cap)[:4000]}</code>", "parse_mode": "HTML"}))
                    sent += 1
            except (httpx.HTTPError, RuntimeError) as exc:
                print("::warning title=Мультик дня::не дошло в чат:", tg.error_text(exc))
    print(f"::notice title=Мультик дня::модераторов {len(chats)}, роликов отправлено {sent}")


if __name__ == "__main__":
    main()
