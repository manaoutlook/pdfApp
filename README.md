# SmartPDF

> Desktop PDF application with preview, eSign, compression, merge, split, and format conversion.

SmartPDF is a cross-platform desktop PDF tool built with **Electron**. It provides drag-and-drop PDF preview, eSignature (image & mouse drawing), compression, page split/merge, and format conversion (to/from Word, Excel, text, and images).

---

## 📦 Installation

### Prerequisites (for building from source)

- **Node.js** ≥ 18.x
- **npm** ≥ 9.x
- **Git**

### 🪟 Windows

```powershell
# 1. Clone the repository
git clone https://github.com/manaoutlook/pdfApp.git
cd pdfApp

# 2. Install dependencies
npm install

# 3. Build the Windows installer (NSIS .exe)
npm run dist:win

# The installer will be in dist\SmartPDF-Setup-1.0.0.exe
```

**System requirements:**
- Windows 10 or later (64-bit)
- 500 MB free disk space

### 🍎 macOS (Intel & Apple Silicon M1/M2/M3)

```bash
# 1. Clone the repository
git clone https://github.com/manaoutlook/pdfApp.git
cd pdfApp

# 2. Install dependencies
npm install

# 3. Build the macOS DMG (universal: x64 + arm64)
npm run dist:mac

# The DMG will be in dist/SmartPDF-1.0.0-mac-arm64.dmg
```

#### If you get "SmartPDF is damaged and can't be opened"

This error occurs on unsigned development builds due to macOS Gatekeeper. To fix:

```bash
# Remove the quarantine attribute from the built app
xattr -cr /path/to/SmartPDF.app

# Or run the post-build helper
bash scripts/postbuild-macos.sh
```

For **production deployment**, sign the app with an Apple Developer ID:

```bash
CSC_LINK=/path/to/certificate.p12 CSC_KEY_PASSWORD=yourpassword npm run dist:mac
```

**System requirements:**
- macOS 11 (Big Sur) or later
- Apple Silicon or Intel processor
- 500 MB free disk space

### 🐧 Linux

```bash
# 1. Clone the repository
git clone https://github.com/manaoutlook/pdfApp.git
cd pdfApp

# 2. Install dependencies
npm install

# 3. Build Linux packages (AppImage + .deb)
npm run dist:linux
```

**Installing the AppImage:**

```bash
chmod +x dist/SmartPDF-1.0.0-linux-x86_64.AppImage
./dist/SmartPDF-1.0.0-linux-x86_64.AppImage
```

**Installing the .deb package (Debian/Ubuntu):**

```bash
sudo dpkg -i dist/smartpdf_1.0.0_amd64.deb
sudo apt-get install -f  # install any missing dependencies
smartpdf
```

**System requirements:**
- Ubuntu 20.04+ or any modern Linux distribution (64-bit)
- Dependencies: `libgtk-3-0`, `libnotify4`, `libnss3`, `libxss1`, `libxtst6`, `xdg-utils`, `libatspi2.0-0`, `libuuid1`, `libappindicator1`
- 500 MB free disk space

---

## 🚀 Quick Start (Development)

```bash
# Install dependencies
npm install

# Run in development mode
npm start
```

This launches the app directly from source without building an installer.

### Helper scripts (start / stop in the background)

```bash
./start_app.sh              # start in the background, waits for a healthy boot
./start_app.sh --foreground # run attached to this terminal (Ctrl+C quits)
./start_app.sh --restart    # stop the running instance, then start
./start_app.sh --log        # start if needed, then follow the app log
./start_app.sh --status     # is it running?
./stop_app.sh               # graceful stop (SIGTERM → SIGKILL after 10s)
./stop_app.sh --force       # SIGKILL immediately
./stop_app.sh --status      # same report, changes nothing
```

`start_app.sh` launches Electron directly from this checkout, verifies the main
process actually booted (all IPC handlers registered), and refuses to start a
second instance — no `singleInstanceLock` is used by the app itself. Runtime
state lives in the git-ignored `.run/` folder (`app.pid`, `app.log`, plus one
`app.log.prev`). `stop_app.sh` also sweeps Electron processes from this checkout
that were started manually with `npm start`.

If startup fails, the last 25 log lines are printed and the half-started
instance is cleaned up.

