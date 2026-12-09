#!/bin/bash
#
# stop_app.sh — Stop SmartPDF instances started from this checkout
#
# Stops the app launched by ./start_app.sh (tracked via .run/app.pid) and also
# sweeps any stray Electron processes that belong to this checkout, e.g. one
# started manually with `npm start`.
#
# Stop sequence: SIGTERM (graceful) → wait STOP_TIMEOUT seconds → SIGKILL.
#
# Usage:
#   ./stop_app.sh            # graceful stop
#   ./stop_app.sh --force    # SIGKILL immediately
#   ./stop_app.sh --status   # only report, change nothing
#   ./stop_app.sh --quiet    # minimal output (used by start_app.sh --restart)
#   ./stop_app.sh --help
#
# Environment:
#   STOP_TIMEOUT=10   seconds to wait after SIGTERM before escalating to SIGKILL
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"

RUN_DIR="$PROJECT_DIR/.run"
PID_FILE="$RUN_DIR/app.pid"
LOG_FILE="$RUN_DIR/app.log"
STOP_TIMEOUT="${STOP_TIMEOUT:-10}"
[[ "$STOP_TIMEOUT" =~ ^[0-9]+$ ]] || STOP_TIMEOUT=10

FORCE=0
QUIET=0
STATUS_ONLY=0

# ──────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────

usage() {
  sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

say() {
  [[ "$QUIET" -eq 1 ]] || echo "$@"
}

pid_alive() {
  [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null
}

# Electron processes belonging to this checkout: the dev binary
# (node_modules/electron/dist) and/or a packaged build in dist/.
app_pids() {
  {
    pgrep -f "$PROJECT_DIR/node_modules/electron/dist" 2>/dev/null || true
    [[ -d "$PROJECT_DIR/dist" ]] && pgrep -f "$PROJECT_DIR/dist/.*SmartPDF" 2>/dev/null || true
  } | sort -un
}

tracked_pid() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  pid_alive "$pid" || return 1
  echo "$pid"
}

# ──────────────────────────────────────────────────────────────────────
# Argument parsing
# ──────────────────────────────────────────────────────────────────────

while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--force)  FORCE=1 ;;
    -q|--quiet)  QUIET=1 ;;
    -s|--status) STATUS_ONLY=1 ;;
    -h|--help)   usage ;;
    *)
      echo "Unknown option: $1"
      echo "Run ./stop_app.sh --help for usage."
      exit 1
      ;;
  esac
  shift
done

# ──────────────────────────────────────────────────────────────────────
# Status only
# ──────────────────────────────────────────────────────────────────────

if [[ "$STATUS_ONLY" -eq 1 ]]; then
  pid="$(tracked_pid || true)"
  if [[ -n "$pid" ]]; then
    echo "✓ SmartPDF is running (pid $pid, tracked)"
    [[ -f "$LOG_FILE" ]] && echo "  log: $LOG_FILE"
    exit 0
  fi
  pids="$(app_pids)"
  if [[ -n "$pids" ]]; then
    echo "⚠ SmartPDF is running but untracked (no valid $PID_FILE):"
    echo "$pids" | sed 's/^/    pid /'
    exit 0
  fi
  echo "✗ SmartPDF is not running"
  exit 1
fi

[[ "$QUIET" -eq 1 ]] || echo ""
[[ "$QUIET" -eq 1 ]] || echo "=== Stopping SmartPDF ==="

# ──────────────────────────────────────────────────────────────────────
# Collect targets
# ──────────────────────────────────────────────────────────────────────

TARGETS="$({ tracked_pid || true; app_pids; } | sort -un | tr '\n' ' ')"
TARGETS="${TARGETS% }"

if [[ -z "$TARGETS" ]]; then
  say "• SmartPDF is not running — nothing to stop."
  rm -f "$PID_FILE"
  say ""
  exit 0
fi

say "→ Found $(echo "$TARGETS" | wc -w | tr -d ' ') process(es): $TARGETS"

# ──────────────────────────────────────────────────────────────────────
# Terminate
# ──────────────────────────────────────────────────────────────────────

if [[ "$FORCE" -eq 1 ]]; then
  say "→ Sending SIGKILL (--force)..."
  # shellcheck disable=SC2086
  kill -9 $TARGETS 2>/dev/null || true
else
  say "→ Sending SIGTERM (graceful)..."
  # shellcheck disable=SC2086
  kill -TERM $TARGETS 2>/dev/null || true

  say "→ Waiting up to ${STOP_TIMEOUT}s for exit..."
  remaining=""
  # C-style loop: portable and correct even when the bound is 0
  for (( i = 0; i < STOP_TIMEOUT; i++ )); do
    remaining=""
    for pid in $TARGETS; do
      pid_alive "$pid" && remaining="$remaining $pid"
    done
    [[ -z "${remaining// /}" ]] && break
    sleep 1
  done

  if [[ -n "${remaining// /}" ]]; then
    say "⚠ Still alive after ${STOP_TIMEOUT}s:$remaining — escalating to SIGKILL"
    # shellcheck disable=SC2086
    kill -9 $remaining 2>/dev/null || true
    sleep 1
  fi
fi

# ──────────────────────────────────────────────────────────────────────
# Final sweep + verification
# ──────────────────────────────────────────────────────────────────────

leftover="$(app_pids)"
if [[ -n "$leftover" ]]; then
  say "⚠ Sweeping remaining processes: $(echo "$leftover" | tr '\n' ' ')"
  # shellcheck disable=SC2086
  kill -9 $leftover 2>/dev/null || true
  sleep 1
fi

rm -f "$PID_FILE"

if [[ -n "$(app_pids)" ]]; then
  echo "✗ Some SmartPDF processes could not be stopped:"
  app_pids | sed 's/^/    pid /'
  echo "  Try: kill -9 <pid>"
  exit 1
fi

say "✓ SmartPDF stopped."
[[ "$QUIET" -eq 1 ]] && exit 0
if [[ -f "$LOG_FILE" ]]; then
  # Chromium prints rendezvous/network "parent died?" noise on teardown — not
  # interesting, so keep only meaningful lines.
  meaningful="$(grep -vE 'ERROR:(content|base|gpu|media)/|MachPortRendezvous|No rendezvous client' "$LOG_FILE" | tail -5 || true)"
  if [[ -n "$meaningful" ]]; then
    echo ""
    echo "Last log lines ($LOG_FILE):"
    echo "$meaningful" | sed 's/^/  /'
  fi
fi
echo ""
exit 0
