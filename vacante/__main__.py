import argparse
import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path

import httpx

from vacante import autopost, channels, collect, digest, direct, geocode, instagram, quality, reach, review, tg, venues
from vacante.localtime import LOCAL
from vacante.site import build
from vacante.store import MAX_AGE_DAYS, load_vacancies


# Секреты бота: токен Telegram и доступ к его базе D1 в Cloudflare
BOT_SECRETS = ("TELEGRAM_BOT_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN")
D1_SECRETS = ("CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN")


def _read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None


def _secrets(names: tuple[str, ...]) -> dict[str, str] | None:
    """Значения переменных окружения, или None, если хоть одной нет."""
    env = {k: os.environ.get(k) for k in names}
    return env if all(env.values()) else None


def _d1(client: httpx.Client, env: dict[str, str]) -> digest.D1:
    return digest.D1(client, env["CLOUDFLARE_ACCOUNT_ID"], env["CLOUDFLARE_API_TOKEN"])


def _moderator_chats(d1: digest.D1) -> list[int]:
    """Чаты модераторов (админов каналов, /admin в боте); пусто, пока бот не выложен."""
    return [int(row["chat_id"]) for row in d1.query("SELECT chat_id FROM admins")] if d1.database_id() else []


def _annotation(level: str, title: str, text: str) -> None:
    """Аннотация GitHub Actions: её видно в сводке запуска и через REST API, без скачивания логов."""
    text = text.replace("%", "%25").replace("\r", "").replace("\n", "%0A")
    print(f"::{level} title={title}::{text}")


