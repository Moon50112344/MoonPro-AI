#!/usr/bin/env bash
set -euo pipefail

mkdir -p logs data
if [ -f logs/moonpro.pid ] && kill -0 "$(cat logs/moonpro.pid)" 2>/dev/null; then
  echo "MoonPro is already running (PID $(cat logs/moonpro.pid))."
  exit 0
fi

# Verify runtime dependencies and database exist without spawning heavy installs
if [ ! -f data/moonpro.db ]; then
  npm run migrate
fi

echo "Starting MoonPro on port ${PORT:-3000}..."
NODE_ENV=production nohup node server.ts > logs/stdout.log 2>&1 &
echo $! > logs/moonpro.pid
echo "MoonPro started with PID $(cat logs/moonpro.pid)."
