// ============================================================
// SmartPDF - Licensing unit tests (plain Node, no Electron)
// ------------------------------------------------------------
// Run with:  npm run test:licensing
//         or node tests/licensing.test.js
//
// Covers:
//   * envelope seal/open + tamper detection
//   * trial date maths + clock-rollback detection
//   * reinstall / delete-AppData resistance (earliest firstRun wins)
//   * licence token issue/verify, machine binding, expiry
// ============================================================
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { sealEnvelope, openEnvelope, canonicalize } = require('../main/licensing/envelope');
const {
  DAY_MS,
  computeTrial,
  detectClockRollback,
  computeLicenseRemaining,
} = require('../main/licensing/trial');
const {
  createLicenseToken,
  verifyLicenseToken,
  parseLicenseToken,
  normalizeLicenseKey,
} = require('../main/licensing/license-token');
const { createFileStore } = require('../main/licensing/store');
const { LicenseManager, DEFAULT_TRIAL_DAYS } = require('../main/licensing/license-manager');

// ------------------------------------------------------------
// Shared fixtures
// ------------------------------------------------------------

// A throw-away signing keypair so the tests never touch the real
// vendor key in scripts/keys (which is gitignored).
const keypair = crypto.generateKeyPairSync('ed25519');
const PUBLIC_PEM = keypair.publicKey.export({ type: 'spki', format: 'pem' });
const PRIVATE_PEM = keypair.privateKey.export({ type: 'pkcs8', format: 'pem' });

const MACHINE = 'SPDF-TEST-MACHINE-0001';
const OTHER_MACHINE = 'SPDF-TEST-MACHINE-9999';
const APP_VERSION = '1.0.0';

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpdf-lic-'));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (err) {
      /* best effort */
    }
  });
  return root;
}

function storePaths(root) {
  return {
    userData: path.join(root, 'userData', 'entitlement.dat'),
    shared: path.join(root, 'shared', 'entitlement.dat'),
  };
}

function makeStores(root, which = ['user-data', 'shared']) {
  const p = storePaths(root);
  const all = [
    { name: 'user-data', path: p.userData },
    { name: 'shared', path: p.shared },
  ];
  return all
    .filter(s => which.includes(s.name))
    .map(s => createFileStore(s.path, s.name));
}

/**
 * Build a LicenseManager wired to temp dirs and a fake clock.
 * `nowMs` is the wall clock the app believes it is.
 */
function makeManager(root, nowMs, overrides = {}) {
  return new LicenseManager({
    dataDir: path.join(root, 'userData'),
    stores: overrides.stores || makeStores(root),
    anchorPaths: [],
    platform: overrides.platform || 'linux',
    homeDir: root,
    env: {},
    machineId: overrides.machineId || MACHINE,
    now: () => nowMs,
    publicKeyPem: PUBLIC_PEM,
    appVersion: APP_VERSION,
  });
}

function issueKey(overrides = {}) {
  return createLicenseToken(
    Object.assign(
      {
        v: 1,
        lid: 'INV-1001',
        cus: 'Test Customer',
        eml: 'test@example.com',
        ed: 'Pro',
        iat: Date.now(),
        exp: null,
        mid: '*',
      },
      overrides
    ),
    PRIVATE_PEM
  );
}