---

## 🏗️ Build Commands

| Command | Description |
|---------|-------------|
| `npm start` | Run in development mode |
| `npm run pack` | Package to directory (no installer) |
| `npm run dist:win` | Build Windows NSIS installer (.exe) |
| `npm run dist:mac` | Build macOS DMG for x64 + arm64 |
| `npm run dist:linux` | Build Linux AppImage + .deb |
| `npm run dist:current` | Build for current platform only |
| `npm run dist:all` | Build all possible platforms |
| `npm run postbuild:mac` | Remove quarantine flags from macOS build |
| `npm run postbuild:linux` | Verify Linux build artifacts |
| `npm run postbuild:win` | Verify Windows build artifacts |

### Cross-platform build helper

```bash
# Build everything possible on this machine
./scripts/build-all.sh

# Build only for macOS
./scripts/build-all.sh mac

# Build only for Windows
./scripts/build-all.sh win

# Build only for Linux
./scripts/build-all.sh linux
```

---

## 📁 Project Structure

```
pdfApp/
├── assets/                     # App icons — logo-smartpdf.svg is the vector source;
│                               #   logo.png/.ico/.icns are generated from it
├── build/                      # Build resources (installer.nsh = install anchor)
├── entitlements.mac.plist      # macOS hardened runtime entitlements
├── main/                       # Electron main process
│   ├── main.js                 # Main entry point, window & menu setup
│   ├── ipc-handlers/           # IPC handlers for each feature
│   │   ├── compress-handler.js
│   │   ├── convert-handler.js
│   │   ├── esign-handler.js
│   │   ├── license-handler.js  # license:get-status/activate/deactivate
│   │   ├── merge-handler.js
│   │   ├── preview-handler.js
│   │   └── split-handler.js
│   ├── licensing/              # Trial + Ed25519 licence keys (see Licensing)
│   │   ├── envelope.js
│   │   ├── machine-id.js
│   │   ├── trial.js
│   │   ├── license-token.js
│   │   ├── store.js
│   │   ├── license-manager.js
│   │   ├── activation-window.js
│   │   └── public-key.pem      # Embedded public key (private key is never shipped)
│   └── utils/
│       └── file-dialogs.js     # File dialog helpers
├── renderer/                   # Renderer process (frontend)
│   ├── index.html              # Shell HTML
│   ├── main.js                 # Shell JS (navigation, tabs, status bar, trial badge)
│   ├── license.html            # Activation window
│   ├── license.js              # Activation window logic
│   ├── features/               # Feature views
│   │   ├── compress/
│   │   ├── convert/
│   │   ├── create-pdf/
│   │   ├── esign/
│   │   ├── merge/
│   │   ├── preview/
│   │   └── split/
│   ├── shared/
│   │   ├── components/         # Shared UI components
│   │   └── services/           # Shared services (thumbnail renderer)
│   └── styles/
│       └── global.css          # Global styles
├── scripts/
│   ├── build-all.sh            # Cross-platform build helper
│   ├── fix-macos-branding.js   # macOS setup (safe, no binary mods)
│   ├── generate-license-keypair.js  # Vendor: create Ed25519 keypair (once)
│   ├── issue-license.js        # Vendor: issue/verify licence keys
│   ├── keys/                   # Vendor private key (GITIGNORED, never ship)
│   ├── postbuild-linux.sh      # Linux post-build verification
│   ├── postbuild-macos.sh      # macOS quarantine removal
│   ├── postbuild-windows.ps1   # Windows post-build verification
│   ├── postinstall.js          # Cross-platform post-install setup
│   └── render-logo.py          # SVG → logo.png/.ico/.icns (python3 render-logo.py --all)
├── package.json
├── LICENSE
└── README.md
```

---

## 🔧 Build Configuration

### macOS signing (for distribution)

To sign the macOS app for distribution outside the Mac App Store:

```bash
# Set environment variables
export CSC_LINK="/path/to/Developer ID Application certificate.p12"
export CSC_KEY_PASSWORD="certificate-password"
export APPLE_TEAM_ID="your-team-id"

# Build signed DMG
npm run dist:mac
```

### Windows signing (for distribution)

