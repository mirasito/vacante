"""Работодатели, попросившие убрать свои вакансии (config/opt_out.yaml, vacante.optout)."""

from dataclasses import replace
from pathlib import Path

from vacante import optout
from vacante.models import RawPost
from vacante.store import save_vacancies

from test_closed import COOK, NOW, card, collect_once, on_site

ROOT = Path(__file__).resolve().parent.parent


def write_rules(tmp_path, text: str) -> None:
    (tmp_path / optout.FILE).write_text(text, "utf-8")


def test_rules_match_by_id_repeat_or_employer_in_the_same_city(tmp_path):
    write_rules(tmp_path, "employers:\n  - {employer: '«Зерно»', city: almaty, since: 2026-12-08, ids: [other-5]}\n")
    rules = optout.load(tmp_path)
    barista = card("chan_a", 1)
    assert optout.blocked(barista, rules)
    # Название без кавычек и в другом регистре — тот же работодатель
    assert optout.blocked(replace(barista, employer="ЗЕРНО"), rules)
    # Тот же работодатель в другом городе — может быть другая фирма с тем же названием
    assert not optout.blocked(replace(barista, city="astana"), rules)
    assert not optout.blocked(replace(barista, employer="Зерно и Ко"), rules)
    # Уже собранная вакансия из списка ids убирается и как карточка, и как повтор в другом канале
    cook = card("chan_b", 2, text=COOK)
    assert not optout.blocked(cook, rules)
    assert optout.blocked(replace(cook, id="other-5"), rules)
    assert optout.blocked(replace(cook, also_seen_in=["other-5"]), rules)


def test_no_file_means_no_rules(tmp_path):
    assert optout.load(tmp_path) == []
    write_rules(tmp_path, "")
    assert optout.load(tmp_path) == []


def test_collect_drops_the_employer_and_does_not_archive_it(tmp_path):
    """Вакансия уходит с сайта сразу, в архив закрытых не попадает, новый пост того же работодателя не возвращается."""
    save_vacancies(tmp_path / "data", [card("chan_a", 1), card("chan_a", 2, text=COOK)])
    write_rules(tmp_path, "employers:\n  - {employer: Зерно, city: almaty, since: 2026-12-08, ids: [chan_a-1]}\n")
    fresh = RawPost("telegram", "chan_a", 3, "https://t.me/chan_a/3",
                    "Требуется бариста в кофейню «Зерно», 5/2, 14 000 тг за смену. Звоните 8 701 123 45 67",
                    NOW, "almaty")
    archive = collect_once(tmp_path, posts=[fresh])
    assert on_site(tmp_path) == {"chan_a-2"}
    assert archive == {}


def test_repository_rules_load():
    rules = optout.load(ROOT / "config")
    assert {"employer": "aqqu", "city": "almaty", "ids": {"almatyrabota1-21453"}} in rules
    assert {"employer": "ideasbox", "city": "almaty",
            "ids": {"almaty_rabota_work-32111", "almaty_rabota_work-32112"}} in rules
    # Новый пост с названием «Ideasbox.kz» — тот же работодатель
    assert optout.blocked(replace(card("chan_a", 1), employer="Ideasbox.kz"), rules)
