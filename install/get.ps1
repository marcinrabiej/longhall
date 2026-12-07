# Longhall bootstrap for Windows, published as https://longhall.ai/install.ps1:
#
#   irm https://longhall.ai/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://longhall.ai/install.ps1))) -Yes -- hub --yes --name pc
#
# Longhall does not run natively on Windows (sessions run in tmux; the agent and the
# hub talk over Unix sockets). This script prepares WSL 2 with Ubuntu and then runs the
# Linux bootstrap (https://longhall.ai/install.sh) inside Ubuntu as your Linux user.
# It checks, and offers to fix one step at a time, asking before each change:
#   Windows build, WSL installed and current, WSL 2, an initialised Ubuntu distribution
#   with a normal (non-root) user, systemd, systemd lingering, and an optional
#   keep-alive task that keeps Ubuntu running in the background while you are signed in.
# It never restarts Windows and never schedules anything without asking.
#
# Options (only with the scriptblock form above; `irm | iex` cannot pass any):
#   -Yes            answer yes to questions that change nothing destructive
#   -AllowShutdown  with -Yes, also allow restarting Ubuntu or WSL (closes its windows)
#   -Distro NAME    WSL distribution to use or install (default Ubuntu)
#   -NoKeepAlive    do not offer the keep-alive task
#   -- ARGS...      everything after -- goes to the Longhall installer (wizard)
#
# Environment (mostly for tests):
#   LONGHALL_INSTALL_URL    Linux bootstrap to run (default https://longhall.ai/install.sh)
#   LONGHALL_DOWNLOAD_BASE  passed through to the Linux bootstrap
#
# Windows PowerShell 5.1 compatible and ASCII only. Everything runs from the single
# call on the last line, so a truncated download runs nothing. All calls into wsl.exe,
# the registry, Windows features and Task Scheduler go through the small Lh* wrapper
# functions below so that tests can replace them (install/test/get-ps1.Tests.ps1).

[CmdletBinding(PositionalBinding = $false)]
param(
  [switch]$Yes,
  [switch]$AllowShutdown,
  [string]$Distro = 'Ubuntu',
  [switch]$NoKeepAlive,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$WizardArgs
)

# ---------------------------------------------------------------- constants

function Get-LhConstant {
  @{
    DefaultInstallUrl = 'https://longhall.ai/install.sh'
    PublishedUrl      = 'https://longhall.ai/install.ps1'
    TaskName          = 'Longhall WSL keep-alive'
    MinBuild          = 19041
    MinWslVersion     = [version]'0.67.6'
    Marker            = 'LONGHALL-STOP: '
  }
}

# ---------------------------------------------------------------- Windows-side wrappers (mocked in tests)

function Get-LhWindowsInfo {
  $onWindows = $env:OS -eq 'Windows_NT'
  $build = 0; $productType = 1
  if ($onWindows) {
    $build = [Environment]::OSVersion.Version.Build
    try { $productType = [int](Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop).ProductType } catch { $productType = 1 }
  }
  [pscustomobject]@{ IsWindows = $onWindows; Build = $build; IsServer = ($productType -ne 1); Arch = $env:PROCESSOR_ARCHITECTURE }
}

function Test-LhAdmin {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch { return $false }
}

function Test-LhInteractive {
  try { return [Environment]::UserInteractive -and -not [Console]::IsInputRedirected } catch { return $false }
}

# $true: virtualization usable; $false: firmware reports it off; $null: unknown.
function Test-LhVirtualization {
  try {
    if ((Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).HypervisorPresent) { return $true }
    $cpu = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)[0]
    if ($null -ne $cpu.VirtualizationFirmwareEnabled) { return [bool]$cpu.VirtualizationFirmwareEnabled }
  } catch { Write-Verbose "virtualization check unavailable: $_" }
  return $null
}

# DefaultVersion of new WSL distributions from the per-user registry; $null when not set.
function Get-LhDefaultWslVersion {
  try {
    $v = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -Name DefaultVersion -ErrorAction Stop
    return [int]$v.DefaultVersion
  } catch { return $null }
}

# Runs wsl.exe and captures its output. wsl.exe writes UTF-16LE for its own messages
# unless WSL_UTF8=1 is honoured; ConvertFrom-LhWslText copes with both.
function Invoke-LhWsl {
  param([string[]]$Arguments)
  Assert-LhSafeArgument $Arguments
  $ErrorActionPreference = 'Continue'
  $old = $env:WSL_UTF8
  $env:WSL_UTF8 = '1'
  try {
    $out = & wsl.exe @Arguments 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
  } catch {
    $out = @("$_"); $code = 9009
  } finally { $env:WSL_UTF8 = $old }
  [pscustomobject]@{ ExitCode = $code; Output = (ConvertFrom-LhWslText ($out -join "`n")) }
}

# Runs wsl.exe attached to this console, so Linux gets a terminal (arrow keys work).
# Start-Process -NoNewWindow keeps the console handles; `& wsl.exe` inside a function whose
# result is assigned would capture stdout and take the terminal away.
function Invoke-LhWslInteractive {
  param([string[]]$Arguments)
  Assert-LhSafeArgument $Arguments
  $p = Start-Process -FilePath 'wsl.exe' -ArgumentList (ConvertTo-LhCommandLine $Arguments) -NoNewWindow -Wait -PassThru
  return $p.ExitCode
}