// ------------------------------------------------------------
// Envelope
// ------------------------------------------------------------
test('envelope: seals and opens a payload round-trip', () => {
  const payload = { v: 1, firstRun: 1700000000000, maxSeen: 1700000000000, licenseKey: null };
  const sealed = sealEnvelope(payload);
  assert.match(sealed, /^SMARTPDF-ENTITLEMENT-1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  const opened = openEnvelope(sealed);
  assert.strictEqual(opened.ok, true);
  assert.deepStrictEqual(opened.payload, payload);
});

test('envelope: canonical JSON is key-order independent', () => {
  assert.strictEqual(
    canonicalize({ b: 2, a: 1, nested: { y: 1, x: 2 } }),
    canonicalize({ nested: { x: 2, y: 1 }, a: 1, b: 2 })
  );
});

test('envelope: rejects an edited payload', () => {
  const sealed = sealEnvelope({ v: 1, firstRun: 1000, maxSeen: 1000, licenseKey: null });
  const [magic, body, sig] = sealed.split('.');
  const edited = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  edited.firstRun = Date.now(); // pretend the trial just started
  const forgedBody = Buffer.from(JSON.stringify(edited), 'utf8').toString('base64url');

  const opened = openEnvelope(magic + '.' + forgedBody + '.' + sig);
  assert.strictEqual(opened.ok, false);
  assert.strictEqual(opened.reason, 'bad-signature');
});

test('envelope: rejects garbage, empty and truncated records', () => {
  assert.strictEqual(openEnvelope('').reason, 'empty');
  assert.strictEqual(openEnvelope(null).reason, 'empty');
  assert.strictEqual(openEnvelope('not-a-record').reason, 'malformed');
  assert.strictEqual(openEnvelope('SMARTPDF-ENTITLEMENT-1.AAAA').reason, 'malformed');
});

// ------------------------------------------------------------
// Trial maths
// ------------------------------------------------------------
test('trial: starts at 30 days and counts down', () => {
  const start = 1_700_000_000_000;
  const day0 = computeTrial({ firstRunMs: start, nowMs: start, trialDays: 30 });
  assert.strictEqual(day0.daysLeft, 30);
  assert.strictEqual(day0.daysUsed, 0);
  assert.strictEqual(day0.expired, false);
  assert.strictEqual(day0.expiresAtMs, start + 30 * DAY_MS);

  const day29 = computeTrial({ firstRunMs: start, nowMs: start + 29 * DAY_MS, trialDays: 30 });
  assert.strictEqual(day29.daysLeft, 1);
  assert.strictEqual(day29.expired, false);

  const day30 = computeTrial({ firstRunMs: start, nowMs: start + 30 * DAY_MS, trialDays: 30 });
  assert.strictEqual(day30.daysLeft, 0);
  assert.strictEqual(day30.expired, true, 'expires exactly on the boundary');

  const day45 = computeTrial({ firstRunMs: start, nowMs: start + 45 * DAY_MS, trialDays: 30 });
  assert.strictEqual(day45.expired, true);
  assert.strictEqual(day45.daysLeft, 0);
});

test('trial: default length is 30 days', () => {
  assert.strictEqual(DEFAULT_TRIAL_DAYS, 30);
  const start = 1_700_000_000_000;
  assert.strictEqual(computeTrial({ firstRunMs: start, nowMs: start }).daysLeft, 30);
});

test('trial: a backwards clock does not restore days', () => {
  const start = 1_700_000_000_000;
  const now = start + 20 * DAY_MS;
  const maxSeen = start + 40 * DAY_MS; // app once saw day 40
  const result = computeTrial({ firstRunMs: start, nowMs: now, maxSeenMs: maxSeen, trialDays: 30 });
  assert.strictEqual(result.expired, true, 'maxSeen wins over the rolled-back clock');
  assert.strictEqual(result.daysLeft, 0);
});

test('clock rollback: tolerated inside an hour, detected beyond it', () => {
  const maxSeen = 1_700_000_000_000;
  assert.strictEqual(detectClockRollback({ nowMs: maxSeen, maxSeenMs: maxSeen }), false);
  assert.strictEqual(
    detectClockRollback({ nowMs: maxSeen - 30 * 60 * 1000, maxSeenMs: maxSeen }),
    false
  );
  assert.strictEqual(
    detectClockRollback({ nowMs: maxSeen - 2 * 60 * 60 * 1000, maxSeenMs: maxSeen }),
    true
  );
  assert.strictEqual(detectClockRollback({ nowMs: 123, maxSeenMs: 0 }), false);
});

test('licence remaining: perpetual never expires, dated licences count down', () => {
  const now = 1_700_000_000_000;
  assert.deepStrictEqual(computeLicenseRemaining({ expiresAtMs: null, nowMs: now }), {
    daysLeft: null,
    expired: false,
  });
  assert.strictEqual(computeLicenseRemaining({ expiresAtMs: now + 10 * DAY_MS, nowMs: now }).daysLeft, 10);
  assert.strictEqual(computeLicenseRemaining({ expiresAtMs: now - 1, nowMs: now }).expired, true);
});

// ------------------------------------------------------------
// Manager: first run / trial / expiry
// ------------------------------------------------------------
test('manager: first launch starts a 30-day trial and is allowed', (t) => {
  const root = makeRoot(t);
  const now = Date.now();
  const manager = makeManager(root, now);

  const status = manager.initialize();
  assert.strictEqual(status.status, 'trial');
  assert.strictEqual(status.allowed, true);
  assert.strictEqual(status.trial.days, 30);
  assert.strictEqual(status.trial.daysLeft, 30);
  assert.strictEqual(status.trial.daysUsed, 0);
  assert.strictEqual(status.machineId, MACHINE);
  assert.strictEqual(status.appVersion, APP_VERSION);
  assert.strictEqual(status.license, null);
  assert.deepStrictEqual(status.writeFailures, []);
  assert.strictEqual(manager.isAllowed(), true);

  // Every store got a copy
  const p = storePaths(root);
  assert.ok(fs.existsSync(p.userData));
  assert.ok(fs.existsSync(p.shared));
});

test('manager: trial expires after 30 days and blocks the app', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();

  makeManager(root, day0).initialize();

  const day29 = makeManager(root, day0 + 29 * DAY_MS).initialize();
  assert.strictEqual(day29.status, 'trial');
  assert.strictEqual(day29.trial.daysLeft, 1);
  assert.strictEqual(day29.allowed, true);

  const day31 = makeManager(root, day0 + 31 * DAY_MS).initialize();
  assert.strictEqual(day31.status, 'trial-expired');
  assert.strictEqual(day31.allowed, false);
  assert.strictEqual(day31.trial.expired, true);
  assert.strictEqual(day31.trial.daysLeft, 0);
});

