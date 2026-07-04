#!/bin/bash
#
# postbuild-linux.sh — Linux post-build verification and cleanup
#
# This script runs AFTER electron-builder creates the Linux installer (AppImage/deb).
# It verifies the artifacts were created and makes the AppImage executable.
#
# Usage:
#   ./scripts/postbuild-linux.sh                    # auto-detect in dist/
#   ./scripts/postbuild-linux.sh /path/to/dist       # specify dist path
#
# This script is Linux-only and will skip on other platforms.
#

set -euo pipefail

if [[ "$(uname)" != "Linux" ]]; then
  echo "This script is Linux-only. Skipping."
  exit 0
fi

# Determine dist path
if [[ $# -ge 1 ]]; then
  DIST_PATH="$1"
else
  DIST_PATH="$(dirname "$0")/../dist"
fi

# Resolve to absolute path
DIST_PATH="$(cd "$DIST_PATH" 2>/dev/null && pwd || echo "$DIST_PATH")"

echo "=== SmartPDF Linux Post-Build ==="
echo ""

if [[ ! -d "$DIST_PATH" ]]; then
  echo "⚠ Distribution directory not found: $DIST_PATH"
  echo "  Skipping post-build verification."
  exit 0
fi

echo "Distribution directory: $DIST_PATH"
echo ""

# Find AppImage
APPIMAGES=()
while IFS= read -r -d '' f; do
  APPIMAGES+=("$f")
done < <(find "$DIST_PATH" -maxdepth 1 -name "*.AppImage" -type f -print0 2>/dev/null || true)

if [[ ${#APPIMAGES[@]} -eq 0 ]]; then
  echo "⚠ No AppImage found in $DIST_PATH"
else
  for appimg in "${APPIMAGES[@]}"; do
    chmod +x "$appimg" 2>/dev/null || true
    SIZE=$(du -h "$appimg" | cut -f1)
    echo "✓ AppImage: $(basename "$appimg") ($SIZE) — made executable"
  done
fi

# Find .deb packages
DEBS=()
while IFS= read -r -d '' f; do
  DEBS+=("$f")
done < <(find "$DIST_PATH" -maxdepth 1 -name "*.deb" -type f -print0 2>/dev/null || true)

if [[ ${#DEBS[@]} -gt 0 ]]; then
  for deb in "${DEBS[@]}"; do
    SIZE=$(du -h "$deb" | cut -f1)
    echo "✓ Debian package: $(basename "$deb") ($SIZE)"
  done
fi

# Find .rpm packages if any
RPMS=()
while IFS= read -r -d '' f; do
  RPMS+=("$f")
done < <(find "$DIST_PATH" -maxdepth 1 -name "*.rpm" -type f -print0 2>/dev/null || true)

if [[ ${#RPMS[@]} -gt 0 ]]; then
  for rpm in "${RPMS[@]}"; do
    SIZE=$(du -h "$rpm" | cut -f1)
    echo "✓ RPM package: $(basename "$rpm") ($SIZE)"
  done
fi

# Summary
TOTAL=$(find "$DIST_PATH" -maxdepth 1 -type f \( -name "*.AppImage" -o -name "*.deb" -o -name "*.rpm" \) 2>/dev/null | wc -l)
echo ""
if [[ "$TOTAL" -gt 0 ]]; then
  echo "✓ Total Linux artifacts: $TOTAL"
else
  echo "⚠ No Linux artifacts found. The build may have failed."
fi

echo ""
echo "=== Linux Post-Build Complete ==="