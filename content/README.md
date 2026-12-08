# Контент-завод vacante

Ролики и слайды для TikTok, Instagram и YouTube из данных vacante. План и правила: документ «Контент-завод vacante»
(ссылка в памяти проекта, vacante-smm-strategy).

- `kit/` — общее для всех линий: палитра, текст, easing (`base.js`) и герой vacante (`hero.js`): один персонаж во всех
  слайдах и роликах. Позы рук: `phone`, `point`, `shrug`, `wave`, `up`, `hug`, `swing`; рот: `grin`, `o`, `talk`
  (`mo` 0…1 — насколько открыт, для синхронизации с голосом).
- `slides/` — линия 1, слайдшоу 6 кадров (1080×1350) из медиан зарплат в вакансиях:
  `slides.py` выбирает темы и пишет `specs.json` + подписи, `render.mjs` рисует PNG через Playwright,
  `send_tg.py` шлёт альбомы модераторам. Запуск — workflow «Слайдшоу» (`.github/workflows/slides.yml`).
- `talk/` — линия 4, говорящие ролики 1080×1920: герой говорит в камеру голосом SpeechKit (RU ermil, KZ madi),
  рот открывается по громкости голоса, сверху — хук или цифра/график/фильтр/телефон, посередине — крупные субтитры.
  Сценарий `talk/scripts/<id>.json`: три хука (каждый ролик выходит в трёх вариантах начала), реплики с `show`
  (`big`, `bars`, `pill`, `phone`, `end`) и `arms`, подписи RU/KZ. `talk.py voice` озвучивает новые реплики
  (кэш `talk/voice/<lang>/<hash>.wav`), `make.sh OUT` собирает ролики, `send_tg.py` шлёт модераторам.
  Запуск — workflow «Говорящий ролик» (`.github/workflows/talk.yml`). Без ключа SpeechKit вид можно проверить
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