# Runs a PowerShell command in a new elevated window (UAC prompt) and waits for it.
function Start-LhElevated {
  param([string]$Command)
  $bytes = [Text.Encoding]::Unicode.GetBytes($Command)
  $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', [Convert]::ToBase64String($bytes))
  return $p.ExitCode
}

# Task names are shared by every user of the computer, so a task with this name can belong to
# someone else: only the current user's task counts.
function Get-LhKeepAliveTask {
  param([string]$TaskName)
  try { $t = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop } catch { return $null }
  $owner = ("$($t.Principal.UserId)" -split '\\')[-1]
  if ($owner -ine $env:USERNAME) { return $null }
  return $t
}

# A per-user task: starts at your sign-in, in your session, without administrator rights,
# and keeps one hidden wsl.exe (running `sleep infinity` in the distribution) alive so that
# WSL does not stop Ubuntu when its last window closes.
function Register-LhKeepAliveTask {
  param([string]$TaskName, [string]$Distro)
  $user = "$env:USERDOMAIN\$env:USERNAME"
  $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $action = New-ScheduledTaskAction -Execute $ps -Argument (Get-LhKeepAliveArgument $Distro)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
  $description = "Keeps the WSL distribution $Distro running while you are signed in, so the Longhall hub and agent keep working. Created by the Longhall installer. Remove with: Unregister-ScheduledTask -TaskName '$TaskName' -Confirm:`$false"
  # -ErrorAction Stop: these module cmdlets do not see the caller's $ErrorActionPreference.
  # No -Force: a task with this name that belongs to another user must not be replaced.
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $description -ErrorAction Stop | Out-Null
  # Starting needs an interactive sign-in; without one the task waits for the next sign-in.
  try { Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop; Start-Sleep -Seconds 2 } catch { return 'Ready' }
  try { return "$((Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop).State)" } catch { return 'Ready' }
}

# The task name, and the name used when another user of this computer already has that one.
function Get-LhKeepAliveNameList {
  $base = (Get-LhConstant).TaskName
  return @($base, "$base ($env:USERNAME)")
}

function Get-LhKeepAliveRemoval {
  param([string]$TaskName)
  return "Unregister-ScheduledTask -TaskName '" + ($TaskName -replace "'", "''") + "' -Confirm:`$false"
}

# The panel port the wizard was asked for (--port N or --port=N), otherwise the default.
function Get-LhPanelPort {
  param([string[]]$WizardArgs)
  $a = @($WizardArgs)
  for ($i = 0; $i -lt $a.Count; $i++) {
    $v = $null
    if ($a[$i] -eq '--port' -and $i + 1 -lt $a.Count) { $v = $a[$i + 1] }
    elseif ("$($a[$i])" -match '^--port=(.+)$') { $v = $Matches[1] }
    if ($v -match '^\d{1,5}$' -and [int]$v -ge 1 -and [int]$v -le 65535) { return [int]$v }
  }
  return 8740
}

function Read-LhAnswer {
  param([string]$Prompt)
  return (Read-Host -Prompt $Prompt)
}

function Write-LhLine {
  param([string]$Text, [string]$Color = '')
  if ($Color) { Write-Host $Text -ForegroundColor $Color } else { Write-Host $Text }
}

# ---------------------------------------------------------------- pure helpers (tested directly)

# Arguments reach wsl.exe through Windows command-line quoting, which Windows PowerShell 5.1
# does not escape for embedded double quotes. Nothing this script passes contains one;
# anything user-controlled travels base64-encoded instead.
function Assert-LhSafeArgument {
  param([string[]]$Arguments)
  foreach ($a in $Arguments) {
    if ($a -match '["\x00]') { throw "internal error: unsafe wsl.exe argument: $a" }
  }
}

# Removes the NUL bytes and byte-order marks left when UTF-16LE output is read as an
# 8-bit code page, and normalises line ends.
function ConvertFrom-LhWslText {
  param([string]$Text)
  if ($null -eq $Text) { return '' }
  $t = $Text -replace "`0", ''
  $t = $t -replace '^[\uFEFF\u00FF\u00FE\u00A0\u25A0\u00EF\u00BB\u00BF]+', ''
  $t = $t -replace "`r", ''
  return $t.Trim()
}

# Parses `wsl --list --verbose`. Header and state words are localised, so only the
# position matters: an optional "*" (default), the name, the state, the version.
function ConvertFrom-LhWslList {
  param([string]$Text)
  $rows = @()
  $lines = (ConvertFrom-LhWslText $Text) -split "`n"
  foreach ($line in $lines) {
    $l = $line.Trim()
    if (-not $l) { continue }
    $isDefault = $l.StartsWith('*')
    if ($isDefault) { $l = $l.Substring(1).Trim() }
    $parts = @($l -split '\s+')
    if ($parts.Count -lt 3) { continue }
    $version = $parts[$parts.Count - 1]
    if ($version -notmatch '^[12]$') { continue }
    $rows += [pscustomobject]@{
      Name = $parts[0]
      State = (($parts[1..($parts.Count - 2)]) -join ' ')
      Version = [int]$version
      IsDefault = $isDefault
    }
  }
  return , $rows
}

