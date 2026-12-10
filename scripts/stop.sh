#!/usr/bin/env bash
set -euo pipefail

if [ -f logs/moonpro.pid ]; then
  PID="$(cat logs/moonpro.pid)"
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    rm -f logs/moonpro.pid
    echo "Stopped MoonPro (PID $PID)."
    exit 0
  fi
  rm -f logs/moonpro.pid
fi
echo "MoonPro is not currently running."
