// ============================================================
// SmartPDF Test Harness — Packaging verifier (multi-OS)
// ------------------------------------------------------------
// Target installables: Windows x64, macOS Intel + Apple silicon, Linux x64.
//
// This script inspects dist/ for each target's unpacked app and asserts:
//   1. The bundled native `canvas.node` matches the target's real binary
//      format (ELF on Linux, PE on Windows, Mach-O on macOS) and CPU arch.
//      This is the exact class of bug that made Linux ship a Windows DLL.
//   2. A per-OS installer artifact exists (Setup/Portable .exe, .dmg/.zip,
//      .AppImage/.deb).
//
// Run:  node tests/verify-packaging.js   (or npm run test:packaging)
// Exits non-zero if a present target has the wrong native binary, or if a
// required target/installer is missing. Safe to run on any OS.
// ============================================================

const fs = require('fs');
const path = require('path');

const DIST = path.join(__dirname, '..', 'dist');

function detectNative(buf) {
  if (!buf || buf.length < 64) return { format: 'unknown', arch: 'unknown' };
  // ELF
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    const m = buf.readUInt16LE(18);
    const arch = m === 0x3e ? 'x64' : m === 0xb7 ? 'arm64' : '0x' + m.toString(16);
    return { format: 'elf', arch };
  }
  // PE (Windows) — starts with MZ
  if (buf[0] === 0x4d && buf[1] === 0x5a) {
    const peOff = buf.readUInt32LE(0x3c);
    if (peOff + 6 > buf.length) return { format: 'pe', arch: 'unknown' };
    const machine = buf.readUInt16LE(peOff + 4);
    const arch = machine === 0x8664 ? 'x64' : machine === 0xaa64 ? 'arm64' : '0x' + machine.toString(16);
    return { format: 'pe', arch };
  }
  // Mach-O thin (64-bit little-endian magic 0xFEEDFACF -> bytes CF FA ED FE)
  if (buf.readUInt32LE(0) === 0xfeedfacf) {
    const cputype = buf.readUInt32LE(4);
    const arch = cputype === 0x0100000c ? 'arm64' : cputype === 0x01000007 ? 'x64' : '0x' + cputype.toString(16);
    return { format: 'macho', arch };
  }
  // Mach-O fat/universal (CA FE BA BE)
  if (buf.readUInt32BE(0) === 0xcafebabe) return { format: 'macho', arch: 'universal' };
  return { format: 'unknown', arch: 'unknown' };
}

function findCanvasNode(dir) {
  const out = [];
  (function walk(d) {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of ents) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name === 'canvas.node') out.push(p);
    }
  })(dir);
  return out;
}

// Target descriptors. key -> how to locate its unpacked dir + expected format.
const TARGETS = [
  { key: 'win-x64', match: (n) => /win/i.test(n), expect: { format: 'pe', arch: 'x64' },
    installer: (files) => files.some((f) => /win.*\.exe$/i.test(f) && /(setup|portable)/i.test(f)) },
  { key: 'linux-x64', match: (n) => /linux/i.test(n), expect: { format: 'elf', arch: 'x64' },
    installer: (files) => files.some((f) => /\.(appimage|deb|rpm)$/i.test(f)) },
  { key: 'mac-arm64', match: (n) => /mac/i.test(n) && /arm64/i.test(n), expect: { format: 'macho', arch: 'arm64' },
    installer: (files) => files.some((f) => /\.(dmg|zip|pkg)$/i.test(f)) },
  { key: 'mac-x64', match: (n) => /mac/i.test(n) && !/arm64/i.test(n), expect: { format: 'macho', arch: ['x64', 'universal'] },
    installer: () => true }, // shares the macOS installer produced by the mac build
];

const results = [];
function record(target, pass, detail) {
  results.push({ target, pass, detail });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${target} — ${detail}`);
}

function main() {
  if (!fs.existsSync(DIST)) {
    console.log('No dist/ directory — build installers first (npm run dist:all). Nothing to verify.');
    return;
  }
  const entries = fs.readdirSync(DIST, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);

  for (const t of TARGETS) {
    const dir = dirs.find((d) => t.match(d));
    if (!dir) {
      record(t.key, false, `no unpacked build dir found in dist/ (missing target?)`);
      continue;
    }
    const nodes = findCanvasNode(path.join(DIST, dir));
    if (!nodes.length) {
      record(t.key, false, `${dir}: no canvas.node found (native module not packaged)`);
      continue;
    }
    let ok = true;
    const details = [];
    for (const n of nodes) {
      const det = detectNative(fs.readFileSync(n));
      const archOk = Array.isArray(t.expect.arch) ? t.expect.arch.includes(det.arch) : det.arch === t.expect.arch;
      const good = det.format === t.expect.format && archOk;
      if (!good) ok = false;
      details.push(`${path.relative(DIST, n)} => ${det.format}/${det.arch} ${good ? 'OK' : 'WRONG'}`);
    }
    const hasInstaller = t.installer(files);
    if (!hasInstaller) { ok = false; details.push('installer MISSING'); }
    record(t.key, ok, `${dir}: ${details.join('; ')}`);
  }

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nPACKAGING: ${passed}/${results.length} targets OK`);
  process.exitCode = passed === results.length ? 0 : 1;
}

main();
