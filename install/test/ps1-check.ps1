# Runs inside the PowerShell Docker image (see ps1-check.sh): parser, ASCII and last-line
# checks, PSScriptAnalyzer (Windows PowerShell 5.1 syntax and command compatibility) and the
# Pester tests. -Out DIR also writes the wsl.conf edit script there for the Linux test.
param([string]$Out = '', [switch]$NoModules)
$ErrorActionPreference = 'Stop'
$failed = 0
$src = (Resolve-Path (Join-Path $PSScriptRoot '../get.ps1')).Path

# 1. Parser
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($src, [ref]$tokens, [ref]$errors)
if ($errors.Count) {
  foreach ($e in $errors) { Write-Host "PARSE ERROR line $($e.Extent.StartLineNumber): $($e.Message)" }
  exit 1
}
Write-Host "parser: 0 errors ($($tokens.Count) tokens)"

# 2. Shape: ASCII only (irm decodes text without a charset as Latin-1), no top-level
#    statement other than param, function definitions and the final call.
$bytes = [IO.File]::ReadAllBytes($src)
$nonAscii = @($bytes | Where-Object { $_ -gt 127 }).Count
if ($nonAscii) { Write-Host "FAIL: $nonAscii non-ASCII bytes"; $failed++ } else { Write-Host 'ascii: ok' }
$top = @($ast.EndBlock.Statements)
$other = @($top | Where-Object { $_ -isnot [System.Management.Automation.Language.FunctionDefinitionAst] })
if ($other.Count -ne 1 -or $other[0] -ne $top[$top.Count - 1] -or $other[0].Extent.Text -ne '$null = Install-Longhall @PSBoundParameters') {
  Write-Host "FAIL: top-level statements other than functions: $(@($other | ForEach-Object { $_.Extent.Text }) -join ' | ')"; $failed++
} else { Write-Host "shape: $($top.Count - 1) functions, then the single call" }

# 3. The wsl.conf edit script for the Linux container test
if ($Out) {
  $lines = @((Get-Content -Raw $src) -split "`n"); $last = $lines.Count - 1
  while ($last -ge 0 -and -not $lines[$last].Trim()) { $last-- }
  . ([scriptblock]::Create(($lines[0..($last - 1)] -join "`n")))
  [IO.File]::WriteAllText((Join-Path $Out 'wslconf.sh'), ((Get-LhWslConfScript) -replace "`r`n", "`n"))
  Write-Host "wsl.conf script written to $Out/wslconf.sh"
}
if ($NoModules) { exit $failed }

# 4. Modules from the PowerShell Gallery (throwaway container only)
Set-PSRepository -Name PSGallery -InstallationPolicy Trusted
Install-Module -Name Pester -MinimumVersion 5.5.0 -Scope CurrentUser -Force -SkipPublisherCheck | Out-Null
Install-Module -Name PSScriptAnalyzer -MinimumVersion 1.21.0 -Scope CurrentUser -Force | Out-Null
Import-Module Pester -MinimumVersion 5.5.0
Import-Module PSScriptAnalyzer
Write-Host "Pester $((Get-Module Pester).Version), PSScriptAnalyzer $((Get-Module PSScriptAnalyzer).Version)"

# 5. PSScriptAnalyzer: default rules plus Windows PowerShell 5.1 compatibility
$profileDir = Join-Path (Split-Path (Get-Module PSScriptAnalyzer).Path) 'compatibility_profiles'
$winProfile = Get-ChildItem $profileDir -Filter 'win-48_x64_10.0.17763.0_5.1.*framework*.json' | Select-Object -First 1
$rules = @{ PSUseCompatibleSyntax = @{ Enable = $true; TargetVersions = @('5.1') } }
if ($winProfile) { $rules.PSUseCompatibleCommands = @{ Enable = $true; TargetProfiles = @($winProfile.BaseName) } }
# Deliberate exceptions: an interactive installer run through `irm | iex` writes to the
# console with Write-Host (colour, never part of the pipeline), and its internal helper
# names (Install-/Register-/Enable-/Restart-...) are not cmdlets that need -WhatIf.
$settings = @{ ExcludeRules = @('PSAvoidUsingWriteHost', 'PSUseShouldProcessForStateChangingFunctions'); Rules = $rules }
$findings = @(Invoke-ScriptAnalyzer -Path $src -Settings $settings)
foreach ($f in $findings) { Write-Host ("analyzer {0} {1} line {2}: {3}" -f $f.Severity, $f.RuleName, $f.Line, $f.Message) }
Write-Host "analyzer: $($findings.Count) findings (compatibility profile: $(if ($winProfile) { $winProfile.BaseName } else { 'none found' }))"
if (@($findings | Where-Object { $_.Severity -in 'Error', 'Warning' }).Count) { $failed++ }

# 6. Pester
$cfg = New-PesterConfiguration
$cfg.Run.Path = (Join-Path $PSScriptRoot 'get-ps1.Tests.ps1')
$cfg.Run.PassThru = $true
$cfg.Output.Verbosity = 'Detailed'
$result = Invoke-Pester -Configuration $cfg
Write-Host "pester: $($result.PassedCount) passed, $($result.FailedCount) failed, $($result.SkippedCount) skipped"
if ($result.FailedCount) { $failed++ }
exit $failed
