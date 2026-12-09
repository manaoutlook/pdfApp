// ============================================================
// SmartPDF - Licence IPC handlers
// ------------------------------------------------------------
// Channels (all prefixed "license:" so the main-process guard in
// main.js always lets them through, even when the app is locked):
//   license:get-status    -> full entitlement status
//   license:activate      -> { ok, status } or { ok:false, message }
//   license:deactivate    -> removes the stored key (support tool)
// ============================================================
'use strict';

const { BrowserWindow } = require('electron');
const { getLicenseManager } = require('../licensing/license-manager');

function broadcastStatus(status) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send('license:status-changed', status);
    } catch (err) {
      /* window went away mid-broadcast */
    }
  }
}

function register(ipcMain) {
  ipcMain.handle('license:get-status', async () => {
    const manager = getLicenseManager();
    if (!manager) {
      return {
        status: 'unavailable',
        allowed: false,
        machineId: null,
        error: 'licensing-not-initialised',
      };
    }
    return manager.getStatus();
  });

  ipcMain.handle('license:activate', async (event, key) => {
    const manager = getLicenseManager();
    if (!manager) {
      return { ok: false, error: 'licensing-not-initialised', message: 'Licensing is not available.' };
    }
    const result = manager.activate(key);
    if (result.ok) broadcastStatus(result.status);
    return result;
  });

  ipcMain.handle('license:deactivate', async () => {
    const manager = getLicenseManager();
    if (!manager) {
      return { ok: false, error: 'licensing-not-initialised' };
    }
    const status = manager.deactivate();
    broadcastStatus(status);
    return { ok: true, status };
  });

  ipcMain.handle('license:get-machine-id', async () => {
    const manager = getLicenseManager();
    return manager ? manager.getMachineId() : null;
  });
}

module.exports = { register };
