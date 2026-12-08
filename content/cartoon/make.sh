#!/usr/bin/env bash
# Собрать мультик дня: ./content/cartoon/make.sh СЕРИЯ OUT_DIR [--data DIR]
#   → OUT_DIR/<язык>/cartoon.mp4, cover.jpg, caption.txt для RU и KZ.
# Голос озвучивается заранее (cartoon.py voice); STAND_IN=папка_с_wav — черновой голос для проверки вида.
# Языки рисуются параллельно. Нужно: Node 18+ с Playwright, Python 3 с numpy и scipy, ffmpeg, шрифт Inter.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ep="$1"; out="$2"; shift 2
for lang in ru kk; do
  python3 "$here/cartoon.py" build "$ep" "$lang" "$out/$lang" "$@" ${STAND_IN:+--stand-in "$STAND_IN"} < /dev/null
done
one() {
  d="$1"
  node "$here/render.mjs" "$d" < /dev/null
  python3 "$here/sound.py" "$d" < /dev/null
  ffmpeg -nostdin -v error -y -i "$d/video.mp4" -i "$d/audio.wav" -map 0:v -map 1:a -c:v copy \
    -af "loudnorm=I=-14:TP=-1.5:LRA=11" -c:a aac -b:a 192k -ar 44100 -movflags +faststart -shortest "$d/cartoon.mp4"
  rm -f "$d/video.mp4"
  echo "готово: $d/cartoon.mp4"
}
export -f one
export here
printf '%s\n' "$out/ru" "$out/kk" | xargs -P 2 -I{} bash -c 'one "$@"' _ {}