# The first x.y.z in `wsl --version` is the WSL version; $null when absent (old inbox WSL).
function Get-LhWslVersionNumber {
  param([string]$Text)
  $m = [regex]::Match((ConvertFrom-LhWslText $Text), '(\d+)\.(\d+)\.(\d+)')
  if (-not $m.Success) { return $null }
  return [version]$m.Value
}

# Joins arguments into one Windows command line (Start-Process does not quote them).
# Arguments never contain double quotes (Assert-LhSafeArgument).
function ConvertTo-LhCommandLine {
  param([string[]]$Arguments)
  $parts = @()
  foreach ($a in $Arguments) {
    if ($a -eq '') { $parts += '""' }
    elseif ($a -match '\s') { $parts += '"' + ($a -replace '(\\+)$', '$1$1') + '"' }
    else { $parts += $a }
  }
  return ($parts -join ' ')
}

function ConvertTo-LhBashQuoted {
  param([AllowEmptyString()][string]$Value)
  return "'" + ($Value -replace "'", "'\''") + "'"
}

function ConvertTo-LhPowerShellQuoted {
  param([AllowEmptyString()][string]$Value)
  if ($Value -match '^[A-Za-z0-9_./:@=+,-]+$' -and $Value -notmatch '^-') { return $Value }
  return "'" + ($Value -replace "'", "''") + "'"
}

# Same rules as release.mjs: https, or plain http only to this computer (tests).
function Test-LhUrl {
  param([string]$Url)
  if ($Url -match '[\s''"`$\\]') { return $false }
  if ($Url -match '^https://[A-Za-z0-9.-]+(:\d+)?(/[^?#]*)?$') { return $true }
  if ($Url -match '^http://(127\.0\.0\.1|localhost)(:\d+)?(/[^?#]*)?$') { return $true }
  return $false
}

function Test-LhDistroName {
  param([string]$Name)
  return $Name -match '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
}

# Wraps a bash script so it can be passed to wsl.exe as plain arguments: the script travels
# base64-encoded (no quotes, no spaces) and runs with the console still attached as stdin.
function Get-LhBashCommand {
  param([string]$Script, [switch]$Login)
  $s = $Script -replace "`r`n", "`n"
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s))
  $flag = '-c'
  if ($Login) { $flag = '-lc' }
  return @('bash', $flag, "source <(printf %s $b64 | base64 -d)")
}

# The script run inside the distribution as the default user: download the Linux bootstrap
# and pass the wizard arguments through, each one single-quoted for bash.
function Get-LhBootstrapScript {
  param([string]$Url, [string[]]$WizardArgs, [string]$DownloadBase = '', [string]$InstallUrlForWizard = '')
  $quoted = @()
  foreach ($a in @($WizardArgs)) { if ($null -ne $a) { $quoted += (ConvertTo-LhBashQuoted $a) } }
  $proto = ''
  if ($Url -like 'https://*') { $proto = "--proto '=https' --proto-redir '=https' " }
  $lines = @(
    'set -o pipefail'
    'cd ~ || exit 1'
    "command -v curl >/dev/null 2>&1 || { echo 'Longhall install: curl is missing in this Linux. Run: sudo apt-get update && sudo apt-get install -y curl, then run the Windows installer again.' >&2; exit 1; }"
  )
  if ($DownloadBase) { $lines += 'export LONGHALL_DOWNLOAD_BASE=' + (ConvertTo-LhBashQuoted $DownloadBase) }
  if ($InstallUrlForWizard) { $lines += 'export LONGHALL_INSTALL_URL=' + (ConvertTo-LhBashQuoted $InstallUrlForWizard) }
  $lines += "curl -fsSL $proto" + (ConvertTo-LhBashQuoted $Url) + ' | bash -s --' + $(if ($quoted.Count) { ' ' + ($quoted -join ' ') } else { '' })
  return ($lines -join "`n") + "`n"
}

function Get-LhBootstrapWslCommand {
  param([string]$Distro, [string]$Script)
  return @('-d', $Distro, '--exec') + (Get-LhBashCommand -Script $Script -Login)
}

