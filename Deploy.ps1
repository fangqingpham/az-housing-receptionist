$ErrorActionPreference = "Stop"

function Write-Step {
  param([string]$Message)
  Write-Host ""
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Require-Command {
  param(
    [string]$Name,
    [string]$InstallHint
  )

  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "$Name is not installed or not on PATH. $InstallHint"
  }
}

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host "A-Z Housing AI Receptionist deploy helper" -ForegroundColor Green
Write-Host "Project: $root"

Require-Command "git" "Install Git for Windows, then reopen this deploy window."
Require-Command "npm" "Install Node.js LTS from https://nodejs.org, then reopen this deploy window."

Write-Step "Checking project files"
if (-not (Test-Path ".\package.json")) {
  throw "package.json was not found. Put Deploy.bat and Deploy.ps1 in the project root."
}

if (-not (Test-Path ".\src\server.js")) {
  throw "src\server.js was not found. The app files must be inside the src folder."
}

Write-Step "Installing dependencies if needed"
npm install

Write-Step "Checking JavaScript syntax"
node --check ".\src\server.js"
node --check ".\src\config.js"
node --check ".\src\googleSheets.js"
node --check ".\src\notify.js"
node --check ".\src\realtimeProvider.js"
node --check ".\src\realtimeSession.js"
node --check ".\src\receptionistPrompt.js"
node --check ".\src\twilio.js"

Write-Step "Checking Git remote"
$remote = git remote get-url origin 2>$null
if (-not $remote) {
  throw "No GitHub remote named origin is configured. Add it first, then run Deploy.bat again."
}
Write-Host "origin: $remote"

Write-Step "Preparing commit"
$status = git status --porcelain
if ($status) {
  git add .
  $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm"
  git commit -m "Deploy update $timestamp"
} else {
  Write-Host "No local changes to commit."
}

Write-Step "Pushing to GitHub"
git push origin main

Write-Step "Railway deploy"
$railway = Get-Command "railway" -ErrorAction SilentlyContinue
if ($railway) {
  Write-Host "Railway CLI found. Running railway up..."
  railway up
} else {
  Write-Host "Railway CLI was not found. If your Railway project is connected to GitHub, the push above starts the deploy automatically."
  Write-Host "To enable direct deploys from this button, install Railway CLI and run 'railway link' once."
}

Write-Host ""
Write-Host "Deploy command finished." -ForegroundColor Green
Write-Host "Next: check your Railway service logs and /health URL."
