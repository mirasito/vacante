import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from vacante import collect
from vacante.sources.telegram import NoFeed, fetch_channel, has_feed, parse_channel_page

FIXTURE = Path(__file__).parent / "fixtures" / "telegram_channel.html"


def test_parses_text_posts_and_skips_photo_only():
    posts = parse_channel_page(FIXTURE.read_text("utf-8"), "almatyrabota1", "almaty")
    assert [p.post_id for p in posts] == [21258, 21259]
    first = posts[0]
    assert first.url == "https://t.me/almatyrabota1/21258"
    assert first.posted_at == datetime(2026, 10, 26, 10, 40, tzinfo=timezone.utc)
    assert first.default_city == "almaty"
    assert first.text.splitlines()[0] == "Ресторан Ramen77 ищет официанта"
    assert "Питание и развозка" in first.text.splitlines()


# Канал без ленты на t.me/s (превью выключено, канал удалён или сменил адрес) — ошибка, а не тишина
NO_FEED = """<html><body><div class="tgme_page"><div class="tgme_page_title"><span>Работа Алматы</span></div>
<div class="tgme_page_extra">9 407 subscribers</div><a class="tgme_action_button_new">Preview channel</a></div></body></html>"""
EMPTY_PAGE_WITH_FEED = """<section class="tgme_channel_history js-message_history">
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="chan/5"><div class="tgme_widget_message_photo_wrap"></div>
<a class="tgme_widget_message_date" href="https://t.me/chan/5"><time datetime="2026-10-20T10:00:00+00:00">10:00</time></a></div></div>
</section>"""


def _client(pages: dict[str | None, str]) -> httpx.Client:
    """pages: значение параметра before (None — первая страница) → HTML."""
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=pages[request.url.params.get("before")])
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_page_without_feed_is_an_error_not_silence():
    with pytest.raises(NoFeed):
        fetch_channel(_client({None: NO_FEED}), "rabota_a1maty", delay=0)


def test_feed_with_only_old_or_photo_posts_is_just_quiet():
    """Лента есть, но новых текстовых постов нет: это молчание, а не ошибка."""
    assert has_feed(EMPTY_PAGE_WITH_FEED) and not has_feed(NO_FEED)
    assert fetch_channel(_client({None: EMPTY_PAGE_WITH_FEED}), "chan", delay=0) == []
    assert fetch_channel(_client({None: FIXTURE.read_text("utf-8")}), "almatyrabota1", since_id=21259, delay=0,
                         max_age_days=10_000) == []


def test_collect_marks_channel_without_feed_in_journal(tmp_path):
    config = tmp_path / "channels.yaml"
    config.write_text("channels:\n  - {username: chan_a, city: almaty}\n  - {username: chan_b, city: almaty}\n", "utf-8")

    def fetch(client, name, city, since_id=0, max_age_days=14):
        if name == "chan_b":
            raise NoFeed(name)
        return []

    stats = collect.run(config, tmp_path / "data", fetch=fetch, now=datetime(2026, 12, 4, 12, tzinfo=timezone.utc),
                        from_hh=lambda state, now: None, from_olx=lambda state, now: None, check_hh=lambda *a, **k: None)
    channels = json.loads((tmp_path / "data" / "journal.json").read_text("utf-8"))["channels"]
    assert channels["chan_a"]["error"] is None
    assert channels["chan_b"]["error"].startswith("нет ленты")
    assert stats["failed"] == 1