# Idempotent edit of /etc/wsl.conf, run as root: sets systemd=true in [boot], keeps every
# other line, backs the original up once to /etc/wsl.conf.longhall.bak and prints
# "changed" or "unchanged".
function Get-LhWslConfScript {
  return @'
set -eu
f="${LONGHALL_WSL_CONF:-/etc/wsl.conf}"
tmp="$(mktemp)"
if [ -f "$f" ]; then
  awk '
    function header(line) { return line ~ /^[ \t]*\[[^]]*\][ \t\r]*$/ }
    function isboot(line) { return line ~ /^[ \t]*\[[ \t]*[Bb][Oo][Oo][Tt][ \t]*\][ \t\r]*$/ }
    BEGIN { inboot = 0; done = 0; seen = 0 }
    header($0) {
      if (inboot && !done) { print "systemd=true"; done = 1 }
      inboot = isboot($0); if (inboot) seen = 1
      print; next
    }
    inboot && /^[ \t]*systemd[ \t]*=/ { if (!done) { print "systemd=true"; done = 1 }; next }
    { print }
    END {
      if (inboot && !done) { print "systemd=true"; done = 1 }
      if (!seen) { print ""; print "[boot]"; print "systemd=true" }
    }
  ' "$f" > "$tmp"
  if cmp -s "$tmp" "$f"; then rm -f "$tmp"; echo unchanged; exit 0; fi
  [ -e "$f.longhall.bak" ] || cp -p "$f" "$f.longhall.bak"
  cat "$tmp" > "$f"
  rm -f "$tmp"
else
  printf '[boot]\nsystemd=true\n' > "$tmp"
  install -m 644 "$tmp" "$f"
  rm -f "$tmp"
fi
echo changed
'@
}

# The keep-alive task's PowerShell arguments: a hidden window that holds one wsl.exe open.
function Get-LhKeepAliveArgument {
  param([string]$Distro)
  return "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"wsl.exe -d $Distro --exec sleep infinity`""
}

# The command that reruns this installer with the same options.
function Get-LhRerunCommand {
  param($Options)
  $parts = @()
  if ($Options.Yes) { $parts += '-Yes' }
  if ($Options.AllowShutdown) { $parts += '-AllowShutdown' }
  if ($Options.Distro -and $Options.Distro -ne 'Ubuntu') { $parts += '-Distro ' + (ConvertTo-LhPowerShellQuoted $Options.Distro) }
  if ($Options.NoKeepAlive) { $parts += '-NoKeepAlive' }
  $wargs = @($Options.WizardArgs | Where-Object { $null -ne $_ })
  if ($wargs.Count) { $parts += '--'; foreach ($a in $wargs) { $parts += (ConvertTo-LhPowerShellQuoted $a) } }
  $url = (Get-LhConstant).PublishedUrl
  if (-not $parts.Count) { return "irm $url | iex" }
  return "& ([scriptblock]::Create((irm $url))) " + ($parts -join ' ')
}

# ---------------------------------------------------------------- flow

function Stop-Lh {
  param([string]$Message)
  throw ((Get-LhConstant).Marker + $Message)
}

function Write-LhStep { param([string]$Text) Write-LhLine "==> $Text" }

# kind 'normal': -Yes answers yes. kind 'restart' (stops running Linux programs): only
# -AllowShutdown answers yes; otherwise the user is asked, and without a console it is no.
function Confirm-Lh {
  param($Ctx, [string]$Question, [string]$Kind = 'normal')
  if ($Kind -eq 'restart') {
    if ($Ctx.Yes -and $Ctx.AllowShutdown) { Write-LhLine "$Question [y/N] yes (-AllowShutdown)"; return $true }
    if (-not $Ctx.Interactive) { return $false }
    $a = Read-LhAnswer "$Question [y/N]"
    return ($a -match '^(y|yes)$')
  }
  if ($Ctx.Yes) { Write-LhLine "$Question [Y/n] yes (-Yes)"; return $true }
  if (-not $Ctx.Interactive) { return $false }
  $a = Read-LhAnswer "$Question [Y/n]"
  return ($a -match '^(|y|yes)$')
}

function Get-LhDistro {
  param($Ctx)
  $r = Invoke-LhWsl @('--list', '--verbose')
  if ($r.ExitCode -ne 0) { return $null }
  foreach ($d in (ConvertFrom-LhWslList $r.Output)) {
    if ($d.Name -ieq $Ctx.Distro) { return $d }
  }
  return $null
}

function Install-LhWsl {
  param($Ctx)
  Write-LhLine ''
  Write-LhLine 'WSL (Windows Subsystem for Linux) is not installed. Longhall runs inside Ubuntu on WSL 2.'
  Write-LhLine 'Installing it turns on two Windows features (WSL and Virtual Machine Platform). It needs administrator rights and usually a restart of Windows.'
  $manual = "Open PowerShell as administrator (Start menu, type PowerShell, right-click it, Run as administrator) and run: wsl.exe --install --no-distribution`nThen restart Windows and run this installer again: $($Ctx.Rerun)"
  if (-not (Confirm-Lh $Ctx 'Install WSL now?')) { Stop-Lh "WSL is required.`n$manual" }
  if (Test-LhAdmin) {
    Write-LhStep 'Running: wsl.exe --install --no-distribution'
    $code = Invoke-LhWslInteractive @('--install', '--no-distribution')
  } else {
    Write-LhLine 'This PowerShell is not running as administrator. Windows will ask for permission (UAC) and open an administrator window that runs: wsl.exe --install --no-distribution'
    if (-not (Confirm-Lh $Ctx 'Open the administrator window now?')) { Stop-Lh "Not installed.`n$manual" }
    $inner = "wsl.exe --install --no-distribution; `$c = `$LASTEXITCODE; Write-Host ''; Write-Host 'Done. You can close this window.'; Start-Sleep -Seconds 5; exit `$c"
    try { $code = Start-LhElevated $inner } catch { Stop-Lh "The administrator window did not start ($($_.Exception.Message)).`n$manual" }
  }
  if ($code -ne 0) {
    Stop-Lh "wsl.exe --install failed (exit code $code). Windows 10 needs version 2004 (build 19041) or later; see https://learn.microsoft.com/windows/wsl/install-manual for the manual steps.`n$manual"
  }
  Write-LhLine ''
  Write-LhLine 'WSL is installed. Restart Windows to finish (this installer never restarts it for you).' 'Yellow'
  Write-LhLine 'After the restart, open PowerShell (no administrator needed) and run the same command again:' 'Yellow'
  Write-LhLine "  $($Ctx.Rerun)" 'Yellow'
  return 'RestartRequired'
}