test('manager: reinstall cannot reset the trial (surviving copy wins)', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();

  makeManager(root, day0).initialize();

  // "Uninstall + reinstall": userData (the app folder) is wiped,
  // only the secondary OS-level copy survives.
  const p = storePaths(root);
  fs.rmSync(path.join(root, 'userData'), { recursive: true, force: true });

  const reinstalled = makeManager(root, day0 + 31 * DAY_MS);
  const status = reinstalled.initialize();

  assert.strictEqual(status.status, 'trial-expired');
  assert.strictEqual(status.allowed, false);
  assert.strictEqual(new Date(status.trial.startedAt).getTime(), day0);
  assert.ok(fs.existsSync(p.userData), 'the missing copy is restored');
});

test('manager: deleting every copy still leaves the install anchor date', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();

  const anchorPath = path.join(root, 'SmartPDF', 'install.anchor');
  fs.mkdirSync(path.dirname(anchorPath), { recursive: true });
  fs.writeFileSync(anchorPath, 'smartpdf-install-anchor-v1');

  const manager = new LicenseManager({
    dataDir: path.join(root, 'userData'),
    stores: makeStores(root),
    anchorPaths: [anchorPath],
    platform: 'linux',
    homeDir: root,
    env: {},
    machineId: MACHINE,
    now: () => day0 + 40 * DAY_MS,
    publicKeyPem: PUBLIC_PEM,
  });

  const status = manager.initialize();
  assert.strictEqual(status.status, 'trial-expired');
  assert.strictEqual(status.allowed, false);
});

test('manager: an edited entitlement record is treated as tampering', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();

  makeManager(root, day0).initialize();

  // Rewrite one copy with a freshly-signed "trial starts today" payload
  // that the customer cannot sign... but pretend they deleted the other
  // copy and replaced this one with junk.
  fs.writeFileSync(storePaths(root).shared, 'SMARTPDF-ENTITLEMENT-1.Zm9v.YmFy');

  const status = makeManager(root, day0 + 5 * DAY_MS).initialize();
  assert.strictEqual(status.status, 'tampered');
  assert.strictEqual(status.allowed, false);
  assert.strictEqual(status.tampered, true);
  assert.deepStrictEqual(status.tamperDetails.invalidStores, ['shared']);
});

