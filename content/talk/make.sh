#!/usr/bin/env bash
# Собрать говорящие ролики: ./content/talk/make.sh OUT_DIR [ID ...]
#   → OUT_DIR/<id>-<lang>-<вариант хука>/talk.mp4, cover.jpg, caption.txt (3 хука × RU/KZ на каждый сценарий).
# Голос должен быть озвучен заранее (talk.py voice); STAND_IN=папка_с_wav — черновой голос для проверки вида.
# Нужно: Node 18+ с Playwright, Python 3 с numpy, ffmpeg, шрифты Inter.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$1"; shift
python3 "$here/talk.py" list "$@" | while read -r id lang n; do
  d="$out/$id-$lang-$((n + 1))"
  python3 "$here/talk.py" build "$id" "$lang" "$n" "$d" ${STAND_IN:+--stand-in "$STAND_IN"}
  node "$here/render.mjs" "$d"
  ffmpeg -v error -y -i "$d/video.mp4" -i "$d/voice.wav" -map 0:v -map 1:a -c:v copy \
    -af "loudnorm=I=-14:TP=-1.5:LRA=11" -c:a aac -b:a 192k -ar 44100 -movflags +faststart -shortest "$d/talk.mp4"
  rm -f "$d/video.mp4"
  echo "готово: $d/talk.mp4"
done
