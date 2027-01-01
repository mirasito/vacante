"""Заведения: Instagram, сайт, Telegram и аватар для вакансий, где известен работодатель.

Агент (.claude/skills/find-venues) берёт очередь venues_queue.json, находит ссылки заведения, обычно в его
карточке в 2ГИС, и передаёт итог в workflow venues.yml. Тот записывает venues.json и скачивает аватар
из открытых источников, без обхода чьей-либо защиты:
- Instagram: только через официальный API (Business Discovery), если задан секрет INSTAGRAM_TOKEN;
- Telegram-канал заведения: аватар через Bot API нашим ботом;
- сайт заведения: значок для телефонов (apple-touch-icon) или картинка превью (og:image), если robots.txt
  не запрещает. Пустые картинки и стандартные значки чужих платформ (default_icons/) не берём: буква лучше.
Аватары лежат в ветке data в папке venues/. Сайт показывает аватар и ссылки, а картинка поста в канал
рисует аватар на месте значка с буквой.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from urllib.parse import quote, urljoin, urlparse
from urllib.robotparser import RobotFileParser

import httpx
from bs4 import BeautifulSoup
from PIL import Image, ImageChops, ImageFilter, ImageOps, ImageStat, UnidentifiedImageError

from vacante import tg
from vacante.models import Vacancy
from vacante.parse import CITIES

log = logging.getLogger(__name__)

FILE = "venues.json"
QUEUE = "venues_queue.json"
AVATARS = "venues"  # папка с аватарами в данных и на сайте
QUEUE_SIZE = 40
AVATAR_SIZE = 320
AVATAR_RETRY = timedelta(days=7)  # аватар не скачался: пробуем снова через неделю
AVATARS_PER_RUN = 60
# found: найдена хотя бы одна ссылка; none: заведение настоящее, но ссылок не нашлось; skip: это не название заведения
STATUSES = ("found", "none", "skip")
# 2: агент записывает не только Instagram, но и сайт и Telegram; 3: ищет через страницу поиска 2ГИС из очереди.
# Заведения, разобранные по старым правилам, он проходит снова.
VERSION = 3
LINKS = ("instagram", "telegram", "website")
GRAPH = "https://graph.facebook.com/v23.0"
# Токен входа через Instagram (Instagram API with Instagram Login, начинается с IG): страница Facebook
# не нужна, запросы идут на graph.instagram.com. Business Discovery (аватары заведений) так недоступен.
INSTAGRAM_GRAPH = "https://graph.instagram.com/v23.0"
USER_AGENT = "vacante.kz/1.0 (+https://vacante.kz)"
MIN_AVATAR = 96  # меньше этого значок будет мутным
MIN_CONTRAST = 40  # перепад цвета в середине картинки, при котором на ней ещё что-то видно
# Один значок в разных размерах отличается меньше чем на 4 уровня из 255, другие логотипы на 6 и больше
SAME_PICTURE = 4.5
# Значки, которые сайт получает от платформы (Satu, WordPress, Joomla, Wix, Vercel, Tapter, Zapis...), а не от
# заведения, и заглушки вроде «нет фото». Новый значок достаточно положить в папку: уже скачанные копии уйдут сами.
DEFAULT_ICONS = Path(__file__).parent / "default_icons"

_HANDLE = re.compile(r"^[a-z0-9._]{1,30}$")
_TG_HANDLE = re.compile(r"^[a-z][a-z0-9_]{3,31}$")
# Сайтом не считаем соцсети и мессенджеры: у них свои правила и свои ссылки
_NOT_WEBSITE = re.compile(r"(?:^|\.)(?:instagram\.com|facebook\.com|fb\.com|wa\.me|whatsapp\.com|t\.me|"
                          r"telegram\.me|2gis\.\w+|vk\.com|tiktok\.com|youtube\.com)$")
_LEGAL = re.compile(r"^(?:тоо|ип|ооо|ао|too|llp)\s+", re.I)

# Город в адресе страниц 2gis.kz: 2gis.kz/<город>/search/<запрос>
TWOGIS_CITIES = {
    "almaty": "almaty", "astana": "astana", "shymkent": "shymkent", "karaganda": "karaganda", "aktobe": "aktobe",
    "atyrau": "atyrau", "aktau": "aktau", "pavlodar": "pavlodar", "ust-kamenogorsk": "ustkam", "semey": "semey",
    "kostanay": "kostanaj", "uralsk": "uralsk", "taraz": "taraz", "turkestan": "turkestan",
    "petropavlovsk": "petropavlovsk", "kyzylorda": "kyzylorda",
    "kokshetau": "kokshetau", "taldykorgan": "taldykorgan",
}

AvatarSource = Callable[[str], bytes | None]


class TokenError(RuntimeError):
    """Токен API не подходит: дальше пробовать бессмысленно."""


def key(name: str, city: str | None) -> str:
    """Ключ заведения: город и название без кавычек, регистра и формы собственности."""
    n = re.sub(r"[«»\"“”„'’]", "", name.lower().replace("ё", "е"))
    n = _LEGAL.sub("", n.strip())
    n = re.sub(r"[^\w&+]+", " ", n).strip()
    return f"{city or 'kz'}:{n}"


def avatar_file(venue_key: str) -> str:
    return hashlib.sha1(venue_key.encode()).hexdigest()[:16] + ".jpg"


def handle(value: str | None) -> str | None:
    """«@dino_fest_almaty», «instagram.com/Dino_fest_almaty/» → «dino_fest_almaty»."""
    if not value:
        return None
    value = value.strip().lower()
    value = re.sub(r"^(?:https?://)?(?:www\.)?(?:instagram\.com|instagr\.am)/", "", value)
    value = value.lstrip("@").split("?")[0].strip("/")
    return value if _HANDLE.match(value) and value not in {"p", "reel", "explore", "accounts"} else None


def telegram_handle(value: str | None) -> str | None:
    """«@dinofest», «https://t.me/dinofest» → «dinofest»; приглашения в закрытые чаты не подходят."""
    if not value:
        return None
    value = value.strip().lower()
    value = re.sub(r"^(?:https?://)?(?:www\.)?(?:t\.me|telegram\.me)/", "", value)
    value = value.lstrip("@").split("?")[0].strip("/")
    return value if _TG_HANDLE.match(value) and value not in {"joinchat", "share", "addstickers"} else None


