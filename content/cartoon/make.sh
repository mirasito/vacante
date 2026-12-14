#!/usr/bin/env bash
# Собрать мультик дня: ./content/cartoon/make.sh СЕРИЯ OUT_DIR [--data DIR]
#   → OUT_DIR/<язык>/cartoon.mp4, cover.jpg, caption.txt для RU и KZ.
# Голос озвучивается заранее (cartoon.py voice); STAND_IN=папка_с_wav — черновой голос для проверки вида.
# Кадры и звук собирает HyperFrames (studio.py, проект OUT_DIR/<язык>/hf), громкость −14 LUFS — ffmpeg (studio.py finish).
# Нужно: Node 22.19+ и в content/cartoon/node_modules hyperframes, gsap, playwright (обложка); Chrome; Python 3 с numpy,
# ffmpeg, шрифт Inter. Записанные звуки Mixkit — studio.py fetch (без них ролик соберётся, но тише по звукам).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ep="$1"; out="$2"; shift 2
export HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1 HYPERFRAMES_NO_UPDATE_CHECK=1 HYPERFRAMES_SKIP_SKILLS=1
for lang in ru kk; do
  python3 "$here/cartoon.py" build "$ep" "$lang" "$out/$lang" "$@" ${STAND_IN:+--stand-in "$STAND_IN"} < /dev/null
done
# Языки по очереди: HyperFrames сам рендерит в несколько процессов Chrome, два рендера разом только мешают друг другу.
for lang in ru kk; do
  d="$out/$lang"
  node "$here/render.mjs" "$d" cover < /dev/null          # cover.jpg (превью в Telegram) и sfx.json — звуки сцен
  python3 "$here/studio.py" project "$d" < /dev/null
  # Битрейт под лимит бота Telegram (50 МБ): 8 Мбит/с, у роликов длиннее ~42 с меньше — весь файл ≤ 44 МБ.
  kb=$(python3 -c 'import json, sys; print(int(min(8000, 44 * 8000 / json.load(open(sys.argv[1]))["dur"] - 250)))' "$d/timeline.json")
  (cd "$d/hf" && "$here/node_modules/.bin/hyperframes" render . -o render.mp4 --fps 30 --video-bitrate "${kb}k" --quiet < /dev/null)
  python3 "$here/studio.py" finish "$d" < /dev/null
  echo "готово: $d/cartoon.mp4"
done
