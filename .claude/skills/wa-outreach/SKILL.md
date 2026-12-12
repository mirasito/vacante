---
name: wa-outreach
description: Каждое утро поставить в очередь WhatsApp Мираса на сервере первые письма 20 новым работодателям (их вакансия у нас, сколько нажали, кабинет, сводка, «Поднять в топ»). Выгрузить кандидатов через workflow «Отклики работодателям», собрать тексты vacante/wa_outreach.py, запечатать и отдать workflow «WhatsApp». Запускается по расписанию раз в день до 10:00 по Астане.
---

# Первые письма работодателям в WhatsApp

Мирас 12.12 на карточке: «Да, 20 каждый день с завтра». WhatsApp его номера живёт на сервере (служба vacante-wa,
`server/src/whatsapp.ts`). Сервер сам отправляет письма из очереди: не больше 20 в день, 10:00–20:00 по Астане,
случайная пауза 20–40 минут, только на номер из объявления этой же вакансии и только тем, кому ещё не писали.
Ответы работодателей забирает часовой ассистент чатов (скилл answer-chats); «нет» сервер закрывает сам.

Твоя задача — каждое утро поставить в очередь столько писем, чтобы за день ушло 20. Ничего не коммить, веток и PR
не делай. Результат: один запуск `whatsapp.yml` с письмами.

## Приватность

В выгрузке телефоны работодателей, имена и телефоны откликнувшихся. Держи её только в `/tmp/wa/` (chmod 700) и удали
в конце. Номера и тексты писем никогда не пиши в тред, память, коммиты, inputs workflow открытым текстом. В тред и
память — только названия работодателей и id вакансий.

## 1. Состояние WhatsApp

```bash
api=https://api.github.com/repos/mirasito/vacante
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run whatsapp.yml --repo mirasito/vacante --ref main -f action=status
# дождаться запуска (как в answer-chats: runs?per_page=5, created_at >= $since, status completed), затем:
job=$(curl -s "$api/actions/runs/$run/jobs" | jq -r '.jobs[0].id')
curl -s "$api/check-runs/$job/annotations" | jq -r '.[] | "\(.title): \(.message)"'
```

- `WhatsApp: open; …; ограничение: нет` и `Рассылка: идёт` — можно ставить письма.
- Не `open` (idle, stopped), `ограничение: ДА` или `Рассылка: на паузе` — писем не ставь. Напиши Мирасу одну строку:
  что показал статус и что нужно от него (не привязан — QR: запусти `whatsapp.yml` с `action=pair`, код придёт ему
  в чат @manager_vacante с ботом; пауза или ограничение — снять паузу `action=resume` можно только по его слову).
  Тред не закрывай.
- Сколько ставить: `N = 20 − «в очереди»`. Если N ≤ 0 (вчерашние ещё не ушли), писем не ставь.

## 2. Кандидаты

```bash
mkdir -p /tmp/wa && chmod 700 /tmp/wa && cd <репозиторий> && pip install -q .
python -c "import vacante.write_employers as w; k, p = w.keypair(); open('/tmp/wa/priv','w').write(k); print(p)" > /tmp/wa/pub
from=$(date -u -d '14 days ago' +%F)
gh workflow run applicants.yml --repo mirasito/vacante --ref main -f key="$(cat /tmp/wa/pub)" -f since="$from" -f min=1
# дождаться запуска, затем из лога задачи — строка SEALED:
gh api repos/mirasito/vacante/actions/jobs/$job/logs | grep 'SEALED:' | grep -v echo | sed 's/.*SEALED://' | tail -1 > /tmp/wa/sealed
python -c "import json, vacante.write_employers as w; json.dump(w.unseal(open('/tmp/wa/sealed').read().strip(), open('/tmp/wa/priv').read()), open('/tmp/wa/export.json','w'), ensure_ascii=False)"
chmod 600 /tmp/wa/*
```

## 3. Письма

```bash
python -m vacante.wa_outreach /tmp/wa/export.json /tmp/wa/queue.json --count $N --seed $(date +%Y%m%d)
```

Скрипт печатает «кандидатов K, в очереди N» и список: название работодателя, id вакансий, нажатий. Он уже пропускает:
тех, с кем у сервера есть чат WhatsApp (`wa_chats`, `wa_chat` в выгрузке), opt_out, общие названия CRM, работодателей
с разными номерами в разных вакансиях, hh и городские номера. Каждый блок текста — случайный из нескольких вариантов.

Просмотри список глазами и убери тех, кому холодное письмо про «Про» не к месту: госорганы и центры занятости (КГУ,
акимат, «Еңбек»), школы и больницы, мусорные названия вместо работодателя, вторая точка сети, которой уже писали.
Чтобы убрать, допиши название в `/tmp/wa/skip.txt` (по строке) и запусти скрипт снова с `--skip /tmp/wa/skip.txt`.

## 4. В очередь

```bash
git fetch -q origin +refs/heads/chats-inbox:refs/remotes/origin/chats-inbox
sk=$(git show origin/chats-inbox:inbox.json | jq -r .server_key)
node server/tools/box.ts seal "$sk" /tmp/wa/queue.json > /tmp/wa/box
jq -n --rawfile box /tmp/wa/box '{ref:"main", inputs:{action:"status", box:($box|rtrimstr("\n"))}}' > /tmp/wa/dispatch.json
gh api -X POST repos/mirasito/vacante/actions/workflows/whatsapp.yml/dispatches --input /tmp/wa/dispatch.json
```

Аннотация «Очередь»: у каждой вакансии `queued` или `skipped (причина)`. `этому номеру уже писали` и `просил не
писать` — нормально, сервер защищает от повторов. Если встало меньше N, один раз добери: снова скрипт с
`--offset <сколько уже взял>` и `--count <недостающие>`, запечатай и отправь. Аннотация «Рассылка» должна показать
«в очереди» около 20.

Удали `/tmp/wa` целиком.

## 5. Итог

- Допиши в память проекта (`/channel_private/`, журнал рассылки за месяц, например `vacante-outreach-log-2026-12-e.md`,
  новый файл, когда текущий подходит к 4 КБ) одну строку: дата, сколько поставил, названия + первый id вакансии,
  и вчерашние числа из статуса (ответили, просили не писать).
- Мирасу одно короткое сообщение по-русски: «Поставил N писем на сегодня (10:00–20:00). Ответили всего M, «нет» — K.»
  и тред закрой (`set_thread_resolved`).
- Сломалось (workflow упал, письмо не открылось после повтора, сервер ответил ошибкой) — напиши коротко, что именно, и
  тред не закрывай.

Никогда не снимай паузу, не отвязывай WhatsApp и не меняй лимиты сам. Не пиши работодателям ничего, кроме этих писем
через очередь сервера.
