#!/usr/bin/env bash
set -euo pipefail

# Lazy helper script for downloading an open-weight GGUF model with singleton lock and atomic .part validation.
# Usage: ./scripts/setup-model.sh <gguf_download_url> <output_filename.gguf> [--force]

URL="${1:-}"
OUT_NAME="${2:-model.gguf}"
FORCE="${3:-}"

if [ -z "$URL" ]; then
  echo "Usage: ./scripts/setup-model.sh <gguf_download_url> [filename.gguf] [--force]"
  exit 1
fi

mkdir -p ai/models logs
DEST="ai/models/${OUT_NAME}"
PART="${DEST}.part"
LOCK="/tmp/moonpro-model-$(basename "$OUT_NAME").lock"

if [ -f "$DEST" ] && [ "$FORCE" != "--force" ]; then
  echo "[MoonPro] Model already exists at ${DEST}; skipping download (pass --force to overwrite)."
  exit 0
fi

# Require at least 1536 MB free disk before downloading
FREE_MB="$(df -Pm ai/models | awk 'NR==2 {print $4}')"
if [ "${FREE_MB:-0}" -lt 1536 ]; then
  echo "[MoonPro] Insufficient disk space (${FREE_MB:-0} MB free, need at least 1536 MB)." >&2
  exit 1
fi

(
  flock -n 9 || { echo "[MoonPro] Another download for ${OUT_NAME} is already running." >&2; exit 1; }
  rm -f "$PART"
  echo "[MoonPro] Downloading model into ${DEST}..."
  curl -L --fail --progress-bar "$URL" -o "$PART"

  # Verify non-empty GGUF magic header before renaming
  MAGIC="$(head -c 4 "$PART" 2>/dev/null || true)"
  if [ "$MAGIC" != "GGUF" ]; then
    rm -f "$PART"
    echo "[MoonPro] Downloaded file failed GGUF header check and was removed." >&2
    exit 1
  fi
  mv "$PART" "$DEST"
) 9>"$LOCK"

if command -v llama-server >/dev/null 2>&1 || [ -x ai/bin/llama-b12925/llama-server ]; then
  echo "[MoonPro] Model saved cleanly to ${DEST}."
else
  echo "[MoonPro] Model saved. Install llama-server or Ollama to run local inference."
fi
