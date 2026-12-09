// ============================================================
// SmartPDF - Entitlement envelope (signed local record)
// ------------------------------------------------------------
// The trial/licence record lives on the customer's disk, so it
// must be tamper-evident. Every record is sealed with an
// HMAC-SHA256 signature:
//
//   SMARTPDF-ENTITLEMENT-1.<base64url(payload)>.<base64url(hmac)>
//
// NOTE: This is a *tripwire*, not a vault. The secret ships inside
// the app, so a determined reverse engineer can re-sign a record.
// It stops the "edit the JSON / delete the folder" class of reset,
// while the real, unforgeable authority is the Ed25519-signed
// licence token (see license-token.js).
// ============================================================
'use strict';

const crypto = require('crypto');

const MAGIC = 'SMARTPDF-ENTITLEMENT-1';

// Per-build HMAC secret for local records. Changing it invalidates
// existing local records (i.e. everyone gets a fresh 30-day trial),
// so keep it stable for the lifetime of the product line.
const LOCAL_SECRET = 'SmartPDF::local-entitlement::v1::6d1b7f5c3a9e42b8';

/** Deterministic JSON so the same payload always produces the same bytes. */
function canonicalize(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}

function signText(body, secret = LOCAL_SECRET) {
  return crypto.createHmac('sha256', secret).update(MAGIC + '.' + body).digest('base64url');
}

/** Seal a plain object into a signed, single-line string. */
function sealEnvelope(payload, secret = LOCAL_SECRET) {
  const body = Buffer.from(canonicalize(payload), 'utf8').toString('base64url');
  return MAGIC + '.' + body + '.' + signText(body, secret);
}

/**
 * Open a sealed string.
 * @returns {{ok: true, payload: object} | {ok: false, reason: string}}
 */
function openEnvelope(text, secret = LOCAL_SECRET) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, reason: 'empty' };
  }
  const parts = text.trim().split('.');
  if (parts.length !== 3 || parts[0] !== MAGIC) {
    return { ok: false, reason: 'malformed' };
  }
  const expected = Buffer.from(signText(parts[1], secret), 'utf8');
  const actual = Buffer.from(parts[2], 'utf8');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { ok: false, reason: 'bad-signature' };
  }
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json);
    if (!payload || typeof payload !== 'object') return { ok: false, reason: 'bad-payload' };
    return { ok: true, payload };
  } catch (err) {
    return { ok: false, reason: 'bad-payload' };
  }
}

module.exports = {
  MAGIC,
  LOCAL_SECRET,
  canonicalize,
  sealEnvelope,
  openEnvelope,
};