def website_url(value: str | None) -> str | None:
    """Адрес сайта заведения: https://..., без соцсетей и мессенджеров."""
    if not value:
        return None
    value = value.strip()
    if not re.match(r"^https?://", value, re.I):
        value = "https://" + value
    parts = urlparse(value)
    host = (parts.hostname or "").lower().removeprefix("www.")
    if "." not in host or host.replace(".", "").isdigit() or _NOT_WEBSITE.search(host):
        return None
    return f"{parts.scheme.lower()}://{parts.netloc.lower()}{parts.path or '/'}"


def load(data_dir: Path) -> dict[str, dict]:
    path = data_dir / FILE
    return json.loads(path.read_text("utf-8")) if path.exists() else {}


def save(data_dir: Path, venues: dict[str, dict]) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / FILE).write_text(json.dumps(dict(sorted(venues.items())), ensure_ascii=False, indent=1) + "\n",
                                 "utf-8")


def lookup(venues: dict[str, dict], v: Vacancy) -> dict | None:
    """Заведение вакансии, если про него что-то известно (ссылки или аватар)."""
    if not v.employer:
        return None
    venue = venues.get(key(v.employer, v.city))
    return venue if venue and (venue.get("avatar") or any(venue.get(f) for f in LINKS)) else None


def avatar_bytes(data_dir: Path, venue: dict | None) -> bytes | None:
    if not venue or not venue.get("avatar"):
        return None
    path = data_dir / AVATARS / venue["avatar"]
    return path.read_bytes() if path.exists() else None


def twogis_search(name: str, city: str | None) -> str | None:
    """Страница поиска заведения в 2ГИС его города: в выдаче адреса и ссылки на карточки."""
    slug = TWOGIS_CITIES.get(city or "")
    return f"https://2gis.kz/{slug}/search/{quote(_LEGAL.sub('', name.strip()))}" if slug else None


