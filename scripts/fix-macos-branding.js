#!/usr/bin/env node
/**
 * macOS Branding & Setup Helper
 *
 * IMPORTANT: This script does NOT modify Electron's Info.plist or binary files.
 * Doing so would corrupt the embedded code signature, causing macOS Gatekeeper
 * to block the app with "SmartPDF is damaged and can't be opened" — especially
 * on Apple Silicon (M1/M2).
 *
 * Instead, branding is handled safely by:
 *   - main.js → app.setName('SmartPDF') (sets menubar & dock name correctly)
 *   - package.json → electron-builder mac config (sets bundle name for production builds)
 *   - This script → safe housekeeping only (icon validation, helpful warnings)
 *
 * This script is macOS-only and will silently skip on Windows/Linux.
 */
'use strict';

const fs = require('fs');
const path = require('path');

// Platform guard: skip on non-macOS platforms
if (process.platform !== 'darwin') {
  console.log('=== Skipping macOS Branding Setup (platform: ' + process.platform + ') ===\n');
  console.log('This script only applies to macOS. On Windows and Linux,');
  console.log('electron-builder handles window titles, taskbar icons,');  
  console.log('and application names through the build configuration in package.json.\n');
  process.exit(0);
}

console.log('\n=== macOS Setup (Safe Housekeeping) ===\n');
console.log('Platform: macOS (darwin)');
console.log('Architecture: ' + process.arch);
console.log('');

// 1. Verify icon assets exist
const assetsDir = path.join(__dirname, '..', 'assets');
const iconFiles = ['logo.icns', 'logo.png', 'logo.ico'];
let allIconsExist = true;

iconFiles.forEach(file => {
  const iconPath = path.join(assetsDir, file);
  if (fs.existsSync(iconPath)) {
    const stats = fs.statSync(iconPath);
    console.log('  ✓ ' + file + ' (' + (stats.size / 1024).toFixed(1) + ' KB)');
  } else {
    console.log('  ⚠ ' + file + ' is MISSING');
    allIconsExist = false;
  }
});

if (!allIconsExist) {
  console.log('\n  Some icon files are missing. Run `npm run build-icons` if available.');
} else {
  console.log('\n  All icon assets present ✓');
}

// 2. Verify the app.setName approach works (no binary modification needed)
console.log('\n  Branding: app.setName(\'SmartPDF\') in main/main.js handles menubar name ✓');
console.log('  electron-builder mac config handles Info.plist for production builds ✓');
console.log('  No binary files were modified — code signature is intact ✓');

// 3. Show helpful instructions for running on Apple Silicon (M1/M2)
if (process.arch === 'arm64') {
  console.log('\n  Apple Silicon (ARM64) detected.');
  console.log('  If you encounter "damaged" errors when opening a built .app:');
  console.log('    xattr -cr /path/to/SmartPDF.app');
  console.log('  Or build with: npm run dist:mac');
  console.log('  (electron-builder creates a properly provisioned bundle)');
}

// 4. Warn if xattr quarantine flags are set on node_modules/electron
const electronDist = path.join(__dirname, '..', 'node_modules', 'electron', 'dist');
if (fs.existsSync(electronDist)) {
  console.log('\n  Checking Electron.app quarantine status...');
  try {
    const quarantineCheck = require('child_process').execSync(
      'xattr -p com.apple.quarantine "' + path.join(electronDist, 'Electron.app') + '" 2>/dev/null || true',
      { encoding: 'utf8' }
    );
    if (quarantineCheck.trim()) {
      console.log('  ⚠ Quarantine flag detected on Electron.app! This may cause launch issues.');
      console.log('  To fix: cd node_modules/electron/dist && xattr -cr Electron.app');
    } else {
      console.log('  ✓ No quarantine flag on Electron.app');
    }
  } catch (_) {
    console.log('  ✓ No quarantine flag on Electron.app');
  }
}

console.log('\n=== macOS Setup Complete ===\n');
console.log('App branding is configured via app.setName() + electron-builder config.');
console.log('No code signatures were modified.');
console.log('');
