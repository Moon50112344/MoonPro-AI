#!/usr/bin/env bash
set -euo pipefail

echo "[MoonPro] Installing dependencies..."
npm install

echo "[MoonPro] Creating runtime directories..."
mkdir -p ai/models data logs storage/uploads storage/generated-images storage/generated-videos storage/generated-audio storage/generated-files

echo "[MoonPro] Initializing SQLite database..."
npm run migrate

echo "[MoonPro] Building production frontend..."
npm run build

echo "[MoonPro] Checking optional local binaries..."
for bin in ffmpeg python3 llama-server ollama whisper piper; do
  if command -v "$bin" >/dev/null 2>&1; then
    echo "  - $bin: found ($(command -v "$bin"))"
  else
    echo "  - $bin: not installed (MoonPro will report accurate status)"
  fi
done

echo "[MoonPro] Installation complete. Start with: npm start"
