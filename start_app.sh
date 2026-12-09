#!/bin/bash
#
# start_app.sh — Launch SmartPDF from source (Electron dev mode)
#
# Starts the app straight from this checkout (main/main.js) using the locally
# installed Electron — no installer, no build step.
#
# Usage:
#   ./start_app.sh                 # start in the background, print pid + log path
#   ./start_app.sh --foreground    # run attached to this terminal (Ctrl+C quits)
#   ./start_app.sh --restart       # stop a running instance, then start
#   ./start_app.sh --log           # start if needed, then follow the log
#   ./start_app.sh --status        # report whether the app is running
#   ./start_app.sh --install       # run `npm install` first, then start
#   ./start_app.sh --help
#
# Runtime files (git-ignored, under .run/):
#   .run/app.pid    main-process PID
#   .run/app.log    combined stdout/stderr of the app
#
# Environment:
#   STARTUP_TIMEOUT=20   seconds to wait for a healthy boot before giving up
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"

cd "$PROJECT_DIR"

RUN_DIR="$PROJECT_DIR/.run"
PID_FILE="$RUN_DIR/app.pid"
LOG_FILE="$RUN_DIR/app.log"
STARTUP_TIMEOUT="${STARTUP_TIMEOUT:-20}"
# Guard against garbage / negative values (and keep the loop bound arithmetic)
[[ "$STARTUP_TIMEOUT" =~ ^[0-9]+$ ]] || STARTUP_TIMEOUT=20

MODE="background"
DO_INSTALL=0
DO_RESTART=0
DO_STATUS=0
DO_TAIL=0

# ──────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────

usage() {
  sed -n '2,23p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

banner() {
  echo ""
  echo "╔══════════════════════════════════════════════════════════════╗"
  echo "║               SmartPDF — Start (Dev Mode)                    ║"
  echo "╚══════════════════════════════════════════════════════════════╝"
  echo ""
}

# Path to the Electron binary shipped in node_modules
electron_bin() {
  local dist="$PROJECT_DIR/node_modules/electron/dist"
  case "$(uname -s)" in
    Darwin)               echo "$dist/Electron.app/Contents/MacOS/Electron" ;;
    Linux)                echo "$dist/electron" ;;
    MINGW*|MSYS*|CYGWIN*) echo "$dist/electron.exe" ;;
    *)                    echo "$dist/electron" ;;
  esac
}

# Any Electron process belonging to *this* checkout (main process + helpers)
app_pids() {
  pgrep -f "$PROJECT_DIR/node_modules/electron/dist" 2>/dev/null || true
}

pid_alive() {
  [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null
}

# PID from the pid file, but only if it still belongs to this checkout
# (guards against PID reuse after a reboot / crash).
running_pid() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  pid_alive "$pid" || return 1
  ps -p "$pid" -o command= 2>/dev/null | grep -qF "$PROJECT_DIR" || return 1
  echo "$pid"
}

# ──────────────────────────────────────────────────────────────────────
# Argument parsing
# ──────────────────────────────────────────────────────────────────────

while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--foreground) MODE="foreground" ;;
    -r|--restart)    DO_RESTART=1 ;;
    --log|--tail)    DO_TAIL=1 ;;
    -s|--status)     DO_STATUS=1 ;;
    --install)       DO_INSTALL=1 ;;
    -h|--help)       usage ;;
    *)
      echo "Unknown option: $1"
      echo "Run ./start_app.sh --help for usage."
      exit 1
      ;;
  esac
  shift
done

# ──────────────────────────────────────────────────────────────────────
# Status only
# ──────────────────────────────────────────────────────────────────────

show_status() {
  local pid others
  if pid="$(running_pid)"; then
    echo "✓ SmartPDF is running (pid $pid)"
    echo "  log: $LOG_FILE"
    return 0
  fi
  others="$(app_pids)"
  if [[ -n "$others" ]]; then
    echo "⚠ SmartPDF processes exist but are not tracked by $PID_FILE:"
    echo "$others" | sed 's/^/    /'
    echo "  (started with \`npm start\`?) — ./stop_app.sh can clean them up"
    return 0
  fi
  echo "✗ SmartPDF is not running"
  return 1
}

if [[ "$DO_STATUS" -eq 1 ]]; then
  show_status
  exit $?
fi

banner

# ──────────────────────────────────────────────────────────────────────
# Pre-flight checks
# ──────────────────────────────────────────────────────────────────────

echo "=== Pre-flight Checks ==="
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "✗ Node.js not found on PATH. Install Node 18+ from https://nodejs.org"
  exit 1
fi
echo "✓ node:     $(node -v)"
echo "✓ npm:      $(npm -v 2>/dev/null || echo 'n/a')"
echo "✓ platform: $(uname -s) $(uname -m)"

if [[ "$DO_INSTALL" -eq 1 || ! -d "$PROJECT_DIR/node_modules" ]]; then
  echo ""
  echo "→ Installing dependencies (npm install)..."
  echo "  This also rebuilds native modules (canvas) for Electron."
  npm install
fi

ELECTRON_BIN="$(electron_bin)"
if [[ ! -x "$ELECTRON_BIN" ]]; then
  echo ""
  echo "✗ Electron binary not found:"
  echo "    $ELECTRON_BIN"
  echo "  Fix with: npm install"
  exit 1