function Update-LhWsl {
  param($Ctx, [string]$Reason)
  Write-LhLine ''
  Write-LhLine $Reason
  Write-LhLine 'Updating installs the current WSL from Microsoft (wsl.exe --update). Windows may ask for administrator permission.'
  if (-not (Confirm-Lh $Ctx 'Update WSL now?')) { Stop-Lh "Run: wsl.exe --update`nThen run this installer again: $($Ctx.Rerun)" }
  $code = Invoke-LhWslInteractive @('--update')
  if ($code -ne 0) { Stop-Lh "wsl.exe --update failed (exit code $code). Update WSL from the Microsoft Store (https://aka.ms/wslstorepage), then run this installer again: $($Ctx.Rerun)" }
}

function Install-LhDistro {
  param($Ctx)
  $d = $Ctx.Distro
  Write-LhLine ''
  Write-LhLine "There is no WSL distribution named $d yet."
  $cmd = @('--install', '-d', $d)
  if ($Ctx.Windows.IsServer) { $cmd += '--web-download' }
  Write-LhLine "Installing runs: wsl.exe $($cmd -join ' '). It downloads $d and opens it once in this window so you can choose your Linux user name and password. When the Linux prompt appears, type exit to come back here."
  if ($Ctx.Windows.IsServer) { Write-LhLine 'On Windows Server this step needs administrator permission again, so Windows may ask for it (UAC).' }
  $manual = "Run: wsl.exe $($cmd -join ' '), create your Linux user, type exit, then run this installer again: $($Ctx.Rerun)"
  if (-not $Ctx.Interactive) { Stop-Lh "Installing $d needs you at the keyboard to create the Linux user.`n$manual" }
  if (-not (Confirm-Lh $Ctx "Install $d now?")) { Stop-Lh "Longhall needs a WSL 2 distribution.`n$manual" }
  $code = Invoke-LhWslInteractive $cmd
  if ($code -ne 0) { Stop-Lh "wsl.exe --install -d $d failed (exit code $code).`n$manual" }
}

function Get-LhDefaultUser {
  param($Ctx)
  $uid = Invoke-LhWsl @('-d', $Ctx.Distro, '--exec', 'id', '-u')
  if ($uid.ExitCode -ne 0 -or $uid.Output -notmatch '^\d+$') { return $null }
  $name = Invoke-LhWsl @('-d', $Ctx.Distro, '--exec', 'id', '-un')
  return [pscustomobject]@{ Uid = [int]$uid.Output; Name = $name.Output }
}

function Initialize-LhDistroUser {
  param($Ctx)
  $d = $Ctx.Distro
  $user = Get-LhDefaultUser $Ctx
  if ($user -and $user.Uid -ne 0) { return $user }
  $manual = "Open $d once (Start menu, or run: wsl.exe -d $d), create your Linux user name and password, type exit, then run this installer again: $($Ctx.Rerun)`nIf $d opens as root without asking, create a user yourself: wsl.exe -d $d -u root -- adduser NAME, then wsl.exe -d $d -u root -- usermod -aG sudo NAME, add [user] default=NAME to /etc/wsl.conf and run wsl.exe --terminate $d."
  Write-LhLine ''
  Write-LhLine "$d has no Linux user yet (it starts as root). Longhall must run as a normal user, and $d asks you to create one the first time it opens."
  if (-not $Ctx.Interactive) { Stop-Lh $manual }
  if (-not (Confirm-Lh $Ctx "Open $d now to create your Linux user? (type exit afterwards to come back)")) { Stop-Lh $manual }
  $null = Invoke-LhWslInteractive @('-d', $d)
  $user = Get-LhDefaultUser $Ctx
  if (-not $user -or $user.Uid -eq 0) { Stop-Lh "$d still starts as root.`n$manual" }
  return $user
}

function Test-LhSystemd {
  param($Ctx)
  $r = Invoke-LhWsl @('-d', $Ctx.Distro, '-u', 'root', '--exec', 'cat', '/proc/1/comm')
  return ($r.ExitCode -eq 0 -and $r.Output -eq 'systemd')
}

