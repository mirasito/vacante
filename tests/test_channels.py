import json
from datetime import datetime, timedelta, timezone

from vacante import autopost, channels
from vacante.models import RawPost
from vacante.parse import CITIES, parse_post
from vacante.store import save_vacancies

NOON = datetime(2026, 10, 29, 7, tzinfo=timezone.utc)  # 12:00 в Казахстане
CONF = {"astana": {"chat": "@vacanteastana", "always": True},
        "shymkent": {"chat": "@vacanteshymkent", "always": False},
        "aktau": {"chat": "@vacanteaktau", "always": False}}


def test_config_lists_all_main_cities():
    assert channels.ALL["astana"] == {"chat": "@vacanteastana", "always": True, "only": None}
    # Канал Алматы — про работу в общепите, остальные обо всех вакансиях города
    assert channels.sphere("almaty") == "horeca" and channels.sphere("astana") is None
    assert [city for city, c in channels.ALL.items() if c["only"]] == ["almaty"]
    assert channels.ALL["shymkent"] == {"chat": "@vacanteshymkent", "always": False, "only": None}
    assert len(channels.ALL) == 18
    assert set(channels.ALL) == set(CITIES)
    # Частные каналы (без публичного имени) — по числовому id
    assert channels.ALL["kyzylorda"]["chat"] == "-1003743071165"
    assert channels.private("-1004457235894") and not channels.private("@vacanteshymkent")


def test_new_channel_turns_on_when_bot_is_admin(tmp_path):
    asked = []

    def check(chat):
        asked.append(chat)
        return chat == "@vacanteshymkent"

    assert channels.refresh(tmp_path, check, NOON, CONF) == {"astana": "@vacanteastana", "shymkent": "@vacanteshymkent"}
    assert asked == ["@vacanteshymkent", "@vacanteaktau"]  # Астану не проверяем
    state = json.loads((tmp_path / "channels.json").read_text("utf-8"))
    assert state["@vacanteaktau"]["live"] is False
    # Через полчаса никого не спрашиваем, через час — только ещё не заработавший
    asked.clear()
    channels.refresh(tmp_path, check, NOON + timedelta(minutes=30), CONF)
    assert asked == []
    channels.refresh(tmp_path, check, NOON + timedelta(hours=1), CONF)
    assert asked == ["@vacanteaktau"]
    # Если Telegram не ответил, оставляем как было
    assert channels.refresh(tmp_path, lambda chat: None, NOON + timedelta(days=2), CONF)["shymkent"]


def test_posts_and_review_queue_only_for_live_channels(tmp_path):
    def make(post_id, city):
        return parse_post(RawPost("telegram", "chan", post_id, f"https://t.me/chan/{post_id}",
                                  "Кафе «Луна» ищет официанта, 300 000 тг", NOON - timedelta(hours=2), city))

    vacancies = [make(1, "shymkent"), make(2, "aktau")]
    save_vacancies(tmp_path, vacancies)
    sent = []
    autopost.run(tmp_path, "https://vacante.kz", lambda chat, post: sent.append(chat), now=NOON,
                 live={"shymkent": "@vacanteshymkent"})
    assert sent == ["@vacanteshymkent"]
    assert [v.city for v in autopost.review_queue(vacancies, {}, {}, NOON, cities=["aktau"])] == ["aktau"]
    assert autopost.review_queue(vacancies, {}, {}, NOON) == []  # по умолчанию только Астана и Алматы


def test_telegram_checker_reads_admin_rights():
    import httpx

    def handler(request):
        chat = dict(httpx.QueryParams(request.content.decode()))["chat_id"]
        if chat == "@none":
            return httpx.Response(400, json={"ok": False, "description": "Bad Request: chat not found"})
        rights = {"@admin": {"status": "administrator", "can_post_messages": True},
                  "@readonly": {"status": "administrator", "can_post_messages": False}}
        return httpx.Response(200, json={"ok": True, "result": rights.get(chat, {"status": "left"})})

    check = channels.telegram_checker(httpx.Client(transport=httpx.MockTransport(handler)), "123:abc")
    assert [check(c) for c in ("@admin", "@readonly", "@left", "@none")] == [True, False, False, False]


def test_private_channel_posts_by_id_and_gets_invite_link(tmp_path):
    conf = {**CONF, "uralsk": {"chat": "-1004457235894", "always": False}}
    invited = []

    def invite(chat):
        invited.append(chat)
        return "https://t.me/+abcDEF"

    live = channels.refresh(tmp_path, lambda chat: chat != "@vacanteaktau", NOON, conf, invite)
    assert live["uralsk"] == "-1004457235894"  # посты идут по id
    assert invited == ["-1004457235894"]  # ссылка нужна только частному каналу
    # Людям показываем имя публичного канала и ссылку-приглашение частного
    assert channels.public(tmp_path, conf) == {"astana": "@vacanteastana", "shymkent": "@vacanteshymkent",
                                               "uralsk": "https://t.me/+abcDEF"}
    assert channels.links(tmp_path, conf)["shymkent"] == "https://t.me/vacanteshymkent"
    assert channels.links(tmp_path, conf)["uralsk"] == "https://t.me/+abcDEF"
    # Ссылку создаём один раз и не теряем при следующей проверке канала
    channels.refresh(tmp_path, lambda chat: True, NOON + timedelta(days=2), conf, invite)
    assert invited == ["-1004457235894"]
    assert channels.public(tmp_path, conf)["uralsk"] == "https://t.me/+abcDEF"


def test_private_channel_without_link_is_hidden_but_posts(tmp_path):
    conf = {"uralsk": {"chat": "-1004457235894", "always": False}}
    assert channels.refresh(tmp_path, lambda chat: True, NOON, conf, lambda chat: None) == {"uralsk": "-1004457235894"}
    assert channels.public(tmp_path, conf) == {}
    # Следующий запуск пробует создать ссылку снова
    channels.refresh(tmp_path, lambda chat: True, NOON + timedelta(minutes=5), conf, lambda chat: "https://t.me/+x")
    assert channels.public(tmp_path, conf) == {"uralsk": "https://t.me/+x"}


def test_telegram_inviter_creates_named_link():
    import httpx

    def handler(request):
        params = dict(httpx.QueryParams(request.content.decode()))
        assert request.url.path.endswith("/createChatInviteLink")
        assert params == {"chat_id": "-1004457235894", "name": "vacante.kz"}
        return httpx.Response(200, json={"ok": True, "result": {"invite_link": "https://t.me/+abc", "name": "vacante.kz"}})

    invite = channels.telegram_inviter(httpx.Client(transport=httpx.MockTransport(handler)), "123:abc")
    assert invite("-1004457235894") == "https://t.me/+abc"
    failing = channels.telegram_inviter(httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(400, json={"ok": False, "description": "Bad Request: not enough rights"}))), "123:abc")
    assert failing("-1004457235894") is None
