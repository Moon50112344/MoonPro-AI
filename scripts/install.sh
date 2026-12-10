#!/usr/bin/env bash
set -euo pipefail

# Serialized installation script for MoonPro core dependencies.
# Does NOT run concurrent apt-get calls or download large AI models at startup.

MODE="production"
WITH_APT_TOOLS="false"

for arg in "$@"; do
  case "$arg" in
    --dev)
      MODE="dev"
      ;;
    --with-system-tools)
      WITH_APT_TOOLS="true"
      ;;
    *)
      echo "[MoonPro] Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

mkdir -p ai/models ai/bin data logs storage/uploads storage/generated-images storage/generated-videos storage/generated-audio storage/generated-files

check_apt_idle() {
  if pgrep -af 'apt-get|dpkg|unattended-upgr' | grep -v 'pgrep' >/dev/null 2>&1; then
    echo "[MoonPro] Another package manager operation is currently running; skipping system package install safely." >&2
    return 1
  fi
  return 0
}

echo "[MoonPro] Checking Node.js dependencies..."
if [ ! -d node_modules ] || [ ! -x node_modules/.bin/tsx ]; then
  npm install
else
  echo "[MoonPro] node_modules already present; skipping npm install."
fi

echo "[MoonPro] Initializing SQLite database..."
npm run migrate

if [ "$MODE" = "production" ]; then
  echo "[MoonPro] Building production frontend..."
  npm run build
else
  echo "[MoonPro] Development mode selected; skipping production build."
fi

if [ "$WITH_APT_TOOLS" = "true" ]; then
  echo "[MoonPro] Serialized optional OS tools check..."
  MISSING_PKGS=""
  ldconfig -p 2>/dev/null | grep -q "libgomp\.so\.1" || MISSING_PKGS="$MISSING_PKGS libgomp1"
  command -v tesseract >/dev/null 2>&1 || MISSING_PKGS="$MISSING_PKGS tesseract-ocr tesseract-ocr-eng"
  command -v ffmpeg >/dev/null 2>&1 || MISSING_PKGS="$MISSING_PKGS ffmpeg"
  python3 -I -c "import pandas, numpy, matplotlib, openpyxl" >/dev/null 2>&1 || \
    MISSING_PKGS="$MISSING_PKGS python3-pandas python3-numpy python3-matplotlib python3-openpyxl"

  if [ -n "$MISSING_PKGS" ]; then
    if check_apt_idle; then
      (
        flock -n 9 || { echo "[MoonPro] Installation lock held; skipping."; exit 0; }
        export DEBIAN_FRONTEND=noninteractive
        if [ -n "$(dpkg --audit 2>&1 || true)" ]; then
          dpkg --configure -a
        fi
        apt-get update -qq
        # shellcheck disable=SC2086
        apt-get install -y --no-install-recommends $MISSING_PKGS
      ) 9>/tmp/moonpro-install.lock
    fi
  else
    echo "[MoonPro] All optional OS tools already installed."
  fi
fi

echo "[MoonPro] Checking optional local binaries..."
for bin in ffmpeg python3 tesseract llama-server ollama whisper piper; do
  if command -v "$bin" >/dev/null 2>&1; then
    echo "  - $bin: found ($(command -v "$bin"))"
  else
    echo "  - $bin: not installed (lazy-install or optional)"
  fi
done

echo "[MoonPro] Installation complete."