function Restart-LhDistro {
  param($Ctx, [switch]$All)
  $d = $Ctx.Distro
  if ($All) {
    $what = 'Restarting all of WSL (wsl.exe --shutdown) closes every open WSL window and stops everything running in every WSL distribution, including Docker Desktop if you use it.'
    $cmd = @('--shutdown'); $q = 'Shut down WSL now?'
  } else {
    $what = "Restarting $d (wsl.exe --terminate $d) closes every open $d window and stops programs running in it."
    $cmd = @('--terminate', $d); $q = "Restart $d now?"
  }
  Write-LhLine $what
  if (-not (Confirm-Lh $Ctx $q 'restart')) {
    Stop-Lh "systemd starts after $d restarts. Close your $d windows and run: wsl.exe $($cmd -join ' ')`nThen run this installer again: $($Ctx.Rerun)`n(With -Yes, add -AllowShutdown to allow this restart.)"
  }
  $r = Invoke-LhWsl $cmd
  if ($r.ExitCode -ne 0) { Stop-Lh "wsl.exe $($cmd -join ' ') failed: $($r.Output)" }
}

function Enable-LhSystemd {
  param($Ctx)
  if (Test-LhSystemd $Ctx) { Write-LhStep 'systemd is running'; return }
  $d = $Ctx.Distro
  Write-LhLine ''
  Write-LhLine "Longhall runs its hub and agent as systemd services, and systemd is not running in $d."
  Write-LhLine "The installer will set systemd=true in the [boot] section of /etc/wsl.conf (other settings are kept; the original is saved as /etc/wsl.conf.longhall.bak) and then restart $d."
  if (-not (Confirm-Lh $Ctx 'Turn on systemd?')) { Stop-Lh "Add these lines to /etc/wsl.conf in $d (sudo nano /etc/wsl.conf):`n[boot]`nsystemd=true`nthen run wsl.exe --terminate $d and run this installer again: $($Ctx.Rerun)" }
  $r = Invoke-LhWsl (@('-d', $d, '-u', 'root', '--exec') + (Get-LhBashCommand -Script (Get-LhWslConfScript)))
  if ($r.ExitCode -ne 0) { Stop-Lh "Editing /etc/wsl.conf failed: $($r.Output)" }
  Write-LhStep "/etc/wsl.conf: $($r.Output)"
  Restart-LhDistro $Ctx
  if (Test-LhSystemd $Ctx) { Write-LhStep 'systemd is running'; return }
  Write-LhLine "systemd is still not running in $d. A full WSL restart usually fixes this."
  Restart-LhDistro $Ctx -All
  if (Test-LhSystemd $Ctx) { Write-LhStep 'systemd is running'; return }
  Stop-Lh "systemd did not start in $d. Check that wsl.exe --version shows WSL 0.67.6 or newer and that systemd is installed (sudo apt-get install systemd systemd-sysv), then run this installer again: $($Ctx.Rerun)"
}

function Enable-LhLinger {
  param($Ctx, $User)
  $d = $Ctx.Distro
  if ($User.Name -notmatch '^[a-z_][a-z0-9_.-]*\$?$') { Write-LhLine "Skipping the lingering check: unusual user name $($User.Name)."; return }
  $r = Invoke-LhWsl @('-d', $d, '-u', 'root', '--exec', 'test', '-e', "/var/lib/systemd/linger/$($User.Name)")
  if ($r.ExitCode -eq 0) { Write-LhStep "systemd lingering is on for $($User.Name)"; return }
  Write-LhLine ''
  Write-LhLine "Longhall's services are systemd user services. Lingering lets them start when $d starts, without an open terminal."
  if (-not (Confirm-Lh $Ctx "Turn on lingering for $($User.Name) (loginctl enable-linger)?")) {
    Write-LhLine "Skipped. The Longhall installer will ask again (it needs: sudo loginctl enable-linger $($User.Name))."
    return
  }
  $r = Invoke-LhWsl @('-d', $d, '-u', 'root', '--exec', 'loginctl', 'enable-linger', $User.Name)
  if ($r.ExitCode -ne 0) { Stop-Lh "loginctl enable-linger failed: $($r.Output)" }
  Write-LhStep "systemd lingering is on for $($User.Name)"
}

