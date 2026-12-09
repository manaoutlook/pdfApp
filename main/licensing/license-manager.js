// ============================================================
// SmartPDF - Licence & trial manager (main process)
// ------------------------------------------------------------
// Single source of truth for "may this copy run?".
//
// Flow on every launch:
//   1. Read every signed entitlement copy (userData, shared OS
//      locations, Windows registry).
//   2. Keep the EARLIEST first-run date found, and the NEWEST
//      timestamp ever seen (anti clock-rollback).
//   3. Re-seal and re-write the record to every location.
//   4. Verify the licence token (if any) with the embedded public
//      key, then decide: licensed / trial / trial-expired / tampered.
//
// Pure Node.js on purpose (no `electron` import) so it can be
// unit tested headlessly — see tests/licensing.test.js.
// ============================================================
'use strict';

const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { sealEnvelope, openEnvelope } = require('./envelope');
const { createStores, getInstallAnchorPaths, readFileCreatedMs } = require('./store');
const { computeTrial, detectClockRollback, computeLicenseRemaining } = require('./trial');
const {
  verifyLicenseToken,
  normalizeLicenseKey,
  describeActivationError,
  loadEmbeddedPublicKey,
} = require('./license-token');
const { getMachineId } = require('./machine-id');

const DEFAULT_TRIAL_DAYS = 30;
const DEFAULT_CLOCK_TOLERANCE_MS = 60 * 60 * 1000;

class LicenseManager {
  /**
   * @param {object} [options]
   * @param {string} [options.dataDir]       Primary storage dir (Electron userData).
   * @param {number} [options.trialDays]     Trial length, default 30.
   * @param {string} [options.platform]      Override process.platform (tests).
   * @param {string} [options.homeDir]       Override os.homedir() (tests).
   * @param {object} [options.env]           Override process.env (tests).
   * @param {string} [options.machineId]     Override machine fingerprint (tests).
   * @param {Function} [options.now]         Clock override, epoch ms (tests).
   * @param {Array} [options.stores]         Override store list (tests).
   * @param {string[]} [options.anchorPaths] Override anchor paths (tests).
   * @param {string} [options.publicKeyPem]  Override embedded public key (tests).
   */
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.join(os.homedir(), '.smartpdf');
    this.trialDays = Number.isFinite(options.trialDays) ? options.trialDays : DEFAULT_TRIAL_DAYS;
    this.platform = options.platform || process.platform;
    this.machineId = options.machineId || getMachineId({ platform: this.platform });
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.clockToleranceMs = Number.isFinite(options.clockToleranceMs)
      ? options.clockToleranceMs
      : DEFAULT_CLOCK_TOLERANCE_MS;
    this.publicKeyPem = options.publicKeyPem || loadEmbeddedPublicKey();
    this.appVersion = options.appVersion || null;

    const locationOptions = {
      dataDir: this.dataDir,
      platform: this.platform,
      homeDir: options.homeDir || os.homedir(),
      env: options.env || process.env,
    };
    this.stores = options.stores || createStores(locationOptions);
    this.anchorPaths = options.anchorPaths || getInstallAnchorPaths(locationOptions);

