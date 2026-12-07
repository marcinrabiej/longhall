# Windows bootstrap validation plan

`install/get.ps1` (published as `https://longhall.ai/install.ps1`) is checked without Windows
by the PowerShell parser, PSScriptAnalyzer with Windows PowerShell 5.1 compatibility rules,
Pester tests with every Windows call mocked, and the `/etc/wsl.conf` edit in an Ubuntu container
(`install/test/ps1-check.sh`). This plan validates it against real `wsl.exe`, Windows features,
UAC and Task Scheduler on a throwaway Windows machine in AWS EC2. Follow it step by step and
record the result of every numbered check in the [results](#7-results). The unattended part was
run on 2026-11-23; the parts that need a person at the keyboard are still open, and until they
pass [installation](installation.md#windows-wsl2) keeps the "partly verified" banner.

Everything here creates billable AWS resources. Run it only with the account owner's approval
and always finish with [teardown](#6-teardown), even after a failure.

## 1. Facts this plan relies on

Checked on 2026-11-23. Re-check anything marked "verify" before you start.

**Nested virtualization (WSL 2 needs it).** EC2 supports nested virtualization on virtual
(non-metal) instances, with KVM and Hyper-V as supported L1 hypervisors; AWS names WSL 2 as a use
case. Supported families: M7i, M7i-flex, M8i, M8id, M8i-flex, C7i, C7i-flex, C8i, C8id, C8i-flex,
R7i, R7iz, R8i, R8id, R8i-flex, X8i, I7i, I7ie. On Windows instances it disables Virtual Secure
Mode (Credential Guard) and hibernation, and is not supported above 192 vCPUs. No extra cost.
It is enabled at launch with `--cpu-options "NestedVirtualization=enabled"`, or on a stopped
instance with `aws ec2 modify-instance-cpu-options --instance-id ID --nested-virtualization enabled`
(the documented example also passes `--core-count` and `--threads-per-core`).
Source: [Use nested virtualization to run hypervisors in Amazon EC2 instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html)
(no date on the page). Regions: all commercial regions plus GovCloud (US) since the
[18 June 2026 announcement](https://aws.amazon.com/about-aws/whats-new/2026/06/nested-virtualization-intel-us-gov-cloud/)
(C8i, M8i and R8i were supported earlier). Verify per region with `describe-instance-types` (step 3.2).

**Instance size and price.** Windows Server needs about 2-3 GB; the WSL 2 VM takes up to half
of the RAM by default. Recommended: **m7i-flex.xlarge** (4 vCPU, 16 GiB), on-demand Windows
**USD 0.4042/hour** in eu-central-1. Cheapest workable: m7i-flex.large (2 vCPU, 8 GiB),
USD 0.2021/hour. Source: the public EC2 on-demand price file behind the AWS pricing page,
`https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ec2-ondemand-without-sec-sel/EU%20(Frankfurt)/Windows/index.json`
(publication date 2026-11-21). EBS gp3 storage and the public IPv4 address are billed on top
(cents for a few hours; not checked here).

**AMI.** Use **Windows Server 2025** (English, Full, Base). Microsoft supports `wsl --install` on
Windows Server 2022 and 2025 from an administrator PowerShell followed by a restart; it enables
the optional components, installs the kernel, sets WSL 2 as default and installs Ubuntu. Windows
Server 2019 needs manual steps and is not covered. Source:
[Install Linux Subsystem on Windows Server](https://learn.microsoft.com/windows/wsl/install-on-server)
(ms.date 2026-04-15). Differences from Windows 11 that matter here: there is no Microsoft Store on
Windows Server, so `get.ps1` adds `--web-download` to `wsl --install -d Ubuntu` on Server (product
type is not workstation); and EC2 offers no license-included Windows 11 AMI as far as this plan's
author knows (verify; Windows 11 on EC2 needs bring-your-own-license on dedicated hosts), so the
Windows 11 desktop path (Microsoft Store WSL, OOBE window) is only approximated. The public AMI id
comes from the SSM public parameter `/aws/service/ami-windows-latest/Windows_Server-2025-English-Full-Base`.
Source: [Calling AMI public parameters in Parameter Store](https://docs.aws.amazon.com/systems-manager/latest/userguide/parameter-store-public-parameters-ami.html).

**Access without inbound ports.** The instance gets an instance profile with the AWS managed
policy **AmazonSSMManagedInstanceCore**
([Configure instance permissions required for Systems Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-instance-permissions.html))
and a security group with **no inbound rules**. Commands go through SSM Run Command; the desktop
through a Session Manager **port forwarding** session to RDP port 3389
(`AWS-StartPortForwardingSession`, SSM Agent 2.3.672.0 or later, Session Manager plugin on your
computer; [Start a session](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html)).
The instance needs outbound HTTPS (default VPC subnet with a public IPv4 address, or a NAT).

**Why not only `send-command`.** `AWS-RunPowerShellScript` runs as the SSM Agent service account
(LocalSystem), non-interactively. WSL distributions are registered per Windows user (under that
user's `HKCU`), the Ubuntu first-run user setup and the Longhall wizard need a console, and UAC
needs a desktop. So the installer runs as a normal local user `lhtest` in an RDP session (sections
4.1-4.6). Run Command is used for setup, file transfer and checks that do not depend on the user
(for example `curl.exe http://localhost:8740/api/health`, which any local process can reach).
The unattended path (4.7) runs as a second user from a scheduled task with a stored password;
WSL in non-interactive logon sessions is not documented by Microsoft and has reported failures
([Q&A: Unable to start WSL from a scheduled task](https://learn.microsoft.com/answers/questions/1184579/unable-to-start-wsl-from-a-scheduled-task)),
so that step records what happens and has a fallback.

**WSL behaviour under test.** systemd needs WSL 0.67.6+ and `[boot] systemd=true` in
`/etc/wsl.conf`, then a restart of the distribution; "systemd services will NOT keep your WSL
instance alive" ([systemd in WSL](https://learn.microsoft.com/windows/wsl/systemd), ms.date
2025-01-13). A distribution stops `instanceIdleTimeout` ms (default 15000) after it is idle and
the VM after `vmIdleTimeout` (default 60000)
([Advanced settings configuration](https://learn.microsoft.com/windows/wsl/wsl-config), ms.date
2026-10-16). In NAT mode Windows reaches Linux servers on `localhost`
([networking](https://learn.microsoft.com/windows/wsl/networking), ms.date 2024-07-16).

## 2. Prerequisites on your computer

1. AWS CLI v2 with credentials for the test account (`aws sts get-caller-identity` works), and the
   Session Manager plugin (`session-manager-plugin --version`).
2. An RDP client (Windows App / Microsoft Remote Desktop on macOS).
3. The worktree with the version of `install/get.ps1` under test, and its SHA-256:
   `shasum -a 256 install/get.ps1`.
4. Shell variables used below:

```sh
export AWS_REGION=eu-central-1
export LH_TAG=longhall-winval-$(date +%Y%m%d%H%M)
export LH_TYPE=m7i-flex.xlarge
```

## 3. Create the machine

3.1. Instance role with SSM access only:

```sh
cat > /tmp/lh-trust.json <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF
aws iam create-role --role-name "$LH_TAG" --assume-role-policy-document file:///tmp/lh-trust.json
aws iam attach-role-policy --role-name "$LH_TAG" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam create-instance-profile --instance-profile-name "$LH_TAG"
aws iam add-role-to-instance-profile --instance-profile-name "$LH_TAG" --role-name "$LH_TAG"
sleep 15   # instance profiles take a few seconds to become usable
```

3.2. Check that the type supports nested virtualization in this region (expect `nested-virtualization`
in the output; otherwise pick another family from section 1):

```sh
aws ec2 describe-instance-types --instance-types "$LH_TYPE" --query "InstanceTypes[].ProcessorInfo.SupportedFeatures"
```

3.3. Security group with no inbound rules (a new group allows all outbound and no inbound):

```sh
VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
SG=$(aws ec2 create-security-group --group-name "$LH_TAG" --description "Longhall Windows validation, no inbound" --vpc-id "$VPC" --query GroupId --output text)
aws ec2 describe-security-groups --group-ids "$SG" --query 'SecurityGroups[0].IpPermissions'   # must print []
```

3.4. Current Windows Server 2025 AMI:

```sh
AMI=$(aws ssm get-parameters --names /aws/service/ami-windows-latest/Windows_Server-2025-English-Full-Base --query 'Parameters[0].Value' --output text)
echo "$AMI"
# To see all Windows Server 2025 English parameters:
aws ssm get-parameters-by-path --path /aws/service/ami-windows-latest --query "Parameters[?contains(Name, '2025-English')].Name"
```

3.5. Launch with nested virtualization (default subnet of the default VPC; it assigns a public
IPv4 address for outbound traffic):

```sh
IID=$(aws ec2 run-instances --image-id "$AMI" --instance-type "$LH_TYPE" \
  --cpu-options "NestedVirtualization=enabled" \
  --iam-instance-profile Name="$LH_TAG" --security-group-ids "$SG" \
  --metadata-options HttpTokens=required \
  --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=60,VolumeType=gp3,DeleteOnTermination=true}' \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$LH_TAG}]" \
  --query 'Instances[0].InstanceId' --output text)
echo "$IID"
aws ec2 wait instance-status-ok --instance-ids "$IID"
aws ec2 describe-instances --instance-ids "$IID" --query 'Reservations[0].Instances[0].CpuOptions'   # expect NestedVirtualization: enabled
```

3.6. Wait until SSM sees it (`PingStatus` `Online`, usually 5-10 minutes after launch):

```sh
aws ssm describe-instance-information --filters Key=InstanceIds,Values="$IID" --query 'InstanceInformationList[0].PingStatus'
```

3.7. A helper that runs PowerShell as SYSTEM and prints the output:

```sh
lhrun() { # lhrun 'PowerShell commands'
  local cid
  cid=$(aws ssm send-command --instance-ids "$IID" --document-name AWS-RunPowerShellScript \
    --parameters "$(jq -n --arg c "$1" '{commands:[$c]}')" --query Command.CommandId --output text)
  aws ssm wait command-executed --command-id "$cid" --instance-id "$IID" || true
  aws ssm get-command-invocation --command-id "$cid" --instance-id "$IID" \
    --query '[Status,StandardOutputContent,StandardErrorContent]' --output text
}
lhrun '(Get-CimInstance Win32_Processor).VirtualizationFirmwareEnabled; (Get-CimInstance Win32_ComputerSystem).HypervisorPresent; [Environment]::OSVersion.Version'
```

Check 3.7: `VirtualizationFirmwareEnabled` is `True` (or `HypervisorPresent` `True`) and the build
is 26100 or later. If virtualization is off, nested virtualization was not applied: stop and fix
step 3.5 before going on.

3.8. Two local test users, both administrators (so UAC shows a consent prompt in a normal
PowerShell, which exercises the non-elevated path), allowed to use RDP. The passwords end up in
the SSM command history of this throwaway account; never reuse them.

```sh
PW1="Lh-$(openssl rand -hex 12)A1"; PW2="Lh-$(openssl rand -hex 12)A1"; echo "lhtest $PW1 / lhauto $PW2"
lhrun "net user lhtest '$PW1' /add /y; net localgroup Administrators lhtest /add; net user lhauto '$PW2' /add /y; net localgroup Administrators lhauto /add; New-Item -ItemType Directory -Force C:\lh | Out-Null; icacls C:\lh /grant 'Users:(OI)(CI)M' | Out-Null; 'ok'"
```

3.9. Put the script under test on the machine as `C:\lh\get.ps1`. The source repository is private, so the
script is not fetched from GitHub: copy it through Run Command in base64 chunks:

```sh
lhrun 'Remove-Item C:\lh\get.b64 -ErrorAction SilentlyContinue; "cleared"'
base64 < install/get.ps1 | tr -d '\n' | fold -w 20000 | while read -r chunk; do
  lhrun "Add-Content -NoNewline -Path C:\lh\get.b64 -Value '$chunk'" >/dev/null
done
lhrun '[IO.File]::WriteAllBytes("C:\lh\get.ps1", [Convert]::FromBase64String((Get-Content -Raw C:\lh\get.b64))); (Get-FileHash C:\lh\get.ps1).Hash'
```

Check 3.9: the printed hash equals the local SHA-256 (upper case).

3.10. RDP through Session Manager (keep this terminal open; nothing is opened inbound):

```sh
aws ssm start-session --target "$IID" --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["3389"],"localPortNumber":["13389"]}'
```

Connect the RDP client to `localhost:13389` as `.\lhtest` with `$PW1`.

## 4. Test cases

In the RDP session open **Windows PowerShell** (not "Run as administrator") unless a step says
otherwise. `RUN` below means:

```powershell
& ([scriptblock]::Create((Get-Content -Raw C:\lh\get.ps1)))
```

followed by the options of the step. This is the same code path as
`& ([scriptblock]::Create((irm https://longhall.ai/install.ps1)))`; 4.9 repeats the published form.

4.1. **Elevation declined (fresh machine).** `RUN`. Expect: Windows build line; "WSL ... is not
installed" with the two-sentence explanation; `Install WSL now? [Y/n]` - answer Enter; the
"not running as administrator" line; `Open the administrator window now? [Y/n]` - answer `n`.
Expect "Longhall install: Not installed." with the `Run as administrator` instructions and the
rerun command. Check: `wsl --status` still reports WSL is not installed; nothing else changed.

4.2. **Fresh machine through the restart.** `RUN` again. Answer Enter, then Enter to open the
administrator window; accept the UAC prompt. Expect: the elevated window runs
`wsl.exe --install --no-distribution`, says "Done", closes after 5 seconds; the first window then
prints "WSL is installed. Restart Windows to finish" and the exact command to run afterwards, and
returns to the prompt. Check: the machine did not restart by itself; no scheduled task named
`Longhall WSL keep-alive` exists (`Get-ScheduledTask -TaskName 'Longhall WSL keep-alive'` errors).
Restart Windows (Start menu, or `aws ec2 reboot-instances --instance-ids "$IID"`), reconnect RDP.

4.3. **Second run after the restart.** `RUN`. Expect, in order:
- "WSL is installed" (no update; `wsl --version` shows 2.x);
- "There is no WSL distribution named Ubuntu yet" and `Install Ubuntu now?` - Enter. Ubuntu is
  downloaded (`--web-download`, since this is Windows Server), opens in the same window and asks for
  a new UNIX user name and password: use `lh` and a throwaway password. At the Linux prompt type
  `exit`;
- "Ubuntu runs on WSL 2", "Linux user: lh";
- "systemd is running" (current Ubuntu enables it by default) or, if not, the systemd questions of 4.5;
- the lingering question - Enter;
- the keep-alive explanation and `Add the keep-alive task?` - Enter; "Keep-alive task ... created and started";
- "Starting the Longhall installer inside Ubuntu (as lh)", then the Linux bootstrap (tmux install
  asks for the `lh` sudo password; Node.js download; release download and checksum) and the
  wizard's **arrow-key** question "Where should your hub live?". Use the arrow keys to check they
  work, choose "This computer", confirm "Install now?";
- the wizard opens the sign-in link in the Windows browser (Edge) and the panel loads;
- the final summary: panel at `http://localhost:8740`, coding tools inside Ubuntu, keep-alive removal command.

Checks:
- in Ubuntu (`wsl -d Ubuntu`): `~/.local/share/longhall-managed/bin/longhall doctor` passes;
  `curl -s 127.0.0.1:8740/api/health` answers; `cat /proc/1/comm` prints `systemd`;
  `ls /var/lib/systemd/linger/` lists `lh`; `systemctl --user list-units 'longhall*'` shows the
  hub and agent services active;
- on Windows: `curl.exe -s http://localhost:8740/api/health` answers; `Get-ScheduledTask -TaskName 'Longhall WSL keep-alive' | Select-Object State` is `Running`;
- from your computer: `lhrun 'curl.exe -s http://localhost:8740/api/health'` answers (the WSL
  localhost relay is reachable from other local processes, including SYSTEM).

4.4. **Rerun is idempotent.** `RUN`. Expect every check to pass without questions up to the
wizard ("systemd is running", "lingering is on", "Keep-alive task ... already exists"), then the
wizard of an existing installation. Record what the wizard does on an existing installation.
Check: `wsl -d Ubuntu -- cat /etc/wsl.conf` is unchanged.

4.5. **systemd off, restart refused, then allowed.** Turn systemd off:
`wsl -d Ubuntu -u root -- sed -i 's/^systemd=true/systemd=false/' /etc/wsl.conf` and
`wsl --terminate Ubuntu`. Then `RUN -Yes -NoKeepAlive -- --help` (the wizard only prints help).
Expect: `Turn on systemd? [Y/n] yes (-Yes)`, "/etc/wsl.conf: changed", the restart explanation and
`Restart Ubuntu now? [y/N]` (asked although `-Yes` was given) - answer `n`. Expect a stop with
`wsl.exe --terminate Ubuntu` and the `-AllowShutdown` hint. Check:
`wsl -d Ubuntu -- cat /etc/wsl.conf /etc/wsl.conf.longhall.bak` shows `systemd=true` in `[boot]`
with other lines kept, and the backup. Then `RUN -Yes -AllowShutdown -NoKeepAlive -- --help`:
expect "restart ... yes (-AllowShutdown)", `wsl --terminate Ubuntu` only (other distributions, if
any, keep running), "systemd is running". Check the hub answers again (`curl.exe` as in 4.3; the
user services come back through lingering when Ubuntu starts).

4.6. **Keep-alive.**
1. Close every Ubuntu and PowerShell window in the RDP session. **Disconnect** RDP (close the
   client window; do not sign out).
2. Wait 3 minutes (past the 15 s distribution and 60 s VM idle timeouts).
3. `lhrun 'curl.exe -s -m 10 http://localhost:8740/api/health'`: expect an answer.
4. Negative control: reconnect, run
   `Unregister-ScheduledTask -TaskName 'Longhall WSL keep-alive' -Confirm:$false; wsl --terminate Ubuntu`,
   close all windows, disconnect, wait 3 minutes, repeat step 3: expect **no** answer (shows the
   task is what keeps Longhall running).
5. Reconnect and `RUN -Yes -- --help` to recreate the task (expect `Add the keep-alive task? [Y/n] yes (-Yes)`).
6. Reboot (`aws ec2 reboot-instances --instance-ids "$IID"`), wait 3 minutes, check step 3 again:
   expect **no** answer (nobody signed in). Connect RDP as `lhtest`, open nothing, disconnect,
   wait 2 minutes, step 3: expect an answer (the task starts at sign-in).
7. Sign out of the RDP session (Start, sign out), wait 3 minutes, step 3: record the result
   (expected: no answer; the documented limit is "runs only while you are signed in").
8. Record whether a PowerShell window flashed at sign-in.

4.7. **Unattended path: `-Yes -AllowShutdown` with `hub --yes`** as `lhauto` (a second Windows
user, so a fresh per-user WSL state; WSL itself is already installed and each user gets its own
WSL VM). The installer refuses to create a Linux user without a console, so the distribution is
prepared first; then the installer runs from a scheduled task with a stored password ("run
whether the user is logged on or not"), which is non-interactive.

In the `lhtest` RDP session create two files with Notepad (`C:\lh` is writable by all users).
`C:\lh\prep.ps1` (no double quotes on purpose: Windows PowerShell 5.1 mangles them in native
arguments; `--exec` keeps each argument intact):

```powershell
wsl.exe --install -d Ubuntu --no-launch --web-download
wsl.exe -d Ubuntu -u root --exec /usr/sbin/useradd -m -s /bin/bash -G sudo lhauto
wsl.exe -d Ubuntu -u root --exec sh -c 'echo ''lhauto ALL=(ALL) NOPASSWD:ALL'' > /etc/sudoers.d/lhauto && chmod 440 /etc/sudoers.d/lhauto'
wsl.exe -d Ubuntu -u root --exec sh -c 'printf ''[boot]\nsystemd=true\n[user]\ndefault=lhauto\n'' > /etc/wsl.conf'
wsl.exe --terminate Ubuntu
wsl.exe -d Ubuntu --exec id -un
```

`C:\lh\auto.ps1` (port 8741, because `lhtest`'s hub forwards 8740 to Windows `localhost`):

```powershell
Start-Transcript -Path C:\lh\auto.log
& ([scriptblock]::Create((Get-Content -Raw C:\lh\get.ps1))) -Yes -AllowShutdown -- hub --yes --name auto --port 8741
Stop-Transcript
```

Then, from your computer, register and run them as `lhauto`:

```sh
lhrun "foreach (\$n in 'prep','auto') { \$a = New-ScheduledTaskAction -Execute powershell.exe -Argument \"-NoProfile -ExecutionPolicy Bypass -File C:\\lh\\\$n.ps1\"; Register-ScheduledTask -TaskName lh-\$n -Action \$a -User lhauto -Password '$PW2' -RunLevel Limited -Force | Out-Null }; Start-ScheduledTask lh-prep; 'started'"
lhrun "(Get-ScheduledTask lh-prep).State; (Get-ScheduledTaskInfo lh-prep).LastTaskResult"   # repeat until Ready and 0
lhrun "Start-ScheduledTask lh-auto"
lhrun "(Get-ScheduledTask lh-auto).State; (Get-ScheduledTaskInfo lh-auto).LastTaskResult"   # repeat until Ready
lhrun 'Get-Content C:\lh\auto.log; curl.exe -s -m 10 http://localhost:8741/api/health'
```

Expect in the transcript: every question answered by `-Yes` / `-AllowShutdown` (lingering turned
on by the bootstrap, which `hub --yes` needs), keep-alive created for `lhauto`, "Starting the
Longhall installer inside Ubuntu (as lhauto)", the final summary; and the health check answers.
The Linux installer's own output goes to the task's hidden console, not to the transcript; if it
fails, check inside Ubuntu as `lhauto` (`longhall doctor`, `journalctl --user`).
If WSL does not start inside the scheduled task at all (the documented risk), record the exact
error from the transcript, sign in over RDP as `lhauto` and run `C:\lh\prep.ps1` and the same
`RUN -Yes -AllowShutdown -- hub --yes --name auto --port 8741` there: that still validates the
unattended decisions (no prompt is answered by hand), only with a console present.

4.8. **Uninstall.** As `lhtest`: `wsl -d Ubuntu -- ~/.local/share/longhall-managed/bin/longhall uninstall --purge`,
then `Unregister-ScheduledTask -TaskName 'Longhall WSL keep-alive' -Confirm:$false`. Check:
`curl.exe -s -m 5 http://localhost:8740/api/health` fails; `systemctl --user list-units 'longhall*'`
in Ubuntu lists nothing; no keep-alive task. Optionally `wsl --unregister Ubuntu`.

4.9. **Published one-liner** (only once `https://longhall.ai/install.ps1` serves this version):
as `lhauto` in RDP, `irm https://longhall.ai/install.ps1 | iex` must reach the wizard (cancel with
Ctrl-C at the hub question). Check that Ctrl-C returns to a working PowerShell prompt (the script
never calls `exit`).

## 5. Time and cost estimate

| Phase | Machine time |
| --- | --- |
| Launch, status checks, SSM online | 15 min |
| 4.1-4.2 including the restart | 15 min |
| 4.3 first full install (Ubuntu, tmux, Node.js and release downloads) | 25 min |
| 4.4-4.5 | 15 min |
| 4.6 keep-alive (several 3-minute waits, one reboot) | 35 min |
| 4.7 unattended path | 25 min |
| 4.8-4.9, notes | 15 min |
| Buffer for one failure and retry | 30 min |
| **Total** | **about 3 hours** |

At USD 0.4042/hour (m7i-flex.xlarge, Windows, eu-central-1) that is about **USD 1.25** of
instance time, plus a few cents of gp3 storage and public IPv4. Budget USD 3 including a rerun.
With m7i-flex.large it is about half. Terminate as soon as you are done: an instance forgotten
for a month costs about USD 290.

## 6. Teardown

Run all of it, in order, even after a failure:

```sh
aws ec2 terminate-instances --instance-ids "$IID"
aws ec2 wait instance-terminated --instance-ids "$IID"
aws ec2 delete-security-group --group-id "$SG"
aws iam remove-role-from-instance-profile --instance-profile-name "$LH_TAG" --role-name "$LH_TAG"
aws iam delete-instance-profile --instance-profile-name "$LH_TAG"
aws iam detach-role-policy --role-name "$LH_TAG" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam delete-role --role-name "$LH_TAG"
# Nothing left behind:
aws ec2 describe-instances --filters "Name=tag:Name,Values=$LH_TAG" --query 'Reservations[].Instances[].State.Name'
aws ec2 describe-volumes --filters "Name=tag:Name,Values=$LH_TAG" --query 'Volumes[].VolumeId'
```

## 7. Results

Record date, AMI id, instance type, WSL version (`wsl --version`), Ubuntu version, the commit of
`install/get.ps1`, and for each check 3.7, 3.9 and 4.1-4.9: pass / fail and notes. Remove the
"partly verified" banner from [installation](installation.md#windows-wsl2) only when 4.1-4.6 and
4.8 pass; report 4.7 and 4.9 separately.

### Run of 2026-11-23 (unattended only, no Remote Desktop)

Windows Server 2025 Datacenter build 26100 (`ami-005756edfa991c2d3`, eu-central-1),
m7i-flex.xlarge with nested virtualization, WSL 3.0.5.0 (kernel 6.18.58.1), Ubuntu 26.04.1 LTS,
Longhall 0.21.0 from `https://longhall.ai/releases`. Script: `install/get.ps1` of 0.21.0
(SHA-256 `70c41473...`), then the fixed script of 0.21.1 (SHA-256 `2de2525a...` before the
version commit). Everything ran through SSM Run Command and scheduled tasks with a stored
password, as an administrator (`lhadm`) and as a standard user (`lhauto`); the one real sign-in
was an automatic console logon of `lhauto` (`AutoAdminLogon`). Nobody typed an answer, so every
question below was answered by `-Yes` / `-AllowShutdown` or by the "no console" default. The
machine ran about 35 minutes (about USD 0.25) and was deleted.

| Check | Result | Notes |
| --- | --- | --- |
| 3.7 virtualization visible | pass | `VirtualizationFirmwareEnabled` True, `HypervisorPresent` True |
| 3.9 script hash | pass | copied through Run Command in base64 chunks |
| 4.1 elevation declined | partly | Without a console: standard user, no flags: stops with "WSL is required" and the manual steps. With `-Yes`: "The administrator window did not start (... requires an interactive window station)" and the manual steps. Nothing changed, no hang. The UAC window itself was not seen. |
| 4.2 WSL install, no automatic restart | pass (as administrator) | Elevated run with `-Yes`: `wsl.exe --install --no-distribution` took 80 s, "Restart Windows to finish", no restart by itself, no keep-alive task. The path through the UAC window was not run. |
| 4.3 first full install | pass without a console | With Ubuntu and its Linux user prepared beforehand: lingering, keep-alive, Node.js, release download with checksum, `hub --yes` in 14 s. `longhall doctor` passes, hub and agent units active, `curl.exe http://localhost:PORT/api/health` answers for the user and for SYSTEM. Not run: Ubuntu's first start (choosing the Linux user), the arrow-key question, the browser. |
| 4.4 idempotent rerun | pass | Same command again: every step reported as already done, installer inside Ubuntu reused the installation. |
| 4.5 systemd off / restart gating | pass | `systemd` absent from `/etc/wsl.conf`: `-Yes` alone edits the file and stops with the `wsl.exe --terminate Ubuntu` hint; with `-AllowShutdown` it restarts Ubuntu and "systemd is running". The interactive "Restart Ubuntu now?" question was not seen. |
| 4.6 keep-alive | partly | After a restart with an automatic sign-in of a standard user: task `Running`, PowerShell without a window, hub answers 100 s and 5 minutes after sign-in with nothing open. Not signed in: no answer. Task removed and Ubuntu stopped: no answer after 100 s. Disconnecting Remote Desktop and signing out were not run. |
| 4.7 unattended -Yes -AllowShutdown | pass | WSL starts in a scheduled task with a stored password, for an administrator and for a standard user. |
| 4.8 uninstall | pass | `longhall uninstall --purge`: units gone, hub no longer answers; `~/.local/share/longhall-dist` and `longhall-runtime` stay, as documented. |
| 4.9 published one-liner | not run | `install.ps1` was not published yet. |

Findings:

1. **Fixed in 0.21.1.** The keep-alive task name is shared by all users of a computer. A second
   Windows user got "Access is denied" from `Register-ScheduledTask`, and the script still
   printed "created and started" (the module cmdlet ignored the caller's
   `$ErrorActionPreference`). Now errors are caught, another user's task is never replaced, the
   second user gets `Longhall WSL keep-alive (USERNAME)`, and "started" is printed only when the
   task is really running.
2. **Fixed in 0.21.1.** The closing summary always printed `http://localhost:8740`, also with
   `--port`.
3. **Windows Server only, documented.** After the restart, `wsl.exe --install -d Ubuntu` as a
   standard user fails with "The requested operation requires elevation" (seen without a console,
   where it cannot ask). With administrator rights it works. Whether Windows 10 and 11 behave
   the same is unknown.
4. **Known, not fixed.** Running the installer again before the restart reports "WSL is
   installed" and goes on to the Ubuntu step instead of repeating "restart Windows".
5. The script's exit status is always success (it never calls `exit`), also when it stops; an
   automated caller has to read the output.
6. Plan correction: `useradd` is not on the `PATH` of `wsl.exe --exec`; use `/usr/sbin/useradd`.
7. If your IAM user has a Deny policy on `aws:SourceIp`, Run Command invocations end with
   `AccessDenied` although `send-command` is accepted: Systems Manager checks your permissions
   again from its own address. Exempt service calls with `"Bool": {"aws:ViaAWSService": "false"}`
   or use credentials with MFA.

Still to do with a person at the keyboard (Remote Desktop), ideally on Windows 11: 4.1 and 4.2
through the UAC window, Ubuntu's first start and the wizard's arrow keys and browser in 4.3, the
interactive questions of 4.5, Remote Desktop disconnect and sign-out in 4.6, and 4.9.