test('manager: a backwards clock change is reported and blocks the app', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();

  makeManager(root, day0 + 10 * DAY_MS).initialize();

  const rolledBack = makeManager(root, day0 + 2 * DAY_MS).initialize();
  assert.strictEqual(rolledBack.status, 'clock-tampered');
  assert.strictEqual(rolledBack.allowed, false);
  assert.strictEqual(rolledBack.tamperDetails.clockRollback, true);
});

// ------------------------------------------------------------
// Licence tokens
// ------------------------------------------------------------
test('token: issued key verifies and carries the payload', () => {
  const key = issueKey({ lid: 'INV-42', cus: 'Acme Ltd', ed: 'Pro' });
  assert.match(key, /^SPDF1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  const parsed = parseLicenseToken(key);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.license.lid, 'INV-42');
  assert.strictEqual(parsed.license.cus, 'Acme Ltd');
  assert.strictEqual(parsed.license.v, 1);

  const verified = verifyLicenseToken(key, PUBLIC_PEM, { nowMs: Date.now(), machineId: MACHINE });
  assert.strictEqual(verified.ok, true);
  assert.strictEqual(verified.license.ed, 'Pro');
});

test('token: pasted keys with whitespace/newlines are normalised', () => {
  const key = issueKey();
  const wrapped = key.slice(0, 20) + '\n  ' + key.slice(20) + '\r\n';
  assert.strictEqual(normalizeLicenseKey(wrapped), key);
  assert.strictEqual(verifyLicenseToken(wrapped, PUBLIC_PEM, { machineId: MACHINE }).ok, true);
});

test('token: rejects tampered signatures and foreign keys', () => {
  const key = issueKey();
  const parts = key.split('.');
  // Flip a character in the middle of the signature: the trailing base64url
  // character only carries padding bits, so tampering there can be a no-op.
  const sig = parts[2].split('');
  sig[10] = sig[10] === 'A' ? 'B' : 'A';
  const broken = parts[0] + '.' + parts[1] + '.' + sig.join('');
  assert.strictEqual(verifyLicenseToken(broken, PUBLIC_PEM, { machineId: MACHINE }).reason, 'bad-signature');

  // Signed by a different keypair → signature check fails
  const other = crypto.generateKeyPairSync('ed25519');
  const foreign = createLicenseToken(
    { v: 1, lid: 'FAKE', iat: Date.now(), exp: null, mid: '*' },
    other.privateKey.export({ type: 'pkcs8', format: 'pem' })
  );
  assert.strictEqual(verifyLicenseToken(foreign, PUBLIC_PEM, { machineId: MACHINE }).reason, 'bad-signature');

  assert.strictEqual(verifyLicenseToken('nonsense', PUBLIC_PEM).reason, 'bad-format');
  assert.strictEqual(verifyLicenseToken(key, null).ok, false);
});

test('token: expiry and not-yet-valid are enforced', () => {
  const now = Date.now();
  const expired = issueKey({ iat: now - 10 * DAY_MS, exp: now - DAY_MS });
  assert.strictEqual(verifyLicenseToken(expired, PUBLIC_PEM, { nowMs: now, machineId: MACHINE }).reason, 'expired');

  const future = issueKey({ iat: now + 5 * DAY_MS, exp: null });
  assert.strictEqual(verifyLicenseToken(future, PUBLIC_PEM, { nowMs: now, machineId: MACHINE }).reason, 'not-yet-valid');

  const perpetual = issueKey({ iat: now, exp: null });
  assert.strictEqual(verifyLicenseToken(perpetual, PUBLIC_PEM, { nowMs: now + 10 * 365 * DAY_MS }).ok, true);
});