function Enable-LhKeepAlive {
  param($Ctx)
  $d = $Ctx.Distro
  $names = @(Get-LhKeepAliveNameList)
  if ($Ctx.NoKeepAlive) { Write-LhStep 'Keep-alive skipped (-NoKeepAlive)'; return $null }
  foreach ($n in $names) {
    if (Get-LhKeepAliveTask $n) { Write-LhStep "Keep-alive task '$n' already exists"; return $n }
  }
  Write-LhLine ''
  Write-LhLine "Windows stops $d a few seconds after its last window closes, and the Longhall hub and agent stop with it."
  Write-LhLine "Longhall can add a scheduled task, '$($names[0])', that starts when you sign in to Windows and keeps $d running in the background (a hidden window running: wsl.exe -d $d --exec sleep infinity). It runs only while you are signed in, needs no administrator rights, and you can see it in Task Scheduler."
  Write-LhLine "Remove it any time with: $(Get-LhKeepAliveRemoval $names[0])"
  if (-not (Confirm-Lh $Ctx 'Add the keep-alive task?')) {
    Write-LhLine "No keep-alive. Longhall then runs only while a $d window is open."
    return $null
  }
  $name = $null; $state = ''; $problem = ''
  foreach ($n in $names) {
    try { $state = "$(Register-LhKeepAliveTask -TaskName $n -Distro $d)"; $name = $n; break } catch { $problem = "$($_.Exception.Message)".Trim() }
  }
  if (-not $name) {
    Write-LhLine "Could not create the keep-alive task: $problem" 'Yellow'
    Write-LhLine "Longhall still works while a $d window is open." 'Yellow'
    return $null
  }
  if ($name -ne $names[0]) {
    Write-LhLine "Another user of this computer already has a task named '$($names[0])', so yours is named '$name'."
    Write-LhLine "Remove it any time with: $(Get-LhKeepAliveRemoval $name)"
  }
  if ($state -eq 'Running') { Write-LhStep "Keep-alive task '$name' created and started" }
  else { Write-LhStep "Keep-alive task '$name' created; it starts the next time you sign in to Windows" }
  return $name
}

function Invoke-LhSetup {
  param($Ctx)
  $c = Get-LhConstant
  $d = $Ctx.Distro

  if (-not (Test-LhDistroName $d)) { Stop-Lh "Invalid -Distro name: $d (letters, digits, dot, dash and underscore only)." }
  $url = $c.DefaultInstallUrl
  if ($env:LONGHALL_INSTALL_URL) { $url = $env:LONGHALL_INSTALL_URL }
  if (-not (Test-LhUrl $url)) { Stop-Lh "LONGHALL_INSTALL_URL must use https:// (plain http only to 127.0.0.1 or localhost): $url" }
  if ($env:LONGHALL_DOWNLOAD_BASE -and -not (Test-LhUrl $env:LONGHALL_DOWNLOAD_BASE)) { Stop-Lh "LONGHALL_DOWNLOAD_BASE must use https:// (plain http only to 127.0.0.1 or localhost): $($env:LONGHALL_DOWNLOAD_BASE)" }

  # 1. Windows
  $win = $Ctx.Windows
  if (-not $win.IsWindows) { Stop-Lh 'This installer is for Windows. On macOS or Linux run: curl -fsSL https://longhall.ai/install.sh | bash' }
  if ($win.Build -lt $c.MinBuild) {
    Stop-Lh "Windows build $($win.Build) is too old. WSL 2 with 'wsl --install' needs Windows 10 version 2004 (build 19041) or later, or Windows 11. Update Windows (Settings > Windows Update), then run this installer again."
  }
  Write-LhStep "Windows build $($win.Build) ($($win.Arch))"
  $virt = Test-LhVirtualization
  if ($virt -eq $false) {
    Write-LhLine 'Warning: hardware virtualization appears to be turned off in the firmware (BIOS/UEFI). WSL 2 cannot start until it is turned on there; see https://aka.ms/enablevirtualization' 'Yellow'
  }

  # 2. WSL itself
  $status = Invoke-LhWsl @('--status')
  if ($status.ExitCode -ne 0) { return (Install-LhWsl $Ctx) }
  $ver = Get-LhWslVersionNumber (Invoke-LhWsl @('--version')).Output
  if ($null -eq $ver) {
    Update-LhWsl $Ctx 'This is the older built-in WSL. systemd, which Longhall needs, requires the current WSL (0.67.6 or newer).'
    $ver = Get-LhWslVersionNumber (Invoke-LhWsl @('--version')).Output
    if ($null -eq $ver) { Stop-Lh "WSL still reports no version after the update. Restart Windows and run this installer again: $($Ctx.Rerun)" }
  } elseif ($ver -lt $c.MinWslVersion) {
    Update-LhWsl $Ctx "WSL $ver is too old for systemd (0.67.6 or newer is needed)."
  }
  Write-LhStep 'WSL is installed'

  # 3. The distribution, on WSL 2
  $dist = Get-LhDistro $Ctx
  if (-not $dist) {
    if ((Get-LhDefaultWslVersion) -eq 1) {
      Write-LhLine 'New WSL distributions are set to install as WSL 1; Longhall needs WSL 2 (wsl.exe --set-default-version 2, changes nothing that is already installed).'
      if (-not (Confirm-Lh $Ctx 'Make WSL 2 the default?')) { Stop-Lh "Run: wsl.exe --set-default-version 2`nThen run this installer again: $($Ctx.Rerun)" }
      $r = Invoke-LhWsl @('--set-default-version', '2')
      if ($r.ExitCode -ne 0) { Stop-Lh "wsl.exe --set-default-version 2 failed: $($r.Output)`nWSL 2 needs the Virtual Machine Platform feature and virtualization turned on; see https://aka.ms/enablevirtualization" }
    }
    Install-LhDistro $Ctx
    $dist = Get-LhDistro $Ctx
    if (-not $dist) { Stop-Lh "$d is still not listed by wsl.exe --list --verbose. If Windows asked for a restart, restart and run this installer again: $($Ctx.Rerun)" }
  }
  if ($dist.Version -ne 2) {
    Write-LhLine ''
    Write-LhLine "$d runs on WSL 1. Longhall needs WSL 2 (systemd and Unix sockets). Converting runs wsl.exe --set-version $d 2: it stops $d, can take several minutes, and keeps your files. Microsoft recommends a backup first for large distributions: wsl.exe --export $d $d-backup.tar"
    if (-not (Confirm-Lh $Ctx "Convert $d to WSL 2 now?" 'restart')) { Stop-Lh "Run: wsl.exe --set-version $d 2`nThen run this installer again: $($Ctx.Rerun)" }
    $code = Invoke-LhWslInteractive @('--set-version', $d, '2')
    if ($code -ne 0) { Stop-Lh "wsl.exe --set-version $d 2 failed (exit code $code). WSL 2 needs virtualization turned on; see https://aka.ms/enablevirtualization" }
  }
  Write-LhStep "$d runs on WSL 2"

  # 4. A normal default user
  $user = Initialize-LhDistroUser $Ctx
  Write-LhStep "Linux user: $($user.Name)"

  # 5. systemd and lingering
  Enable-LhSystemd $Ctx
  Enable-LhLinger $Ctx $user

  # 6. Keep-alive (opt-in)
  $keepAlive = Enable-LhKeepAlive $Ctx

  # 7. The Linux bootstrap and wizard, interactively, as the default user
  $script = Get-LhBootstrapScript -Url $url -WizardArgs $Ctx.WizardArgs -DownloadBase $env:LONGHALL_DOWNLOAD_BASE -InstallUrlForWizard $env:LONGHALL_INSTALL_URL
  Write-LhStep "Starting the Longhall installer inside $d (as $($user.Name))"
  Write-LhLine ''
  $code = Invoke-LhWslInteractive (Get-LhBootstrapWslCommand -Distro $d -Script $script)
  if ($code -ne 0) {
    Stop-Lh "The Longhall installer inside $d stopped (exit code $code); its message is above. After fixing it, run this installer again (finished steps are skipped): $($Ctx.Rerun)"
  }

  Write-LhLine ''
  Write-LhLine 'Longhall is installed in WSL.' 'Green'
  Write-LhLine "  Panel:        http://localhost:$(Get-LhPanelPort $Ctx.WizardArgs) in your Windows browser (for a hub on this computer)"
  Write-LhLine "  Coding tools: install and sign in to Claude Code, Codex or Antigravity INSIDE $d (open it with: wsl.exe -d $d). Longhall does not control Windows desktop apps."
  Write-LhLine "  Diagnostics:  wsl.exe -d $d -- ~/.local/share/longhall-managed/bin/longhall doctor"
  if ($keepAlive) {
    Write-LhLine "  Keep-alive:   '$keepAlive' keeps $d running while you are signed in. Remove it with: $(Get-LhKeepAliveRemoval $keepAlive)"
  } else {
    Write-LhLine "  Keep-alive:   none. Longhall runs while a $d window is open. Run this installer again to add it."
  }
  return 'Done'
}

