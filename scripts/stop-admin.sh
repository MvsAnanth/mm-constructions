#!/usr/bin/env bash
# stop-admin.sh — Stop the private standalone Admin Onboarding Dashboard
# Usage: ./scripts/stop-admin.sh

set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$ROOT/.admin-server.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "ℹ  No admin server PID file found. Nothing to stop."
  exit 0
fi

PID=$(cat "$PID_FILE")

if kill -0 "$PID" 2>/dev/null; then
  kill "$PID"
  rm -f "$PID_FILE"
  echo "✔  Admin server (PID $PID) stopped."
else
  rm -f "$PID_FILE"
  echo "ℹ  Admin server (PID $PID) was not running. Cleaned up PID file."
fi
