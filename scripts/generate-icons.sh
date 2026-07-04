#!/bin/bash
#
# generate-icons.sh — Generate high-resolution app icons for all platforms
#
# Creates:
#   - macOS: logo.icns (multi-resolution with 1024x1024 Retina support)
#   - Windows: logo.ico (multi-resolution 256x256, 48x48, 32x32, 16x16)
#   - Linux: logo.png (1024x1024)
#
# Input: assets/logo2-pdf-shield-red.svg (vector source)
#        assets/logo.png (fallback source)
#
# Output: assets/logo.icns, assets/logo.ico, assets/logo.png
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ASSETS_DIR="$SCRIPT_DIR/../assets"
TEMP_DIR=$(mktemp -d)
trap "rm -rf '$TEMP_DIR'" EXIT

echo "=== SmartPDF Icon Generator ==="
echo ""

SOURCE_SVG="$ASSETS_DIR/logo2-pdf-shield-red.svg"
SOURCE_PNG="$ASSETS_DIR/logo.png"

echo "Source SVG: $SOURCE_SVG"
echo "Source PNG: $SOURCE_PNG"
echo ""

# ---- Step 1: Create high-res master PNG at 1024x1024 ----
echo "--- Creating 1024x1024 master PNG ---"

MASTER_PNG="$TEMP_DIR/master.png"

if command -v rsvg-convert &>/dev/null; then
  rsvg-convert -w 1024 -h 1024 "$SOURCE_SVG" -o "$MASTER_PNG"
  echo "  Rendered SVG at 1024x1024 via rsvg-convert"
elif command -v convert &>/dev/null; then
  convert -background none -size 1024x1024 "$SOURCE_SVG" "$MASTER_PNG"
  echo "  Rendered SVG at 1024x1024 via ImageMagick"
else
  sips -z 1024 1024 "$SOURCE_PNG" --out "$MASTER_PNG" >/dev/null 2>&1
  echo "  Upscaled existing PNG to 1024x1024 via sips"
fi

if [[ ! -f "$MASTER_PNG" || ! -s "$MASTER_PNG" ]]; then
  echo "  ⚠ Failed, falling back to 512x512"
  cp "$SOURCE_PNG" "$MASTER_PNG"
fi

echo "  Master PNG: $(du -h "$MASTER_PNG" | cut -f1)"
echo ""

# ---- Step 2: Update logo.png ----
echo "--- Updating logo.png ---"
cp "$MASTER_PNG" "$SOURCE_PNG"
echo "  ✓ Updated: $(du -h "$SOURCE_PNG" | cut -f1)"
echo ""

# ---- Step 3: Generate .icns (macOS) ----
echo "--- Generating logo.icns (macOS) ---"

ICONSET_DIR="$TEMP_DIR/icon.iconset"
mkdir -p "$ICONSET_DIR"

# Generate all required sizes
for spec in "16:icon_16x16.png" "32:icon_16x16@2x.png" "32:icon_32x32.png" "64:icon_32x32@2x.png" "128:icon_128x128.png" "256:icon_128x128@2x.png" "256:icon_256x256.png" "512:icon_256x256@2x.png" "512:icon_512x512.png" "1024:icon_512x512@2x.png"; do
  size="${spec%%:*}"
  name="${spec##*:}"
  sips -z "$size" "$size" "$MASTER_PNG" --out "$ICONSET_DIR/$name" >/dev/null 2>&1 || true
  echo "  Created: $name (${size}x${size})"
done

ICNS_OUTPUT="$ASSETS_DIR/logo.icns"
rm -f "$ICNS_OUTPUT"
iconutil -c icns "$ICONSET_DIR" -o "$ICNS_OUTPUT" 2>/dev/null || {
  echo "  ⚠ iconutil failed, copying largest PNG as fallback"
  cp "$ICONSET_DIR/icon_512x512@2x.png" "$ICNS_OUTPUT" 2>/dev/null || true
}

if [[ -f "$ICNS_OUTPUT" ]]; then
  echo "  ✓ Updated: $(du -h "$ICNS_OUTPUT" | cut -f1)"
else
  echo "  ⚠ Failed to create .icns"
fi
echo ""

# ---- Step 4: Generate .ico (Windows) ----
echo "--- Generating logo.ico (Windows) ---"

sips -z 256 256 "$MASTER_PNG" --out "$TEMP_DIR/256.png" >/dev/null 2>&1
sips -z 48 48 "$MASTER_PNG" --out "$TEMP_DIR/48.png" >/dev/null 2>&1
sips -z 32 32 "$MASTER_PNG" --out "$TEMP_DIR/32.png" >/dev/null 2>&1
sips -z 16 16 "$MASTER_PNG" --out "$TEMP_DIR/16.png" >/dev/null 2>&1

ICO_OUTPUT="$ASSETS_DIR/logo.ico"
rm -f "$ICO_OUTPUT"

if command -v convert &>/dev/null; then
  convert "$TEMP_DIR/256.png" "$TEMP_DIR/48.png" "$TEMP_DIR/32.png" "$TEMP_DIR/16.png" "$ICO_OUTPUT" 2>/dev/null
  echo "  Created .ico via ImageMagick"
elif command -v python3 &>/dev/null; then
  python3 << 'PYEOF'
import struct, sys, os

def create_ico(output, pngs):
    icons = []
    for p in pngs:
        with open(p, 'rb') as f:
            data = f.read()
        size = int(os.path.splitext(os.path.basename(p))[0])
        icons.append((size, data))
    
    with open(output, 'wb') as f:
        f.write(struct.pack('<HHH', 0, 1, len(icons)))
        offset = 6 + 16 * len(icons)
        for size, data in icons:
            bpp = 32
            f.write(struct.pack('<BBBBHHII', size, size, 0, 0, 1, bpp, len(data), offset))
            offset += len(data)
        for _, data in icons:
            f.write(data)
    print('  Created .ico via Python')

create_ico('$ICO_OUTPUT', ['$TEMP_DIR/256.png', '$TEMP_DIR/48.png', '$TEMP_DIR/32.png', '$TEMP_DIR/16.png'])
PYEOF
  echo "  Created .ico via Python"
else
  cp "$TEMP_DIR/256.png" "$ICO_OUTPUT" 2>/dev/null || true
  echo "  Fallback: single-size .ico"
fi

if [[ -f "$ICO_OUTPUT" ]]; then
  echo "  ✓ Updated: $(du -h "$ICO_OUTPUT" | cut -f1)"
else
  echo "  ⚠ Failed to create .ico"
fi
echo ""

# ---- Done ----
echo "=== Icon Generation Complete ==="
echo ""
ls -lh "$ASSETS_DIR/logo.icns" "$ASSETS_DIR/logo.png" "$ASSETS_DIR/logo.ico"
echo ""
echo "Next: Run 'npm run dist:mac' to rebuild with new icons"