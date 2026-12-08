"""Мультик в Buffer: Instagram Reels, TikTok и YouTube Shorts выходят сами, по расписанию или сразу.

python cartoons/send_buffer.py cartoons/<серия>        → вторник и четверг в 19:00 по Астане
python cartoons/send_buffer.py cartoons/<серия> now    → сразу

Берёт готовые out/vacante-multik-ru.mp4 и out/vacante-multik-kk.mp4 серии, загружает их в Buffer и ставит пост
в каждый подключённый там канал Instagram, TikTok и YouTube:
- Instagram — Reels (и в ленту), подпись caption-<язык>.txt;
- TikTok — подпись tiktok-<язык>.txt (нет файла — caption);
- YouTube — Shorts, название из youtube-<язык>.txt (нет файла — начало подписи TikTok без хештегов),
  описание caption-<язык>.txt.
Расписание: русский ролик — ближайший слот «вторник или четверг, 19:00» не раньше чем через час, казахский —
следующий за ним (сетка из стратегии SMM, Мирас выбрал Buffer 2026-12-08). Обложка в Instagram и TikTok — кадр,
с которого make.sh серии снимает cover (render.mjs cover <язык> <секунда>).
Повторный запуск не дублирует: пост с тем же текстом в том же канале за последние 14 дней пропускается;
если очередь Buffer проверить не удалось, скрипт ничего не ставит.

Нужен секрет BUFFER_API_KEY: publish.buffer.com/settings/api, ключ с правом публиковать посты и загружать файлы
(assets:write). Мирас вводит его сам. Без ключа ничего не публикует и пишет модераторам, чего не хватает.
Итог — что и когда выйдет или что не получилось — бот присылает модераторам в Telegram
(TELEGRAM_BOT_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, как у send_tiktok.py).
Документация API: developers.buffer.com (GraphQL на api.buffer.com, файлы через uploads.buffer.com по протоколу tus).
"""
import base64
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

API = "https://api.buffer.com"
UPLOADS = "https://uploads.buffer.com/uploads"
ASTANA = timezone(timedelta(hours=5))  # весь Казахстан на UTC+5 с 2024 года
SLOTS = ((1, 19), (3, 19))  # (день недели, час): вторник и четверг, 19:00 по Астане
SERVICES = ("instagram", "tiktok", "youtube")
NAMES = {"instagram": "Instagram", "tiktok": "TikTok", "youtube": "YouTube"}
LANGS = (("ru", "RU"), ("kk", "KZ"))
DAYS = ("пн", "вт", "ср", "чт", "пт", "сб", "вс")
YOUTUBE_CATEGORY = "22"  # People & Blogs
MAX_PAGES = 20  # проверка повторов: до 2 000 постов в очереди и за 14 дней
MAX_UPLOAD = 100 * 1024 * 1024  # больше — только кусками, наши ролики по несколько мегабайт


def note(level: str, text: str) -> None:
    print(f"::{level} title=Buffer::" + text.replace("%", "%25").replace("\n", "%0A"))


def slots(now: datetime, count: int) -> list[datetime]:
    """count ближайших слотов «вт или чт, 19:00 по Астане», не раньше чем через час от now."""
    earliest = now.astimezone(ASTANA) + timedelta(hours=1)
    day = earliest.replace(hour=0, minute=0, second=0, microsecond=0)
    found: list[datetime] = []
    while len(found) < count:
        for weekday, hour in SLOTS:
            at = day.replace(hour=hour)
            if day.weekday() == weekday and at >= earliest:
                found.append(at)
        day += timedelta(days=1)
    return found[:count]


def iso_utc(at: datetime) -> str:
    return at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def when(at: datetime | None) -> str:
    if at is None:
        return "сейчас"
    local = at.astimezone(ASTANA)
    return f"{DAYS[local.weekday()]} {local:%d.%m} в {local:%H:%M}"


def read(ep: Path, name: str) -> str:
    path = ep / name
    return path.read_text("utf-8").strip() if path.exists() else ""


def youtube_title(ep: Path, lang: str) -> str:
    """Первая строка youtube-<язык>.txt, иначе подпись TikTok без хештегов; до 100 знаков, без < и >."""
    lines = read(ep, f"youtube-{lang}.txt").splitlines()
    title = lines[0] if lines else re.sub(r"#\S+", "", read(ep, f"tiktok-{lang}.txt") or read(ep, f"caption-{lang}.txt"))
    title = " ".join(title.replace("<", "").replace(">", "").split())
    if len(title) > 100:
        title = title[:99].rsplit(" ", 1)[0].rstrip(" ,.;:—-") + "…"
    return title or "vacante.kz"


def cover_ms(ep: Path) -> int | None:
    """Секунда обложки из make.sh серии (render.mjs cover "$lang" 6.9) — тот же кадр ставим обложкой ролика."""
    match = re.search(r'render\.mjs cover \S+ ([\d.]+)', read(ep, "make.sh"))
    return round(float(match.group(1)) * 1000) if match else None