def queue(vacancies: list[Vacancy], venues: dict[str, dict], now: datetime) -> list[dict]:
    """Заведения, которые агент ещё не искал (или искал по старым правилам): сначала с самыми свежими
    вакансиями, потом с самыми частыми."""
    def todo(k: str) -> bool:
        venue = venues.get(k)
        return venue is None or venue.get("status") != "skip" and venue.get("v", 1) < VERSION

    groups: dict[str, list[Vacancy]] = {}
    for v in vacancies:
        if v.employer and (k := key(v.employer, v.city)).split(":", 1)[1] and todo(k):
            groups.setdefault(k, []).append(v)
    fresh = (now - timedelta(hours=48)).isoformat()

    def rank(item: tuple[str, list[Vacancy]]) -> tuple:
        latest = max(v.posted_at for v in item[1])
        return (latest < fresh, -len(item[1]), -datetime.fromisoformat(latest).timestamp())

    items = []
    for k, group in sorted(groups.items(), key=rank)[:QUEUE_SIZE]:
        v = max(group, key=lambda x: x.posted_at)
        items.append({
            "key": k, "name": v.employer, "city": v.city, "city_name": CITIES.get(v.city, ("Казахстан",))[0],
            "vacancies": len(group), "title": v.title, "address": v.address, "text": v.text[:400],
            "twogis": twogis_search(v.employer, v.city),
        })
    return items


def write_queue(data_dir: Path, vacancies: list[Vacancy], now: datetime | None = None) -> int:
    now = now or datetime.now(timezone.utc)
    items = queue(vacancies, load(data_dir), now)
    payload = {"updated_at": now.isoformat(timespec="seconds"), "venues": items}
    (data_dir / QUEUE).write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", "utf-8")
    return len(items)


def _square(image: bytes) -> Image.Image:
    """Квадрат 320×320 из любой картинки, прозрачность сохраняется."""
    with Image.open(BytesIO(image)) as img:
        return ImageOps.fit(ImageOps.exif_transpose(img).convert("RGBA"), (AVATAR_SIZE, AVATAR_SIZE), Image.LANCZOS)


def _on(img: Image.Image, background: str) -> Image.Image:
    return Image.alpha_composite(Image.new("RGBA", img.size, background), img).convert("RGB")


def _background(img: Image.Image) -> str:
    """Фон вместо прозрачности, на котором логотип виден: белый, а под светлый логотип чёрный.
    Смотрим только на край рисунка: белый текст внутри цветной плашки виден на любом фоне."""
    if img.getextrema()[3][0] == 255:
        return "white"  # прозрачности нет, фон не виден
    solid = img.getchannel("A").point(lambda a: 255 if a > 128 else 0)
    edge = ImageChops.subtract(solid, solid.filter(ImageFilter.MinFilter(5)))
    levels = img.convert("L").histogram(edge)
    light, dark = sum(levels[200:]), sum(levels[:56])
    return "black" if light > max(dark, sum(levels) * 0.2) else "white"


@lru_cache(maxsize=1)
def _default_icons() -> list[Image.Image]:
    return [_thumb(_square(path.read_bytes())) for path in sorted(DEFAULT_ICONS.glob("*.png"))]


def _thumb(img: Image.Image) -> Image.Image:
    return img.convert("RGB").resize((32, 32), Image.BOX)


def _difference(a: Image.Image, b: Image.Image) -> float:
    """Насколько отличаются две картинки _thumb: от 0 до 255."""
    return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3


def is_logo(image: bytes) -> bool:
    """Похожа ли картинка на логотип: не одноцветная и не стандартный значок чужой платформы."""
    img = _square(image)
    margin = AVATAR_SIZE // 10  # цветной квадрат с каймой по краю тоже пустой
    middle = _on(img, _background(img)).crop((margin, margin, AVATAR_SIZE - margin, AVATAR_SIZE - margin))
    if max(high - low for low, high in middle.resize((40, 40), Image.BOX).getextrema()) < MIN_CONTRAST:
        return False
    thumbs = [_thumb(_on(img, background)) for background in ("white", "black")]
    return not any(_difference(thumb, icon) < SAME_PICTURE for thumb in thumbs for icon in _default_icons())


