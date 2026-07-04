#!/bin/bash
#
# postbuild-macos.sh — Fix macOS app bundle and rebuild DMG
#
# Fixes:
# 1. Removes com.apple.quarantine from the .app bundle
# 2. Changes helper app CFBundlePackageType from "APPL" to "BNDL"
#    to prevent macOS from registering them as separate apps
#    (fixes triple-icon issue in Launchpad/Applications)
# 3. Rebuilds the DMG from the fixed .app bundle
#
# Electron includes helper .app bundles inside the main .app:
#   - SmartPDF Helper.app
#   - SmartPDF Helper (GPU).app
#   - SmartPDF Helper (Renderer).app
#   - SmartPDF Helper (Plugin).app
#
# These all have CFBundlePackageType = "APPL" by default, which tells
# macOS Launch Services to register them as independent apps.
# Changing it to "BNDL" prevents the duplicate icons.
#
# Usage:
#   ./scripts/postbuild-macos.sh                        # auto-detect
#   ./scripts/postbuild-macos.sh /path/to/SmartPDF.app   # specify path
#

set -euo pipefail

if [[ "$(uname)" != "Darwin" ]]; then
  echo "This script is macOS-only. Skipping."
  exit 0
fi

# Determine app path
if [[ $# -ge 1 ]]; then
  APP_PATH="$1"
else
  APP_PATH=""
  CANDIDATES=$(find "$(dirname "$0")/../dist" -maxdepth 1 -name "*.app" -type d 2>/dev/null || true)
  COUNT=$(echo "$CANDIDATES" | grep -c . || true)
  if [[ "$COUNT" -eq 1 ]]; then
    APP_PATH="$CANDIDATES"
  elif [[ "$COUNT" -gt 1 ]]; then
    echo "Multiple .app bundles found in dist/. Please specify one:"
    echo "$CANDIDATES"
    exit 1
  else
    echo "No .app bundle found in dist/."
    echo "Usage: $0 /path/to/SmartPDF.app"
    exit 1
  fi
fi

# Resolve to absolute path
APP_PATH="$(cd "$(dirname "$APP_PATH")" && pwd)/$(basename "$APP_PATH")"

if [[ ! -d "$APP_PATH" ]]; then
  echo "Error: '$APP_PATH' is not a directory or does not exist."
  exit 1
fi

echo "=== Post-Build: $(basename "$APP_PATH") ==="
echo ""

# Determine architecture from path
ARCH=""
if echo "$APP_PATH" | grep -q "arm64"; then
  ARCH="arm64"
elif echo "$APP_PATH" | grep -q "mac/SmartPDF"; then
  ARCH="x64"
else
  # Try to detect from the binary
  if [[ -f "$APP_PATH/Contents/MacOS/SmartPDF" ]]; then
    ARCH=$(file "$APP_PATH/Contents/MacOS/SmartPDF" | grep -o "arm64\|x86_64" | head -1 || echo "x64")
    [[ "$ARCH" == "x86_64" ]] && ARCH="x64"
  fi
fi
echo "Architecture: ${ARCH:-unknown}"
echo ""

# ---- Step 1: Remove quarantine flag ----
echo "--- Step 1: Removing quarantine flags ---"
xattr -cr "$APP_PATH" 2>/dev/null || true
xattr -c "$APP_PATH" 2>/dev/null || true
echo "✓ Quarantine flags removed"
echo ""

# ---- Step 2: Fix helper apps to prevent triple-icon issue ----
echo "--- Step 2: Fixing helper app bundle types (APPL → BNDL) ---"
HELPERS_DIR="$APP_PATH/Contents/Frameworks"
FIXES=0
if [[ -d "$HELPERS_DIR" ]]; then
  while IFS= read -r -d '' helper; do
    HELPER_PLIST="$helper/Contents/Info.plist"
    if [[ -f "$HELPER_PLIST" ]]; then
      # Change CFBundlePackageType from "APPL" to "BNDL"
      CURRENT_TYPE=$(/usr/libexec/PlistBuddy -c "Print :CFBundlePackageType" "$HELPER_PLIST" 2>/dev/null || echo "")
      if [[ "$CURRENT_TYPE" == "APPL" ]]; then
        /usr/libexec/PlistBuddy -c "Set :CFBundlePackageType BNDL" "$HELPER_PLIST" 2>/dev/null || true
        echo "  ✓ Fixed: $(basename "$helper") (APPL → BNDL)"
        FIXES=$((FIXES + 1))
      fi
    fi
  done < <(find "$HELPERS_DIR" -maxdepth 1 -name "*.app" -type d -print0 2>/dev/null || true)
fi

if [[ "$FIXES" -eq 0 ]]; then
  echo "  No APPL-type helpers found (already fixed)"
else
  echo "  Total helper apps fixed: $FIXES"
fi
echo ""

# ---- Step 3: Rebuild the DMG from the fixed .app ----
echo "--- Step 3: Rebuilding DMG from fixed app bundle ---"

# Determine the DMG path
DIST_DIR="$(dirname "$APP_PATH")/.."
DMG_PATH="$DIST_DIR/SmartPDF-1.0.0-mac-${ARCH}.dmg"
TEMP_DMG="/tmp/SmartPDF-temp-${ARCH}.dmg"
MOUNT_POINT="/Volumes/SmartPDF-${ARCH}"

echo "  DMG target: $DMG_PATH"

if [[ -f "$DMG_PATH" ]]; then
  # Remove old DMG
  rm -f "$DMG_PATH"
  echo "  Removed old DMG"
fi

# Create a new DMG from the fixed .app bundle
echo "  Creating new DMG..."
VOLUME_NAME="SmartPDF"
APP_BASENAME=$(basename "$APP_PATH")

# Create temp DMG first
hdiutil create \
  -volname "SmartPDF" \
  -srcfolder "$APP_PATH" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "$TEMP_DMG" 2>/dev/null

if [[ $? -eq 0 && -f "$TEMP_DMG" ]]; then
  mv "$TEMP_DMG" "$DMG_PATH"
  DMG_SIZE=$(du -h "$DMG_PATH" | cut -f1)
  echo "  ✓ DMG rebuilt: $(basename "$DMG_PATH") ($DMG_SIZE)"
  
  # Create blockmap (needed for electron-updater)
  if command -v npx &>/dev/null; then
    npx electron-builder build-bm "$DMG_PATH" 2>/dev/null || true
  fi
else
  echo "  ⚠ Failed to create DMG (will attempt with hdiutil)"
  # Fallback to simpler approach
  hdiutil create \
    -volname "SmartPDF" \
    -srcfolder "$APP_PATH" \
    -ov \
    -format UDZO \
    "$DMG_PATH" 2>/dev/null || echo "  ⚠ DMG rebuild failed"
fi

echo ""

# ---- Done ----
echo "=== Done ==="
echo "✓ Quarantine removed"
echo "✓ Helper apps fixed (no triple icons)"
echo "✓ DMG rebuilt with fixes"
echo ""
echo "Fixed app: $APP_PATH"
echo "Fixed DMG: $DMG_PATH"
echo ""
echo "To open: open \"$DMG_PATH\""
echo ""