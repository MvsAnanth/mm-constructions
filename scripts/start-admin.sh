#!/usr/bin/env bash
# start-admin.sh — Start the private standalone Admin Onboarding Dashboard
# Usage: ./scripts/start-admin.sh [port]

set -euo pipefail

PORT="${1:-8090}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$ROOT/.admin-server.pid"
LOG_FILE="$ROOT/.admin-server.log"

if [ -f "$PID_FILE" ]; then
  OLD_PID=$(cat "$PID_FILE")
  if kill -0 "$OLD_PID" 2>/dev/null; then
    echo "⚠  Admin server is already running (PID $OLD_PID) at http://127.0.0.1:$PORT"
    echo "   Run ./scripts/stop-admin.sh to stop it first."
    exit 1
  else
    rm -f "$PID_FILE"
  fi
fi

for cmd in node pdftotext pdftoppm pdfimages; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "✗  Missing required tool: $cmd"
    echo "   macOS: brew install node poppler"
    exit 1
  fi
done

cd "$ROOT"

# Ensure admin credentials exist (or run interactive credential setup)
HAS_CREDS=0
if [ -n "${ADMIN_USERNAME:-}" ] && { [ -n "${ADMIN_PASSWORD:-}" ] || [ -n "${ADMIN_PASSWORD_HASH:-}" ]; }; then
  HAS_CREDS=1
elif [ -f "$ROOT/.env" ] && grep -q '^ADMIN_USERNAME=' "$ROOT/.env" && grep -qE '^ADMIN_PASSWORD(_HASH)?=' "$ROOT/.env"; then
  HAS_CREDS=1
fi

if [ "$HAS_CREDS" -eq 0 ]; then
  if [ -t 0 ]; then
    node "$ROOT/scripts/admin-server.js" --init-env
  else
    echo "✗  Admin credentials not found. Set ADMIN_USERNAME & ADMIN_PASSWORD or run interactively."
    exit 1
  fi
fi

echo "🔐 Starting Admin Onboarding Portal on http://127.0.0.1:$PORT …"
ADMIN_PORT="$PORT" ADMIN_HOST="127.0.0.1" node "$ROOT/scripts/admin-server.js" >"$LOG_FILE" 2>&1 &
ADMIN_PID=$!
echo "$ADMIN_PID" > "$PID_FILE"

sleep 0.6

if kill -0 "$ADMIN_PID" 2>/dev/null; then
  echo "✔  Admin Portal running (PID $ADMIN_PID)"
  echo "   Open: http://127.0.0.1:$PORT"
  echo "   Logs: $LOG_FILE"

  if command -v open &>/dev/null; then
    open "http://127.0.0.1:$PORT"
  elif command -v xdg-open &>/dev/null; then
    xdg-open "http://127.0.0.1:$PORT"
  fi

  echo "   Stop: ./scripts/stop-admin.sh"
else
  echo "✗  Admin server failed to start. Check $LOG_FILE"
  rm -f "$PID_FILE"
  exit 1
fi