def avatar_jpeg(image: bytes) -> bytes:
    """Квадратный JPEG 320×320 из любой картинки."""
    img = _square(image)
    out = BytesIO()
    _on(img, _background(img)).save(out, "JPEG", quality=86, optimize=True)
    return out.getvalue()


def save_avatar(data_dir: Path, venue_key: str, image: bytes) -> str:
    """Сохраняет аватар из любой картинки; возвращает имя файла в папке venues/."""
    name = avatar_file(venue_key)
    (data_dir / AVATARS).mkdir(parents=True, exist_ok=True)
    (data_dir / AVATARS / name).write_bytes(avatar_jpeg(image))
    return name


def drop_bad_avatars(data_dir: Path, venues: dict[str, dict]) -> list[str]:
    """Убирает скачанные с сайтов аватары, которые не похожи на логотип. Источник у таких заведений пробуем
    сразу снова: на сайте мог найтись значок получше. Возвращает ключи заведений."""
    dropped = []
    for k, venue in venues.items():
        if venue.get("avatar_source") != "website" or not venue.get("avatar"):
            continue
        path = data_dir / AVATARS / venue["avatar"]
        if path.exists() and is_logo(path.read_bytes()):
            continue
        path.unlink(missing_ok=True)
        for field in ("avatar", "avatar_source", "avatar_checked_at", "avatar_tried"):
            venue.pop(field, None)
        dropped.append(k)
    return dropped


def _lost_transparency(jpeg: bytes) -> bool:
    """Похоже ли, что у сохранённого аватара прозрачный фон стал чёрным или зелёным. Так было до декабря 2026:
    прозрачность отбрасывалась, а под ней чаще всего чёрный цвет или (71, 112, 76), его пишет сжатие PNG."""
    with Image.open(BytesIO(jpeg)) as img:
        corners = [img.convert("RGB").getpixel((x, y)) for x in (2, img.width - 3) for y in (2, img.height - 3)]
    return any(sum(max(abs(a - b) for a, b in zip(corner, color)) < 8 for corner in corners) >= 2
               for color in ((0, 0, 0), (71, 112, 76)))


def _redrawn(jpeg: bytes, image: bytes) -> bytes | None:
    """Аватар jpeg с правильным фоном, если image — тот же логотип с сайта и фон у него прозрачный."""
    with Image.open(BytesIO(image)) as img:
        flat = ImageOps.fit(ImageOps.exif_transpose(img).convert("RGB"), (AVATAR_SIZE, AVATAR_SIZE), Image.LANCZOS)
    old, new = _thumb(_square(jpeg)), avatar_jpeg(image)
    if _difference(old, _thumb(flat)) >= SAME_PICTURE:
        return None  # на сайте уже другая картинка
    return new if _difference(old, _thumb(_square(new))) >= 1.5 else None  # фон и правда чёрный


def redraw_transparent(data_dir: Path, source: AvatarSource, workers: int = 16) -> list[tuple[str, str]]:
    """Скачивает заново аватары сайтов, у которых потерялась прозрачность, и меняет в них только фон.
    Не скачалось, на сайте другая картинка или фон настоящий: аватар остаётся прежним."""
    venues = load(data_dir)
    groups: dict[str, list[str]] = {}
    for k, venue in venues.items():
        if venue.get("avatar_source") == "website" and (old := avatar_bytes(data_dir, venue)) and _lost_transparency(old):
            groups.setdefault(venue["website"], []).append(k)

    def fetch(url: str) -> bytes | None:
        try:
            return source(url)
        except (httpx.HTTPError, RuntimeError, OSError, ValueError) as exc:
            log.info("заведения: %s: %s", url, tg.error_text(exc))
            return None

    with ThreadPoolExecutor(workers) as pool:  # сайты разные, на каждый по-прежнему один запрос за другим
        images = dict(zip(groups, pool.map(fetch, groups)))
    redrawn, kept, failed = [], [], []
    for url, keys in groups.items():
        for k in keys:
            path = data_dir / AVATARS / venues[k]["avatar"]
            if images[url] is None:
                failed.append(k)
            elif new := _redrawn(path.read_bytes(), images[url]):
                path.write_bytes(new)
                redrawn.append(k)
            else:
                kept.append(k)
    return [(title, f"{len(keys)}: {', '.join(keys)}") for title, keys in (
        ("фон исправлен", redrawn), ("оставлены как есть", kept), ("не скачались, оставлены прежние", failed)) if keys]


