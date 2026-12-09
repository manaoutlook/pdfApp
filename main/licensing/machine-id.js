// ============================================================
// SmartPDF - Machine fingerprint
// ------------------------------------------------------------
// Produces a stable, privacy-preserving hardware id used to show
// the customer which machine a licence is bound to. Only a salted
// SHA-256 hash of the OS-provided id ever leaves the machine.
// ============================================================
'use strict';

const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

function readWindowsMachineGuid() {
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', windowsHide: true }
    );
    const m = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
    return m ? m[1].trim() : null;
  } catch (err) {
    return null;
  }
}

function readMacPlatformUuid() {
  try {
    const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
    return m ? m[1] : null;
  } catch (err) {
    return null;
  }
}

function readLinuxMachineId() {
  const candidates = ['/etc/machine-id', '/var/lib/dbus/machine-id'];
  for (const file of candidates) {
    try {
      const value = fs.readFileSync(file, 'utf8').trim();
      if (value) return value;
    } catch (err) {
      /* try next */
    }
  }
  return null;
}

function readRawMachineId(platform) {
  if (platform === 'win32') return readWindowsMachineGuid();
  if (platform === 'darwin') return readMacPlatformUuid();
  if (platform === 'linux') return readLinuxMachineId();
  return null;
}

/** SPDF-XXXX-XXXX-XXXX-XXXX */
function formatMachineId(hashHex) {
  const h = hashHex.slice(0, 16).toUpperCase();
  return 'SPDF-' + h.slice(0, 4) + '-' + h.slice(4, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16);
}

let cachedMachineId = null;

/**
 * @param {{platform?: string, raw?: string, force?: boolean}} [options]
 * @returns {string} stable machine id such as SPDF-1A2B-3C4D-5E6F-7A8B
 */
function getMachineId(options = {}) {
  if (cachedMachineId && !options.force && !options.raw) return cachedMachineId;

  const platform = options.platform || process.platform;
  let source = options.raw || readRawMachineId(platform);
  if (!source) {
    // Fallback: stable-ish, but weaker. Never empty, never throws.
    let username = 'unknown-user';
    try {
      username = os.userInfo().username;
    } catch (err) {
      /* ignore */
    }
    source = 'fallback|' + os.hostname() + '|' + os.arch() + '|' + username;
  }

  const hash = crypto.createHash('sha256').update('smartpdf-machine-v1|' + source).digest('hex');
  const id = formatMachineId(hash);
  if (!options.raw) cachedMachineId = id;
  return id;
}

module.exports = { getMachineId, formatMachineId };
