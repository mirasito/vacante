"""Отправить готовый ролик модераторам vacante в Telegram (тот же путь, что у vacante/video.py).

python cartoons/ryadom-s-domom/send_tg.py out/vacante-multik-ru.mp4 "подпись"
python cartoons/ryadom-s-domom/send_tg.py voices out/samples-new.json   (образцы голосов голосовыми сообщениями)
Нужны секреты TELEGRAM_BOT_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN и установленный пакет vacante.
"""
import json
import os
import sys
from pathlib import Path

import httpx

from vacante import tg
from vacante.__main__ import _moderator_chats
from vacante.digest import D1


def voices(client: httpx.Client, token: str, chats: list[int], items: list[list[str]]) -> None:
    sent = 0
    for chat in chats:
        tg.check(client.post(tg.url(token, "sendMessage"), data={
            "chat_id": chat, "text": f"Образцы голосов Yandex SpeechKit для мультика ({len(items)} шт.). "
                                     "Напишите в чате с Claude, какие голоса нравятся, например «RU 3, KZ 2»."}))
        for path, caption in items:
            try:
                tg.check(client.post(tg.url(token, "sendVoice"), data={"chat_id": chat, "caption": caption},
                                     files={"voice": (Path(path).name, Path(path).read_bytes(), "audio/ogg")}))
                sent += 1
            except (httpx.HTTPError, RuntimeError) as exc:
                print("::warning title=Мультик::не дошло в чат:", tg.error_text(exc))
    print(f"::notice title=Мультик::образцы голосов: модераторов {len(chats)}, отправлено {sent}")


def main() -> None:
    path, caption = Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else ""
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    with httpx.Client(timeout=180) as client:
        chats = _moderator_chats(D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"]))
        if sys.argv[1] == "voices":
            items = json.loads(Path(sys.argv[2]).read_text("utf-8"))
            if items:
                voices(client, token, chats, items)
            return
        sent = 0
        for chat in chats:
            try:
                tg.check(client.post(
                    tg.url(token, "sendVideo"),
                    data={"chat_id": chat, "supports_streaming": "true", "width": 1080, "height": 1920, "caption": caption[:1024]},
                    files={"video": (path.name, path.read_bytes(), "video/mp4")}))
                sent += 1
            except (httpx.HTTPError, RuntimeError) as exc:
                print("::warning title=Мультик::не дошло в чат:", tg.error_text(exc))
    print(f"::notice title=Мультик::{path.name}: модераторов {len(chats)}, отправлено {sent}")


if __name__ == "__main__":
    main()
