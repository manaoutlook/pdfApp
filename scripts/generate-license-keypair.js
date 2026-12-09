#!/usr/bin/env node
/**
 * SmartPDF - Generate the licence signing key pair (VENDOR ONLY)
 * ------------------------------------------------------------
 * Creates an Ed25519 key pair:
 *   - public key  -> main/licensing/public-key.pem  (ships in the app)
 *   - private key -> scripts/keys/license-private.pem (NEVER ships, git-ignored)
 *
 * WARNING: if you regenerate the key pair, every licence key already
 * issued to customers stops verifying. Back up the private key and
 * treat it like a code-signing certificate.
 *
 * Usage:
 *   node scripts/generate-license-keypair.js [--force]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const PUBLIC_KEY_PATH = path.join(ROOT, 'main', 'licensing', 'public-key.pem');
const PRIVATE_KEY_DIR = path.join(ROOT, 'scripts', 'keys');
const PRIVATE_KEY_PATH = path.join(PRIVATE_KEY_DIR, 'license-private.pem');

function main() {
  const force = process.argv.includes('--force');

  if (fs.existsSync(PUBLIC_KEY_PATH) && !force) {
    console.error('Refusing to overwrite the existing public key:');
    console.error('  ' + PUBLIC_KEY_PATH);
    console.error('');
    console.error('Regenerating it invalidates every licence key already issued.');
    console.error('Re-run with --force if that is really what you want.');
    process.exit(1);
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  fs.mkdirSync(path.dirname(PUBLIC_KEY_PATH), { recursive: true });
  fs.mkdirSync(PRIVATE_KEY_DIR, { recursive: true });

  fs.writeFileSync(PUBLIC_KEY_PATH, publicPem, { encoding: 'utf8', mode: 0o644 });
  fs.writeFileSync(PRIVATE_KEY_PATH, privatePem, { encoding: 'utf8', mode: 0o600 });

  console.log('Licence key pair generated.');
  console.log('  public  : ' + PUBLIC_KEY_PATH + '  (commit this, it ships with the app)');
  console.log('  private : ' + PRIVATE_KEY_PATH + '  (KEEP SECRET, back it up, never commit)');
  console.log('');
  console.log('Next: node scripts/issue-license.js --customer "ACME Ltd" --days 365');
}

main();
