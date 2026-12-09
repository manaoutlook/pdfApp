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

// Licensing must ship with every build: the embedded public key is what
// makes an offline licence key verifiable, and the activation window is the
// only way to activate a locked copy. Checked even when dist/ is absent.
function verifyLicensingAssets() {
  const root = path.join(__dirname, '..');

  const required = [
    'main/licensing/public-key.pem',
    'main/licensing/envelope.js',
    'main/licensing/machine-id.js',
    'main/licensing/trial.js',
    'main/licensing/license-token.js',
    'main/licensing/store.js',
    'main/licensing/license-manager.js',
    'main/licensing/activation-window.js',
    'main/ipc-handlers/license-handler.js',
    'renderer/license.html',
    'renderer/license.js',
    'renderer/styles/license.css',
    'build/installer.nsh',
    'scripts/issue-license.js',
    'tests/licensing.test.js',
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(root, rel)));
  record('licensing-assets', missing.length === 0,
    missing.length ? 'missing: ' + missing.join(', ') : `${required.length} files present`);

  // The app can only verify keys if the public key is a real PEM.
  let keyOk = false;
  let keyDetail = 'unreadable';
  try {
    const pem = fs.readFileSync(path.join(root, 'main', 'licensing', 'public-key.pem'), 'utf8');
    keyOk = /-----BEGIN PUBLIC KEY-----/.test(pem) &&
      require('crypto').createPublicKey(pem).asymmetricKeyType === 'ed25519';
    keyDetail = keyOk ? 'Ed25519 public key embedded' : 'not a valid Ed25519 public key';
  } catch (err) {
    keyDetail = 'missing (' + err.code + ')';
  }
  record('licensing-public-key', keyOk, keyDetail);

  // The vendor private key must NEVER be packaged or committed.
  const privateKeyInApp = [
    'main/licensing/license-private.pem',
    'scripts/keys/license-private.pem',
  ].some((rel) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return false;
    return rel.startsWith('main/'); // scripts/keys is vendor-only + gitignored
  });
  record('licensing-private-key-not-shipped', !privateKeyInApp,
    privateKeyInApp ? 'PRIVATE KEY FOUND INSIDE THE APP' : 'no private key under main/');

  // NSIS hook that writes the install anchor (blocks trial resets on Windows).
  let nsisOk = false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    nsisOk = !!(pkg.build && pkg.build.nsis && pkg.build.nsis.include === 'build/installer.nsh') &&
      pkg.build.nsis.deleteAppDataOnUninstall === false;
  } catch (err) {
    nsisOk = false;
  }
  record('licensing-installer-hook', nsisOk,
    nsisOk ? 'nsis.include wired, appdata preserved on uninstall' : 'package.json nsis config missing include/deleteAppDataOnUninstall');
}

// The vendor-only License Studio (tools/license-studio) must never be
// packaged, committed, or copied into a release. It signs licences with the
// private key, so if it leaked, anyone could mint activation keys.
function verifyVendorToolIsolation() {
  const root = path.join(__dirname, '..');
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch (err) {
    pkg = null;
  }

  const files = (pkg && pkg.build && Array.isArray(pkg.build.files)) ? pkg.build.files : [];
  const includesTools = files.some((f) => /^!?tools\//.test(f) && !String(f).startsWith('!'));
  const excludesTools = files.some((f) => String(f).trim() === '!tools/**');
  record('vendor-tool-excluded-from-build', !includesTools && excludesTools,
    includesTools ? 'build.files PACKAGES tools/'
      : excludesTools ? 'build.files excludes tools/**' : 'build.files is missing "!tools/**"');

  let ignored = false;
  try {
    ignored = /^\s*tools\/license-studio\/?\s*$/m.test(
      fs.readFileSync(path.join(root, '.gitignore'), 'utf8')
    );
  } catch (err) {
    ignored = false;
  }
  record('vendor-tool-git-ignored', ignored,
    ignored ? 'tools/license-studio/ is git-ignored' : 'tools/license-studio/ is NOT in .gitignore');

  // If the tool is present on this machine, make sure it is wired to the
  // shared token module rather than carrying a copy of the signing code.
  const toolDir = path.join(root, 'tools', 'license-studio');
  if (fs.existsSync(toolDir)) {
    const core = path.join(toolDir, 'licensing-core.js');
    let wired = false;
    try {
      const src = fs.readFileSync(core, 'utf8');
      wired = /main\/licensing\/license-token/.test(src) || /'license-token'/.test(src);
    } catch (err) {
      wired = false;
    }
    record('vendor-tool-uses-shared-token', wired,
      wired ? 'studio signs with main/licensing/license-token.js'
        : 'studio does not reuse the shared token module');
  }
}

const VENDOR_SENTINELS = ['licensing-core', 'license-studio', 'license-private'];

function findAppAsars(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let ents;
    try { ents = fs.readdirSync(current, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of ents) {
      const p = path.join(current, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules') continue;
        stack.push(p);
      } else if (ent.name === 'app.asar') {
        out.push(p);
      }
    }
  }
  return out;
}

/** Scan every built app for the studio's source or a private key. */
function verifyNoVendorToolInBuild(unpacked) {
  const leaks = [];
  let scanned = 0;

  for (const app of unpacked) {
    for (const asarPath of findAppAsars(app.dir)) {
      scanned += 1;
      let buf;
      try { buf = fs.readFileSync(asarPath); } catch (e) { continue; }
      const text = buf.toString('latin1');
      for (const needle of VENDOR_SENTINELS) {
        if (text.includes(needle)) {
          leaks.push(path.relative(path.join(__dirname, '..'), asarPath) + ' contains "' + needle + '"');
        }
      }
    }
  }

  if (!scanned) {
    record('vendor-tool-not-shipped', true, 'no app.asar found to scan (unpacked builds absent)');
    return;
  }
  record('vendor-tool-not-shipped', leaks.length === 0,
    leaks.length ? 'LEAK: ' + leaks.join('; ') : `${scanned} app.asar file(s) clean`);
}

function main() {
  verifyLicensingAssets();
  verifyVendorToolIsolation();

  if (!fs.existsSync(DIST)) {
    console.log('No dist/ directory — build installers first (npm run dist:all). Nothing else to verify.');
    finish();
    return;
  }
  const entries = fs.readdirSync(DIST, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);

  // Unpacked builds normally sit directly in dist/, but the mac/win/linux build
  // steps park them under dist/.unpacked/ afterwards so Spotlight does not list
  // them as extra "SmartPDF" applications next to the installed one. Look in
  // both locations.
  const unpacked = [];
  for (const root of [DIST, path.join(DIST, '.unpacked')]) {
    if (!fs.existsSync(root)) continue;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) {
        unpacked.push({ name: e.name, dir: path.join(root, e.name) });
      }
    }
  }

  verifyNoVendorToolInBuild(unpacked);

  for (const t of TARGETS) {
    const hit = unpacked.find((u) => t.match(u.name));
    if (!hit) {
      record(t.key, false, `no unpacked build dir found in dist/ (missing target?)`);
      continue;
    }
    const dir = hit.name;
    const nodes = findCanvasNode(hit.dir);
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

  finish();
}

function finish() {
  const passed = results.filter((r) => r.pass).length;
  console.log(`\nPACKAGING: ${passed}/${results.length} checks OK`);
  process.exitCode = passed === results.length ? 0 : 1;
}

main();
