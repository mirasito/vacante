#!/usr/bin/env bash
# Распознавание речи для голосовых (server/src/voice.ts, служба vacante-voice): whisper.cpp и его модели.
# Запускает install.sh при каждой выкладке под root; ставит только то, чего ещё нет. Бесплатно и без облака:
# всё работает на нашем сервере в Казахстане, сама служба расшифровки в интернет не ходит.
# Тот же скрипт запускает workflow «Голосовые» на проверке PR (WHISPER_DIR — своя папка).
#
# Модель выбирается по памяти сервера: large-v3-turbo-q5_0 (понимает русский и казахский заметно лучше,
# ей нужно около 1 ГБ памяти) или base на сервере меньше 2 ГБ. Задать вручную: WHISPER_MODEL=… (любая модель
# из таблицы models/README.md whisper.cpp)
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive LC_ALL=C.UTF-8

PREFIX=${WHISPER_DIR:-/opt/whisper}
# whisper.cpp: тег и его коммит. git сверяет всё содержимое по коммиту, поэтому подменить код нельзя
WHISPER_TAG=v1.9.6
WHISPER_COMMIT=96ec4d9823e9d0211944172da35f9f29134af990
WHISPER_REPO=https://github.com/ggml-org/whisper.cpp
# Модели whisper.cpp: SHA-1 каждой сверяем с таблицей в models/README.md того же коммита
MODELS_URL=https://huggingface.co/ggerganov/whisper.cpp/resolve/main
# Silero VAD: находит в записи речь; без него whisper на тишине и шуме «слышит» титры из видео
VAD_URL=https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin
VAD_SHA256=2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987

mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
if [ -n "${WHISPER_MODEL:-}" ]; then
  model=$WHISPER_MODEL
elif [ "$mem_mb" -ge 1800 ]; then
  model=large-v3-turbo-q5_0
else
  model=base
fi
echo "Сервер: память $mem_mb МБ, ядер $(nproc), свободно на диске $(df -BM --output=avail / | tail -n 1 | tr -d ' '). Модель: $model"

if [ "${WHISPER_APT:-1}" = 1 ]; then
  # ffmpeg переводит голосовые (ogg/opus, m4a, mp4 кружков) в wav, остальное нужно для сборки
  apt-get install -y -q --no-install-recommends ffmpeg git cmake make g++ >/dev/null
fi

mkdir -p "$PREFIX/models"
build=$PREFIX/whisper-$WHISPER_COMMIT
if [ ! -x "$build/whisper-cli" ]; then
  echo "Собираю whisper.cpp $WHISPER_TAG, обычно 3–10 минут"
  src=$(mktemp -d)
  trap 'rm -rf "$src"' EXIT
  git -C "$src" init -q
  if ! git -C "$src" fetch -q --depth 1 "$WHISPER_REPO" "$WHISPER_COMMIT"; then
    echo "Нет коммита $WHISPER_COMMIT в $WHISPER_REPO. Последние теги:" >&2
    git ls-remote --tags "$WHISPER_REPO" 'v1.*' | tail -n 6 >&2 || true
    exit 1
  fi
  git -C "$src" -c advice.detachedHead=false checkout -q FETCH_HEAD
  [ "$(git -C "$src" rev-parse HEAD)" = "$WHISPER_COMMIT" ]
  cmake -S "$src" -B "$src/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF >/dev/null
  cmake --build "$src/build" -j "$(nproc)" --config Release --target whisper-cli >/dev/null
  rm -rf "$build.new"
  mkdir -p "$build.new"
  install -m 755 "$src/build/bin/whisper-cli" "$build.new/whisper-cli"
  install -m 644 "$src/models/README.md" "$build.new/models-README.md"
  rm -rf "$build"
  mv "$build.new" "$build"
fi
ln -sfn "$build/whisper-cli" "$PREFIX/whisper-cli"
"$PREFIX/whisper-cli" --help >/dev/null 2>&1 || { echo "whisper-cli не запускается" >&2; exit 1; }

# Скачать файл в $3, если его ещё нет или он другой; сверить сумму ($4 — sha1sum или sha256sum)
fetch() {
  local url=$1 want=$2 dest=$3 sum=$4
  if [ -f "$dest" ] && [ -f "$dest.ok" ] && [ "$(cat "$dest.ok")" = "$want" ]; then
    return 0
  fi
  echo "Скачиваю $(basename "$dest")"
  curl -fsSL --retry 3 --retry-delay 5 --connect-timeout 20 -o "$dest.part" "$url"
  local got
  got=$($sum "$dest.part" | cut -d ' ' -f 1)
  if [ "$got" != "$want" ]; then
    rm -f "$dest.part"
    echo "Сумма $(basename "$dest") не сошлась: ждали $want, пришло $got" >&2
    return 1
  fi
  chmod 644 "$dest.part"
  mv "$dest.part" "$dest"
  printf '%s\n' "$want" > "$dest.ok"
}

# SHA-1 модели из таблицы models/README.md: строка «| large-v3-turbo-q5_0 | 547 MiB | `e050…` |»
sha1=$(grep -E "^\|[[:space:]]*\`?$model\`?[[:space:]]*\|" "$build/models-README.md" | grep -oE '[0-9a-f]{40}' | head -n 1 || true)
if [ -z "$sha1" ]; then
  echo "В models/README.md whisper.cpp $WHISPER_TAG нет суммы модели $model" >&2
  exit 1
fi
fetch "$MODELS_URL/ggml-$model.bin" "$sha1" "$PREFIX/models/ggml-$model.bin" sha1sum
fetch "$VAD_URL" "$VAD_SHA256" "$PREFIX/models/vad.bin" sha256sum
ln -sfn "models/ggml-$model.bin" "$PREFIX/model.bin"
ln -sfn "models/vad.bin" "$PREFIX/vad.bin"

# Прежние модели и сборки больше не нужны (модель — полгигабайта)
find "$PREFIX/models" -maxdepth 1 -name 'ggml-*.bin*' ! -name "ggml-$model.bin" ! -name "ggml-$model.bin.ok" -delete
find "$PREFIX" -mindepth 1 -maxdepth 1 -type d -name 'whisper-*' ! -path "$build" -exec rm -rf {} +
echo "Расшифровка голосовых готова: whisper.cpp $WHISPER_TAG, модель $model"