def main() -> None:
    parser = argparse.ArgumentParser(prog="vacante")
    sub = parser.add_subparsers(dest="command", required=True)

    p_collect = sub.add_parser("collect", help="собрать новые вакансии из источников")
    p_collect.add_argument("--config", type=Path, default=Path("config/telegram_channels.yaml"))
    p_collect.add_argument("--data-dir", type=Path, default=Path("data"))
    p_collect.add_argument("--max-age-days", type=int, default=MAX_AGE_DAYS)

    p_post = sub.add_parser("post", help="опубликовать свежие вакансии в свои Telegram-каналы")
    p_post.add_argument("--data-dir", type=Path, default=Path("data"))
    p_post.add_argument("--base-url", default="https://vacante.kz")

    p_announce = sub.add_parser("announce", help="разовое объявление во все свои Telegram-каналы")
    p_announce.add_argument("--name", required=True, help="имя объявления из vacante/announce.py")
    p_announce.add_argument("--data-dir", type=Path, default=Path("data"))
    p_announce.add_argument("--video-dir", type=Path, default=Path("video"),
                            help="для объявлений-роликов: папка с mp4 и обложкой из запуска «Мультик»")

    p_digest = sub.add_parser("digest", help="разослать подписчикам бота подборки новых вакансий")
    p_digest.add_argument("--data-dir", type=Path, default=Path("data"))
    p_digest.add_argument("--base-url", default="https://vacante.kz")

    p_venues = sub.add_parser("venues", help="заведения: Instagram и аватары")
    p_venues.add_argument("action", choices=["apply", "avatars", "redraw", "set-avatar"],
                          help="apply: записать находки агента из VENUES_RESULTS и скачать аватары (Instagram по API, "
                               "Telegram, сайт); avatars: только скачать аватары; redraw: вернуть прозрачный фон старым аватарам с сайтов; "
                               "set-avatar: поставить аватар вручную")
    p_venues.add_argument("--data-dir", type=Path, default=Path("data"))
    p_venues.add_argument("--name", help="set-avatar: название заведения, как на сайте")
    p_venues.add_argument("--city", help="set-avatar: город, например almaty")
    p_venues.add_argument("--image", type=Path, help="set-avatar: картинка")
    p_venues.add_argument("--instagram", help="set-avatar: Instagram заведения")

    p_review = sub.add_parser("review", help="записать решения агента по постам в каналы из REVIEW_DECISIONS")
    p_review.add_argument("--data-dir", type=Path, default=Path("data"))

    p_quality = sub.add_parser("quality", help="агенту-технологу: сводка качества сбора с примерами постов")
    p_quality.add_argument("--data-dir", type=Path, default=Path("data"))
    p_quality.add_argument("--days", type=int, default=7)

    p_geocheck = sub.add_parser("geocheck", help="насколько точен поиск адресов: сверка с точками hh.kz")
    p_geocheck.add_argument("--data-dir", type=Path, default=Path("data"))
    p_geocheck.add_argument("--sample", type=int, default=100, help="сколько адресов проверить")

    p_replay = sub.add_parser("replay", help="агенту-технологу: что изменит правка parse.py на сохранённых постах")
    p_replay.add_argument("--data-dir", type=Path, default=Path("data"))
    p_replay.add_argument("--base-ref", default="origin/main", help="с какой версией parse.py сравнивать")
    p_replay.add_argument("--examples", type=int, default=8)

    p_ig = sub.add_parser("instagram", help="Instagram vacante: обзор рынка, Про-вакансии, ролики, советы")
    p_ig.add_argument("action", choices=["plan", "publish"],
                      help="plan: картинки, ролик и план на этот час в <out>/ig/; publish: опубликовать план (INSTAGRAM_TOKEN)")
    p_ig.add_argument("--data-dir", type=Path, default=Path("data"))
    p_ig.add_argument("--out", type=Path, default=Path("public"), help="plan: куда положить карточки (сайт)")
    p_ig.add_argument("--plan", type=Path, help="publish: файл плана (по умолчанию <out>/ig/plan.json)")
    p_ig.add_argument("--base-url", default="https://vacante.kz")

    p_video = sub.add_parser("video", help="короткие видео из данных для Reels, TikTok и Shorts")
    p_video.add_argument("--data-dir", type=Path, default=Path("data"))
    p_video.add_argument("--out", type=Path, default=Path("videos"), help="куда положить mp4 и подписи")
    p_video.add_argument("--send", action="store_true", help="отправить ролики модераторам в Telegram")

    p_crm = sub.add_parser("crm", help="отправить работодателей, заведения и вакансии в CRM на сервере api.vacante.kz")
    p_crm.add_argument("--data-dir", type=Path, default=Path("data"))

    p_draft = sub.add_parser("draft", help="черновик поста «не вакансия» для канала Алматы: модераторам в Telegram")
    p_draft.add_argument("--data-dir", type=Path, default=Path("data"))
    p_draft.add_argument("--send", action="store_true", help="отправить черновик модераторам и запомнить тему")

    p_build = sub.add_parser("build", help="собрать статический сайт")
    p_build.add_argument("--data-dir", type=Path, default=Path("data"))
    p_build.add_argument("--out", type=Path, default=Path("public"))
    p_build.add_argument("--base-url", default="https://vacante.kz")

    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # иначе в лог попадают адреса запросов, а в них токен бота
    if args.command == "collect":
        direct, boosts = direct_vacancies(args.data_dir)
        stats = collect.run(args.config, args.data_dir, args.max_age_days, direct=direct, boosts=boosts,
                            locate=geocode.locate)
        stats["venues_queue"] = venues.write_queue(args.data_dir, load_vacancies(args.data_dir))
        stats["post_queue"] = autopost.write_review_queue(args.data_dir)
        logging.info("сбор: %s", stats)
        if geo := stats.get("geocode"):
            # Итог поиска адресов виден в сводке прогона и через REST API, без скачивания логов
            _annotation("warning" if geo.get("stopped") else "notice", "Поиск адресов", geocode.summary(geo))
    elif args.command == "geocheck":
        lines = geocode.check_report(geocode.check(load_vacancies(args.data_dir), args.sample))
        _annotation("notice", "Проверка поиска адресов", "\n".join(lines))
    elif args.command == "quality":
        print(quality.report(args.data_dir, days=args.days))
    elif args.command == "replay":
        print(quality.replay(args.data_dir, quality.base_parser(args.base_ref), examples=args.examples)[1])
    elif args.command == "venues":
        run_venues(args)
    elif args.command == "review":
        run_review(args)
    elif args.command == "instagram":
        run_instagram(args)
    elif args.command == "video":
        run_video(args)
    elif args.command == "post":
        token = os.environ.get("TELEGRAM_BOT_TOKEN")
        if not token:
            logging.info("автопостинг: нет TELEGRAM_BOT_TOKEN, пропускаю")
            return
        with httpx.Client(timeout=30) as client:
            live = channels.refresh(args.data_dir, channels.telegram_checker(client, token), datetime.now(timezone.utc),
                                   invite=channels.telegram_inviter(client, token))
            stats = autopost.run(args.data_dir, args.base_url, autopost.telegram_sender(client, token),
                                 pin=autopost.telegram_pinner(client, token), live=live,
                                 send_text=autopost.telegram_text_sender(client, token),
                                 send_promo=autopost.telegram_button_sender(client, token),
                                 meter=reach.telegram_meter(client, token))
        logging.info("автопостинг: %s", stats)
    elif args.command == "announce":
        from vacante import announce

        token = os.environ.get("TELEGRAM_BOT_TOKEN")
        if not token:
            raise SystemExit("объявление: нет TELEGRAM_BOT_TOKEN")
        posted = autopost.load_posted(args.data_dir)
        video = announce.video_files(args.name, args.video_dir)
        with httpx.Client(timeout=30) as client:
            send = (announce.telegram_video_sender(client, token, *video) if video
                    else autopost.telegram_button_sender(client, token))
            stats = announce.run(args.name, posted, channels.live(args.data_dir), send)
        autopost.save_posted(args.data_dir, posted)
        logging.info("объявление «%s»: %s", args.name, stats)
        if stats["failed"]:
            raise SystemExit(f"объявление не дошло в {stats['failed']} каналов: запустите ещё раз")
    elif args.command == "crm":
        from vacante import crm_sync
        # Итог видно в аннотации «CRM работодателей» запуска, без чтения логов
        try:
            stats = crm_sync.run(args.data_dir, load_vacancies(args.data_dir))
        except httpx.HTTPError as e:
            status = f"HTTP {e.response.status_code}" if isinstance(e, httpx.HTTPStatusError) else type(e).__name__
            print(f"::warning title=CRM работодателей::сервер не принял снимок: {status}")
            raise
        logging.info("CRM: %s", stats)
        if stats:
            print(f"::notice title=CRM работодателей::работодателей {stats['employers']}, заведений {stats['venues']}, "
                  f"вакансий сейчас {stats['active']}, в архив {stats['archived']}, из бота {stats.get('bot_jobs', 0)}, "
                  f"оплат {stats.get('payments', 0)}, карточек hh {stats.get('hh', 0)} из {stats.get('hh_missing', 0)}")
    elif args.command == "draft":
        run_draft(args)
    elif args.command == "digest":
        env = _secrets(BOT_SECRETS)
        if not env:
            logging.info("подборки: нет секретов бота или Cloudflare, пропускаю")
            return
        with httpx.Client(timeout=30) as client:
            d1 = _d1(client, env)
            if d1.database_id() is None:
                logging.info("подборки: базы бота ещё нет (бот не выложен), пропускаю")
                return
            stats = digest.run(args.data_dir, args.base_url, d1.subscriptions,
                               digest.telegram_sender(client, env["TELEGRAM_BOT_TOKEN"]))
            d1.deactivate(stats["blocked"])
            try:
                jobs = d1.job_counts()
            except (httpx.HTTPError, RuntimeError):
                jobs = None  # таблиц вакансий ещё нет: бот не перевыложен
            # last_digest: что ушло в этот час (new — новых вакансий, sent — сообщений, failed — ошибок Telegram,
            # blocked — сколько отписались блокировкой бота), чтобы в админке было видно, работает ли рассылка
            last = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "new": stats["new"],
                    "sent": stats["sent"], "failed": stats["failed"], "blocked": len(stats["blocked"])}
            old = _read_json(args.data_dir / "bot.json") or {}
            history = [h for h in old.get("digest_runs", []) if isinstance(h, dict)][-47:] + [last]
            bot = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                   "subscribers": d1.subscriber_counts(), "jobs": jobs, "digest_runs": history}
            (args.data_dir / "bot.json").write_text(json.dumps(bot, ensure_ascii=False) + "\n", "utf-8")
        logging.info("подборки: %s", stats)
    else:
        password = os.environ.get("ADMIN_PASSWORD") or None
        if not password:
            logging.warning("админка: нет ADMIN_PASSWORD, данные админки не публикую")
        count = build.build(args.data_dir, args.out, args.base_url, admin_password=password)
        logging.info("сайт: %s страниц в %s", count, args.out)


