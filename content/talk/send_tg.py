"""Отправить готовые говорящие ролики модераторам vacante в Telegram: видео и подпись к посту (нажать — скопируется).

python content/talk/send_tg.py OUT_DIR     (папки <id>-<lang>-<хук>/ после make.sh: talk.mp4, cover.jpg, caption.txt)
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
    """(заголовок, папка ролика) по порядку: сценарий, язык, номер хука."""
    res = []
    for d in sorted(p.parent for p in out.glob("*/talk.mp4")):
        tl = json.loads((d / "timeline.json").read_text("utf-8"))
        hook = tl["segs"][0].get("hook", "")
        res.append((f"Ролик {tl['id']} · {LANG_NAMES.get(tl['lang'], tl['lang'])} · хук {tl['variant'] + 1}: «{hook}»", d))
    return res


def main() -> None:
    from vacante.__main__ import _moderator_chats
    from vacante.digest import D1

    todo = videos(Path(sys.argv[1]))
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    sent = 0
    with httpx.Client(timeout=180) as client:
        chats = _moderator_chats(D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"]))
        for chat in chats:
            try:
                tg.check(client.post(tg.url(token, "sendMessage"), data={
                    "chat_id": chat, "text": f"Говорящие ролики с героем vacante: {len(todo)} шт. Один сценарий — три "
                                             "разных начала (хука): выложите по одному в разные дни и посмотрите, какой "
                                             "наберёт больше просмотров. Под каждым — подпись, нажмите, чтобы скопировать."}))
                for title, d in todo:
                    files = {"video": ("talk.mp4", (d / "talk.mp4").read_bytes(), "video/mp4")}
                    if (d / "cover.jpg").exists():
                        files["thumbnail"] = ("cover.jpg", (d / "cover.jpg").read_bytes(), "image/jpeg")
                    tg.check(client.post(tg.url(token, "sendVideo"), data={
                        "chat_id": chat, "caption": title[:1024], "supports_streaming": "true", "width": 1080, "height": 1920},
                        files=files))
                    cap = (d / "caption.txt").read_text("utf-8").strip() if (d / "caption.txt").exists() else ""
                    if cap:
                        tg.check(client.post(tg.url(token, "sendMessage"), data={
                            "chat_id": chat, "text": f"<code>{html.escape(cap)[:4000]}</code>", "parse_mode": "HTML"}))
                    sent += 1
            except (httpx.HTTPError, RuntimeError) as exc:
                print("::warning title=Говорящий ролик::не дошло в чат:", tg.error_text(exc))
    print(f"::notice title=Говорящий ролик::модераторов {len(chats)}, роликов отправлено {sent}")


if __name__ == "__main__":
    main()
