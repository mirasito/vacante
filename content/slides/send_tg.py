"""Отправить готовые слайдшоу модераторам vacante в Telegram: альбом из 6 кадров и подпись к посту отдельным
сообщением (нажать — скопируется), чтобы выложить руками, пока не подключён Buffer.

python content/slides/send_tg.py OUT_DIR
OUT_DIR — папка после slides.py и render.mjs: specs.json, <id>-<lang>/01.png … 06.png, caption-<id>-<lang>.txt.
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


def album(folder: Path, title: str) -> tuple[dict, dict]:
    """Поля и файлы для sendMediaGroup: кадры по порядку, заголовок на первом."""
    frames = sorted(folder.glob("*.png"))
    media = [{"type": "photo", "media": f"attach://f{i}"} for i in range(len(frames))]
    if media:
        media[0]["caption"] = title[:1024]
    files = {f"f{i}": (p.name, p.read_bytes(), "image/png") for i, p in enumerate(frames)}
    return {"media": json.dumps(media, ensure_ascii=False)}, files


def caption_message(caption: str) -> dict:
    return {"text": f"<code>{html.escape(caption.strip())[:4000]}</code>", "parse_mode": "HTML"}


def items(out: Path) -> list[tuple[str, Path, str]]:
    """(заголовок альбома, папка кадров, подпись к посту) по specs.json."""
    specs = json.loads((out / "specs.json").read_text("utf-8"))
    res = []
    for n, spec in enumerate(specs, 1):
        key = f"{spec['id']}-{spec['lang']}"
        cap = out / f"caption-{key}.txt"
        res.append((f"Слайдшоу {n}/{len(specs)} · {LANG_NAMES.get(spec['lang'], spec['lang'])} · {spec['id']}",
                    out / key, cap.read_text("utf-8") if cap.exists() else ""))
    return res


def main() -> None:
    from vacante.__main__ import _moderator_chats
    from vacante.digest import D1

    out = Path(sys.argv[1])
    todo = items(out)
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    sent = 0
    with httpx.Client(timeout=180) as client:
        chats = _moderator_chats(D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"]))
        for chat in chats:
            try:
                tg.check(client.post(tg.url(token, "sendMessage"), data={
                    "chat_id": chat, "text": f"Слайдшоу vacante на сегодня: {len(todo)} шт. Под каждым альбомом — "
                                             "подпись к посту, нажмите на неё, чтобы скопировать. В TikTok — фото-пост "
                                             "с трендовым звуком, в Instagram — карусель."}))
                for title, folder, caption in todo:
                    data, files = album(folder, title)
                    tg.check(client.post(tg.url(token, "sendMediaGroup"), data={"chat_id": chat, **data}, files=files))
                    if caption:
                        tg.check(client.post(tg.url(token, "sendMessage"), data={"chat_id": chat, **caption_message(caption)}))
                    sent += 1
            except (httpx.HTTPError, RuntimeError) as exc:
                print("::warning title=Слайдшоу::не дошло в чат:", tg.error_text(exc))
    print(f"::notice title=Слайдшоу::модераторов {len(chats)}, альбомов отправлено {sent}")


if __name__ == "__main__":
    main()