def annotate(report: list[tuple[str, str]], title: str) -> None:
    """Итог ещё и аннотациями: агент читает их через REST API, без скачивания логов.
    GitHub сохраняет не больше 10 аннотаций одного уровня на шаг, поэтому все строки в одной аннотации."""
    for level in ("notice", "error"):
        lines = [f"{key}: {outcome}" for key, outcome in report if outcome.startswith("error") == (level == "error")]
        if lines:
            _annotation(level, title, "\n".join(lines))


def run_video(args: argparse.Namespace) -> None:
    from vacante import video

    vacancies = load_vacancies(args.data_dir)
    clips = video.plan(autopost.checked_by_agent(vacancies, review.load(args.data_dir)), vacancies, datetime.now(timezone.utc))
    if not clips:
        print("::notice title=Видео::сегодня не из чего собрать ролик: мало свежих вакансий с зарплатой")
        return
    video.render(clips, args.out)
    names = ", ".join(clip.name for clip in clips)
    if not args.send:
        print(f"::notice title=Видео::собрано: {names}")
        return
    env = _secrets(BOT_SECRETS)
    if not env:
        print(f"::warning title=Видео::собрано: {names}; нет секретов бота или Cloudflare, не отправлено")
        return
    with httpx.Client(timeout=120) as client:
        chats = _moderator_chats(_d1(client, env))
        stats = video.send(client, env["TELEGRAM_BOT_TOKEN"], chats, clips, args.out)
    level = "warning" if stats["failed"] or not chats else "notice"
    print(f"::{level} title=Видео::собрано: {names}; модераторов {len(chats)}, отправлено роликов {stats['sent']}, "
          f"не дошло чатов {stats['failed']}")


