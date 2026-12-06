$ErrorActionPreference='Stop'
$root='E:\SimScopeData\Farmplast\PayrollStandby'
$log=Join-Path $root 'logs\auto-sync.log'
# A single bounded run log replaces its predecessor; the runner emits one safe
# JSON result and keeps recovery material in its existing private directory.
$job=Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList ('"'+(Join-Path $root 'scripts\auto-sync-bootstrap.mjs')+'"') -WorkingDirectory $root -RedirectStandardOutput $log -RedirectStandardError ($log+'.error') -WindowStyle Hidden -PassThru -Wait
exit $job.ExitCode
