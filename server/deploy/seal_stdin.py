"""Запечатать JSON со stdin одноразовым открытым ключом ассистента (vacante.write_employers.seal) и напечатать
одну строку base64. Открыть её может только владелец закрытого ключа: write_employers.unseal(строка, закрытый).

С --cabinets к каждому работодателю (employers[].id) добавляется ключ его кабинета: та же подпись, что
cabinetKey в server/src/employer-cabinet.ts (HMAC-SHA256 токеном бота, TELEGRAM_BOT_TOKEN).

Запуск: python server/deploy/seal_stdin.py <открытый ключ base64> [--cabinets] < данные.json
"""

import hashlib
import hmac
import json
import os
import sys

from vacante.write_employers import seal


def cabinet_key(token: str, employer_id: int) -> str:
    mac = hmac.new(token.encode(), f"vacante-employer-cabinet:{employer_id}".encode(), hashlib.sha256).hexdigest()
    return f"{employer_id}-{mac[:20]}"


if __name__ == "__main__":
    data = json.loads(sys.stdin.read())
    if "--cabinets" in sys.argv[2:]:
        token = os.environ["TELEGRAM_BOT_TOKEN"]
        for e in data.get("employers", []):
            e["cabinet"] = cabinet_key(token, int(e["id"]))
    print(seal(data, sys.argv[1]))
