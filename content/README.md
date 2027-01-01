# Контент-завод vacante

Что работает и чего не делать — `RULES.md`. Раз в месяц его, серии и сценарии обновляет задача «Контент-завод».

Ролики и слайды для TikTok, Instagram и YouTube из данных vacante. План и правила: документ «Контент-завод vacante»
(ссылка в памяти проекта, vacante-smm-strategy).

- `kit/` — общее для всех линий: палитра, текст, easing (`base.js`) и герой vacante (`hero.js`): один персонаж во всех
  слайдах и роликах. Позы рук: `phone`, `point`, `shrug`, `wave`, `up`, `hug`, `swing`; рот: `grin`, `o`, `talk`
  (`mo` 0…1 — насколько открыт, для синхронизации с голосом). Облик меняется для других персонажей мультиков:
  `coat`, `cap` (`beanie`, `chef`, `cap`, `none`), `hair` (`long`, `bun`), `skin`, `flip` — смотрит влево.
- `cartoon/` — **мультик дня** (Мирас 8 декабря 2026: «мультик каждый день хочу»): 1080×1920, RU и KZ, каждый день
  новая серия. Серия — `cartoon/episodes/<ГГГГ-ММ-ДД>-<имя>.json`: цепочка сцен из библиотеки `cartoon.js`
  (`hook`, `street`, `bus`, `phone` с экранами `filter`/`feed`/`apply`/`map`/`chat`/`notify`, `place`, `dialog`,
  `money`, `bars`, `calendar`, `versus`, `list`, `think`, `win`, `end`), у каждой реплика героя или диалог
  (`hero`, `boss` — работодатель, `"boss": "chef"` — повар в колпаке, `friend` — подруга; голоса в `voice.json`).
  Цифры не пишутся руками: `{shift:повар}`, `{month:курьер}`, `{perk:Без опыта}`, `{count:shift}`, `{sched:2/2}`
  подставляются из свежих вакансий при сборке. Без повторов (Мирас 12.12: «сегодняшний мультик был уже»): у серии
  `topic` — о чём она, никогда не повторяется, и `feature` — что из vacante показывает, одно и то же не чаще раза в
  7 дней; сверяется и с мультиками вне серий (`cartoon/released.json`, туда же записывать каждый новый
  `cartoons/<папка>`). `cartoon.py check` проверяет серии (сцены, поля, данные, без «11 000» и
  «Бесплатно», повторы), `voice` озвучивает, `make.sh СЕРИЯ OUT --data DIR` собирает через HyperFrames
  (`studio.py`: голос с обработкой, музыка и звуки из `sounds/`, Mixkit качается при сборке; субтитры по словам; Мирас 14.12 — мультик 2.0, серии-сценки), `send_tg.py` шлёт модераторам. Workflow «Мультик дня» (`.github/workflows/cartoon-daily.yml`)
  каждое утро с 8:25 по Астане (запускает будильник бота) собирает сегодняшнюю серию, шлёт в Telegram и черновиками во «Входящие» TikTok.
  Охват (Мирас 12.12, по Instagram Agent Skill): хук до 3 секунд и с конкретикой, в конце одна просьба (чаще
  «Отправь другу, который…»), подпись начинается с хука. Как писать — скилл `.claude/skills/cartoon-reach`, часть
  правил проверяет `cartoon.py check` (замечания «охват», тест `test_upcoming_episodes_follow_reach_rules`). Черновой вид без SpeechKit:
  `STAND_IN=cartoons/ryadom-s-domom/voice/ru content/cartoon/make.sh 2026-12-09-do-zarplaty-mesyac /tmp/c --data /tmp/data`.
- `slides/` — линия 1, слайдшоу 6 кадров (1080×1350) из медиан зарплат в вакансиях (с 8 декабря 2026 выключено:
  Мирас выбрал мультики):
  `slides.py` выбирает темы и пишет `specs.json` + подписи, `render.mjs` рисует PNG через Playwright,
  `send_tg.py` шлёт альбомы модераторам. Запуск — workflow «Слайдшоу» (`.github/workflows/slides.yml`).
- `talk/` — линия 4, говорящие ролики 1080×1920: герой говорит в камеру голосом SpeechKit (RU ermil, KZ madi),
  рот открывается по громкости голоса, сверху — хук или цифра/график/фильтр/телефон, посередине — крупные субтитры.
  Сценарий `talk/scripts/<id>.json`: три хука (каждый ролик выходит в трёх вариантах начала), реплики с `show`
  (`big`, `bars`, `pill`, `phone`, `end`) и `arms`, подписи RU/KZ. `talk.py voice` озвучивает новые реплики
  (кэш `talk/voice/<lang>/<hash>.wav`; в CI — кэш Actions, WAV новых сценариев в репозиторий не кладём),
  `make.sh OUT` собирает ролики, `send_tg.py` шлёт модераторам. Запуск — workflow «Говорящий ролик»
  (`.github/workflows/talk.yml`), поле «Сценарий» — id файла; сам по расписанию не запускается. Без ключа SpeechKit вид можно проверить
  черновым голосом: `STAND_IN=cartoons/ryadom-s-domom/voice/ru content/talk/make.sh /tmp/talk smeny`.

Локально:

```
git show origin/data:vacancies.json > /tmp/data/vacancies.json
python content/slides/slides.py /tmp/data content/slides/out compare:Курьер:Повар shifts
node content/slides/render.mjs content/slides/out
```

Правила кадров (из разборов вирусных слайдшоу): первый кадр — человек и его сомнение, не функции приложения;
текст крупный, верхние 150 px пустые (статус-бар); на каждом кадре одна мысль; цифры — только то, что обещают
работодатели в вакансиях, с датой и источником.