def post_input(service: str, channel_id: str, ep: Path, lang: str, asset_id: str, due: datetime | None) -> dict:
    caption = read(ep, f"caption-{lang}.txt")
    video: dict = {"id": asset_id}
    offset = cover_ms(ep)
    if offset is not None and service in ("instagram", "tiktok"):
        video["metadata"] = {"thumbnailOffset": offset}
    data: dict = {"channelId": channel_id, "schedulingType": "automatic",
                  "mode": "customScheduled" if due else "shareNow", "assets": [{"video": video}]}
    if due:
        data["dueAt"] = iso_utc(due)
    if service == "instagram":
        data |= {"text": caption, "metadata": {"instagram": {"type": "reel", "shouldShareToFeed": True}}}
    elif service == "tiktok":
        data["text"] = read(ep, f"tiktok-{lang}.txt") or caption
    else:
        data |= {"text": caption, "metadata": {"youtube": {
            "title": youtube_title(ep, lang), "categoryId": YOUTUBE_CATEGORY, "privacy": "public",
            "madeForKids": False, "type": "short"}}}
    return data


def upload_metadata(filename: str, organization: str) -> str:
    """Заголовок Upload-Metadata протокола tus: пары «ключ base64(значение)» через запятую."""
    return ",".join(f"{key} {base64.b64encode(value.encode()).decode()}"
                    for key, value in (("filename", filename), ("organizationId", organization)))


class Buffer:
    def __init__(self, client: httpx.Client, key: str):
        self.client = client
        self.auth = {"Authorization": f"Bearer {key}"}

    def gql(self, query: str, variables: dict | None = None) -> dict:
        for attempt in range(3):
            r = self.client.post(API, headers=self.auth, json={"query": query, "variables": variables or {}})
            if r.status_code == 429 and attempt < 2:
                wait = r.headers.get("Retry-After", "")
                time.sleep(min(int(wait), 120) if wait.isdigit() else 30)
                continue
            break
        try:
            data = r.json()
        except ValueError:
            data = {}
        if r.status_code >= 400 or data.get("errors") or "data" not in data:
            errors = "; ".join(e.get("message", "") for e in data.get("errors") or [])
            raise RuntimeError(f"Buffer {r.status_code}: {errors or r.text[:300]}")
        return data["data"]

    def organization(self) -> str:
        orgs = self.gql("query { account { organizations { id } } }")["account"]["organizations"]
        if not orgs:
            raise RuntimeError("в аккаунте Buffer нет организации")
        return orgs[0]["id"]

    def channels(self, org: str) -> list[dict]:
        query = "query Channels($input: ChannelsInput!) { channels(input: $input) { id name service isQueuePaused } }"
        return [c for c in self.gql(query, {"input": {"organizationId": org}})["channels"] if c["service"] in SERVICES]

    def recent(self, org: str, channel_ids: list[str], since: datetime) -> set[tuple[str, str]]:
        """(канал, текст) постов, которые уже стоят в очереди или вышли с since: их не дублируем. Все страницы."""
        query = ("query Posts($after: String, $input: PostsInput!) { posts(first: 100, after: $after, input: $input) "
                 "{ edges { node { channelId text } } pageInfo { hasNextPage endCursor } } }")
        found: set[tuple[str, str]] = set()
        after = None
        for _ in range(MAX_PAGES):
            data = self.gql(query, {"after": after, "input": {"organizationId": org, "filter": {
                "channelIds": channel_ids, "status": ["scheduled", "sending", "sent"],
                "startDate": iso_utc(since)}}})["posts"]
            found |= {(e["node"]["channelId"], (e["node"]["text"] or "").strip()) for e in data["edges"]}
            if not data["pageInfo"]["hasNextPage"]:
                return found
            after = data["pageInfo"]["endCursor"]
        raise RuntimeError(f"в очереди больше {MAX_PAGES * 100} постов, повторы не проверить")

    def upload(self, org: str, path: Path) -> str:
        size = path.stat().st_size
        if size > MAX_UPLOAD:
            raise RuntimeError(f"{path.name} больше 100 МБ, одним запросом Buffer его не примет")
        r = self.client.post(UPLOADS, content=path.read_bytes(), timeout=600, headers={
            **self.auth, "Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream",
            "Upload-Length": str(size), "Upload-Metadata": upload_metadata(path.name, org)})
        if r.status_code not in (200, 201):
            hint = " (у ключа нет права assets:write?)" if r.status_code == 403 else ""
            raise RuntimeError(f"Buffer не принял {path.name}: {r.status_code}{hint} {r.text[:300]}")
        asset = r.json()
        if asset.get("status") != "ready":
            self.wait(org, asset["id"])
        return asset["id"]

    def wait(self, org: str, asset_id: str) -> None:
        query = "query Assets($input: AssetsInput!) { assets(input: $input) { edges { node { id status } } } }"
        pause, waited = 5, 0
        while waited < 600:
            time.sleep(pause)
            waited += pause
            edges = self.gql(query, {"input": {"organizationId": org, "ids": [asset_id]}})["assets"]["edges"]
            status = edges[0]["node"]["status"] if edges else "?"
            if status == "ready":
                return
            if status == "failed":
                raise RuntimeError("Buffer не смог обработать ролик (status failed)")
            pause = min(pause * 2, 60)
        raise RuntimeError("Buffer обрабатывает ролик дольше 10 минут")

    def create(self, data: dict) -> str:
        query = ("mutation CreatePost($input: CreatePostInput!) { createPost(input: $input) { __typename "
                 "... on PostActionSuccess { post { id dueAt } } ... on MutationError { message } } }")
        result = self.gql(query, {"input": data})["createPost"]
        if "post" not in result:
            raise RuntimeError(result.get("message") or result.get("__typename") or "Buffer не создал пост")
        return result["post"]["id"]


