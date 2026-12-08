"""Мультик в Buffer (cartoons/send_buffer.py): расписание вт/чт 19:00 по Астане, посты под каждую сеть, без повторов."""

import base64
import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("send_buffer", ROOT / "cartoons" / "send_buffer.py")
sb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sb)

EP = ROOT / "cartoons" / "40-kanalov"
ASTANA = timezone(timedelta(hours=5))


def at(day: int, hour: int, minute: int = 0) -> datetime:
    """Декабрь 2026 по Астане: 7-е — понедельник."""
    return datetime(2026, 12, day, hour, minute, tzinfo=ASTANA)


def test_slots_follow_the_week_grid():
    assert sb.slots(at(7, 10), 2) == [at(8, 19), at(10, 19)]  # пн → вт и чт этой недели
    assert sb.slots(at(9, 12), 2) == [at(10, 19), at(15, 19)]  # ср → чт, потом вт следующей
    assert sb.slots(at(8, 18, 30), 2) == [at(10, 19), at(15, 19)]  # меньше часа до слота — берём следующий
    assert sb.slots(at(8, 17, 59), 1) == [at(8, 19)]
    assert sb.slots(datetime(2026, 12, 8, 13, 1, tzinfo=timezone.utc), 1) == [at(10, 19)]  # 18:01 в Астане


def test_due_time_goes_to_buffer_in_utc():
    assert sb.iso_utc(at(8, 19)) == "2026-12-08T14:00:00.000Z"
    assert sb.when(at(8, 19)) == "вт 08.12 в 19:00"
    assert sb.when(None) == "сейчас"


def test_youtube_title(tmp_path):
    assert sb.youtube_title(EP, "ru") == (EP / "youtube-ru.txt").read_text("utf-8").strip()
    assert len(sb.youtube_title(EP, "kk")) <= 100
    (tmp_path / "tiktok-ru.txt").write_text("POV: ищешь <работу> 😅\n\n#работа #вакансии\n", "utf-8")
    assert sb.youtube_title(tmp_path, "ru") == "POV: ищешь работу 😅"  # без файла — подпись TikTok без хештегов
    (tmp_path / "youtube-ru.txt").write_text("слово " * 40, "utf-8")
    title = sb.youtube_title(tmp_path, "ru")
    assert len(title) <= 100 and title.endswith("слово…")
    assert sb.youtube_title(tmp_path, "kk") == "vacante.kz"


def test_cover_frame_from_make_sh(tmp_path):
    assert sb.cover_ms(EP) == 6900
    assert sb.cover_ms(tmp_path) is None


def test_post_input_per_network():
    due = at(8, 19)
    ig = sb.post_input("instagram", "c1", EP, "ru", "a1", due)
    assert ig["metadata"] == {"instagram": {"type": "reel", "shouldShareToFeed": True}}
    assert ig["text"] == (EP / "caption-ru.txt").read_text("utf-8").strip()
    assert ig["mode"] == "customScheduled" and ig["dueAt"] == "2026-12-08T14:00:00.000Z"
    assert ig["schedulingType"] == "automatic"
    assert ig["assets"] == [{"video": {"id": "a1", "metadata": {"thumbnailOffset": 6900}}}]

    tt = sb.post_input("tiktok", "c2", EP, "kk", "a2", due)
    assert tt["text"] == (EP / "tiktok-kk.txt").read_text("utf-8").strip()
    assert "metadata" not in tt

    yt = sb.post_input("youtube", "c3", EP, "ru", "a1", None)
    assert yt["mode"] == "shareNow" and "dueAt" not in yt
    assert yt["assets"] == [{"video": {"id": "a1"}}]  # YouTube обложку по кадру не берёт
    meta = yt["metadata"]["youtube"]
    assert meta["title"] == sb.youtube_title(EP, "ru") and meta["categoryId"] == "22"
    assert meta["type"] == "short" and meta["privacy"] == "public" and meta["madeForKids"] is False


def test_upload_metadata_is_tus_base64():
    pairs = dict(p.split(" ") for p in sb.upload_metadata("vacante-multik-ru.mp4", "org1").split(","))
    assert base64.b64decode(pairs["filename"]).decode() == "vacante-multik-ru.mp4"
    assert base64.b64decode(pairs["organizationId"]).decode() == "org1"


