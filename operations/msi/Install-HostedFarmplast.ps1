param([Parameter(Mandatory=$true)][string]$ReleasePath)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$webRoot = 'E:\SimScopeData\Farmplast\Web'
$release = [IO.Path]::GetFullPath($ReleasePath)
$allowedRoot = [IO.Path]::GetFullPath((Join-Path $webRoot 'releases')) + '\'
if (-not $release.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase) -or
    -not (Test-Path -LiteralPath (Join-Path $release 'hosting\server.mjs')) -or
    -not (Test-Path -LiteralPath (Join-Path $release 'client\dist\index.html'))) { throw 'Release is incomplete or outside the application directory.' }
$taskName = 'Farmplast-Web'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { throw 'An existing Farmplast-Web task requires an explicit reviewed update.' }
$listener = Get-NetTCPConnection -State Listen -LocalPort 18650 -ErrorAction SilentlyContinue
if ($listener) { throw 'Application port is already in use.' }
Copy-Item -LiteralPath (Join-Path $release 'operations\msi\Run-HostedFarmplast.ps1') -Destination (Join-Path $webRoot 'scripts\Run-HostedFarmplast.ps1')
$selection = @{path=$release; sourceCommit='2070ac55814c4fbc688f7fcbfe6b415a466847ff'; selectedAt=[DateTime]::UtcNow.ToString('o')}
[IO.File]::WriteAllText((Join-Path $webRoot 'runtime\active.json'), ($selection | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
$action = New-ScheduledTaskAction -Execute 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -Argument ('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + (Join-Path $webRoot 'scripts\Run-HostedFarmplast.ps1') + '"') -WorkingDirectory $webRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT30S'
$principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Farmplast production web/API hosting on loopback. Uses the active cloud database; separate MSI standby is preserved.' | Out-Null
Start-ScheduledTask -TaskName $taskName
[pscustomobject]@{installed=$true; task=$taskName; sourceCommit=$selection.sourceCommit; loopback='127.0.0.1:18650'; principal='LOCAL SERVICE'} | ConvertTo-Json -Compress
