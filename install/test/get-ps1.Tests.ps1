# Pester 5 unit tests for install/get.ps1. Every Windows-side wrapper (wsl.exe, registry,
# UAC, Task Scheduler, console prompts) is replaced by a fake machine, so these tests run
# on Linux (install/test/ps1-check.sh runs them in the PowerShell Docker image). They
# test the decision logic only; real Windows behaviour is untested here.

BeforeAll {
  $path = Join-Path $PSScriptRoot '../get.ps1'
  $lines = @((Get-Content -Raw $path) -split "`n")
  $last = $lines.Count - 1
  while ($last -ge 0 -and -not $lines[$last].Trim()) { $last-- }
  # Everything but the final call: defines the functions without running anything.
  $body = ($lines[0..($last - 1)] -join "`n")
  . ([scriptblock]::Create($body))

  function ConvertTo-Utf16AsLatin1 {
    param([string]$Text)
    $bytes = [Text.Encoding]::Unicode.GetPreamble() + [Text.Encoding]::Unicode.GetBytes($Text)
    return [Text.Encoding]::GetEncoding(28591).GetString($bytes)
  }

  function Get-DecodedScript {
    param([string[]]$WslArguments)
    $inner = $WslArguments[$WslArguments.Count - 1]
    if ($inner -notmatch '^source <\(printf %s ([A-Za-z0-9+/=]+) \| base64 -d\)$') { throw "unexpected inner command: $inner" }
    return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1]))
  }

  # A fake Windows computer. Fields are changed by the fake wsl.exe as the script acts.
  function New-Machine {
    param(
      [bool]$WslInstalled = $true, [bool]$StoreWsl = $true, [int]$Build = 22631, [bool]$IsServer = $false,
      [bool]$Admin = $false, [bool]$Interactive = $false, $DefaultVersion = $null,
      [object[]]$Distros = @(@{ Name = 'Ubuntu'; Version = 2; Initialised = $true }),
      [bool]$Systemd = $true, [bool]$Linger = $true, [string[]]$Answers = @(), $Task = $null, [int]$BootstrapExit = 0,
      [string[]]$TaskNamesTaken = @(), [string]$TaskState = 'Running'
    )
    $global:M = [pscustomobject]@{
      WslInstalled = $WslInstalled; StoreWsl = $StoreWsl; Admin = $Admin; Interactive = $Interactive
      Windows = [pscustomobject]@{ IsWindows = $true; Build = $Build; IsServer = $IsServer; Arch = 'AMD64' }
      DefaultVersion = $DefaultVersion; Distros = [Collections.ArrayList]@($Distros)
      Systemd = $Systemd; ConfSystemd = $Systemd; Linger = $Linger
      Answers = [Collections.Queue]::new([string[]]$Answers); Questions = [Collections.ArrayList]@()
      Task = $Task; Registered = 0; TaskNamesTaken = $TaskNamesTaken; TaskState = $TaskState; RegisteredName = $null; BootstrapExit = $BootstrapExit; Bootstrap = $null
      Calls = [Collections.ArrayList]@(); Interactive_ = [Collections.ArrayList]@(); Elevated = [Collections.ArrayList]@()
      Out = [Collections.ArrayList]@()
    }
  }

  function Find-Distro { param([string]$Name) foreach ($d in $global:M.Distros) { if ($d.Name -ieq $Name) { return $d } } return $null }

  function Invoke-FakeWsl {
    param([string[]]$Arguments)
    $m = $global:M
    $j = $Arguments -join ' '
    [void]$m.Calls.Add($j)
    $r = { param($code, $out) [pscustomobject]@{ ExitCode = $code; Output = $out } }
    if (-not $m.WslInstalled) { return (& $r 1 'The Windows Subsystem for Linux is not installed.') }
    switch -Regex ($j) {
      '^--status$' { return (& $r 0 'Default Version: 2') }
      '^--version$' { if ($m.StoreWsl) { return (& $r 0 "WSL version: 2.6.1.0`nKernel version: 6.6.87.2-1") } else { return (& $r -1 'Invalid command line option: --version') } }
      '^--list --verbose$' {
        if (-not $m.Distros.Count) { return (& $r 1 'Windows Subsystem for Linux has no installed distributions.') }
        $t = "  NAME      STATE           VERSION`r`n"
        $first = $true
        foreach ($d in $m.Distros) { $t += ('{0} {1,-12} {2,-15} {3}' -f $(if ($first) { '*' } else { ' ' }), $d.Name, 'Stopped', $d.Version) + "`r`n"; $first = $false }
        return (& $r 0 (ConvertFrom-LhWslText (ConvertTo-Utf16AsLatin1 $t)))
      }
      '^--set-default-version 2$' { $m.DefaultVersion = 2; return (& $r 0 '') }
      '^-d (\S+) --exec id -u$' { $d = Find-Distro $Matches[1]; if ($d.Initialised) { return (& $r 0 '1000') } else { return (& $r 0 '0') } }
      '^-d (\S+) --exec id -un$' { $d = Find-Distro $Matches[1]; if ($d.Initialised) { return (& $r 0 'marcin') } else { return (& $r 0 'root') } }
      '^-d \S+ -u root --exec cat /proc/1/comm$' { if ($m.Systemd) { return (& $r 0 'systemd') } else { return (& $r 0 'init') } }
      '^-d \S+ -u root --exec bash -c ' { $m.ConfSystemd = $true; return (& $r 0 'changed') }
      '^--terminate \S+$' { if ($m.ConfSystemd) { $m.Systemd = $true }; return (& $r 0 '') }
      '^--shutdown$' { if ($m.ConfSystemd) { $m.Systemd = $true }; return (& $r 0 '') }
      '^-d \S+ -u root --exec test -e /var/lib/systemd/linger/' { if ($m.Linger) { return (& $r 0 '') } else { return (& $r 1 '') } }
      '^-d \S+ -u root --exec loginctl enable-linger ' { $m.Linger = $true; return (& $r 0 '') }
    }
    throw "fake wsl.exe: unexpected call: $j"
  }

  function Invoke-FakeWslInteractive {
    param([string[]]$Arguments)
    $m = $global:M
    $j = $Arguments -join ' '
    [void]$m.Interactive_.Add($j)
    switch -Regex ($j) {
      '^--install --no-distribution$' { return 0 }
      '^--update$' { $m.StoreWsl = $true; return 0 }
      '^--install -d (\S+)' { [void]$m.Distros.Add(@{ Name = $Matches[1]; Version = 2; Initialised = $true }); return 0 }
      '^--set-version (\S+) 2$' { (Find-Distro $Matches[1]).Version = 2; return 0 }
      '^-d (\S+)$' { (Find-Distro $Matches[1]).Initialised = $true; return 0 }
      '^-d \S+ --exec bash -lc ' { $m.Bootstrap = Get-DecodedScript $Arguments; return $m.BootstrapExit }
    }
    throw "fake wsl.exe (interactive): unexpected call: $j"
  }

  function Install-Fakes {
    Mock Invoke-LhWsl { Invoke-FakeWsl $Arguments }
    Mock Invoke-LhWslInteractive { Invoke-FakeWslInteractive $Arguments }
    Mock Get-LhWindowsInfo { $global:M.Windows }
    Mock Test-LhAdmin { $global:M.Admin }
    Mock Test-LhInteractive { $global:M.Interactive }
    Mock Test-LhVirtualization { $true }
    Mock Get-LhDefaultWslVersion { $global:M.DefaultVersion }
    Mock Start-LhElevated { [void]$global:M.Elevated.Add($Command); 0 }
    Mock Get-LhKeepAliveTask { $global:M.Task }
    Mock Register-LhKeepAliveTask {
      if ($global:M.TaskNamesTaken -contains $TaskName) { throw 'Access is denied.' }
      $global:M.Registered++; $global:M.Task = 'task'; $global:M.RegisteredName = $TaskName
      $global:M.TaskState
    }
    Mock Read-LhAnswer {
      [void]$global:M.Questions.Add($Prompt)
      if (-not $global:M.Answers.Count) { throw "unexpected question: $Prompt" }
      $global:M.Answers.Dequeue()
    }
    Mock Write-LhLine { [void]$global:M.Out.Add($Text) }
  }

  function Get-Out { ($global:M.Out -join "`n") }
}