test('token: machine binding accepts only the matching machine', () => {
  const key = issueKey({ mid: MACHINE });
  assert.strictEqual(verifyLicenseToken(key, PUBLIC_PEM, { machineId: MACHINE }).ok, true);
  assert.strictEqual(
    verifyLicenseToken(key, PUBLIC_PEM, { machineId: OTHER_MACHINE }).reason,
    'machine-mismatch'
  );
  assert.strictEqual(verifyLicenseToken(key, PUBLIC_PEM, {}).reason, 'machine-unknown');

  const anyMachine = issueKey({ mid: '*' });
  assert.strictEqual(verifyLicenseToken(anyMachine, PUBLIC_PEM, { machineId: OTHER_MACHINE }).ok, true);
});

// ------------------------------------------------------------
// Manager: activation / deactivation
// ------------------------------------------------------------
test('manager: activating a perpetual key marks the app licensed', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();
  const manager = makeManager(root, day0);
  manager.initialize();

  const result = manager.activate(issueKey({ lid: 'INV-7', cus: 'Acme Ltd', ed: 'Pro' }));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.status.status, 'licensed');
  assert.strictEqual(result.status.allowed, true);
  assert.strictEqual(result.status.license.licenseId, 'INV-7');
  assert.strictEqual(result.status.license.customer, 'Acme Ltd');
  assert.strictEqual(result.status.license.perpetual, true);
  assert.strictEqual(result.status.license.daysLeft, null);
  assert.strictEqual(result.status.license.machineBound, false);
  assert.strictEqual(result.status.licenseProblem, null);
  assert.strictEqual(manager.isAllowed(), true);

  // Survives a restart, even after the trial period would have ended.
  const later = makeManager(root, day0 + 400 * DAY_MS);
  assert.strictEqual(later.initialize().status, 'licensed');
});

test('manager: a machine-bound key is refused on another computer', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();
  const manager = makeManager(root, day0);
  manager.initialize();

  const result = manager.activate(issueKey({ mid: OTHER_MACHINE }));
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.error, 'machine-mismatch');
  assert.match(result.message, /different computer/i);
  assert.strictEqual(manager.getStatus().status, 'trial');
  assert.strictEqual(manager.getStatus().license, null);

  const ok = manager.activate(issueKey({ mid: MACHINE }));
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.status.license.machineBound, true);
});

test('manager: invalid keys are rejected with a helpful message', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();
  const manager = makeManager(root, day0);
  manager.initialize();

  const empty = manager.activate('   ');
  assert.strictEqual(empty.ok, false);
  assert.strictEqual(empty.error, 'empty');

  const junk = manager.activate('hello-world');
  assert.strictEqual(junk.ok, false);
  assert.strictEqual(junk.error, 'bad-format');

  const expired = manager.activate(issueKey({ iat: day0 - 10 * DAY_MS, exp: day0 - DAY_MS }));
  assert.strictEqual(expired.ok, false);
  assert.strictEqual(expired.error, 'expired');

  assert.strictEqual(manager.getStatus().status, 'trial');
});

test('manager: an expiring key reverts to the trial, then blocks at day 30', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();
  const manager = makeManager(root, day0);
  manager.initialize();

  const result = manager.activate(issueKey({ iat: day0, exp: day0 + 5 * DAY_MS }));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.status.license.perpetual, false);
  assert.strictEqual(result.status.license.daysLeft, 5);

  const afterExpiry = makeManager(root, day0 + 6 * DAY_MS).initialize();
  assert.strictEqual(afterExpiry.status, 'trial');
  assert.strictEqual(afterExpiry.allowed, true);
  assert.strictEqual(afterExpiry.license, null);
  assert.strictEqual(afterExpiry.licenseProblem, 'expired');

  const afterTrial = makeManager(root, day0 + 31 * DAY_MS).initialize();
  assert.strictEqual(afterTrial.status, 'trial-expired');
  assert.strictEqual(afterTrial.allowed, false);
});