def apply(data_dir: Path, results: list[dict], now: datetime | None = None) -> list[tuple[str, str]]:
    """Записывает находки агента в venues.json. Возвращает [(ключ, итог)] для аннотаций."""
    now = now or datetime.now(timezone.utc)
    venues = load(data_dir)
    names = {item["key"]: item for item in _read_queue(data_dir)}
    report = []
    for r in results:
        k, status = r.get("key"), r.get("status")
        if not isinstance(k, str) or ":" not in k:
            report.append((str(k), "error: нет ключа заведения"))
            continue
        if status not in STATUSES:
            report.append((k, f"error: status должен быть одним из {', '.join(STATUSES)}"))
            continue
        links = {"instagram": handle(r.get("instagram")), "telegram": telegram_handle(r.get("telegram")),
                 "website": website_url(r.get("website"))}
        bad = [f for f in LINKS if r.get(f) and not links[f]]
        if bad or status == "found" and not any(links.values()):
            report.append((k, "error: " + (", ".join(f"не похоже на {f}: {r.get(f)!r}" for f in bad)
                                           or "для found нужна хотя бы одна ссылка: instagram, telegram или website")))
            continue
        old = venues.get(k, {})
        known = names.get(k, {})
        venue = {"name": r.get("name") or old.get("name") or known.get("name") or k.split(":", 1)[1],
                 "city": k.split(":", 1)[0], "status": status, "v": VERSION,
                 "checked_at": now.isoformat(timespec="seconds")}
        if status == "found":
            venue.update({f: value for f, value in links.items() if value})
        # Аватар оставляем, если он прислан вручную или его источник не поменялся
        origin = old.get("avatar_source", "manual")
        if old.get("avatar") and (origin == "manual" or old.get(origin) == venue.get(origin)):
            venue.update(avatar=old["avatar"], avatar_source=origin)
        if r.get("source"):
            venue["source"] = str(r["source"])[:200]
        venues[k] = venue
        found = " ".join(f"{f}={venue[f]}" for f in LINKS if venue.get(f))
        report.append((k, status + (f" {found}" if found else "")))
    save(data_dir, venues)
    return report


def _read_queue(data_dir: Path) -> list[dict]:
    try:
        return json.loads((data_dir / QUEUE).read_text("utf-8")).get("venues", [])
    except (OSError, ValueError):
        return []