class FakeBuffer(sb.Buffer):
    def __init__(self, channels, done=frozenset()):
        self._channels, self._done, self.created, self.uploaded = channels, set(done), [], []

    def organization(self):
        return "org1"

    def channels(self, org):
        return self._channels

    def recent(self, org, channel_ids, since):
        return self._done

    def upload(self, org, path):
        self.uploaded.append(path.name)
        return "asset-" + path.name

    def create(self, data):
        if data["channelId"] == "bad":
            raise RuntimeError("Instagram: личный аккаунт, только напоминания")
        self.created.append(data)
        return "p" + str(len(self.created))


def episode(tmp_path, langs=("ru", "kk")):
    (tmp_path / "out").mkdir()
    for lang in langs:
        (tmp_path / "out" / f"vacante-multik-{lang}.mp4").write_bytes(b"mp4")
        (tmp_path / f"caption-{lang}.txt").write_text(f"подпись {lang}\n", "utf-8")
        (tmp_path / f"tiktok-{lang}.txt").write_text(f"tiktok {lang}\n", "utf-8")
    return tmp_path


CHANNELS = [{"id": "ig", "service": "instagram"}, {"id": "tt", "service": "tiktok", "isQueuePaused": True},
            {"id": "yt", "service": "youtube"}]


def test_publish_schedules_ru_then_kk(tmp_path):
    fake = FakeBuffer(CHANNELS, done={("tt", "tiktok kk")})
    report = sb.publish(fake, episode(tmp_path), False, at(7, 10))
    assert fake.uploaded == ["vacante-multik-ru.mp4", "vacante-multik-kk.mp4"]
    assert [(d["channelId"], d["dueAt"]) for d in fake.created] == [
        ("ig", "2026-12-08T14:00:00.000Z"), ("tt", "2026-12-08T14:00:00.000Z"), ("yt", "2026-12-08T14:00:00.000Z"),
        ("ig", "2026-12-10T14:00:00.000Z"), ("yt", "2026-12-10T14:00:00.000Z")]
    assert report == ["RU — вт 08.12 в 19:00: Instagram, TikTok — очередь канала на паузе, YouTube",
                      "KZ — чт 10.12 в 19:00: Instagram, TikTok (уже стоял), YouTube"]


def test_publish_now_reports_failures_and_missing_video(tmp_path):
    fake = FakeBuffer([{"id": "bad", "service": "instagram"}, {"id": "tt", "service": "tiktok"}])
    report = sb.publish(fake, episode(tmp_path, langs=("ru",)), True, at(7, 10))
    assert [d["mode"] for d in fake.created] == ["shareNow"]
    assert report == ["RU — сейчас: TikTok\n   ✗ Instagram: Instagram: личный аккаунт, только напоминания",
                      "KZ: нет ролика vacante-multik-kk.mp4, сначала его надо собрать"]


def test_publish_without_channels(tmp_path):
    report = sb.publish(FakeBuffer([]), episode(tmp_path), False, at(7, 10))
    assert len(report) == 1 and "не подключены" in report[0]


def test_recent_reads_every_page():
    pages = [{"edges": [{"node": {"channelId": "ig", "text": "подпись ru\n"}}],
              "pageInfo": {"hasNextPage": True, "endCursor": "c1"}},
             {"edges": [{"node": {"channelId": "tt", "text": None}}],
              "pageInfo": {"hasNextPage": False, "endCursor": None}}]
    calls = []

    class Paged(sb.Buffer):
        def __init__(self):
            pass

        def gql(self, query, variables=None):
            calls.append(variables)
            return {"posts": pages[len(calls) - 1]}

    assert Paged().recent("org1", ["ig", "tt"], at(7, 10)) == {("ig", "подпись ru"), ("tt", "")}
    assert [c["after"] for c in calls] == [None, "c1"]
    assert calls[0]["input"]["filter"]["startDate"] == "2026-12-07T05:00:00.000Z"


def test_publish_stops_when_queue_check_fails(tmp_path):
    class Broken(FakeBuffer):
        def recent(self, org, channel_ids, since):
            raise RuntimeError("Buffer 429: too many requests")

    fake = Broken(CHANNELS)
    try:
        sb.publish(fake, episode(tmp_path), True, at(7, 10))
    except RuntimeError as exc:
        assert "ничего не ставлю" in str(exc) and "429" in str(exc)
    else:
        raise AssertionError("без проверки очереди публиковать нельзя")
    assert fake.uploaded == [] and fake.created == []
