# Install release6 on Windows (Windows PowerShell 5.1 or PowerShell 7).
#
#   irm https://raw.githubusercontent.com/codenamezoo/self-evolving-agents/main/install.ps1 | iex
#
# or, from a downloaded copy, with options:
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Source <git url or folder>] [-Dir <folder>]
#              [-PersonalFolder <folder>] [-InstallPrereqs] [-NoShortcut] [-NoStart]
#
# What it does: checks Node.js 24+ and git, clones the app into one folder, adds one Start menu
# shortcut, and starts the app (your browser opens). It never adds anything that starts with Windows.
# Your personal folder (settings, records, keys) is created by the app at %USERPROFILE%\release6-home,
# or where -PersonalFolder says (the shortcut and the start then carry --home <folder>).
# To remove: delete the app folder, the Start menu shortcut, and (only if you want) the personal folder.

param(
  [string]$Source = 'https://github.com/codenamezoo/self-evolving-agents.git',
  [string]$Dir = (Join-Path $env:LOCALAPPDATA 'release6\app'),
  [string]$PersonalFolder = '',
  [switch]$InstallPrereqs,
  [switch]$NoShortcut,
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'

# Piped into iex this runs in the person's own window: exit would close it with the message unread.
function Stop-Install {
  if ($PSCommandPath) { exit 1 }
  throw 'release6 was not installed; the reason is above.'
}

function Say($text) { Write-Host "[release6] $text" }

function Find-Tool($name) {
  $c = Get-Command $name -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  return $null
}

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Need($name, $wingetId, $why) {
  if (Find-Tool $name) { return }
  if ($InstallPrereqs -and (Find-Tool 'winget')) {
    Say "installing $name with winget ($wingetId)"
    winget install --id $wingetId -e --source winget --accept-package-agreements --accept-source-agreements
    Refresh-Path
    if (Find-Tool $name) { return }
  }
  Say "$name is missing ($why)."
  Say "Install it, open a new PowerShell window, and run this installer again:"
  Say "  winget install --id $wingetId -e"
  Say "(or run this installer with -InstallPrereqs to let it do that)"
  Stop-Install
}

$started = Get-Date

Need 'node' 'OpenJS.NodeJS.LTS' 'the app runs on Node.js 24 or newer'
$nodeMajor = [int]((node --version).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 24) {
  Say "Node.js $(node --version) is too old; version 24 or newer is needed."
  Say "  winget upgrade --id OpenJS.NodeJS.LTS -e"
  Stop-Install
}
Need 'git' 'Git.Git' 'the app keeps its own code in git so every change can be undone'

if (Test-Path (Join-Path $Dir '.git')) {
  Say "already installed in $Dir - updating"
  git -C $Dir pull --ff-only
  if ($LASTEXITCODE -ne 0) {
    Say 'could not update: this copy has its own changes (approved repairs). It still works as it is.'
  }
} elseif ((Test-Path $Dir) -and (Get-ChildItem -Force $Dir | Select-Object -First 1)) {
  Say "$Dir exists and is not an install of this app; choose another folder with -Dir"
  Stop-Install
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path $Dir) | Out-Null
  Say "getting the app from $Source"
  git clone --quiet $Source $Dir
  if ($LASTEXITCODE -ne 0) { Say 'git clone failed'; Stop-Install }
}

$node = Find-Tool 'node'
$main = Join-Path $Dir 'src\main.js'
$PersonalFolder = $PersonalFolder.Replace('/', '\').TrimEnd('\')
if ($PersonalFolder -and -not "$PersonalFolder\".StartsWith("$($env:USERPROFILE.TrimEnd('\'))\", [StringComparison]::OrdinalIgnoreCase)) {
  Say "note: $PersonalFolder is outside your user folder; other accounts on this computer may be able to read it"
}
$homeArgs = @()
if ($PersonalFolder) { $homeArgs = @('--home', "`"$PersonalFolder`"") }
$runArgs = @("`"$main`"", '--open') + $homeArgs

if (-not $NoShortcut) {
  $menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'release6.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut($menu)
  $lnk.TargetPath = $node
  $lnk.Arguments = $runArgs -join ' '
  $lnk.WorkingDirectory = $Dir
  $lnk.Description = 'release6 - close its window to stop it'
  $lnk.Save()
  Say "Start menu shortcut: $menu"
}

$secs = [int]((Get-Date) - $started).TotalSeconds
Say "installed in $Dir ($secs s)"

if (-not $NoStart) {
  Say 'starting - your browser opens; close the app window to stop it'
  Start-Process -FilePath $node -ArgumentList $runArgs -WorkingDirectory $Dir
} else {
  Say "start it with:  node $($runArgs -join ' ')"
}