# The single entry point. Never calls exit: with `irm | iex` that would close your PowerShell.
function Install-Longhall {
  [CmdletBinding(PositionalBinding = $false)]
  [OutputType([string])]
  param(
    [switch]$Yes,
    [switch]$AllowShutdown,
    [string]$Distro = 'Ubuntu',
    [switch]$NoKeepAlive,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$WizardArgs
  )
  $ErrorActionPreference = 'Stop'
  $c = Get-LhConstant
  $wargs = @($WizardArgs | Where-Object { $null -ne $_ -and $_ -ne '--' })
  $options = [pscustomobject]@{ Yes = [bool]$Yes; AllowShutdown = [bool]$AllowShutdown; Distro = $Distro; NoKeepAlive = [bool]$NoKeepAlive; WizardArgs = $wargs }
  $ctx = [pscustomobject]@{
    Yes = [bool]$Yes; AllowShutdown = [bool]$AllowShutdown; Distro = $Distro; NoKeepAlive = [bool]$NoKeepAlive
    WizardArgs = $wargs; Interactive = (Test-LhInteractive); Windows = $null; Rerun = (Get-LhRerunCommand $options)
  }
  Write-LhLine 'Longhall installer for Windows (WSL 2)'
  try {
    $ctx.Windows = Get-LhWindowsInfo
    return (Invoke-LhSetup $ctx)
  } catch {
    $msg = "$($_.Exception.Message)"
    Write-LhLine ''
    if ($msg.StartsWith($c.Marker)) {
      Write-LhLine ('Longhall install: ' + $msg.Substring($c.Marker.Length)) 'Red'
      return 'Stopped'
    }
    Write-LhLine "Longhall install: unexpected error: $msg" 'Red'
    Write-LhLine "Nothing else was changed. Run the command again; if it keeps failing, keep the message above when you ask for help." 'Red'
    return 'Failed'
  }
}

$null = Install-Longhall @PSBoundParameters