Describe 'get.ps1 parsing helpers' {
  It 'parses UTF-16LE wsl -l -v output read as an 8-bit code page' {
    $raw = ConvertTo-Utf16AsLatin1 "  NAME            STATE           VERSION`r`n* Ubuntu          Running         2`r`n  Debian          Stopped         1`r`n  docker-desktop  Stopped         2`r`n"
    $raw | Should -Match "`0"
    $rows = ConvertFrom-LhWslList $raw
    $rows.Count | Should -Be 3
    $rows[0].Name | Should -Be 'Ubuntu'; $rows[0].IsDefault | Should -BeTrue; $rows[0].Version | Should -Be 2; $rows[0].State | Should -Be 'Running'
    $rows[1].Name | Should -Be 'Debian'; $rows[1].Version | Should -Be 1; $rows[1].IsDefault | Should -BeFalse
    $rows[2].Name | Should -Be 'docker-desktop'
  }
  It 'parses UTF-8 output (WSL_UTF8=1) with localised header and state words' {
    $rows = ConvertFrom-LhWslList "  NAME      ZUSTAND             VERSION`n* Ubuntu-24.04    Wird ausgefuehrt    2`n"
    $rows.Count | Should -Be 1
    $rows[0].Name | Should -Be 'Ubuntu-24.04'; $rows[0].State | Should -Be 'Wird ausgefuehrt'; $rows[0].Version | Should -Be 2
  }
  It 'returns an empty list when there are no distributions' {
    (ConvertFrom-LhWslList (ConvertTo-Utf16AsLatin1 "Windows Subsystem for Linux has no installed distributions.`r`n")).Count | Should -Be 0
  }
  It 'reads the WSL version from wsl --version and nothing from old inbox WSL' {
    Get-LhWslVersionNumber (ConvertTo-Utf16AsLatin1 "WSL version: 2.6.1.0`r`nKernel version: 6.6.87.2-1`r`n") | Should -Be ([version]'2.6.1')
    Get-LhWslVersionNumber 'Invalid command line option: --version' | Should -BeNullOrEmpty
  }
  It 'accepts only https and loopback http URLs' {
    Test-LhUrl 'https://longhall.ai/install.sh' | Should -BeTrue
    Test-LhUrl 'http://127.0.0.1:8799/dl/install.sh' | Should -BeTrue
    Test-LhUrl 'http://localhost/install.sh' | Should -BeTrue
    foreach ($bad in @('http://example.com/install.sh', 'http://127.0.0.1.evil.com/x', 'ftp://127.0.0.1/x', 'https://e.com/x?a=1', "https://e.com/'x", 'https://e.com/$(id)', 'nope')) { Test-LhUrl $bad | Should -BeFalse -Because $bad }
  }
  It 'accepts plain distribution names only' {
    Test-LhDistroName 'Ubuntu' | Should -BeTrue
    Test-LhDistroName 'Ubuntu-24.04' | Should -BeTrue
    foreach ($bad in @('', 'a b', 'Ub"untu', "x'y", '-d', 'a;b')) { Test-LhDistroName $bad | Should -BeFalse -Because $bad }
  }
  It 'prints the plain one-liner or the scriptblock form with the same options' {
    Get-LhRerunCommand ([pscustomobject]@{ Distro = 'Ubuntu'; WizardArgs = @() }) | Should -Be 'irm https://longhall.ai/install.ps1 | iex'
    $o = [pscustomobject]@{ Yes = $true; AllowShutdown = $true; Distro = 'Ubuntu-24.04'; NoKeepAlive = $true; WizardArgs = @('hub', '--yes', '--name', "Marcin's PC") }
    Get-LhRerunCommand $o | Should -Be "& ([scriptblock]::Create((irm https://longhall.ai/install.ps1))) -Yes -AllowShutdown -Distro Ubuntu-24.04 -NoKeepAlive -- hub '--yes' '--name' 'Marcin''s PC'"
  }
  It 'builds a hidden keep-alive command that holds one wsl.exe open' {
    $a = Get-LhKeepAliveArgument 'Ubuntu'
    $a | Should -Match '-WindowStyle Hidden'
    $a | Should -Match 'wsl\.exe -d Ubuntu --exec sleep infinity'
  }
}