def publish(buffer: Buffer, ep: Path, now: bool, at: datetime) -> list[str]:
    """Загрузить ролики серии и поставить посты; возвращает строки отчёта для модераторов."""
    org = buffer.organization()
    channels = buffer.channels(org)
    if not channels:
        return ["В Buffer не подключены Instagram, TikTok или YouTube — публиковать некуда. "
                "Подключите каналы в Buffer и запустите ещё раз."]
    try:
        done = buffer.recent(org, [c["id"] for c in channels], at - timedelta(days=14))
    except (httpx.HTTPError, RuntimeError) as exc:  # без проверки повторный запуск выложил бы ролики второй раз
        raise RuntimeError(f"не смог проверить, что уже стоит в очереди, поэтому ничего не ставлю: {exc}") from exc
    report = []
    times = [None] * len(LANGS) if now else slots(at, len(LANGS))
    for (lang, label), due in zip(LANGS, times):
        path = ep / "out" / f"vacante-multik-{lang}.mp4"
        if not path.exists():
            report.append(f"{label}: нет ролика {path.name}, сначала его надо собрать")
            continue
        try:
            asset = buffer.upload(org, path)
        except (httpx.HTTPError, RuntimeError) as exc:
            note("warning", f"{path.name}: {exc}")
            report.append(f"{label}: не загрузился в Buffer — {exc}")
            continue
        placed, failed = [], []
        for channel in channels:
            name = NAMES[channel["service"]]
            data = post_input(channel["service"], channel["id"], ep, lang, asset, due)
            if (channel["id"], data["text"]) in done:
                placed.append(f"{name} (уже стоял)")
                continue
            try:
                buffer.create(data)
                placed.append(name + (" — очередь канала на паузе" if channel.get("isQueuePaused") else ""))
            except (httpx.HTTPError, RuntimeError) as exc:
                note("warning", f"{lang} {name}: {exc}")
                failed.append(f"{name}: {exc}")
        line = f"{label} — {when(due)}: " + (", ".join(placed) or "никуда")
        report.append(line + "".join(f"\n   ✗ {f}" for f in failed))
    return report


def tell(text: str) -> None:
    """Сообщение модераторам в Telegram; без секретов бота — только в лог."""
    print(text)
    bot = os.environ.get("TELEGRAM_BOT_TOKEN")
    account, token = os.environ.get("CLOUDFLARE_ACCOUNT_ID"), os.environ.get("CLOUDFLARE_API_TOKEN")
    if not (bot and account and token):
        return
    from vacante import tg
    from vacante.__main__ import _moderator_chats
    from vacante.digest import D1
    with httpx.Client(timeout=60) as client:
        for chat in _moderator_chats(D1(client, account, token)):
            try:
                tg.check(client.post(tg.url(bot, "sendMessage"), data={
                    "chat_id": chat, "text": text, "disable_web_page_preview": "true"}))
            except (httpx.HTTPError, RuntimeError) as exc:
                print("::warning title=Buffer::не дошло в чат:", tg.error_text(exc))


def main() -> None:
    ep = Path(sys.argv[1])
    now = sys.argv[2:3] == ["now"]
    key = os.environ.get("BUFFER_API_KEY")
    if not key:
        note("warning", "нет секрета BUFFER_API_KEY — в Buffer не отправляю")
        tell("Мультик не ушёл в Buffer: в GitHub нет ключа BUFFER_API_KEY. Создайте ключ в Buffer "
             "(Settings → API) и сохраните его в репозитории: Settings → Secrets and variables → Actions.")
        return
    with httpx.Client(timeout=120) as client:
        try:
            report = publish(Buffer(client, key), ep, now, datetime.now(timezone.utc))
        except (httpx.HTTPError, RuntimeError) as exc:
            note("error", str(exc))
            tell(f"Мультик «{ep.name}» не ушёл в Buffer: {exc}")
            sys.exit(1)
    head = f"📅 Мультик «{ep.name}» в Buffer" + (", публикуется сейчас:" if now else ", выйдет сам:")
    tell("\n".join([head, *report, "", "Поменять время или отменить — в Buffer: publish.buffer.com"]))


if __name__ == "__main__":
    main()
