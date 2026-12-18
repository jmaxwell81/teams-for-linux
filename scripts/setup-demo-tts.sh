#!/usr/bin/env bash
# Installs the offline narration engine for "Generate a demo": Piper (in its own Python venv) and one English voice.
# Run it yourself, once. It is safe to run again: finished parts are skipped.
# Needs a network connection for the downloads (about 60 MB for the voice); Teams II itself never downloads anything.
set -euo pipefail

TTS_DIR="${TEAMS_II_TTS_DIR:-$HOME/.local/share/teams-ii/tts}"
VENV="$TTS_DIR/venv"
VOICES="$TTS_DIR/voices"
VOICE="en_US-lessac-medium"
BASE="https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium"

mkdir -p "$TTS_DIR" "$VOICES"

echo "1/4 Python environment in $VENV"
if [ ! -x "$VENV/bin/python" ]; then
  # The system python can be too new for the piper wheels, so prefer uv with Python 3.12.
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.12 "$VENV"
  else
    python3 -m venv "$VENV"
  fi
fi

echo "2/4 Installing piper-tts"
if ! "$VENV/bin/python" -c "import piper" >/dev/null 2>&1; then
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$VENV/bin/python" piper-tts
  else
    "$VENV/bin/python" -m pip install --upgrade pip
    "$VENV/bin/python" -m pip install piper-tts
  fi
fi

echo "3/4 Voice $VOICE"
for ext in onnx onnx.json; do
  if [ ! -s "$VOICES/$VOICE.$ext" ]; then
    curl -fL --retry 3 -o "$VOICES/$VOICE.$ext.part" "$BASE/$VOICE.$ext"
    mv "$VOICES/$VOICE.$ext.part" "$VOICES/$VOICE.$ext"
  fi
done

echo "4/4 Test sentence"
TEST="$(mktemp --suffix=.wav)"
trap 'rm -f "$TEST"' EXIT
printf 'Teams two can now read your demo steps out loud.' | "$VENV/bin/python" -m piper --model "$VOICES/$VOICE.onnx" --output_file "$TEST"
SIZE="$(stat -c %s "$TEST")"
if [ "$SIZE" -lt 20000 ]; then
  echo "The test sentence came out empty or too short ($SIZE bytes). Piper is installed but not working." >&2
  exit 1
fi
if command -v ffmpeg >/dev/null 2>&1; then
  # A silent file still has a size: check that the loudest sample is not zero.
  PEAK="$(ffmpeg -hide_banner -nostats -i "$TEST" -af volumedetect -f null - 2>&1 | sed -n 's/.*max_volume: \(.*\) dB/\1/p' | tail -1)"
  if [ -z "$PEAK" ] || [ "$PEAK" = "-inf" ]; then
    echo "The test sentence is silent. Piper is installed but not working." >&2
    exit 1
  fi
  echo "Test sentence made: $SIZE bytes, loudest sample $PEAK dB."
else
  echo "Test sentence made: $SIZE bytes (ffmpeg not found, so loudness was not checked)."
fi
echo "Done. Open Generate a demo in the viewer again; narration is now available."