Describe 'get.ps1 argument passing' {
  BeforeAll {
    $script:tricky = @('hub', '--yes', '--name', "it's me", 'a b  c', '$(touch /tmp/lh-pwned)', '`id`', '"dq"', 'back\slash\', '', '*', 'semi;colon|pipe&amp', "new`nline")
  }
  It 'passes wizard arguments through bash unchanged' {
    $fake = Join-Path $TestDrive 'bin'
    New-Item -ItemType Directory -Path $fake | Out-Null
    # A curl that serves a "bootstrap" printing each argument it receives.
    Set-Content -Path (Join-Path $fake 'curl') -Value "#!/bin/bash`nprintf '%s\n' 'for a in `"`$@`"; do printf `"<%s>\n`" `"`$a`"; done'" -NoNewline
    & chmod +x (Join-Path $fake 'curl')
    $script = Get-LhBootstrapScript -Url 'https://longhall.ai/install.sh' -WizardArgs $script:tricky
    $wslArgs = Get-LhBootstrapWslCommand -Distro 'Ubuntu' -Script $script
    $wslArgs[0..4] -join ' ' | Should -Be '-d Ubuntu --exec bash -lc'
    foreach ($a in $wslArgs) { $a | Should -Not -Match '"' }
    $env:PATH = "${fake}:$env:PATH"
    $env:HOME = "$TestDrive"
    $out = & bash -c $wslArgs[$wslArgs.Count - 1]
    $LASTEXITCODE | Should -Be 0
    ($out -join "`n") | Should -Be ((($script:tricky | ForEach-Object { "<$_>" }) -join "`n"))
    Test-Path /tmp/lh-pwned | Should -BeFalse
  }
  It 'quotes the URL and exports download overrides for the Linux bootstrap' {
    $s = Get-LhBootstrapScript -Url 'http://127.0.0.1:8799/install.sh' -WizardArgs @() -DownloadBase 'http://127.0.0.1:8799/releases'
    $s | Should -Match "export LONGHALL_DOWNLOAD_BASE='http://127.0.0.1:8799/releases'"
    $s | Should -Match "curl -fsSL 'http://127.0.0.1:8799/install.sh' \| bash -s --`n"
    (Get-LhBootstrapScript -Url 'https://longhall.ai/install.sh' -WizardArgs @()) | Should -Match "--proto '=https' --proto-redir '=https'"
  }
  It 'builds a Windows command line that parses back into the same arguments' {
    $echo = Join-Path $TestDrive 'args.sh'
    Set-Content -Path $echo -Value "#!/bin/bash`nfor a in `"`$@`"; do printf '<%s>\n' `"`$a`"; done" -NoNewline
    & chmod +x $echo
    $list = @('-d', 'Ubuntu', '--exec', 'bash', '-lc', 'source <(printf %s QUJD | base64 -d)', 'trailing\', 'C:\Program Files\x\', '')
    $psi = [Diagnostics.ProcessStartInfo]::new($echo, (ConvertTo-LhCommandLine $list))
    $psi.RedirectStandardOutput = $true; $psi.UseShellExecute = $false
    $p = [Diagnostics.Process]::Start($psi); $o = $p.StandardOutput.ReadToEnd(); $p.WaitForExit()
    $o.TrimEnd("`n") | Should -Be ((($list | ForEach-Object { "<$_>" }) -join "`n"))
  }
  It 'refuses wsl.exe arguments containing double quotes' {
    { Assert-LhSafeArgument @('ok', 'a"b') } | Should -Throw
  }
}

Describe 'get.ps1 decisions' {
  BeforeEach { Install-Fakes }

  It 'fresh machine without WSL, administrator: installs WSL without a distribution and stops for the restart' {
    New-Machine -WslInstalled $false -Admin $true
    Install-Longhall -Yes | Should -Be 'RestartRequired'
    $M.Interactive_ | Should -Be @('--install --no-distribution')
    Get-Out | Should -Match 'Restart Windows'
    Get-Out | Should -Match ([regex]::Escape('& ([scriptblock]::Create((irm https://longhall.ai/install.ps1))) -Yes'))
    Should -Invoke Start-LhElevated -Times 0
  }
  It 'fresh machine, not elevated: opens one administrator window after asking' {
    New-Machine -WslInstalled $false -Interactive $true -Answers @('', 'y')
    Install-Longhall | Should -Be 'RestartRequired'
    $M.Elevated.Count | Should -Be 1
    $M.Elevated[0] | Should -Match '^wsl\.exe --install --no-distribution;'
    $M.Interactive_.Count | Should -Be 0
    Get-Out | Should -Match ([regex]::Escape('irm https://longhall.ai/install.ps1 | iex'))
  }
  It 'fresh machine, not elevated, elevation declined: explains how to run it as administrator' {
    New-Machine -WslInstalled $false -Interactive $true -Answers @('y', 'n')
    Install-Longhall | Should -Be 'Stopped'
    $M.Elevated.Count | Should -Be 0
    Get-Out | Should -Match 'Run as administrator'
    Get-Out | Should -Match 'wsl\.exe --install --no-distribution'
  }
  It 'fresh machine without a console and without -Yes: changes nothing' {
    New-Machine -WslInstalled $false -Admin $true
    Install-Longhall | Should -Be 'Stopped'
    $M.Interactive_.Count | Should -Be 0
  }
  It 'old Windows build: stops before calling wsl.exe' {
    New-Machine -Build 18363
    Install-Longhall -Yes | Should -Be 'Stopped'
    $M.Calls.Count | Should -Be 0
    Get-Out | Should -Match 'build 19041'
  }
  It 'WSL 1 only (old inbox WSL, distribution on WSL 1) with -Yes -AllowShutdown: updates, converts and installs' {
    New-Machine -StoreWsl $false -Distros @(@{ Name = 'Ubuntu'; Version = 1; Initialised = $true })
    Install-Longhall -Yes -AllowShutdown | Should -Be 'Done'
    $M.Interactive_ | Should -Contain '--update'
    $M.Interactive_ | Should -Contain '--set-version Ubuntu 2'
    $M.Bootstrap | Should -Not -BeNullOrEmpty
  }
  It '-Yes without -AllowShutdown does not convert a WSL 1 distribution' {
    New-Machine -Distros @(@{ Name = 'Ubuntu'; Version = 1; Initialised = $true })
    Install-Longhall -Yes | Should -Be 'Stopped'
    $M.Interactive_ | Should -Not -Contain '--set-version Ubuntu 2'
    Get-Out | Should -Match 'wsl\.exe --set-version Ubuntu 2'
  }
  It 'sets WSL 2 as default before installing a missing distribution' {
    New-Machine -Distros @() -DefaultVersion 1 -Interactive $true -Answers @('y', 'y', 'n')
    Install-Longhall | Should -Be 'Done'
    $M.Calls | Should -Contain '--set-default-version 2'
    $M.Interactive_ | Should -Contain '--install -d Ubuntu'
  }
  It 'installs a missing distribution from the web on Windows Server' {
    New-Machine -Distros @() -IsServer $true -Interactive $true -Answers @('y', 'n')
    Install-Longhall | Should -Be 'Done'
    $M.Interactive_ | Should -Contain '--install -d Ubuntu --web-download'
  }
  It 'a missing distribution without a console stops with the command to run' {
    New-Machine -Distros @()
    Install-Longhall -Yes | Should -Be 'Stopped'
    Get-Out | Should -Match 'wsl\.exe --install -d Ubuntu'
  }
  It 'Ubuntu present but not initialised: opens it once for the user setup' {
    New-Machine -Distros @(@{ Name = 'Ubuntu'; Version = 2; Initialised = $false }) -Interactive $true -Answers @('y', 'n')
    Install-Longhall | Should -Be 'Done'
    $M.Interactive_ | Should -Contain '-d Ubuntu'
    Get-Out | Should -Match 'Linux user: marcin'
  }
  It 'Ubuntu not initialised and no console: stops with instructions' {
    New-Machine -Distros @(@{ Name = 'Ubuntu'; Version = 2; Initialised = $false })
    Install-Longhall -Yes -AllowShutdown | Should -Be 'Stopped'
    Get-Out | Should -Match 'create your Linux user'
    $M.Bootstrap | Should -BeNullOrEmpty
  }
  It 'systemd off with -Yes -AllowShutdown: edits wsl.conf as root and restarts only that distribution' {
    New-Machine -Systemd $false
    Install-Longhall -Yes -AllowShutdown | Should -Be 'Done'
    $edit = @($M.Calls | Where-Object { $_ -like '-d Ubuntu -u root --exec bash -c *' })
    $edit.Count | Should -Be 1
    (Get-DecodedScript ($edit[0] -split ' ', 8)) | Should -Be ((Get-LhWslConfScript) -replace "`r`n", "`n")
    $M.Calls | Should -Contain '--terminate Ubuntu'
    $M.Calls | Should -Not -Contain '--shutdown'
  }
  It 'systemd off with -Yes but without -AllowShutdown: edits wsl.conf, does not restart, says how' {
    New-Machine -Systemd $false
    Install-Longhall -Yes | Should -Be 'Stopped'
    @($M.Calls | Where-Object { $_ -like '*-u root --exec bash -c *' }).Count | Should -Be 1
    $M.Calls | Should -Not -Contain '--terminate Ubuntu'
    Get-Out | Should -Match 'wsl\.exe --terminate Ubuntu'
    Get-Out | Should -Match '-AllowShutdown'
  }
  It 'systemd off, -Yes in a console: still asks before restarting' {
    New-Machine -Systemd $false -Interactive $true -Answers @('n')
    Install-Longhall -Yes | Should -Be 'Stopped'
    $M.Questions[0] | Should -Match 'Restart Ubuntu now\? \[y/N\]'
    $M.Calls | Should -Not -Contain '--terminate Ubuntu'
  }
  It 'turns on lingering for the default user' {
    New-Machine -Linger $false
    Install-Longhall -Yes | Should -Be 'Done'
    $M.Calls | Should -Contain '-d Ubuntu -u root --exec loginctl enable-linger marcin'
  }
  It 'everything ready with -Yes: no changes, keep-alive created, bootstrap runs with the arguments' {
    New-Machine
    Install-Longhall -Yes -WizardArgs @('hub', '--yes', '--name', 'pc') | Should -Be 'Done'
    $M.Interactive_.Count | Should -Be 1
    @($M.Calls | Where-Object { $_ -match '--terminate|--shutdown|bash -c|enable-linger|--install|--update' }).Count | Should -Be 0
    $M.Registered | Should -Be 1
    $M.Bootstrap | Should -Match "curl -fsSL --proto '=https' --proto-redir '=https' 'https://longhall.ai/install.sh' \| bash -s -- 'hub' '--yes' '--name' 'pc'"
    Get-Out | Should -Match 'http://localhost:8740'
    Get-Out | Should -Match 'INSIDE Ubuntu \(open it with: wsl\.exe -d Ubuntu\)'
    Get-Out | Should -Match "Unregister-ScheduledTask -TaskName 'Longhall WSL keep-alive'"
  }
  It 'keep-alive is opt-in: declined in a console, skipped with -NoKeepAlive, not duplicated' {
    New-Machine -Interactive $true -Answers @('n')
    Install-Longhall | Should -Be 'Done'
    $M.Registered | Should -Be 0
    $M.Questions[0] | Should -Match 'keep-alive'
    New-Machine
    Install-Longhall -Yes -NoKeepAlive | Should -Be 'Done'
    $M.Registered | Should -Be 0
    New-Machine -Task 'existing'
    Install-Longhall -Yes | Should -Be 'Done'
    $M.Registered | Should -Be 0
  }
  It 'the summary shows the panel port the wizard was asked for' {
    New-Machine
    Install-Longhall -Yes -WizardArgs @('hub', '--yes', '--port', '8741') | Should -Be 'Done'
    Get-Out | Should -Match 'http://localhost:8741 '
    New-Machine
    Install-Longhall -Yes -WizardArgs @('hub', '--port=9000') | Should -Be 'Done'
    Get-Out | Should -Match 'http://localhost:9000 '
    Get-LhPanelPort @('hub', '--port', 'abc') | Should -Be 8740
    Get-LhPanelPort @('hub', '--port') | Should -Be 8740
    Get-LhPanelPort @() | Should -Be 8740
  }
  It 'keep-alive: another user already has the task name, so a per-user name is used and reported' {
    New-Machine -TaskNamesTaken @('Longhall WSL keep-alive')
    $env:USERNAME = 'o''brien'
    Install-Longhall -Yes | Should -Be 'Done'
    $M.Registered | Should -Be 1
    $M.RegisteredName | Should -Be "Longhall WSL keep-alive (o'brien)"
    Get-Out | Should -Match "Another user of this computer already has a task named 'Longhall WSL keep-alive'"
    Get-Out | Should -Match "Keep-alive:   'Longhall WSL keep-alive \(o'brien\)' keeps Ubuntu running"
    Get-Out | Should -Match "Unregister-ScheduledTask -TaskName 'Longhall WSL keep-alive \(o''brien\)' -Confirm"
  }
  It 'keep-alive: a failed registration is reported, not announced as created' {
    New-Machine -TaskNamesTaken @('Longhall WSL keep-alive', "Longhall WSL keep-alive ($env:USERNAME)")
    Install-Longhall -Yes | Should -Be 'Done'
    $M.Registered | Should -Be 0
    Get-Out | Should -Match 'Could not create the keep-alive task: Access is denied\.'
    Get-Out | Should -Not -Match 'created'
    Get-Out | Should -Match 'Keep-alive:   none'
  }
  It 'keep-alive: created without an interactive sign-in says when it starts' {
    New-Machine -TaskState 'Ready'
    Install-Longhall -Yes | Should -Be 'Done'
    Get-Out | Should -Match "Keep-alive task 'Longhall WSL keep-alive' created; it starts the next time you sign in to Windows"
    New-Machine
    Install-Longhall -Yes | Should -Be 'Done'
    Get-Out | Should -Match "Keep-alive task 'Longhall WSL keep-alive' created and started"
  }
  It 'on Windows Server the Ubuntu step names the real command and the administrator prompt' {
    New-Machine -IsServer $true -Interactive $true -Distros @() -Answers @('n')
    Install-Longhall | Should -Be 'Stopped'
    Get-Out | Should -Match 'Installing runs: wsl\.exe --install -d Ubuntu --web-download\.'
    Get-Out | Should -Match 'On Windows Server this step needs administrator permission again'
  }
  It 'without a console and without -Yes the keep-alive is not created' {
    New-Machine
    Install-Longhall | Should -Be 'Done'
    $M.Registered | Should -Be 0
  }
  It 'uses another distribution with -Distro' {
    New-Machine -Distros @(@{ Name = 'Ubuntu'; Version = 2; Initialised = $true }, @{ Name = 'Ubuntu-24.04'; Version = 2; Initialised = $true })
    Install-Longhall -Yes -Distro 'Ubuntu-24.04' | Should -Be 'Done'
    $M.Interactive_[0] | Should -Match '^-d Ubuntu-24\.04 --exec bash -lc '
  }
  It 'a failing Linux bootstrap is reported with its exit code' {
    New-Machine -BootstrapExit 3
    Install-Longhall -Yes -NoKeepAlive | Should -Be 'Stopped'
    Get-Out | Should -Match 'exit code 3'
  }
  It 'rejects an unsafe distribution name or install URL before doing anything' {
    New-Machine
    Install-Longhall -Yes -Distro 'Ubu"ntu' | Should -Be 'Stopped'
    $M.Calls.Count | Should -Be 0
    $env:LONGHALL_INSTALL_URL = 'http://example.com/install.sh'
    try { Install-Longhall -Yes | Should -Be 'Stopped' } finally { Remove-Item Env:LONGHALL_INSTALL_URL }
    $M.Calls.Count | Should -Be 0
  }
  It 'honours LONGHALL_INSTALL_URL and LONGHALL_DOWNLOAD_BASE on loopback' {
    New-Machine
    $env:LONGHALL_INSTALL_URL = 'http://127.0.0.1:8799/install.sh'; $env:LONGHALL_DOWNLOAD_BASE = 'http://127.0.0.1:8799/releases'
    try { Install-Longhall -Yes -NoKeepAlive | Should -Be 'Done' } finally { Remove-Item Env:LONGHALL_INSTALL_URL, Env:LONGHALL_DOWNLOAD_BASE }
    $M.Bootstrap | Should -Match "curl -fsSL 'http://127.0.0.1:8799/install.sh'"
    $M.Bootstrap | Should -Match "export LONGHALL_DOWNLOAD_BASE='http://127.0.0.1:8799/releases'"
  }
  It 'an unexpected error ends with a readable message instead of a stack trace' {
    New-Machine
    Mock Invoke-LhWsl { throw 'boom' }
    Install-Longhall -Yes | Should -Be 'Failed'
    Get-Out | Should -Match 'unexpected error: boom'
  }
}