test('manager: the licence is stored in every location and survives a wipe', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();
  const manager = makeManager(root, day0);
  manager.initialize();
  assert.strictEqual(manager.activate(issueKey()).ok, true);

  const p = storePaths(root);
  assert.match(fs.readFileSync(p.userData, 'utf8'), /^SMARTPDF-ENTITLEMENT-1\./);
  assert.match(fs.readFileSync(p.shared, 'utf8'), /^SMARTPDF-ENTITLEMENT-1\./);

  // Delete the app's own data folder only.
  fs.rmSync(path.join(root, 'userData'), { recursive: true, force: true });
  const status = makeManager(root, day0 + DAY_MS).initialize();
  assert.strictEqual(status.status, 'licensed');
  assert.ok(fs.existsSync(p.userData), 'missing copy restored from the surviving one');
});

test('manager: deactivating returns the app to its trial state', (t) => {
  const root = makeRoot(t);
  const day0 = Date.now();
  const manager = makeManager(root, day0);
  manager.initialize();
  manager.activate(issueKey());
  assert.strictEqual(manager.getStatus().status, 'licensed');

  const status = manager.deactivate();
  assert.strictEqual(status.status, 'trial');
  assert.strictEqual(status.license, null);
  assert.strictEqual(status.allowed, true);

  const restarted = makeManager(root, day0 + DAY_MS).initialize();
  assert.strictEqual(restarted.status, 'trial');
  assert.strictEqual(restarted.license, null);
});

// ------------------------------------------------------------
// Machine id
// ------------------------------------------------------------
test('machine id: stable, formatted and salted', () => {
  const { getMachineId, formatMachineId } = require('../main/licensing/machine-id');

  const a = getMachineId({ raw: 'unit-test-raw-id', force: true });
  const b = getMachineId({ raw: 'unit-test-raw-id', force: true });
  assert.strictEqual(a, b);
  assert.match(a, /^SPDF-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.doesNotMatch(a, /unit-test-raw-id/, 'raw hardware id is never exposed');

  const other = getMachineId({ raw: 'another-raw-id', force: true });
  assert.notStrictEqual(a, other);

  assert.strictEqual(
    formatMachineId('abcdef0123456789'.padEnd(64, '0')),
    'SPDF-ABCD-EF01-2345-6789'
  );
});

// ------------------------------------------------------------
// IPC wiring (Electron replaced by tests/lib/electron-stub.js)
// ------------------------------------------------------------
test('ipc: licence channels stay reachable and work while the app is locked', async (t) => {
  const { install, handlers } = require('./lib/electron-stub');
  install();
  const { setLicenseManager } = require('../main/licensing/license-manager');
  const licenseHandler = require('../main/ipc-handlers/license-handler');
  const activationWindow = require('../main/licensing/activation-window');

  const root = makeRoot(t);
  const manager = makeManager(root, Date.now());
  manager.initialize();
  setLicenseManager(manager);
  t.after(() => setLicenseManager(null));

  licenseHandler.register(require('./lib/electron-stub').ipcMain);
  activationWindow.init({});

  // Everything the renderers call must exist; a missing channel here is
  // exactly what breaks the activation window / toolbar badge at runtime.
  const expected = [
    'license:get-status',
    'license:activate',
    'license:deactivate',
    'license:get-machine-id',
    'license:open-dialog',
  ];
  for (const channel of expected) {
    assert.ok(handlers.has(channel), `${channel} should be registered`);
  }

  const status = await handlers.get('license:get-status')({});
  assert.strictEqual(status.status, 'trial');
  assert.strictEqual(status.allowed, true);
  assert.strictEqual(status.machineId, MACHINE);

  // A junk key is refused with a message the UI can show (never a throw).
  const bad = await handlers.get('license:activate')({}, 'SPDF1.garbage.sig');
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.message && bad.message.length > 0);

  // A real key activates the app through IPC and flips the status.
  const good = await handlers.get('license:activate')({}, issueKey({ cus: 'IPC Customer' }));
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.status.status, 'licensed');
  assert.strictEqual(good.status.allowed, true);
  assert.strictEqual(manager.isAllowed(), true);

  assert.strictEqual(await handlers.get('license:get-machine-id')({}), MACHINE);

  const off = await handlers.get('license:deactivate')({});
  assert.strictEqual(off.ok, true);
  assert.strictEqual(off.status.status, 'trial');
  assert.strictEqual((await handlers.get('license:get-status')({})).status, 'trial');
});