def run_instagram(args: argparse.Namespace) -> None:
    if args.action == "plan":
        posts = instagram.plan(args.data_dir, args.out, args.base_url, reel=instagram.make_reel)
        logging.info("instagram: на этот час: %s", ", ".join(p["kind"] for p in posts) or "ничего")
        return
    secret = os.environ.get("INSTAGRAM_TOKEN")
    if not secret:
        print("::notice title=Instagram::нет секрета INSTAGRAM_TOKEN, пропускаю")
        return
    path = args.plan or args.out / instagram.PLAN
    posts = json.loads(path.read_text("utf-8"))["posts"] if path.exists() else []
    bot = _secrets(BOT_SECRETS)
    with httpx.Client(timeout=60) as client:
        d1 = _d1(client, bot) if bot else None
        token = secret
        if d1 and d1.database_id():  # продлённый токен из базы бота, см. instagram.TokenStore
            try:
                token = instagram.TokenStore(d1).token(secret, lambda t: instagram.refresh_token(client, t))
            except (httpx.HTTPError, RuntimeError) as exc:
                logging.warning("instagram: токен из базы бота не взять: %s", exc)
        publisher = instagram.Publisher(venues.InstagramAPI(client, token))
        try:
            report = instagram.publish(args.data_dir, posts, publisher)
        except venues.TokenError as exc:
            report = [("instagram", f"error: токен не работает: {exc}")]
            _instagram_alert(client, bot, d1, args.data_dir)
        annotate(report, "Instagram")


def _instagram_alert(client: httpx.Client, bot: dict | None, d1, data_dir: Path) -> None:
    """Токен Instagram перестал работать: раз в сутки пишем модераторам в бот, что нужен новый."""
    state = instagram.load_state(data_dir)
    now = datetime.now(timezone.utc)
    if not bot or not d1 or state.get("alert_at", "") >= (now - instagram.DAY).isoformat():
        return
    text = ("⚠️ Instagram vacante не публикуется: токен не работает (истёк или доступ отозван).\n"
            "Сгенерируйте новый на developers.facebook.com (README, пункт 8а) и сохраните как секрет INSTAGRAM_TOKEN "
            "в GitHub. Дальше он продлевается сам.")
    for chat in _moderator_chats(d1):
        try:
            client.post(tg.url(bot["TELEGRAM_BOT_TOKEN"], "sendMessage"), json={"chat_id": chat, "text": text})
        except httpx.HTTPError:
            pass
    state["alert_at"] = now.isoformat(timespec="seconds")
    instagram.save_state(data_dir, state)


def run_review(args: argparse.Namespace) -> None:
    try:
        decisions = json.loads(os.environ.get("REVIEW_DECISIONS") or "")
    except ValueError:
        decisions = None
    if not isinstance(decisions, list) or not decisions or not all(isinstance(d, dict) for d in decisions):
        print("::error::REVIEW_DECISIONS: нужен непустой JSON-массив объектов {id, verdict, fields | reason}")
        raise SystemExit(1)
    report = review.apply(args.data_dir, decisions, load_vacancies(args.data_dir))
    annotate(report, "Посты")
    if any(outcome.startswith("error") for _, outcome in report):
        raise SystemExit(1)


