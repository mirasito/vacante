"""Запечатать JSON со stdin одноразовым открытым ключом ассистента (vacante.write_employers.seal) и напечатать
одну строку base64. Открыть её может только владелец закрытого ключа: write_employers.unseal(строка, закрытый).

Запуск: python server/deploy/seal_stdin.py <открытый ключ base64>  < данные.json
"""

import json
import sys

from vacante.write_employers import seal

if __name__ == "__main__":
    data = json.loads(sys.stdin.read())
    print(seal(data, sys.argv[1]))
