// ============================================================
// SmartPDF - Redundant entitlement stores
// ------------------------------------------------------------
// The trial record is written to every location we can write to,
// and read back from all of them. That is what makes "uninstall
// and reinstall" (or "delete AppData") ineffective at resetting
// the 30 days: at least one copy survives, and the app takes the
// EARLIEST first-run date it can find.
//
// Locations per platform (best-effort, failures are ignored):
//
//   Windows : %APPDATA%\SmartPDF\entitlement.dat
//             %PROGRAMDATA%\SmartPDF\entitlement.dat
//             HKCU\Software\SmartPDF  (registry value)
//   macOS   : ~/Library/Application Support/SmartPDF/entitlement.dat
//             ~/Library/Preferences/SmartPDF/entitlement.dat
//             /Users/Shared/SmartPDF/entitlement.dat
//   Linux   : ~/.config/SmartPDF/entitlement.dat
//             ~/.local/share/SmartPDF/entitlement.dat
//             ~/.smartpdf/entitlement.dat
//   All     : <userData>/entitlement.dat  (always present)
// ============================================================
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const FILE_NAME = 'entitlement.dat';
const ANCHOR_NAME = 'install.anchor';
const REGISTRY_KEY = 'HKCU\\Software\\SmartPDF';
const REGISTRY_VALUE = 'Entitlement';

function safeMkdir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    /* read-only volume, missing permissions — fine */
  }
}

/** A single signed file on disk. */
function createFileStore(filePath, name) {
  return {
    name: name || filePath,
    kind: 'file',
    filePath,
    read() {
      try {
        return fs.readFileSync(filePath, 'utf8');
      } catch (err) {
        return null;
      }
    },
    write(text) {
      safeMkdir(path.dirname(filePath));
      const tmp = filePath + '.tmp-' + process.pid;
      try {
        fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
      } catch (err) {
        // Fall back to writing in place (e.g. /Users/Shared oddities)
        fs.writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 });
        return true;
      }
      try {
        fs.renameSync(tmp, filePath);
      } catch (err) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch (e) {
          /* ignore */
        }
        fs.writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 });
      }
      return true;
    },
    createdMs() {
      try {
        const st = fs.statSync(filePath);
        const t = st.birthtimeMs || st.ctimeMs;
        return t > 0 ? t : null;
      } catch (err) {
        return null;
      }
    },
  };
}

/** Windows registry copy — survives uninstall, easy to read back. */
function createRegistryStore(key, valueName) {
  return {
    name: 'registry:' + key,
    kind: 'registry',
    read() {
      if (process.platform !== 'win32') return null;
      try {
        const out = execFileSync('reg', ['query', key, '/v', valueName], {
          encoding: 'utf8',
          windowsHide: true,
        });
        const m = out.match(/[A-Z_0-9]+\s+REG_SZ\s+([^\r\n]+)/i);
        if (!m) return null;
        return Buffer.from(m[1].trim(), 'base64').toString('utf8');
      } catch (err) {
        return null;
      }
    },
    write(text) {
      if (process.platform !== 'win32') return false;
      try {
        execFileSync(
          'reg',
          [
            'add', key,
            '/v', valueName,
            '/t', 'REG_SZ',
            '/d', Buffer.from(text, 'utf8').toString('base64'),
            '/f',
          ],
          { windowsHide: true }
        );
        return true;
      } catch (err) {
        return false;
      }
    },
    createdMs() {
      return null;
    },
  };
}

function dedupeByPath(stores) {
  const seen = new Set();
  const out = [];
  for (const store of stores) {
    const key = store.kind === 'file' ? path.resolve(store.filePath) : store.name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(store);
  }
  return out;
}

/**
 * Build the store list for the current (or supplied) platform.
 * @param {{dataDir: string, platform?: string, homeDir?: string, env?: object,
 *          userDataDir?: string}} options
 */
function createStores(options) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const dataDir = options.dataDir || path.join(homeDir, '.smartpdf');

  const stores = [createFileStore(path.join(dataDir, FILE_NAME), 'user-data')];

  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    const programData = env.PROGRAMDATA || 'C:\\ProgramData';
    stores.push(createFileStore(path.join(appData, 'SmartPDF', FILE_NAME), 'appdata'));
    stores.push(createFileStore(path.join(programData, 'SmartPDF', FILE_NAME), 'programdata'));
    stores.push(createRegistryStore(REGISTRY_KEY, REGISTRY_VALUE));
  } else if (platform === 'darwin') {
    stores.push(createFileStore(
      path.join(homeDir, 'Library', 'Application Support', 'SmartPDF', FILE_NAME), 'app-support'));
    stores.push(createFileStore(
      path.join(homeDir, 'Library', 'Preferences', 'SmartPDF', FILE_NAME), 'preferences'));
    stores.push(createFileStore(path.join('/Users/Shared/SmartPDF', FILE_NAME), 'shared'));
  } else {
    stores.push(createFileStore(path.join(homeDir, '.config', 'SmartPDF', FILE_NAME), 'xdg-config'));
    stores.push(createFileStore(path.join(homeDir, '.local', 'share', 'SmartPDF', FILE_NAME), 'xdg-data'));
    stores.push(createFileStore(path.join(homeDir, '.smartpdf', FILE_NAME), 'dotfile'));
  }

  // Always include the Electron userData dir (may differ from the defaults above).
  if (options.userDataDir && path.resolve(options.userDataDir) !== path.resolve(dataDir)) {
    stores.push(createFileStore(path.join(options.userDataDir, FILE_NAME), 'electron-userdata'));
  }

  return dedupeByPath(stores);
}

/**
 * Files whose creation timestamp anchors the very first installation.
 * The Windows installer writes install.anchor once (never overwritten
 * across reinstalls) — see build/installer.nsh.
 */
function getInstallAnchorPaths(options) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const paths = [];

  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    paths.push(path.join(appData, 'SmartPDF', ANCHOR_NAME));
  } else if (platform === 'darwin') {
    paths.push(path.join(homeDir, 'Library', 'Application Support', 'SmartPDF', ANCHOR_NAME));
    paths.push(path.join('/Users/Shared/SmartPDF', ANCHOR_NAME));
  } else {
    paths.push(path.join(homeDir, '.config', 'SmartPDF', ANCHOR_NAME));
    paths.push(path.join('/var/lib/smartpdf', ANCHOR_NAME));
  }

  return paths;
}

function readFileCreatedMs(filePath) {
  try {
    const st = fs.statSync(filePath);
    const t = st.birthtimeMs || st.ctimeMs;
    return t > 0 ? t : null;
  } catch (err) {
    return null;
  }
}

module.exports = {
  FILE_NAME,
  ANCHOR_NAME,
  REGISTRY_KEY,
  createFileStore,
  createRegistryStore,
  createStores,
  getInstallAnchorPaths,
  readFileCreatedMs,
};
