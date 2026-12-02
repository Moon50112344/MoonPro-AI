#!/usr/bin/env bash
set -euo pipefail

# Helper script for installing an open-weight GGUF model for local llama.cpp inference.
# Usage: ./scripts/setup-model.sh <gguf_download_url> <output_filename.gguf>

URL="${1:-}"
OUT_NAME="${2:-model.gguf}"

if [ -z "$URL" ]; then
  echo "Usage: ./scripts/setup-model.sh <gguf_download_url> [filename.gguf]"
  echo "Example (Qwen2.5-3B-Instruct Q4_K_M):"
  echo "  ./scripts/setup-model.sh https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf qwen2.5-3b-instruct-q4_k_m.gguf"
  exit 1
fi

mkdir -p ai/models
echo "Downloading model into ai/models/${OUT_NAME}..."
curl -L --fail --progress-bar "$URL" -o "ai/models/${OUT_NAME}"

if command -v llama-server >/dev/null 2>&1; then
  echo "You can now start private local inference with:"
  echo "  llama-server -m ai/models/${OUT_NAME} --host 127.0.0.1 --port 8080 -c 8192"
else
  echo "Model saved. Build or install llama.cpp (llama-server) or use Ollama bound to 127.0.0.1:11434."
fi