def run_venues(args: argparse.Namespace) -> None:
    if args.action == "set-avatar":
        key = venues.set_avatar(args.data_dir, args.name, args.city, args.image.read_bytes(), args.instagram)
        logging.info("заведения: аватар %s", key)
        return
    if args.action == "redraw":
        with httpx.Client(timeout=20, follow_redirects=True) as client:
            annotate(venues.redraw_transparent(args.data_dir, venues.WebsiteLogo(client).avatar), "Фон аватаров")
        return
    if args.action == "apply":
        try:
            results = json.loads(os.environ.get("VENUES_RESULTS") or "[]")
        except ValueError:
            results = None
        if not isinstance(results, list) or not all(isinstance(r, dict) for r in results):
            print("::error::VENUES_RESULTS: нужен JSON-массив объектов {key, status, instagram, telegram, website}")
            raise SystemExit(1)
        annotate(venues.apply(args.data_dir, results), "Заведения")
    with httpx.Client(timeout=20, follow_redirects=True) as client:
        sources = {}
        if token := os.environ.get("INSTAGRAM_TOKEN"):
            instagram = venues.InstagramAPI(client, token)
            annotate(instagram.check(), "Instagram")
            # Instagram ещё не привязан: это видно в аннотации «Instagram», а «Аватары» не засоряем
            # ошибкой на каждом заведении, и агент не пишет о ней каждый час
            if instagram.linked is not False and not instagram.instagram_login:
                sources["instagram"] = instagram.avatar
        if token := os.environ.get("TELEGRAM_BOT_TOKEN"):
            sources["telegram"] = venues.TelegramAvatars(client, token).avatar
        sources["website"] = venues.WebsiteLogo(client).avatar
        annotate(venues.fetch_avatars(args.data_dir, sources), "Аватары")


def run_draft(args: argparse.Namespace) -> None:
    from vacante import draft

    now = datetime.now(timezone.utc)
    found = draft.plan(load_vacancies(args.data_dir), review.load(args.data_dir), venues.load(args.data_dir),
                       draft.load_history(args.data_dir), now)
    title = f"{draft.THEME_NAMES[found.theme]}, {found.key}" if found else "данных не хватило ни на одну тему"
    if found:
        print(f"{found.text}\n\n{draft.note(found)}")
    if not args.send:
        print(f"::notice title=Черновик поста::{title}; не отправлено")
        return
    env = _secrets(BOT_SECRETS)
    if not env:
        print(f"::warning title=Черновик поста::{title}; нет секретов бота или Cloudflare, не отправлено")
        return
    with httpx.Client(timeout=30) as client:
        chats = _moderator_chats(_d1(client, env))
        stats = draft.send(client, env["TELEGRAM_BOT_TOKEN"], chats, found)
    if found and stats["sent"]:
        draft.remember(args.data_dir, found, now)  # тему, которую никто не получил, завтра можно взять снова
    level = "warning" if stats["failed"] or not chats else "notice"
    print(f"::{level} title=Черновик поста::{title}; модераторов {len(chats)}, дошло {stats['sent']}, "
          f"не дошло {stats['failed']}")


def direct_vacancies(data_dir: Path) -> tuple[list | None, dict | None]:
    """Из базы бота: одобренные вакансии от работодателей и «Про», оплаченный в кабинете на сайте для вакансий
    из каналов (id → до когда). None — базу (или таблицу Про, пока бот не выложен) не прочитать.

    Заодно выкладывает в data/moderation.json очередь на проверку для агента-модератора."""
    env = _secrets(D1_SECRETS)
    if not env:
        return None, None
    try:
        with httpx.Client(timeout=30) as client:
            d1 = _d1(client, env)
            if d1.database_id() is None:
                return None, None
            try:
                boosts = d1.ext_boosts()
            except (httpx.HTTPError, RuntimeError) as exc:
                logging.warning("Про из кабинета: %s", tg.error_text(exc))
                boosts = None
            queue = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                     "jobs": [direct.queue_item(job) for job in d1.review_queue()]}
            data_dir.mkdir(parents=True, exist_ok=True)
            (data_dir / "moderation.json").write_text(json.dumps(queue, ensure_ascii=False, indent=1) + "\n", "utf-8")
            today = datetime.now(LOCAL).date().isoformat()
            # Прошедшие смены бот закрывает сам, но до его будильника они не должны висеть на сайте
            return [direct.to_vacancy(job) for job in d1.approved_jobs()
                    if not (direct.is_shift(job) and job["shift_date"] < today)], boosts
    except (httpx.HTTPError, RuntimeError) as exc:
        logging.warning("вакансии от работодателей: %s", tg.error_text(exc))
        return None, None


if __name__ == "__main__":
    main()
