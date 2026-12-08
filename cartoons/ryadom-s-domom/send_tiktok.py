"""Мультик во «Входящие» TikTok черновиком (Content Posting API, Upload, scope video.upload).

python cartoons/ryadom-s-domom/send_tiktok.py check   → connected=true|false в $GITHUB_OUTPUT (нет — шлёт ссылку)
python cartoons/ryadom-s-domom/send_tiktok.py out/vacante-multik-ru.mp4 tiktok-ru.txt [ещё mp4 подпись ...]

Публично выкладывать сами TikTok разрешает только приложениям после аудита, а инструменты для своего аккаунта
его не проходят (Мирас 2026-12-07 выбрал черновики): ролик приходит уведомлением во «Входящие» TikTok,
там вставляют подпись и жмут «Опубликовать». Подпись TikTok через этот способ не принимает, поэтому бот
присылает её модераторам в Telegram отдельным сообщением, чтобы скопировать.

Токены аккаунта лежат в D1 (tiktok_auth), их кладёт бот после «Разрешить» (bot/src/tiktok.js). Пока аккаунт
не подключён или доступ истёк (refresh живёт 180 дней), скрипт шлёт модераторам ссылку для подключения.
Нужны секреты TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET (приложение vacante.kz, песочница multiki),
TELEGRAM_BOT_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN. Без ключей TikTok — тихо пропускает.
"""
import hashlib
import hmac
import html
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

import httpx

from vacante import tg
from vacante.__main__ import _moderator_chats
from vacante.digest import D1

HERE = Path(__file__).parent
API = "https://open.tiktokapis.com/v2"
REDIRECT_URI = "https://vacante-bot.vacante-kz.workers.dev/tiktok/callback"  # как в приложении TikTok и bot/src/tiktok.js
SCOPES = "user.info.basic,video.upload"
CHUNK = 10 * 1024 * 1024  # TikTok: куски 5–64 МБ, ролик до 64 МБ можно одним куском


def note(level: str, text: str) -> None:
    print(f"::{level} title=TikTok::" + text.replace("%", "%25").replace("\n", "%0A"))


def connect_url(key: str, secret: str, now: int | None = None) -> str:
    ts = str(now or int(time.time()))
    sig = hmac.new(secret.encode(), f"tiktok-connect:{ts}".encode(), hashlib.sha256).hexdigest()
    return "https://www.tiktok.com/v2/auth/authorize/?" + urlencode({
        "client_key": key, "response_type": "code", "scope": SCOPES, "redirect_uri": REDIRECT_URI,
        "state": f"{ts}.{sig}", "disable_auto_auth": 1})


def chunks(size: int) -> tuple[int, int]:
    """(chunk_size, total_chunk_count) по правилам TikTok: последний кусок забирает остаток."""
    if size <= 64 * 1024 * 1024:
        return size, 1
    return CHUNK, size // CHUNK


def ok(r: httpx.Response) -> dict:
    data = r.json() if r.content else {}
    err = (data.get("error") or {})
    if r.status_code >= 400 or (err.get("code") not in (None, "", "ok")):
        raise RuntimeError(f"TikTok {r.status_code}: {err.get('code') or data.get('error')} "
                           f"{err.get('message') or data.get('error_description') or r.text[:300]}")
    return data


def refresh(client: httpx.Client, d1: D1, key: str, secret: str) -> str | None:
    """Свежий access_token (каждый раз новый refresh_token сохраняется в D1) или None, если надо подключать заново."""
    rows = d1.query("SELECT refresh_token, refresh_expires FROM tiktok_auth WHERE id = 1")
    now = int(time.time())
    if not rows or int(rows[0]["refresh_expires"]) <= now + 3600:
        return None
    r = client.post(f"{API}/oauth/token/", data={
        "client_key": key, "client_secret": secret, "grant_type": "refresh_token",
        "refresh_token": rows[0]["refresh_token"]})
    data = r.json()
    if r.status_code >= 400 or not data.get("access_token"):
        note("warning", f"TikTok не обновил доступ: {data.get('error')} {data.get('error_description')}")
        return None
    d1.query("UPDATE tiktok_auth SET access_token = ?, access_expires = ?, refresh_token = ?, refresh_expires = ?, "
             "scope = ?, updated_at = ? WHERE id = 1",
             [data["access_token"], now + int(data.get("expires_in", 0)), data["refresh_token"],
              now + int(data.get("refresh_expires_in", 0)), data.get("scope", ""), time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())])
    return data["access_token"]


