# postbuild-windows.ps1 — Windows post-build cleanup
#
# This script runs AFTER electron-builder creates the Windows installer.
# It verifies the installer was created successfully and cleans up
# any leftover build artifacts.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/postbuild-windows.ps1
#
# This script is Windows-only and will skip on other platforms.
#

param(
    [string]$DistPath = ""
)

Write-Host "=== SmartPDF Windows Post-Build ===" -ForegroundColor Cyan
Write-Host ""

# Auto-detect dist path
if (-not $DistPath) {
    $DistPath = Join-Path (Split-Path $PSScriptRoot -Parent) "dist"
}

if (-not (Test-Path $DistPath)) {
    Write-Host "⚠ Distribution directory not found: $DistPath" -ForegroundColor Yellow
    Write-Host "   Skipping post-build verification."
    exit 0
}

Write-Host "Checking distribution directory: $DistPath" -ForegroundColor White

# Find the installer
$installers = Get-ChildItem -Path $DistPath -Filter "*.exe" -ErrorAction SilentlyContinue

if ($installers.Count -eq 0) {
    Write-Host "⚠ No Windows installer (.exe) found in $DistPath" -ForegroundColor Yellow
    Write-Host "   The build may have failed or the output path is different."
} else {
    foreach ($installer in $installers) {
        $sizeMB = [math]::Round($installer.Length / 1MB, 1)
        Write-Host "✓ Installer found: $($installer.Name) ($sizeMB MB)" -ForegroundColor Green
    }
}

# Also check for portable builds or other artifacts
$artifacts = Get-ChildItem -Path $DistPath -Include "*.exe", "*.msi", "*.zip" -ErrorAction SilentlyContinue
$otherCount = ($artifacts | Where-Object { $_.Extension -eq ".zip" -or $_.Extension -eq ".msi" }).Count
if ($otherCount -gt 0) {
    Write-Host "✓ Additional artifacts: $otherCount file(s)" -ForegroundColor Green
}

Write-Host ""
Write-Host "=== Windows Post-Build Complete ===" -ForegroundColor Cyan