    this.status = null;
    this._payload = null;
    this.writeFailures = [];
  }

  // ----------------------------------------------------------
  // Reading
  // ----------------------------------------------------------

  _readRecords() {
    const records = [];
    for (const store of this.stores) {
      let text = null;
      try {
        text = store.read();
      } catch (err) {
        text = null;
      }
      if (!text) continue;
      const opened = openEnvelope(text);
      records.push({
        store: store.name,
        ok: opened.ok,
        reason: opened.reason,
        payload: opened.payload,
      });
    }
    return records;
  }

  /** Earliest timestamp proving a previous installation existed. */
  _earliestAnchorMs() {
    let earliest = null;
    const consider = (t) => {
      if (Number.isFinite(t) && t > 0 && (earliest === null || t < earliest)) earliest = t;
    };

    for (const anchorPath of this.anchorPaths) {
      consider(readFileCreatedMs(anchorPath));
    }
    for (const store of this.stores) {
      if (typeof store.createdMs === 'function') consider(store.createdMs());
    }
    return earliest;
  }

  // ----------------------------------------------------------
  // Writing
  // ----------------------------------------------------------

  _persist(payload) {
    const sealed = sealEnvelope(payload);
    const failures = [];
    for (const store of this.stores) {
      try {
        const ok = store.write(sealed);
        if (ok === false) failures.push(store.name);
      } catch (err) {
        failures.push(store.name);
      }
    }
    this.writeFailures = failures;
    this._payload = payload;
    return failures;
  }

  _basePayload() {
    if (this._payload) return Object.assign({}, this._payload);
    const now = this.now();
    return {
      v: 1,
      installId: crypto.randomUUID(),
      firstRun: now,
      lastSeen: now,
      maxSeen: now,
      licenseKey: null,
    };
  }

  // ----------------------------------------------------------
  // Refresh / status
  // ----------------------------------------------------------

  /**
   * Re-read all copies, update the timestamps and recompute status.
   * @param {{persist?: boolean}} [options]
   */
  refresh(options = {}) {
    const persist = options.persist !== false;
    const now = this.now();

    const records = this._readRecords();
    const valid = records.filter(r => r.ok && r.payload && r.payload.v === 1);
    const invalidStores = records.filter(r => !r.ok).map(r => r.store);

    let firstRun = null;
    let maxSeen = 0;
    let licenseKey = null;
    let installId = null;

    for (const record of valid) {
      const p = record.payload;
      if (Number.isFinite(p.firstRun)) {
        firstRun = firstRun === null ? p.firstRun : Math.min(firstRun, p.firstRun);
      }
      for (const field of ['maxSeen', 'lastSeen']) {
        if (Number.isFinite(p[field])) maxSeen = Math.max(maxSeen, p[field]);
      }
      if (!installId && p.installId) installId = p.installId;
    }

    // Newest valid record wins for the licence key (activation is the
    // most recent write, so this is the key the user actually entered).
    const newest = valid
      .slice()
      .sort((a, b) => (b.payload.lastSeen || 0) - (a.payload.lastSeen || 0))[0];
    if (newest && newest.payload.licenseKey) licenseKey = newest.payload.licenseKey;
    if (newest && newest.payload.installId && !installId) installId = newest.payload.installId;

    const anchorMs = this._earliestAnchorMs();
    if (Number.isFinite(anchorMs)) {
      firstRun = firstRun === null ? anchorMs : Math.min(firstRun, anchorMs);
    }
    if (firstRun === null) firstRun = now;

    const clockRollback = detectClockRollback({
      nowMs: now,
      maxSeenMs: maxSeen,
      toleranceMs: this.clockToleranceMs,
    });

    const payload = {
      v: 1,
      installId: installId || crypto.randomUUID(),
      firstRun,
      lastSeen: now,
      maxSeen: Math.max(maxSeen, now),
      licenseKey,
    };

    if (persist) this._persist(payload);
    else this._payload = payload;

    this.status = this._buildStatus({ now, payload, invalidStores, clockRollback });
    return this.status;
  }

  _buildStatus({ now, payload, invalidStores, clockRollback }) {
    const effectiveNow = payload.maxSeen;

    const trial = computeTrial({
      firstRunMs: payload.firstRun,
      nowMs: now,
      maxSeenMs: payload.maxSeen,
      trialDays: this.trialDays,
    });

    let license = null;
    let licenseProblem = null;
    if (payload.licenseKey) {
      // Validate against the newest time ever seen so a rolled-back
      // clock cannot extend a licence either.
      const result = verifyLicenseToken(payload.licenseKey, this.publicKeyPem, {
        nowMs: effectiveNow,
        machineId: this.machineId,
      });
      if (result.ok) license = result.license;
      else licenseProblem = result.reason;
    }

    const licenseRemaining = license
      ? computeLicenseRemaining({ expiresAtMs: license.exp, nowMs: effectiveNow })
      : null;
    const licenseValid = !!license && !(licenseRemaining && licenseRemaining.expired);

    let status;
    let allowed;
    if (licenseValid) {
      status = 'licensed';
      allowed = true;
    } else if (clockRollback) {
      status = 'clock-tampered';
      allowed = false;
    } else if (invalidStores.length > 0) {
      // Evidence of a previous install whose record was edited or
      // replaced → fail closed and require a real licence key.
      status = 'tampered';
      allowed = false;
    } else if (!trial.expired) {
      status = 'trial';
      allowed = true;
    } else {
      status = 'trial-expired';
      allowed = false;
    }

    return {
      status,
      allowed,
      appVersion: this.appVersion,
      machineId: this.machineId,
      trial: {
        days: trial.trialDays,
        startedAt: new Date(trial.firstRunMs).toISOString(),
        expiresAt: new Date(trial.expiresAtMs).toISOString(),
        daysUsed: trial.daysUsed,
        daysLeft: trial.daysLeft,
        expired: trial.expired,
      },
      license: license
        ? {
            licenseId: license.lid || null,
            customer: license.cus || null,
            email: license.eml || null,
            edition: license.ed || null,
            issuedAt: Number.isFinite(license.iat) ? new Date(license.iat).toISOString() : null,
            expiresAt: Number.isFinite(license.exp) ? new Date(license.exp).toISOString() : null,
            perpetual: !Number.isFinite(license.exp),
            daysLeft: licenseRemaining ? licenseRemaining.daysLeft : null,
            machineBound: !!license.mid && license.mid !== '*',
          }
        : null,
      licenseProblem,
      tampered: clockRollback || invalidStores.length > 0,
      tamperDetails: { clockRollback, invalidStores },
      writeFailures: this.writeFailures.slice(),
      checkedAt: new Date(now).toISOString(),
    };
  }

  // ----------------------------------------------------------
  // Public API
  // ----------------------------------------------------------

  initialize() {
    return this.refresh({ persist: true });
  }

  getStatus() {
    if (!this.status) this.refresh({ persist: true });
    return this.status;
  }

  isAllowed() {
    return !!(this.getStatus() && this.status.allowed);
  }

  getMachineId() {
    return this.machineId;
  }

  /**
   * Validate and store a licence key across every store.
   * @returns {{ok: true, status: object} | {ok: false, error: string, message: string}}
   */
  activate(rawKey) {
    const key = normalizeLicenseKey(rawKey);
    if (!key) {
      return { ok: false, error: 'empty', message: 'Please paste the licence key you received.' };
    }

    const now = this.now();
    const maxSeen = this._payload && Number.isFinite(this._payload.maxSeen) ? this._payload.maxSeen : 0;
    const effectiveNow = Math.max(now, maxSeen);

    const result = verifyLicenseToken(key, this.publicKeyPem, {
      nowMs: effectiveNow,
      machineId: this.machineId,
    });

    if (!result.ok) {
      return { ok: false, error: result.reason, message: describeActivationError(result.reason) };
    }

    const payload = this._basePayload();
    payload.v = 1;
    payload.licenseKey = key;
    payload.lastSeen = now;
    payload.maxSeen = Math.max(maxSeen, now, payload.maxSeen || 0);
    this._persist(payload);

    const status = this.refresh({ persist: true });
    return { ok: true, status, license: status.license };
  }

  /** Remove the licence from this machine. The trial record stays. */
  deactivate() {
    const payload = this._basePayload();
    payload.licenseKey = null;
    payload.lastSeen = this.now();
    payload.maxSeen = Math.max(this.now(), payload.maxSeen || 0);
    this._persist(payload);
    return this.refresh({ persist: true });
  }
}

// ------------------------------------------------------------
// Process-wide singleton (created once in main/main.js and
// consumed by main/ipc-handlers/license-handler.js).
// ------------------------------------------------------------
let instance = null;

function setLicenseManager(manager) {
  instance = manager;
  return instance;
}

function getLicenseManager() {
  return instance;
}

module.exports = { LicenseManager, setLicenseManager, getLicenseManager, DEFAULT_TRIAL_DAYS };
