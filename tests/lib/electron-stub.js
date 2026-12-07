// ============================================================
// SmartPDF Test Harness — Electron module stub
// ------------------------------------------------------------
// Lets us `require()` the main-process IPC handlers in plain
// Node.js (no Electron runtime) so their pure logic can be
// unit-tested headlessly. The stub intercepts `require('electron')`
// and returns a minimal fake with a real ipcMain handle registry.
// ============================================================

const Module = require('module');

const handlers = new Map();        // channel -> handler fn

const ipcMain = {
  handle(channel, fn) { handlers.set(channel, fn); },
  on() {},
  removeHandler(channel) { handlers.delete(channel); },
};

const electronStub = {
  ipcMain,
  app: {
    whenReady: () => Promise.resolve(),
    on() {},
    setName() {},
    setAppUserModelId() {},
    dock: { setIcon() {} },
  },
  BrowserWindow: class BrowserWindow {
    static fromWebContents() { return null; }
    static getAllWindows() { return []; }
  },
  dialog: {
    showOpenDialogSync() { return undefined; },
    showSaveDialogSync() { return undefined; },
    showMessageBox() {},
  },
  nativeImage: { createFromPath: () => ({}) },
  Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
};

let installed = false;

function install() {
  if (installed) return electronStub;
  installed = true;
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, isMain);
  };
  return electronStub;
}

module.exports = { install, ipcMain, handlers, electronStub };
