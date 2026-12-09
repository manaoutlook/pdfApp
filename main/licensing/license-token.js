// ============================================================
// SmartPDF - Licence token (Ed25519 signed)
// ------------------------------------------------------------
// A licence key is a self-contained, offline-verifiable token:
//
//   SPDF1.<base64url(license JSON)>.<base64url(signature)>
//
// The signature is Ed25519 over "SPDF1.<body>" using the vendor's
// PRIVATE key. The app only ever embeds the PUBLIC key, so a
// customer cannot mint or edit a licence — they can only type one
// in. No network call is required to validate it.
//
// Payload fields:
//   v    token version (1)
//   lid  licence id (your invoice/order reference)
//   cus  customer / company name
//   eml  customer email
//   ed   edition label (e.g. "Pro", "Standard")
//   iat  issued-at epoch ms
//   exp  expiry epoch ms, or null for perpetual
//   mid  machine id this licence is bound to, or "*" for any machine
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN_PREFIX = 'SPDF1';
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PUBLIC_KEY_PATH = path.join(__dirname, 'public-key.pem');

function loadEmbeddedPublicKey() {
  try {
    return fs.readFileSync(DEFAULT_PUBLIC_KEY_PATH, 'utf8');
  } catch (err) {
    return null;
  }
}

/** Strip the whitespace people introduce when pasting a key. */
function normalizeLicenseKey(text) {
  return String(text || '').replace(/\s+/g, '');
}

/**
 * Issue a licence token. ONLY run this on the vendor's machine —
 * it needs the private key (scripts/issue-license.js).
 *
 * @param {object} license payload fields (v is filled in)
 * @param {string} privateKeyPem Ed25519 private key in PEM form
 */
function createLicenseToken(license, privateKeyPem) {
  const payload = Object.assign({ v: 1 }, license);
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = Buffer.from(TOKEN_PREFIX + '.' + body, 'utf8');
  const signature = crypto
    .sign(null, signingInput, crypto.createPrivateKey(privateKeyPem))
    .toString('base64url');
  return TOKEN_PREFIX + '.' + body + '.' + signature;
}

/** Split a token without verifying it (useful for support tooling). */
function parseLicenseToken(token) {
  const text = normalizeLicenseKey(token);
  const parts = text.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    return { ok: false, reason: 'bad-format' };
  }
  try {
    const license = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!license || typeof license !== 'object') return { ok: false, reason: 'bad-format' };
    return { ok: true, body: parts[1], signature: parts[2], license };
  } catch (err) {
    return { ok: false, reason: 'bad-format' };
  }
}

/**
 * Verify a licence token against the embedded public key.
 *
 * @param {string} token
 * @param {string|null} publicKeyPem
 * @param {{nowMs?: number, machineId?: string}} [options]
 * @returns {{ok: true, license: object} | {ok: false, reason: string}}
 */
function verifyLicenseToken(token, publicKeyPem, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const parsed = parseLicenseToken(token);
  if (!parsed.ok) return parsed;

  const pem = publicKeyPem || loadEmbeddedPublicKey();
  if (!pem) return { ok: false, reason: 'no-public-key' };

  let publicKey;
  try {
    publicKey = crypto.createPublicKey(pem);
  } catch (err) {
    return { ok: false, reason: 'no-public-key' };
  }

  let signatureOk = false;
  try {
    signatureOk = crypto.verify(
      null,
      Buffer.from(TOKEN_PREFIX + '.' + parsed.body, 'utf8'),
      publicKey,
      Buffer.from(parsed.signature, 'base64url')
    );
  } catch (err) {
    signatureOk = false;
  }
  if (!signatureOk) return { ok: false, reason: 'bad-signature' };

  const license = parsed.license;
  if (license.v !== 1) return { ok: false, reason: 'unsupported-version' };

  if (Number.isFinite(license.iat) && nowMs + DAY_MS < license.iat) {
    return { ok: false, reason: 'not-yet-valid' };
  }
  if (Number.isFinite(license.exp) && nowMs > license.exp) {
    return { ok: false, reason: 'expired' };
  }
  if (license.mid && license.mid !== '*') {
    if (!options.machineId) return { ok: false, reason: 'machine-unknown' };
    if (license.mid !== options.machineId) return { ok: false, reason: 'machine-mismatch' };
  }

  return { ok: true, license };
}

const ACTIVATION_MESSAGES = {
  'bad-format': 'That does not look like a SmartPDF licence key. Paste the complete key you received.',
  'bad-signature': 'This licence key was not issued by SmartPDF (signature check failed).',
  'unsupported-version': 'This licence key was issued for a newer app version. Please update SmartPDF.',
  'not-yet-valid': 'This licence key is not valid yet. Please check your system date and time.',
  expired: 'This licence key has expired. Please renew to continue using SmartPDF.',
  'machine-mismatch': 'This licence key is bound to a different computer. Request a re-issued key for this machine.',
  'machine-unknown': 'Could not read this computer’s id. Please contact support.',
  'no-public-key': 'SmartPDF installation is damaged (licence public key missing). Please reinstall.',
};

function describeActivationError(reason) {
  return ACTIVATION_MESSAGES[reason] || 'The licence key could not be validated.';
}

module.exports = {
  TOKEN_PREFIX,
  DEFAULT_PUBLIC_KEY_PATH,
  loadEmbeddedPublicKey,
  normalizeLicenseKey,
  createLicenseToken,
  parseLicenseToken,
  verifyLicenseToken,
  describeActivationError,
};
