#!/bin/bash
#
# build-all.sh — Cross-platform SmartPDF build script
#
# Builds SmartPDF installers for all platforms:
#   - Windows: NSIS installer (.exe)
#   - macOS:   DMG disk image (.dmg) for x64 + arm64
#   - Linux:   AppImage + .deb package
#
# Usage:
#   ./scripts/build-all.sh              # build all platforms
#   ./scripts/build-all.sh mac          # build only macOS
#   ./scripts/build-all.sh win          # build only Windows
#   ./scripts/build-all.sh linux        # build only Linux
#   ./scripts/build-all.sh current      # build only current platform
#
# Environment variables:
#   GH_TOKEN=<token>    GitHub token for electron-builder (code signing)
#   CSC_LINK=<path>     Certificate path for macOS signing
#   CSC_KEY_PASSWORD=<pw> Certificate password
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

cd "$PROJECT_DIR"

echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║              SmartPDF — Cross-Platform Build                ║"
echo "╚══════════════════════════════════════════════════════════════╝"
echo ""
echo "Project: $PROJECT_DIR"
echo "Node:    $(node -v)"
echo "NPM:     $(npm -v)"
echo "Platform: $(uname -s) $(uname -m)"
echo ""

# Detect platform
OS="$(uname -s)"
ARCH="$(uname -m)"

# Parse target
TARGET="${1:-all}"

# Pre-flight checks
echo "=== Pre-flight Checks ==="
echo ""

# Check node_modules
if [[ ! -d "node_modules" ]]; then
  echo "→ Installing dependencies..."
  npm install
else
  echo "✓ node_modules exists"
fi

# Check electron-builder
if ! npx electron-builder --version &>/dev/null; then
  echo "⚠ electron-builder not found. Running npm install..."
  npm install
fi
echo ""
echo "✓ electron-builder: $(npx electron-builder --version 2>/dev/null || echo 'installed')"

# Keep dist/ out of Spotlight so the unpacked build bundles don't show up as
# extra "SmartPDF" entries next to the installed app in Finder search/Launchpad.
node "$SCRIPT_DIR/mark-build-output-unindexed.js"

# Check icon assets
for icon in assets/logo.icns assets/logo.ico assets/logo.png; do
  if [[ -f "$icon" ]]; then
    echo "✓ $icon"
  else
    echo "⚠ MISSING: $icon"
  fi
done

echo ""

# Build functions
build_mac() {
  echo "═══════════════════════════════════════════════"
  echo " Building for macOS (x64 + arm64)..."
  echo "═══════════════════════════════════════════════"
  echo ""
  npx electron-builder --mac
  echo ""
  # Run post-build script (removes quarantine flags)
  if [[ -f "$SCRIPT_DIR/postbuild-macos.sh" ]]; then
    bash "$SCRIPT_DIR/postbuild-macos.sh"
  fi
  # Move the unpacked .app bundles out of Spotlight's way (see park-unpacked.js)
  node "$SCRIPT_DIR/park-unpacked.js" mac-arm64 mac
  echo "✓ macOS build complete"
  echo ""
}

build_win() {
  echo "═══════════════════════════════════════════════"
  echo " Building for Windows (x64)..."
  echo "═══════════════════════════════════════════════"
  echo ""
  npx electron-builder --win
  echo ""
  node "$SCRIPT_DIR/park-unpacked.js" win-unpacked
  echo "✓ Windows build complete"
  echo "  Installer location: dist/"
  echo ""
}

build_linux() {
  echo "═══════════════════════════════════════════════"
  echo " Building for Linux (x64)..."
  echo "═══════════════════════════════════════════════"
  echo ""
  npx electron-builder --linux
  echo ""
  if [[ -f "$SCRIPT_DIR/postbuild-linux.sh" ]]; then
    bash "$SCRIPT_DIR/postbuild-linux.sh"
  fi
  node "$SCRIPT_DIR/park-unpacked.js" linux-unpacked
  echo "✓ Linux build complete"
  echo ""
}

build_current() {
  case "$OS" in
    Darwin)
      build_mac
      ;;
    Linux)
      build_linux
      ;;
    MINGW*|MSYS*|CYGWIN*)
      build_win
      ;;
    *)
      echo "⚠ Unknown platform: $OS"
      echo "  Building all targets instead..."
      build_all
      ;;
  esac
}

build_all() {
  case "$OS" in
    Darwin)
      build_mac
      build_linux
      # Cross-compile for Windows is possible but requires wine
      echo "⚠ Windows build skipped on macOS (requires cross-compilation setup)"
      echo "  To build for Windows, run on a Windows machine or use CI."
      ;;
    Linux)
      build_linux
      echo "⚠ macOS build skipped on Linux (requires macOS)"
      echo "⚠ Windows build skipped on Linux (requires Windows)"
      ;;
    MINGW*|MSYS*|CYGWIN*)
      build_win
      echo "⚠ macOS build skipped on Windows (requires macOS)"
      echo "⚠ Linux build skipped on Windows (requires Linux or WSL)"
      ;;
  esac
}

# Execute build
case "$TARGET" in
  all)
    build_all
    ;;
  mac|macos|darwin)
    build_mac
    ;;
  win|windows|win32)
    build_win
    ;;
  linux|ubuntu|debian)
    build_linux
    ;;
  current|native)
    build_current
    ;;
  *)
    echo "Unknown target: $TARGET"
    echo "Usage: $0 [all|mac|win|linux|current]"
    exit 1
    ;;
esac

echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║              Build Complete!                                ║"
echo "╚══════════════════════════════════════════════════════════════╝"
echo ""
echo "Output directory: $PROJECT_DIR/dist/"
echo ""

# List artifacts
if [[ -d "$PROJECT_DIR/dist" ]]; then
  echo "Artifacts:"
  ls -lh "$PROJECT_DIR/dist/" 2>/dev/null || echo "  (empty)"
fi
echo ""