```bash
# Set environment variables
export CSC_LINK="/path/to/authenticode.p12"
export CSC_KEY_PASSWORD="certificate-password"

# Build signed installer
npm run dist:win
```

---

## 🔐 Licensing (30-day trial & offline activation)

SmartPDF runs a **30-day trial** and can be unlocked with an **offline, Ed25519-signed licence key** — no server, no network call, no phone-home.

### What the customer sees

| Status | Meaning | App runs? |
|--------|---------|-----------|
| `trial` | Inside the 30-day trial | ✅ yes (badge shows days left) |
| `licensed` | Valid licence key stored | ✅ yes |
| `trial-expired` | Trial over, no licence | ❌ activation window only |
| `tampered` | Trial record on disk was edited/replaced | ❌ activation window only |
| `clock-tampered` | System clock moved backwards (> 1 h) | ❌ activation window only |

The trial badge in the toolbar (and **Help → Licence Activation…** / **SmartPDF → Licence Activation…** on macOS) opens the activation window, which shows the days left, the licence details and the machine id.

### Why the trial survives uninstall / reinstall

* The trial record is a signed envelope (`SMARTPDF-ENTITLEMENT-1.<payload>.<hmac>`) written to **several independent locations**, and the app always takes the **earliest `firstRun`** it can find:

  | Platform | Locations |
  |----------|-----------|
  | Windows | `%APPDATA%\SmartPDF`, `%PROGRAMDATA%\SmartPDF`, `HKCU\Software\SmartPDF`, userData |
  | macOS | `~/Library/Application Support/SmartPDF`, `~/Library/Preferences/SmartPDF`, `/Users/Shared/SmartPDF`, userData |
  | Linux | `~/.config/SmartPDF`, `~/.local/share/SmartPDF`, `~/.smartpdf`, userData |

* The Windows installer writes `%APPDATA%\SmartPDF\install.anchor` **once, never overwriting it** (`build/installer.nsh`, `deleteAppDataOnUninstall: false`). Its file-creation time is used as the installation date even if every record file is deleted.
* A `maxSeen` monotonic timestamp (1 h tolerance) means moving the clock back is detected and does not restore trial days — or extend a licence.
* Deleting/editing a record is detected because each copy is HMAC-sealed → status `tampered` instead of a fresh 30 days.

> **Tamper-evident, not tamper-proof.** The HMAC secret ships inside the app, so it is a *tripwire* against the "edit the file / delete the folder" class of reset. The unforgeable authority is the Ed25519 licence token: only the vendor's private key (never shipped) can mint one.

### Issuing a licence key (vendor only)

The keypair is generated **once per product line**:

```bash
npm run license:keypair          # → main/licensing/public-key.pem (ship this)
                                 # → scripts/keys/license-private.pem (NEVER ship / commit)
```

> ⚠️ Back up `scripts/keys/license-private.pem` somewhere safe (password manager / offline vault). If it is lost you can never issue another key for existing builds; if it leaks, anyone can mint licences. `scripts/keys/` is gitignored, and packaging verification fails if a private key appears under `main/`.

### License Studio — the vendor's key-issuing UI (local only)

A small desktop interface for issuing and verifying keys lives at
`tools/license-studio/`, entirely separate from the SmartPDF app:

```bash
npm run license:studio                 # opens the GUI (Issue / Verify / History tabs)
npm run license:studio:start           # …or start it in the background
npm run license:studio:stop            # …and shut it down again
npm run license:studio:test            # headless tests for its signing core
```

> 🔒 `tools/license-studio/` is **never shipped and never committed**: it is
> gitignored, excluded from `electron-builder` via `"!tools/**"`, refuses to
> boot from a packaged app, and `npm run test:packaging` fails if the studio or
> a private key shows up inside a built app. Keep it on the vendor machine.

The **Issue key** tab signs with `scripts/keys/license-private.pem`, then
re-verifies the result against the embedded public key before displaying it, so
a key that cannot activate is never shown. The **Verify key** tab reports
signature validity, expiry, edition and whether a key would activate on a given
machine id — handy for support tickets. The **History** tab is a local SQLite
ledger of everything issued on this machine (searchable, filterable by
active/expired, CSV export), stored outside the repo in
`~/Library/Application Support/SmartPDF License Studio/licence-ledger.db`;
it uses Node's built-in `node:sqlite`, so no dependency is added. Licences
remain verifiable offline from the key itself — the ledger is a convenience for
re-sending keys, not a licence server. See `tools/license-studio/README.md`.

