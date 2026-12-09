; ============================================================
; SmartPDF - NSIS customisation
; ------------------------------------------------------------
; Writes a one-time "install anchor" into %APPDATA%\SmartPDF,
; which is the same folder Electron uses for userData. The app
; reads the file's creation time as the earliest possible
; installation date, so:
;
;   * re-installing the app does NOT reset the 30-day trial
;     (the anchor is never overwritten),
;   * uninstalling does NOT remove it
;     (deleteAppDataOnUninstall is false in package.json).
;
; The app also stores its trial start date in several other
; places, so deleting this file alone does not help either.
; ============================================================

!macro customInstall
  IfFileExists "$APPDATA\SmartPDF\install.anchor" smartpdf_anchor_done
    CreateDirectory "$APPDATA\SmartPDF"
    FileOpen $0 "$APPDATA\SmartPDF\install.anchor" w
    FileWrite $0 "smartpdf-install-anchor-v1"
    FileClose $0
  smartpdf_anchor_done:
!macroend