def fetch_avatars(data_dir: Path, sources: dict[str, AvatarSource], now: datetime | None = None,
                  limit: int = AVATARS_PER_RUN) -> list[tuple[str, str]]:
    """Скачивает аватары заведениям без аватара. sources: {"instagram" | "telegram" | "website": функция},
    пробуются по порядку, первый найденный аватар побеждает. Источник, у которого не подошёл токен, до конца запуска
    не используется. Перед этим убирает пустые и чужие значки."""
    now = now or datetime.now(timezone.utc)
    venues = load(data_dir)
    dropped = drop_bad_avatars(data_dir, venues)
    retry_before = (now - AVATAR_RETRY).isoformat()

    broken: dict[str, str] = {}  # источники, у которых не подошёл токен: текст ошибки

    def due(v: dict) -> bool:
        available = {f for f in sources if v.get(f) and f not in broken}
        # Новый источник (например, появился токен Instagram) пробуем сразу, остальные раз в неделю
        return bool(available) and (v.get("avatar_checked_at", "") < retry_before
                                    or not available <= set(v.get("avatar_tried", [])))

    report = []
    done = 0
    # Очередь считаем на ходу: источник с нерабочим токеном выпадает из неё сразу. Иначе заведения, у которых есть
    # только он, занимали бы весь запуск, каждый раз одни и те же, и до остальных очередь не доходила бы
    for k, venue in venues.items():
        if done == limit:
            break
        if venue.get("avatar") or not due(venue):
            continue
        tried = []
        for field, source in sources.items():
            if not venue.get(field) or field in broken:
                continue
            try:
                image = source(venue[field])
                if image is not None:
                    venue["avatar"] = save_avatar(data_dir, k, image)
                    venue["avatar_source"] = field
                    break
                tried.append(f"{field}: нет")
            except TokenError as exc:
                broken[field] = str(exc)
                if not due(venue):
                    break  # остальные источники заведения на этой неделе уже пробовали
            except (httpx.HTTPError, RuntimeError, UnidentifiedImageError, OSError, ValueError) as exc:
                tried.append(f"{field}: {tg.error_text(exc)}")
        if not venue.get("avatar") and not tried:
            continue  # заведение ни при чём: попробуем, когда токен заработает
        done += 1
        venue["avatar_checked_at"] = now.isoformat(timespec="seconds")
        venue["avatar_tried"] = sorted(f for f in sources if venue.get(f) and f not in broken)
        report.append((k, f"аватар скачан ({venue['avatar_source']})" if venue.get("avatar")
                       else "аватара нет: " + "; ".join(tried)))
    save(data_dir, venues)
    if dropped:
        report.append(("убраны пустые и чужие значки", ", ".join(dropped)))
    return report + [(field, f"error: {message}") for field, message in broken.items()]


def set_avatar(data_dir: Path, name: str, city: str, image: bytes, instagram: str | None = None,
               now: datetime | None = None) -> str:
    """Аватар вручную, например картинка, которую прислал владелец сайта."""
    now = now or datetime.now(timezone.utc)
    venues = load(data_dir)
    k = key(name, city)
    venue = venues.get(k, {"name": name, "city": city, "status": "found" if instagram else "none"})
    if ig := handle(instagram):
        venue.update(instagram=ig, status="found")
    venue.update(avatar=save_avatar(data_dir, k, image), avatar_source="manual")
    venue["checked_at"] = now.isoformat(timespec="seconds")
    venues[k] = venue
    save(data_dir, venues)
    return k


