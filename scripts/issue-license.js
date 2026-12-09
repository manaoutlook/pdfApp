#!/usr/bin/env node
/**
 * SmartPDF - Issue a licence key (VENDOR ONLY)
 * ------------------------------------------------------------
 * Signs a licence payload with the Ed25519 private key. The resulting
 * key is a single line the customer pastes into SmartPDF → Activate.
 *
 * Examples
 *   # 1 year, bound to the machine id shown in the Activate window
 *   node scripts/issue-license.js --customer "ACME Ltd" --email ops@acme.com \
 *        --days 365 --machine SPDF-1A2B-3C4D-5E6F-7A8B
 *
 *   # until a fixed date, works on any machine
 *   node scripts/issue-license.js --customer "ACME Ltd" --expires 2027-03-31 --machine any
 *
 *   # perpetual
 *   node scripts/issue-license.js --customer "ACME Ltd" --perpetual --edition Pro
 *
 *   # verify / inspect a key someone sent you
 *   node scripts/issue-license.js --verify "SPDF1...."
 *   # ...and check it would activate on one particular machine
 *   node scripts/issue-license.js --verify "SPDF1...." --machine SPDF-1A2B-3C4D-5E6F-7A8B
 *
 * Options
 *   --customer <name>      Customer / company (required unless --verify)
 *   --email <address>      Contact email
 *   --edition <label>      Edition label, e.g. Pro / Standard
 *   --days <n>             Licence length in days
 *   --expires <YYYY-MM-DD> Fixed expiry date (23:59:59 local time)
 *   --perpetual            No expiry
 *   --machine <id|any>     Bind to a machine id, or "any" (default: any)
 *   --license-id <ref>     Invoice / order reference (default: generated)
 *   --out <file>           Also write the key to this file
 *   --verify <key>         Verify and print a key instead of issuing
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const { createLicenseToken, verifyLicenseToken, parseLicenseToken, describeActivationError } = require(
  path.join(ROOT, 'main', 'licensing', 'license-token')
);
const PRIVATE_KEY_PATH = path.join(__dirname, 'keys', 'license-private.pem');
const DAY_MS = 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[name] = true;
    } else {
      args[name] = next;
      i += 1;
    }
  }
  return args;
}

function fail(message) {
  console.error('Error: ' + message);
  process.exit(1);
}

function resolveExpiry(args, nowMs) {
  if (args.perpetual) return null;
  if (args.expires) {
    const parsed = Date.parse(String(args.expires) + 'T23:59:59');
    if (!Number.isFinite(parsed)) fail('--expires must look like 2027-03-31');
    return parsed;
  }
  if (args.days !== undefined) {
    const days = Number(args.days);
    if (!Number.isFinite(days) || days <= 0) fail('--days must be a positive number');
    return nowMs + Math.round(days * DAY_MS);
  }
  return null; // default: perpetual when nothing is supplied
}

function verify(key, expectedMachine) {
  const parsed = parseLicenseToken(key);
  if (!parsed.ok) {
    console.error('INVALID: ' + parsed.reason + ' — ' + describeActivationError(parsed.reason));
    process.exit(1);
  }

  const boundMachine = parsed.license.mid && parsed.license.mid !== '*' ? parsed.license.mid : null;

  // Verifying a key must not fail just because THIS computer is not the
  // machine the key was issued to, so the signature check uses the id
  // embedded in the token. Pass --machine <id> to additionally confirm the
  // key would activate on a specific computer.
  const result = verifyLicenseToken(key, null, {
    nowMs: Date.now(),
    machineId: expectedMachine || boundMachine || undefined,
  });

  if (!result.ok) {
    console.error('INVALID: ' + result.reason + ' — ' + describeActivationError(result.reason));
    process.exit(1);
  }

  const lic = result.license;
  const expires = Number.isFinite(lic.exp) ? new Date(lic.exp).toISOString() : 'perpetual';
  console.log('Signature : VALID (issued by this SmartPDF build)');
  console.log('Licence id: ' + (lic.lid || '-'));
  console.log('Customer  : ' + (lic.cus || '-') + (lic.eml ? ' <' + lic.eml + '>' : ''));
  console.log('Edition   : ' + (lic.ed || '-'));
  console.log('Issued    : ' + new Date(lic.iat).toISOString());
  console.log('Expires   : ' + expires);
  console.log('Machine   : ' + (boundMachine || 'any'));
  if (expectedMachine) {
    const matches = !boundMachine || boundMachine === expectedMachine;
    console.log('Activates : ' + (matches ? 'YES on ' + expectedMachine : 'NO on ' + expectedMachine));
    if (!matches) process.exit(1);
  }
  return lic;
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.verify) {
    const expectedMachine = args.machine && args.machine !== 'any' ? String(args.machine) : null;
    verify(String(args.verify), expectedMachine);
    return;
  }

  if (!fs.existsSync(PRIVATE_KEY_PATH)) {
    fail(
      'private key not found at ' + PRIVATE_KEY_PATH + '\n' +
      'Run `node scripts/generate-license-keypair.js` first (once per product line).'
    );
  }

  const customer = args.customer || args._[0];
  if (!customer) fail('--customer is required');

  const nowMs = Date.now();
  const expiresAt = resolveExpiry(args, nowMs);
  const machine = args.machine && args.machine !== 'any' ? String(args.machine) : '*';

  const license = {
    v: 1,
    lid: args['license-id'] || 'SPDF-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    cus: String(customer),
    ed: args.edition ? String(args.edition) : 'Standard',
    iat: nowMs,
    exp: expiresAt,
    mid: machine,
  };
  if (args.email) license.eml = String(args.email);

  const privateKeyPem = fs.readFileSync(PRIVATE_KEY_PATH, 'utf8');
  const key = createLicenseToken(license, privateKeyPem);

  // Human-readable summary on stderr, machine-usable key on stdout.
  console.error('Issued SmartPDF licence:');
  console.error('  licence id : ' + license.lid);
  console.error('  customer   : ' + license.cus + (license.eml ? ' <' + license.eml + '>' : ''));
  console.error('  edition    : ' + license.ed);
  console.error('  expires    : ' + (expiresAt ? new Date(expiresAt).toISOString() : 'perpetual'));
  console.error('  machine    : ' + (machine === '*' ? 'any' : machine));
  console.error('');

  if (args.out) {
    const outPath = path.resolve(String(args.out));
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, key + '\n', 'utf8');
    console.error('Written to ' + outPath);
  }

  process.stdout.write(key + '\n');
}

main();
