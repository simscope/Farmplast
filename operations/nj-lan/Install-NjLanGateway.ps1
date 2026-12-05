$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:COMPUTERNAME -ine 'NJ-5591-TL') { throw 'This installation is restricted to the verified NJ computer.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrative access is required.' }
$root = 'C:\ProgramData\Farmplast\LanGateway'
$node = Join-Path $root 'runtime\node.exe'
$server = Join-Path $root 'release\server.mjs'
$taskName = 'Farmplast-NJ-Lan-Gateway'
$ruleName = 'Farmplast-NJ-Lan-Gateway-8878'
if (-not (Test-Path -LiteralPath $server -PathType Leaf)) { throw 'Reviewed gateway code has not been staged.' }
if (-not (Test-Path -LiteralPath (Join-Path $root 'release\public-relay.mjs') -PathType Leaf)) { throw 'Reviewed loopback relay module has not been staged.' }
if ((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -cne '14C768F33959DD5678C37BE4D8C31784F6821DEDD3B7FE49831858D6D1345623') { throw 'The pinned Node runtime does not match.' }
$signature = Get-AuthenticodeSignature -LiteralPath $node
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'OpenJS Foundation') { throw 'The Node publisher signature is invalid.' }
$address = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -eq '192.168.22.69' -and $_.PrefixLength -eq 24 })
if ($address.Count -ne 1 -or $address[0].InterfaceAlias -ne 'Wi-Fi') { throw 'NJ LAN configuration changed; review before publishing.' }
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { throw 'The gateway task already exists; review before updating.' }
if (Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue) { throw 'The gateway firewall rule already exists; review before updating.' }
if (Get-NetTCPConnection -State Listen -LocalPort 8878 -ErrorAction SilentlyContinue) { throw 'The gateway port is already in use.' }
$health = Invoke-RestMethod 'https://msi.tail4626fb.ts.net:9447/healthz' -TimeoutSec 15
if ($health.app -ne 'farmplast' -or $health.status -ne 'ok') { throw 'The existing MSI Farmplast endpoint is not ready.' }
$action = New-ScheduledTaskAction -Execute $node -Argument ('--max-old-space-size=64 "' + $server + '"') -WorkingDirectory (Join-Path $root 'release')
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT20S'
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
New-NetFirewallRule -Name $ruleName -DisplayName 'Farmplast NJ LAN access only' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8878 -LocalAddress '192.168.22.0/24' -RemoteAddress '192.168.22.0/24' -InterfaceAlias 'Wi-Fi' -Profile Any -Program $node -EdgeTraversalPolicy Block | Out-Null
try {
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Description 'Restricted CONNECT tunnel for the existing MSI Farmplast HTTPS endpoint. All other destinations are denied.' | Out-Null
} catch {
    Remove-NetFirewallRule -Name $ruleName
    throw 'Gateway task registration failed; its new firewall rule was removed.'
}
Start-ScheduledTask -TaskName $taskName
[pscustomobject]@{installed=$true; task=$taskName; pacUrl='http://192.168.22.69:8878/farmplast.pac'; appUrl='https://msi.tail4626fb.ts.net:9447/'; allowedLan='192.168.22.0/24'; tlsTerminated=$false} | ConvertTo-Json -Compress
