"""Работодатели, которые попросили убрать свои вакансии с vacante.kz (config/opt_out.yaml).

Сбор (vacante.collect) выбрасывает их вакансии после склейки: по id карточки или повтора и по названию
работодателя в том же городе, чтобы и новые посты того же работодателя не возвращались.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from vacante.models import Vacancy

FILE = "opt_out.yaml"


def _name(text: str | None) -> str:
    """Название без регистра, кавычек и лишних пробелов: «AQQU», "Aqqu" и aqqu — одно и то же."""
    return re.sub(r"\s+", " ", re.sub(r"[«»\"“”'`]", "", text or "")).strip().casefold()


def load(config_dir: Path) -> list[dict]:
    """Правила из config/opt_out.yaml. Файла нет или он пуст — правил нет."""
    path = config_dir / FILE
    if not path.exists():
        return []
    data = yaml.safe_load(path.read_text("utf-8")) or {}
    rules = []
    for item in data.get("employers") or []:
        rules.append({"employer": _name(item.get("employer")), "city": item.get("city"),
                      "ids": {str(i) for i in item.get("ids") or []}})
    return rules


def blocked(vacancy: Vacancy, rules: list[dict]) -> bool:
    """Просил ли работодатель этой вакансии её убрать."""
    ids = {vacancy.id, *vacancy.also_seen_in, *vacancy.merged_ids}
    name = _name(vacancy.employer)
    for rule in rules:
        if ids & rule["ids"]:
            return True
        if rule["employer"] and name == rule["employer"] and (rule["city"] is None or vacancy.city == rule["city"]):
            return True
    return False