class InstagramAPI:
    """Официальный API Instagram: Business Discovery отдаёт публичные данные бизнес-аккаунтов.

    Токен: долгий токен страницы Facebook, к которой привязан Instagram vacante (или токен пользователя)
    с правами instagram_basic, pages_show_list, pages_read_engagement. Как получить: README, раздел про заведения.
    """

    def __init__(self, client: httpx.Client, token: str):
        self.client, self.token = client, token
        self.instagram_login = token.startswith("IG")
        self.base = INSTAGRAM_GRAPH if self.instagram_login else GRAPH
        self._user_id: str | None = None
        self.linked: bool | None = None  # False: токен рабочий, но Instagram к нему не привязан

    def _get(self, path: str, **params) -> dict:
        r = self.client.get(f"{self.base}/{path}", params={**params, "access_token": self.token})
        body = r.json() if r.headers.get("content-type", "").startswith(("application/json", "text/javascript")) else {}
        if r.status_code != 200:
            error = body.get("error", {})
            # В ответах API нет токена, но адрес запроса его содержит: в лог только текст ошибки
            message = (f"Instagram API {r.status_code}: {error.get('message', r.reason_phrase)}"
                       f" (code {error.get('code')}, subcode {error.get('error_subcode')})")
            raise (TokenError if error.get("code") in (102, 190) else RuntimeError)(message)
        return body

    def _debug(self) -> dict:
        """Сведения о самом токене: тип, срок, права, выбранные при входе страницы и аккаунты Instagram."""
        try:
            return self._get("debug_token", input_token=self.token).get("data", {})
        except TokenError:
            raise
        except RuntimeError:  # токен страницы debug_token может не принять: это не ошибка
            return {}

    def _pages(self) -> list[dict]:
        return self._get("me/accounts", fields="name,instagram_business_account").get("data", [])

    def user_id(self) -> str:
        """id Instagram-аккаунта vacante, от имени которого идут запросы."""
        if self._user_id is None and self.instagram_login:
            self._user_id = str(self._get("me", fields="user_id")["user_id"])
            self.linked = True
        if self._user_id is None:
            try:
                account = self._get("me", fields="instagram_business_account").get("instagram_business_account")
            except TokenError:
                raise
            except RuntimeError:  # у пользователя (не страницы) такого поля нет
                account = None
            if not account:  # токен пользователя: ищем среди его страниц
                account = next((p["instagram_business_account"] for p in self._pages()
                                if p.get("instagram_business_account")), None)
            if not account:  # страниц не видно, но аккаунт Instagram могли отметить при входе
                ids = next((s.get("target_ids") for s in self._debug().get("granular_scopes", [])
                            if s.get("scope") == "instagram_basic"), None)
                account = {"id": ids[0]} if ids else None
            self.linked = bool(account)
            if not account:
                raise TokenError("Instagram API: у токена нет страницы с привязанным бизнес-аккаунтом Instagram")
            self._user_id = account["id"]
        return self._user_id

    def check(self, probe: str = "dino_fest_almaty", now: datetime | None = None) -> list[tuple[str, str]]:
        """Что видит токен, для аннотации «Instagram» в каждом запуске «Заведений». Сам токен не выводится."""
        now = now or datetime.now(timezone.utc)
        report = []
        if self.instagram_login:
            try:
                me = self._get("me", fields="user_id,username")
                self._user_id, self.linked = str(me["user_id"]), True
                return [("токен", f"вход через Instagram, @{me.get('username', '?')}, id {self._user_id}: подборки в "
                                  "ленту работают, аватары заведений через такой токен недоступны")]
            except (RuntimeError, KeyError) as exc:
                return [("ошибка", f"error: {exc}")]
        try:
            name = self._get("me", fields="name").get("name", "?")
            info = self._debug()
            kind = {"USER": "пользователя", "PAGE": "страницы"}.get(info.get("type"), "неизвестного типа")
            scopes = ", ".join(info.get("scopes", [])) or "не видно"
            line = f"{kind} «{name}», права: {scopes}"
            expires = info.get("expires_at")
            if expires:  # 0: бессрочный
                until = datetime.fromtimestamp(expires, timezone.utc)
                line += f", действует до {until:%Y-%m-%d %H:%M} UTC"
                if until - now < timedelta(days=7):
                    report.append(("срок", f"error: токен истекает {until:%Y-%m-%d %H:%M} UTC, нужен долгий (README)"))
            report.insert(0, ("токен", line))
            if info.get("scopes") and "instagram_content_publish" not in info["scopes"]:
                report.append(("публикация", "нет права instagram_content_publish: подборки в ленту не выйдут"))
            if kind == "пользователя":
                pages = self._pages()
                linked = [p.get("name", "?") + (" с Instagram" if p.get("instagram_business_account") else " без Instagram")
                          for p in pages]
                report.append(("страницы", ", ".join(linked) if linked else
                               "error: токен не видит ни одной страницы Facebook (при входе не отметили страницу?)"))
            report.append(("аккаунт", f"Instagram id {self.user_id()}"))
            body = self._get(self.user_id(), fields=f"business_discovery.username({probe}){{username,profile_picture_url}}")
            ok = body.get("business_discovery", {}).get("profile_picture_url")
            report.append(("проверка", f"Business Discovery работает: @{probe}" if ok
                           else f"error: Business Discovery не вернул фото @{probe}"))
        except RuntimeError as exc:  # и TokenError
            report.append(("ошибка", f"error: {exc}"))
        return report

    def avatar(self, username: str) -> bytes | None:
        try:
            body = self._get(self.user_id(), fields=f"business_discovery.username({username}){{profile_picture_url}}")
        except RuntimeError as exc:
            if not isinstance(exc, TokenError) and ("code 110" in str(exc) or "subcode 2207013" in str(exc)):
                return None  # не бизнес-аккаунт или такого нет
            raise
        url = body.get("business_discovery", {}).get("profile_picture_url")
        if not url:
            return None
        r = self.client.get(url)
        r.raise_for_status()
        return r.content


