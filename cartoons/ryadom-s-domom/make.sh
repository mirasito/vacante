#!/usr/bin/env bash
# Собрать ролик «Рядом с домом»: ./make.sh ru kk  → out/vacante-multik-<lang>.mp4 и out/cover-<lang>.jpg
# Нужно: Node 18+, Playwright с Chromium, Python 3 с numpy и scipy, ffmpeg, шрифты Inter (apt install fonts-inter).
set -euo pipefail
cd "$(dirname "$0")"
for L in "${@:-ru kk}"; do
  for lang in $L; do
    node render.mjs video "$lang" 30
    node render.mjs cover "$lang" 11.7  # кадр-снеговик; Buffer берёт эту секунду обложкой Reels
    python3 audio.py out/sfx.json "out/audio-$lang.wav" out/timing.json "voice/$lang"
    ffmpeg -v error -y -i "out/video-$lang.mp4" -i "out/audio-$lang.wav" -map 0:v -map 1:a -c:v copy \
      -af "loudnorm=I=-14:TP=-1.5:LRA=11" -c:a aac -b:a 192k -ar 44100 -movflags +faststart -shortest \
      "out/vacante-multik-$lang.mp4"
    echo "готово: out/vacante-multik-$lang.mp4"
  done
done