def upload(client: httpx.Client, token: str, path: Path) -> str:
    """Загрузить ролик во «Входящие»; возвращает publish_id."""
    size = path.stat().st_size
    chunk_size, count = chunks(size)
    auth = {"Authorization": f"Bearer {token}"}
    init = ok(client.post(f"{API}/post/publish/inbox/video/init/", headers=auth, json={"source_info": {
        "source": "FILE_UPLOAD", "video_size": size, "chunk_size": chunk_size, "total_chunk_count": count}}))["data"]
    with path.open("rb") as f:
        for i in range(count):
            start = i * chunk_size
            end = size - 1 if i == count - 1 else start + chunk_size - 1
            body = f.read(end - start + 1)
            r = client.put(init["upload_url"], content=body, headers={
                "Content-Type": "video/mp4", "Content-Length": str(len(body)),
                "Content-Range": f"bytes {start}-{end}/{size}"})
            if r.status_code not in (200, 201, 206):
                raise RuntimeError(f"TikTok: кусок {i + 1}/{count} не загрузился ({r.status_code}) {r.text[:200]}")
    return init["publish_id"]


def wait_status(client: httpx.Client, token: str, publish_id: str) -> str:
    status = "?"
    for _ in range(24):
        data = ok(client.post(f"{API}/post/publish/status/fetch/", headers={"Authorization": f"Bearer {token}"},
                              json={"publish_id": publish_id})).get("data", {})
        status = data.get("status", "?")
        if status in ("SEND_TO_USER_INBOX", "PUBLISH_COMPLETE") or status == "FAILED":
            if status == "FAILED":
                status += f" ({data.get('fail_reason')})"
            return status
        time.sleep(5)
    return status


def output(name: str, value: str) -> None:
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"{name}={value}\n")


def send_text(client: httpx.Client, token: str, chats: list[int], text: str, copyable: bool = False) -> None:
    """copyable: весь текст моноширинным — в Telegram он копируется одним касанием."""
    data = {"text": text, "disable_web_page_preview": "true"}
    if copyable:
        data = {**data, "text": f"<code>{html.escape(text)}</code>", "parse_mode": "HTML"}
    for chat in chats:
        try:
            tg.check(client.post(tg.url(token, "sendMessage"), data={"chat_id": chat, **data}))
        except (httpx.HTTPError, RuntimeError) as exc:
            print("::warning title=TikTok::не дошло в чат:", tg.error_text(exc))


def main() -> None:
    key, secret = os.environ.get("TIKTOK_CLIENT_KEY"), os.environ.get("TIKTOK_CLIENT_SECRET")
    if not key or not secret:
        note("notice", "нет секретов TIKTOK_CLIENT_KEY и TIKTOK_CLIENT_SECRET — в TikTok не отправляю")
        return
    check = sys.argv[1:2] == ["check"]
    pairs = [] if check else list(zip(sys.argv[1::2], sys.argv[2::2]))
    bot = os.environ["TELEGRAM_BOT_TOKEN"]
    with httpx.Client(timeout=120) as client:
        d1 = D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"])
        chats = _moderator_chats(d1)
        try:
            token = refresh(client, d1, key, secret)
        except httpx.HTTPStatusError as exc:  # таблицы ещё нет: бот не выложен с миграцией 0021
            note("warning", f"D1: {exc.response.text[:200]}")
            return
        if not token:
            send_text(client, bot, chats, "TikTok vacante не подключён, поэтому мультики не приходят в черновики. "
                      "Откройте ссылку на телефоне или в браузере, где вы вошли в TikTok vacante, и нажмите "
                      "«Разрешить». Ссылка действует час.\n\n" + connect_url(key, secret))
            note("notice", f"TikTok не подключён — модераторам ({len(chats)}) отправлена ссылка для подключения")
            output("connected", "false")
            return
        output("connected", "true")
        for mp4, caption_file in pairs:
            path = Path(mp4)
            caption = (HERE / caption_file).read_text("utf-8").strip() if (HERE / caption_file).exists() else ""
            try:
                status = wait_status(client, token, upload(client, token, path))
            except (httpx.HTTPError, RuntimeError) as exc:
                note("warning", f"{path.name}: {exc}")
                send_text(client, bot, chats, f"Не получилось отправить {path.name} в TikTok: {exc}")
                continue
            note("notice", f"{path.name}: {status}")
            send_text(client, bot, chats, f"🎬 {path.name} — во «Входящих» TikTok. TikTok не принимает подпись "
                      "к черновику, поэтому коснитесь подписи ниже (она скопируется), откройте уведомление в TikTok, "
                      "вставьте её и нажмите «Опубликовать».")
            if caption:
                send_text(client, bot, chats, caption, copyable=True)


if __name__ == "__main__":
    main()