class TelegramAvatars:
    """Аватар публичного Telegram-канала или группы заведения через Bot API: getChat, getFile."""

    def __init__(self, client: httpx.Client, token: str):
        self.client, self.token = client, token

    def _call(self, method: str, **params) -> dict | None:
        r = self.client.get(tg.url(self.token, method), params=params)
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if r.status_code in (401, 404) and body.get("error_code") in (401, 404):
            raise TokenError(f"Telegram {r.status_code}: {body.get('description')}")  # в тексте нет токена
        return body.get("result") if body.get("ok") else None  # «chat not found»: не канал или закрытый

    def avatar(self, username: str) -> bytes | None:
        chat = self._call("getChat", chat_id=f"@{username}")
        photo = (chat or {}).get("photo")
        if not photo:
            return None
        file = self._call("getFile", file_id=photo["big_file_id"])
        if not file or not file.get("file_path"):
            return None
        r = self.client.get(tg.file_url(self.token, file["file_path"]))
        r.raise_for_status()
        return r.content


class WebsiteLogo:
    """Логотип с сайта заведения: значок для телефонов (apple-touch-icon), крупная иконка или картинка превью
    (og:image), если она почти квадратная. Одна страница и картинка на заведение, robots.txt соблюдается."""

    def __init__(self, client: httpx.Client):
        self.client = client
        self._robots: dict[str, RobotFileParser | bool] = {}

    def _allowed(self, url: str) -> bool:
        parts = urlparse(url)
        site = f"{parts.scheme}://{parts.netloc}"
        if site not in self._robots:
            try:
                r = self.client.get(f"{site}/robots.txt", headers={"User-Agent": USER_AGENT})
                if r.status_code == 200:
                    self._robots[site] = RobotFileParser()
                    self._robots[site].parse(r.text.splitlines())
                else:
                    self._robots[site] = r.status_code not in (401, 403)  # нет файла: ограничений нет
            except httpx.HTTPError:
                self._robots[site] = True
        robots = self._robots[site]
        return robots.can_fetch(USER_AGENT, url) if isinstance(robots, RobotFileParser) else robots

    def _image(self, url: str, square: bool) -> bytes | None:
        if not self._allowed(url):
            return None
        r = self.client.get(url, headers={"User-Agent": USER_AGENT})
        if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/") or len(r.content) > 5_000_000:
            return None
        try:
            with Image.open(BytesIO(r.content)) as img:
                w, h = img.size
            if min(w, h) < MIN_AVATAR or square and not 0.8 <= w / h <= 1.25:
                return None
            # Готовый аватар проверяем тоже: иначе drop_bad_avatars мог бы убирать его, а мы скачивать каждый час
            return r.content if is_logo(r.content) and is_logo(avatar_jpeg(r.content)) else None
        except (UnidentifiedImageError, OSError):
            return None  # например, SVG: Pillow его не читает

    def avatar(self, url: str) -> bytes | None:
        if not self._allowed(url):
            return None
        r = self.client.get(url, headers={"User-Agent": USER_AGENT})
        if r.status_code != 200 or "html" not in r.headers.get("content-type", ""):
            return None
        page = BeautifulSoup(r.text[:500_000], "html.parser")
        base = str(r.url)

        def size(tag) -> int:
            m = re.match(r"(\d+)x\d+", tag.get("sizes") or "")
            return int(m[1]) if m else 0

        candidates: list[tuple[str, bool]] = []
        touch = sorted(page.find_all("link", rel=lambda v: v and "apple-touch-icon" in v, href=True), key=size, reverse=True)
        icons = sorted((t for t in page.find_all("link", rel=lambda v: v and "icon" in v, href=True)
                        if size(t) >= MIN_AVATAR), key=size, reverse=True)
        candidates += [(urljoin(base, t["href"]), False) for t in touch + icons]
        candidates += [(urljoin(base, t["content"]), True)
                       for t in page.find_all("meta", property="og:image", content=True)]
        candidates.append((urljoin(base, "/apple-touch-icon.png"), False))
        seen = set()
        for link, square in candidates[:6]:
            if link in seen or not link.startswith(("https://", "http://")):
                continue
            seen.add(link)
            if image := self._image(link, square):
                return image
        return None
