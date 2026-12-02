#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-3000}"
echo "Checking MoonPro health on http://127.0.0.1:${PORT}/api/v1/health..."
curl -fsS "http://127.0.0.1:${PORT}/api/v1/health"
echo ""
echo "Checking capability registry..."
curl -fsS "http://127.0.0.1:${PORT}/api/capabilities" | head -c 500
echo ""
