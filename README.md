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
├── assets/                     # App icons (icns, ico, png, svg)
├── build/                      # Build resources
├── entitlements.mac.plist      # macOS hardened runtime entitlements
├── main/                       # Electron main process
│   ├── main.js                 # Main entry point, window & menu setup
│   ├── ipc-handlers/           # IPC handlers for each feature
│   │   ├── compress-handler.js
│   │   ├── convert-handler.js
│   │   ├── esign-handler.js
│   │   ├── merge-handler.js
│   │   ├── preview-handler.js
│   │   └── split-handler.js
│   └── utils/
│       └── file-dialogs.js     # File dialog helpers
├── renderer/                   # Renderer process (frontend)
│   ├── index.html              # Shell HTML
│   ├── main.js                 # Shell JS (navigation, tabs, status bar)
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
│   ├── postbuild-linux.sh      # Linux post-build verification
│   ├── postbuild-macos.sh      # macOS quarantine removal
│   ├── postbuild-windows.ps1   # Windows post-build verification
│   ├── postinstall.js          # Cross-platform post-install setup
│   └── render-logo.py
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