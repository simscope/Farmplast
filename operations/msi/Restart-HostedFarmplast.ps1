param([switch]$ValidateOnly)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$webRoot = 'E:\SimScopeData\Farmplast\Web'
$taskName = 'Farmplast-Web'
$nodeExe = 'C:\Program Files\nodejs\node.exe'
$powerShellExe = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$launcher = Join-Path $webRoot 'scripts\Run-HostedFarmplast.ps1'
if ($env:COMPUTERNAME -ine 'MSI') { throw 'This helper is restricted to MSI.' }

if (-not ('FarmplastWeb.CommandLine' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace FarmplastWeb {
    public static class CommandLine {
        [DllImport("shell32.dll", SetLastError=true)]
        static extern IntPtr CommandLineToArgvW([MarshalAs(UnmanagedType.LPWStr)] string value, out int count);
        [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
        public static string[] Split(string value) {
            int count; IntPtr pointer = CommandLineToArgvW(value, out count);
            if (pointer == IntPtr.Zero) throw new InvalidOperationException("Cannot inspect process arguments.");
            try {
                var result = new string[count];
                for (int i=0; i<count; i++) result[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer, i * IntPtr.Size));
                return result;
            } finally { LocalFree(pointer); }
        }
    }
}
'@ | Out-Null
}

function Assert-PlainPath([string]$Path) {
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        $item = Get-Item -LiteralPath $cursor -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Application paths must not contain junctions or symbolic links.' }
        $parent = [IO.Path]::GetDirectoryName($cursor)
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}

function Get-Selection {
    $selectionFile = Join-Path $webRoot 'runtime\active.json'
    Assert-PlainPath $selectionFile
    $active = Get-Content -LiteralPath $selectionFile -Raw | ConvertFrom-Json
    $release = [IO.Path]::GetFullPath([string]$active.path)
    $allowed = [IO.Path]::GetFullPath((Join-Path $webRoot 'releases')) + '\'
    if (-not $release.StartsWith($allowed, [StringComparison]::OrdinalIgnoreCase) -or
        $active.sourceCommit -cnotmatch '\A[a-f0-9]{40}\z') { throw 'Invalid active release.' }
    $serverFile = Join-Path $release 'hosting\server.mjs'
    Assert-PlainPath $serverFile
    [pscustomobject]@{ release=$release; server=$serverFile; commit=[string]$active.sourceCommit; hash=(Get-FileHash -LiteralPath $selectionFile -Algorithm SHA256).Hash }
}

function Assert-Task {
    $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\'
    $taskUser = [string]$task.Principal.UserId
    $taskSid = if ($taskUser -match '^S-1-') { $taskUser } else { ([Security.Principal.NTAccount]::new($taskUser)).Translate([Security.Principal.SecurityIdentifier]).Value }
    $expectedArguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $launcher + '"'
    if (@($task.Actions).Count -ne 1 -or $task.Actions.Execute -ine $powerShellExe -or
        $task.Actions.Arguments -ine $expectedArguments -or $task.Actions.WorkingDirectory -ine $webRoot -or
        $taskSid -ne 'S-1-5-19' -or
        [string]$task.Principal.LogonType -ne 'ServiceAccount' -or [string]$task.Principal.RunLevel -ne 'Limited') {
        throw 'Unexpected Farmplast-Web task; no task was changed.'
    }
}

function Assert-Listener($Selection) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 18650 -ErrorAction SilentlyContinue)
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'Expected web loopback listener is unavailable.' }
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$listeners[0].OwningProcess)
    if (-not $process -or $process.ExecutablePath -ine $nodeExe -or -not $process.CommandLine) { throw 'Unexpected web listener process.' }
    $arguments = [FarmplastWeb.CommandLine]::Split($process.CommandLine)
    if ($arguments.Count -ne 3 -or $arguments[0] -ine $nodeExe -or $arguments[1] -cne '--max-old-space-size=256' -or
        $arguments[2] -ine $Selection.server) { throw 'Web listener does not match the selected release.' }
    $parent = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$process.ParentProcessId)
    if (-not $parent -or $parent.ExecutablePath -ine $powerShellExe -or -not $parent.CommandLine) { throw 'Unexpected web launcher process.' }
    $parentArguments = [FarmplastWeb.CommandLine]::Split($parent.CommandLine)
    $expected = @($powerShellExe,'-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$launcher)
    if ($parentArguments.Count -ne $expected.Count) { throw 'Unexpected web launcher arguments.' }
    for ($index=0; $index -lt $expected.Count; $index++) {
        if ($parentArguments[$index] -ine $expected[$index]) { throw 'Unexpected web launcher arguments.' }
    }
    [int]$process.ProcessId
}

function Get-WebHealth($Selection) {
    $health = Invoke-RestMethod 'http://127.0.0.1:18650/healthz' -TimeoutSec 3
    if ($health.status -ne 'ok' -or $health.app -ne 'farmplast' -or $health.hosting -ne 'msi-node' -or
        -not $health.assetsReady -or $health.apiRouteCount -ne 10 -or $health.sourceCommit -cne $Selection.commit) {
        throw 'Web health does not match the selected release.'
    }
    $health
}

$selection = Get-Selection
Assert-Task
$originalProcessId = Assert-Listener $selection
$null = Get-WebHealth $selection
if ($ValidateOnly) {
    [pscustomobject]@{ validated=$true; app='farmplast'; sourceCommit=$selection.commit } | ConvertTo-Json -Compress
    return
}
if ((Get-Selection).hash -cne $selection.hash) { throw 'Release selection changed; nothing was stopped.' }
Stop-ScheduledTask -TaskName $taskName -TaskPath '\'
$deadline = [DateTime]::UtcNow.AddSeconds(20)
do {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 18650 -ErrorAction SilentlyContinue)
    $oldProcess = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $originalProcessId)
    $running = (Get-ScheduledTask -TaskName $taskName -TaskPath '\').State -eq 'Running'
    if (-not $listeners.Count -and -not $oldProcess -and -not $running) { break }
    Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $deadline)
if ($listeners.Count -or $oldProcess -or $running) { throw 'Web task did not stop cleanly; no process was forcibly killed and no other task was changed.' }
if ((Get-Selection).hash -cne $selection.hash) { throw 'Release selection changed; web was left stopped for review.' }
Assert-Task
Start-ScheduledTask -TaskName $taskName -TaskPath '\'
$deadline = [DateTime]::UtcNow.AddSeconds(25)
$healthy = $false
do {
    try {
        $newProcessId = Assert-Listener $selection
        $null = Get-WebHealth $selection
        if ($newProcessId -ne $originalProcessId) { $healthy=$true; break }
    } catch { }
    Start-Sleep -Milliseconds 500
} while ([DateTime]::UtcNow -lt $deadline)
if (-not $healthy) { throw 'Farmplast-Web did not become healthy; no other task or process was changed.' }
[pscustomobject]@{ restarted=$true; app='farmplast'; sourceCommit=$selection.commit; status='ok' } | ConvertTo-Json -Compress