Then issue keys with the CLI:

```bash
# 1 year, bound to the machine id shown in the customer's activation window
node scripts/issue-license.js --customer "ACME Ltd" --email ops@acme.com \
     --days 365 --machine SPDF-1A2B-3C4D-5E6F-7A8B

# until a fixed date, usable on any computer
node scripts/issue-license.js --customer "ACME Ltd" --expires 2027-03-31 --machine any

# perpetual, Pro edition
node scripts/issue-license.js --customer "ACME Ltd" --perpetual --edition Pro

# also save the key to a file
node scripts/issue-license.js --customer "ACME Ltd" --days 365 --out keys/acme.txt
```

The human-readable summary goes to **stderr**, the key itself to **stdout** (one line — perfect for piping into an e-mail or CRM).

Supported flags: `--customer`, `--email`, `--edition`, `--days`, `--expires YYYY-MM-DD`, `--perpetual`, `--machine <id|any>`, `--license-id <ref>`, `--out <file>`.

### Verifying / inspecting a key

```bash
node scripts/issue-license.js --verify "SPDF1...."
node scripts/issue-license.js --verify "SPDF1...." --machine SPDF-1A2B-3C4D-5E6F-7A8B   # would it activate there?
```

`--verify` checks the signature, expiry and (optionally) machine binding, and never needs the private key. It exits non-zero on an invalid key.

### Key format

```
SPDF1.<base64url(license JSON)>.<base64url(Ed25519 signature)>
```

```json
{ "v": 1, "lid": "SPDF-1A2B3C4D", "cus": "ACME Ltd", "eml": "ops@acme.com",
  "ed": "Pro", "iat": 1765000000000, "exp": 1796534400000, "mid": "SPDF-1A2B-3C4D-5E6F-7A8B" }
```

`exp: null` = perpetual. `mid: "*"` = any machine. Activation re-verifies the key on every launch, so an expired key falls back to the trial (and then to `trial-expired`).

### Licensing source map

| Path | Role |
|------|------|
| `main/licensing/envelope.js` | HMAC-sealed local record (tamper evidence) |
| `main/licensing/trial.js` | Pure trial date maths + clock-rollback detection |
| `main/licensing/machine-id.js` | Salted `SPDF-XXXX-…` hardware fingerprint |
| `main/licensing/license-token.js` | Ed25519 token issue/verify |
| `main/licensing/store.js` | Redundant per-OS storage + install anchors |
| `main/licensing/license-manager.js` | `LicenseManager`: status, activate, deactivate |
| `main/licensing/activation-window.js` | Activation / gate window |
| `main/ipc-handlers/license-handler.js` | `license:*` IPC channels |
| `main/licensing/public-key.pem` | Public key embedded in the app |
| `scripts/generate-license-keypair.js`, `scripts/issue-license.js` | Vendor tooling |
| `build/installer.nsh` | NSIS hook writing the install anchor |

While the app is not licensed, `main/main.js` refuses every IPC channel except `license:*`, and the main window is never created — only the activation window is shown.

### Tests

```bash
npm run test:licensing     # 28 unit tests: envelope, trial, rollback, reinstall, tokens, IPC
npm run test:all           # headless conversion suite (includes the licensing tests)
npm run test:packaging     # also verifies the licence assets/key ship with the app
```

---

## 📄 Features

| Feature | Description |
|---------|-------------|
| **Preview** | Drag-and-drop PDF viewer with page thumbnails, zoom, page navigation |
| **eSign** | Sign PDFs with image signatures or mouse drawing |
| **Compress** | Reduce PDF file size |
| **Merge** | Combine multiple PDFs into one |
| **Split** | Split PDF into separate pages or ranges |
| **Convert** | Convert PDF to/from Word, Excel, text, images |
| **To PDF** | Create PDFs from Word, Excel, text files |

---

## 📝 License

ISC License — see [LICENSE](LICENSE) for details.

---

## 👤 Author

SmartPDF <hello@smartpdf.app>