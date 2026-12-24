#!/usr/bin/env bash
# Служба vacante-voice: расшифровывает голосовые, которые сервер положил в /var/lib/vacante/voice/in
# (server/src/voice.ts). Её запускает vacante-voice.path, как только в in/ что-то появилось; работает, пока
# папка не опустеет. На каждую запись — итог в out/<номер>.txt (первая строка язык, дальше текст) или
# out/<номер>.err с причиной. Саму запись стирает сразу, как прочитала: в базе остаётся только текст.
# whisper.cpp и модели ставит server/deploy/whisper.sh. В интернет служба не ходит (PrivateNetwork).
set -uo pipefail
DIR=${VOICE_DIR:-/var/lib/vacante/voice}
WHISPER=${WHISPER_DIR:-/opt/whisper}
# Дольше пяти минут не слушаем (сервер такие и не присылает), на расшифровку одной записи — до 15 минут
MAX_SECONDS=330
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
threads=$(nproc)

# Итог появляется в out/ одним переименованием, чтобы сервер не прочитал его недописанным
result() {
  local id=$1 ext=$2
  cat > "$DIR/out/.$id.$ext" && mv "$DIR/out/.$id.$ext" "$DIR/out/$id.$ext"
}

# В in/ бывают только записи с номером задания (и check): всё прочее убираем, иначе vacante-voice.path
# видел бы непустую папку и запускал службу без конца
find "$DIR/in" -mindepth 1 -maxdepth 1 -regextype posix-extended ! -regex '.*/([0-9]+|check)' -exec rm -rf {} +

while :; do
  # Сначала самые старые записи. check — проверочная запись выкладки (install.sh), сервер её не трогает
  id=$(find "$DIR/in" -maxdepth 1 -type f -regextype posix-extended -regex '.*/([0-9]+|check)' -printf '%T@ %f\n' \
    | sort -n | head -n 1 | cut -d ' ' -f 2)
  [ -n "$id" ] || break
  started=$(date +%s)
  rm -f "${work:?}"/*
  if ! timeout 120 ffmpeg -nostdin -v error -y -i "$DIR/in/$id" -t "$MAX_SECONDS" -vn -ar 16000 -ac 1 -c:a pcm_s16le "$work/a.wav" 2> "$work/ffmpeg.log"; then
    rm -f "$DIR/in/$id"
    echo "запись не читается" | result "$id" err
    echo "$id: запись не читается: $(head -c 300 "$work/ffmpeg.log")"
    continue
  fi
  rm -f "$DIR/in/$id"
  if [ ! -x "$WHISPER/whisper-cli" ] || [ ! -f "$WHISPER/model.bin" ]; then
    echo "на сервере нет whisper.cpp или модели" | result "$id" err
    echo "$id: нет whisper.cpp или модели в $WHISPER"
    continue
  fi
  vad=()
  [ -f "$WHISPER/vad.bin" ] && vad=(--vad --vad-model "$WHISPER/vad.bin")
  timeout 900 "$WHISPER/whisper-cli" -m "$WHISPER/model.bin" -f "$work/a.wav" -l auto -t "$threads" -nt \
    "${vad[@]}" -otxt -of "$work/a" > /dev/null 2> "$work/whisper.log"
  code=$?
  if [ "$code" = 0 ]; then
    lang=$(sed -n 's/.*auto-detected language: \([a-z]*\).*/\1/p' "$work/whisper.log" | head -n 1)
    # Без речи (тишина, шум) файла с текстом может не быть: это пустой итог, а не ошибка
    { printf '%s\n' "$lang"; cat "$work/a.txt" 2>/dev/null; } | result "$id" txt
    # В журнал — только номер, язык и время, без текста: это личная переписка
    timing=$(sed -n 's/^whisper_print_timings: *\(load\|encode\|decode\|total\) time = *\([0-9.]*\) ms.*/\1 \2/p' "$work/whisper.log" \
      | awk '{ printf "%s%s %.1f с", (NR > 1 ? ", " : ""), $1, $2 / 1000 }')
    echo "$id: расшифровано за $(($(date +%s) - started)) с, язык ${lang:-?}${timing:+ ($timing)}"
  else
    echo "whisper не справился (код $code)" | result "$id" err
    echo "$id: whisper не справился (код $code): $(grep -iE 'error|failed' "$work/whisper.log" | head -n 3 | cut -c1-200)"
  fi
done
