"""Поиск с опечатками на страницах списков: vacante/site/static/typos.js, запущенный в Node."""

import json
import shutil
import subprocess

import pytest

from vacante.site import build as site

# Читает из stdin строки поиска карточек и слова, печатает исправления
RUN = r"""
const fs = require('fs');
const vm = require('vm');
const window = {};
vm.runInNewContext(fs.readFileSync(process.argv[1], 'utf8'), { window });
const { texts, words } = JSON.parse(fs.readFileSync(0, 'utf8'));
const fix = window.vacanteTypos(texts);
console.log(JSON.stringify(words.map(fix)));
"""

# Как build.search_text: должность, « | », остальное
TEXTS = [
    "официант | в кафе 2/2 кафе «арман» без опыта",
    "официант | в ресторан, ул. кенесары 40",
    "официант банкетный | ",
    *(f"официант | смена {n}" for n in range(6)),
    "офицант | в чайхану",  # опечатка в самом объявлении: в разы реже «официанта» и его не перебивает
    "продавец-консультант | в магазин одежды",
    "продавец | в продуктовый магазин",
    "водитель категории с | на газель",
    "водитель такси | ",
    "грузчик | на склад, оплата каждый день, сделка",
    "кассир | в супермаркет",
    "уборщица | в офис",
    "повар горячего цеха | ",
    "повар-универсал | ",
    "кладовщик | товар принимать",
    "сварщик | на стройку",
    "охранник | вахта 15/15",
]


def fix(words, texts=TEXTS):
    node = shutil.which("node")
    if not node:
        pytest.skip("нет node")
    done = subprocess.run([node, "-e", RUN, str(site.HERE / "static" / "typos.js")],
                          input=json.dumps({"texts": texts, "words": words}), capture_output=True, text=True,
                          check=True)
    return json.loads(done.stdout)


def test_fixes_common_typos():
    words = ["афицант", "прадавец", "вадитель", "грущик", "касир", "убощица", "павар", "сваршик", "охраник"]
    assert fix(words) == ["официант", "продавец", "водитель", "грузчик", "кассир", "уборщица", "повар",
                          "сварщик", "охранник"]


def test_unfinished_word_is_fixed_by_its_start():
    assert fix(["афиц", "прадав"]) == ["офиц", "продав"]


def test_wrong_keyboard_layout():
    assert fix(["jabwbfyn", "gjdfh"]) == ["официант", "повар"]


def test_found_words_and_short_words_stay():
    # Есть в вакансиях (в том числе как часть слова) или слишком короткое: не трогаем
    assert fix(["официант", "офиц", "кафе", "газ", "2/2", "15/15"]) == ["официант", "офиц", "кафе", "газ", "2/2",
                                                                          "15/15"]


def test_nothing_similar_stays_as_typed():
    assert fix(["программист", "zzzz"]) == ["программист", "zzzz"]


def test_similar_words_only_from_titles():
    # «сделка» есть только в тексте объявления, должности «сиделка» нет: не исправляем
    assert fix(["сиделка"]) == ["сиделка"]


def test_short_word_needs_the_same_sound():
    # «вахта» без правок не звучит ни как одна должность: «восток» и прочее не подставляем
    assert fix(["вахтой", "павар", "курер"], [*TEXTS, "курьер | ", "оператор | восток"]) == ["вахтой", "повар", "курьер"]


def test_old_cards_without_titles_mark():
    # cards.json, собранный до « | »: слова берутся из всей строки
    assert fix(["афицант"], ["официант в кафе"] * 5) == ["официант"]


def test_list_page_loads_typos_and_shows_the_fix(tmp_path):
    template = (site.HERE / "templates" / "list.html").read_text("utf-8")
    assert "static/typos.js" in template and 'id="fix-q"' in template
