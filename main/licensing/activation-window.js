// ============================================================
// SmartPDF - Activation window
// ------------------------------------------------------------
// Two modes:
//   gate = false -> opened from the Help menu during a trial or a
//                   licensed session (window can be closed)
//   gate = true  -> the app is locked (trial over / tampered), so
//                   this is the only window; activating unlocks it
// ============================================================
'use strict';

const path = require('path');
const { BrowserWindow, ipcMain, nativeImage } = require('electron');
const { getLicenseManager } = require('./license-manager');

let licenseWindow = null;
let onContinue = null;
let onGateClosed = null;

function isOpen() {
  return !!licenseWindow && !licenseWindow.isDestroyed();
}

function close() {
  if (isOpen()) licenseWindow.close();
}

/**
 * @param {{gate?: boolean, parent?: BrowserWindow, onClosed?: Function}} [options]
 */
function open(options = {}) {
  if (isOpen()) {
    licenseWindow.focus();
    return licenseWindow;
  }

  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';
  const iconFile = isWindows ? 'logo.ico' : 'logo.png';
  const iconPath = path.join(__dirname, '..', '..', 'assets', iconFile);
  const icon = isWindows ? iconPath : nativeImage.createFromPath(iconPath);

  const gate = !!options.gate;

  licenseWindow = new BrowserWindow({
    width: 640,
    height: 760,
    minWidth: 560,
    minHeight: 620,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    title: 'SmartPDF — Licence Activation',
    icon,
    parent: options.parent || undefined,
    modal: !!options.parent,
    show: false,
    backgroundColor: '#f0f2f5',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  if (isMac && !options.parent) {
    // Keep the traffic lights usable on macOS when this is the only window.
    licenseWindow.setWindowButtonVisibility(true);
  }
  licenseWindow.setMenuBarVisibility(false);

  licenseWindow.loadFile(path.join(__dirname, '..', '..', 'renderer', 'license.html'), {
    query: { gate: gate ? '1' : '0' },
  });

  licenseWindow.once('ready-to-show', () => {
    licenseWindow.show();
    if (gate) licenseWindow.focus();
  });

  const wasGate = gate;
  licenseWindow.on('closed', () => {
    licenseWindow = null;
    if (wasGate && typeof onGateClosed === 'function') onGateClosed();
  });

  return licenseWindow;
}

/**
 * Register the shared IPC channels used by the activation window and
 * the main window badge.
 *
 * @param {{onContinue?: Function, onGateClosed?: Function}} options
 */
function init(options = {}) {
  onContinue = options.onContinue || null;
  onGateClosed = options.onGateClosed || null;

  ipcMain.on('license:continue', () => {
    if (typeof onContinue === 'function') onContinue();
  });

  ipcMain.on('license:close', () => close());

  ipcMain.handle('license:open-dialog', (event) => {
    const manager = getLicenseManager();
    const allowed = manager ? manager.isAllowed() : false;
    const parent = BrowserWindow.fromWebContents(event.sender) || undefined;
    open({ gate: !allowed, parent: allowed ? parent : undefined });
    return true;
  });
}

module.exports = { init, open, close, isOpen };