fi
echo "✓ electron: $("$ELECTRON_BIN" --version 2>/dev/null || echo 'installed')"

if [[ ! -f "$PROJECT_DIR/main/main.js" ]]; then
  echo "✗ Entry point missing: main/main.js"
  exit 1
fi
echo "✓ entry:    main/main.js"

# ──────────────────────────────────────────────────────────────────────
# Already running?
# ──────────────────────────────────────────────────────────────────────

if [[ "$DO_RESTART" -eq 1 ]]; then
  echo ""
  echo "→ Restarting (stopping current instance first)..."
  bash "$SCRIPT_DIR/stop_app.sh" --quiet || true
elif pid="$(running_pid)"; then
  echo ""
  echo "⚠ SmartPDF is already running (pid $pid) — nothing to do."
  echo "  Restart: ./start_app.sh --restart"
  echo "  Stop:    ./stop_app.sh"
  if [[ "$DO_TAIL" -eq 1 ]]; then
    echo ""
    echo "→ Following $LOG_FILE (Ctrl+C detaches, app keeps running)"
    exec tail -f "$LOG_FILE"
  fi
  exit 0
elif [[ -n "$(app_pids)" ]]; then
  echo ""
  echo "⚠ An untracked Electron instance from this checkout is already running:"
  app_pids | sed 's/^/    pid /'
  echo "  Stop it first: ./stop_app.sh"
  exit 1
fi

# ──────────────────────────────────────────────────────────────────────
# Foreground mode — just exec the app
# ──────────────────────────────────────────────────────────────────────

if [[ "$MODE" == "foreground" ]]; then
  echo ""
  echo "→ Launching in foreground (Ctrl+C to quit)..."
  echo ""
  cd "$PROJECT_DIR"
  exec "$ELECTRON_BIN" "$PROJECT_DIR"
fi

# ──────────────────────────────────────────────────────────────────────
# Background mode
# ──────────────────────────────────────────────────────────────────────

mkdir -p "$RUN_DIR"

# Keep one previous log for post-mortems, then start a fresh one
if [[ -f "$LOG_FILE" ]]; then
  mv -f "$LOG_FILE" "$LOG_FILE.prev"
fi
: > "$LOG_FILE"

echo ""
echo "→ Launching SmartPDF in the background..."

cd "$PROJECT_DIR"
if command -v setsid >/dev/null 2>&1; then
  # Fully detach from this shell's process group (Linux)
  setsid nohup "$ELECTRON_BIN" "$PROJECT_DIR" >>"$LOG_FILE" 2>&1 &
else
  nohup "$ELECTRON_BIN" "$PROJECT_DIR" >>"$LOG_FILE" 2>&1 &
fi
APP_PID=$!
echo "$APP_PID" > "$PID_FILE"

# ──────────────────────────────────────────────────────────────────────
# Wait for a healthy boot
# ──────────────────────────────────────────────────────────────────────

echo "→ Waiting for startup (timeout ${STARTUP_TIMEOUT}s)..."

healthy=0
crashed=0
ticks=$(( STARTUP_TIMEOUT * 2 ))

# C-style loop: portable and correct even when the bound is 0
for (( i = 0; i < ticks; i++ )); do
  # Hard failures reported by the main process
  if grep -qE "Uncaught Exception|Cannot find module|A JavaScript error occurred" "$LOG_FILE" 2>/dev/null; then
    crashed=1
    break
  fi
  if ! pid_alive "$APP_PID"; then
    crashed=1
    break
  fi
  # All IPC handlers registered → the main process finished booting
  # (grep -c prints "0" yet exits 1 on no match, hence the explicit fallback)
  hits="$(grep -c 'Registered IPC handler' "$LOG_FILE" 2>/dev/null || true)"
  if (( ${hits:-0} >= 5 )); then
    sleep 1
    pid_alive "$APP_PID" && healthy=1
    break
  fi
  sleep 0.5
done

echo ""

if [[ "$healthy" -eq 1 ]]; then
  echo "✓ SmartPDF is running (pid $APP_PID)"
  echo "  log:  $LOG_FILE"
  echo "  stop: ./stop_app.sh"
  if [[ "$DO_TAIL" -eq 1 ]]; then
    echo ""
    echo "→ Following log (Ctrl+C detaches, app keeps running)"
    exec tail -f "$LOG_FILE"
  fi
  exit 0
fi

# ── Failure: explain and clean up ──
echo "✗ SmartPDF failed to start."
echo ""
echo "--- last 25 log lines -------------------------------------------"
tail -25 "$LOG_FILE" 2>/dev/null || echo "(log is empty)"
echo "-----------------------------------------------------------------"
echo ""

if grep -q "Cannot find module" "$LOG_FILE" 2>/dev/null; then
  echo "A dependency is missing. Fix with:"
  echo "    npm install"
elif [[ "$crashed" -eq 1 ]]; then
  echo "The main process exited or threw during startup (see above)."
else
  echo "Startup did not complete within ${STARTUP_TIMEOUT}s."
  echo "It may still be booting — check the log, or raise the timeout:"
  echo "    STARTUP_TIMEOUT=60 ./start_app.sh"
fi

# Don't leave a half-started instance behind
if pid_alive "$APP_PID"; then
  kill "$APP_PID" 2>/dev/null || true
fi
rm -f "$PID_FILE"
exit 1
