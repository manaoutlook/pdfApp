#!/usr/bin/env node
/**
 * Move electron-builder's unpacked output out of Spotlight's view.
 *
 * `electron-builder --mac --dir` leaves `dist/mac-arm64/SmartPDF.app` behind.
 * Spotlight indexes every .app bundle it can see, so each mac build adds
 * another "SmartPDF" hit to Finder search / Launchpad next to the real one in
 * /Applications — and those leftovers keep whatever icon was baked at build
 * time, which makes a fixed icon look broken.
 *
 * A `.metadata_never_index` marker inside `dist/` does not help: electron-builder
 * recreates the platform folder (dropping the marker) and the bundle is indexed
 * immediately. The one thing mds reliably ignores is a dot-directory, so the
 * unpacked folders are parked under `dist/.unpacked/` once the build is done.
 *
 * Usage: node scripts/park-unpacked.js [dirNames...]
 *        (no args → park every platform dir currently present in dist/)
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const parkedDir = path.join(distDir, '.unpacked');

const PLATFORM_DIRS = ['mac', 'mac-arm64', 'mas', 'mas-arm64', 'win-unpacked', 'linux-unpacked'];

if (!fs.existsSync(distDir)) {
  console.log('No dist/ directory — nothing to park.');
  process.exit(0);
}

const requested = process.argv.slice(2);
const candidates = requested.length ? requested : PLATFORM_DIRS;

const moved = [];
for (const name of candidates) {
  const from = path.join(distDir, name);
  if (!fs.existsSync(from)) continue;
  fs.mkdirSync(parkedDir, { recursive: true });
  const to = path.join(parkedDir, name);
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(from, to);
  moved.push(name);
}

if (!moved.length) {
  console.log('No unpacked build folders to park.');
} else {
  // Keep the parent folder itself ignored too, belt and braces.
  fs.writeFileSync(path.join(parkedDir, '.metadata_never_index'), '');
  console.log(`Parked out of Spotlight: ${moved.join(', ')} → dist/.unpacked/`);
}
