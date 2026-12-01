# AUX33 AI helper for Windows (uses the NVIDIA graphics card, falls back to the processor).
# Paste into PowerShell:  irm https://raw.githubusercontent.com/richp718/RichpTV/claude/new-session-vhavih/aux33-streamer/ai/windows/install.ps1 | iex
$ErrorActionPreference = 'Stop'
$Home2 = Join-Path $env:USERPROFILE 'AUX33-AI'
$Raw = 'https://raw.githubusercontent.com/richp718/RichpTV/claude/new-session-vhavih/aux33-streamer/ai'
Write-Host "`n== AUX33 AI helper setup ==" -ForegroundColor Yellow

# 1) Python 3.12
$py = Get-Command py -ErrorAction SilentlyContinue
$hasPy = $false
if ($py) { try { & py -3.12 --version *> $null; $hasPy = ($LASTEXITCODE -eq 0) } catch { } }
if (-not $hasPy) {
  Write-Host "Installing Python 3.12 (one time)..." -ForegroundColor Cyan
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  $env:Path = [System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User')
}

# 2) Its own folder with the speech software (one time, 5-10 minutes)
New-Item -ItemType Directory -Force -Path $Home2 | Out-Null
$venvPy = Join-Path $Home2 'venv\Scripts\python.exe'
if (-not (Test-Path $venvPy)) {
  Write-Host "Installing the speech software (5-10 minutes, one time)..." -ForegroundColor Cyan
  & py -3.12 -m venv (Join-Path $Home2 'venv')
  & $venvPy -m pip install --upgrade pip
  & $venvPy -m pip install faster-whisper==1.2.1 'av==14.2.0' nvidia-cublas-cu12 'nvidia-cudnn-cu12==9.*'
}

# 3) The helper program itself (always the newest)
Invoke-WebRequest -UseBasicParsing "$Raw/worker.py" -OutFile (Join-Path $Home2 'worker.py')

# 4) A desktop shortcut to start it next time
$start = Join-Path $Home2 'Start AUX33 AI helper.bat'
@"
@echo off
title AUX33 AI helper - leave this window open
set MODEL=small.en
set LOW_PRIORITY=0
set MODELS_DIR=%USERPROFILE%\AUX33-AI\models
"%USERPROFILE%\AUX33-AI\venv\Scripts\python.exe" "%USERPROFILE%\AUX33-AI\worker.py"
pause
"@ | Set-Content -Encoding ASCII $start
$desk = [Environment]::GetFolderPath('Desktop')
Copy-Item $start (Join-Path $desk 'Start AUX33 AI helper.bat') -Force

# 5) Show this PC's address for the AUX33 Settings page
$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -like '192.168.*' -or $_.IPAddress -like '10.*' } | Select-Object -First 1).IPAddress
Write-Host "`nDone! In AUX33 Settings -> AI clips -> PC address, type:  $ip" -ForegroundColor Green
Write-Host "If Windows asks to allow access for Python, click 'Allow'." -ForegroundColor Green
Write-Host "Starting the helper now (first start downloads the speech model)...`n" -ForegroundColor Green
Start-Process -FilePath $start
