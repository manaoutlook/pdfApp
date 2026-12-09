#!/usr/bin/env node
/**
 * Keep build output out of Spotlight.
 *
 * electron-builder leaves an unpacked app bundle in dist/ for every platform
 * (dist/mac-arm64/SmartPDF.app, dist/win-unpacked, …). Spotlight indexes those
 * bundles, so Finder search and Launchpad end up showing several "SmartPDF"
 * entries — the installed app in /Applications plus one per build directory —
 * which is confusing and makes stale icons look like they are still current.
 *
 * Dropping a `.metadata_never_index` file in a directory tells mds to skip that
 * directory entirely. It has to exist *before* the artifacts are written, so
 * this runs as a `pre` step of the dist:* npm scripts.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

const targets = [
  distDir,
  'mac',
  'mac-arm64',
  'mas',
  'mas-arm64',
  'win-unpacked',
  'linux-unpacked',
].map((name) => (name === distDir ? name : path.join(distDir, name)));

let created = 0;
for (const dir of targets) {
  if (!fs.existsSync(dir)) continue;
  const marker = path.join(dir, '.metadata_never_index');
  if (fs.existsSync(marker)) continue;
  fs.writeFileSync(marker, '');
  created += 1;
}

// dist/ itself is created if missing so the wins are kept once the build runs.
if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}
const distMarker = path.join(distDir, '.metadata_never_index');
if (!fs.existsSync(distMarker)) {
  fs.writeFileSync(distMarker, '');
  created += 1;
}

console.log(
  created > 0
    ? `Marked ${created} build folder(s) as never-index in Spotlight.`
    : 'Build folders already excluded from Spotlight.'
);
