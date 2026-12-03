$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$webRoot = 'E:\SimScopeData\Farmplast\Web'
try {
    $active = Get-Content -LiteralPath (Join-Path $webRoot 'runtime\active.json') -Raw | ConvertFrom-Json
    $release = [IO.Path]::GetFullPath([string]$active.path)
    $allowedRoot = [IO.Path]::GetFullPath((Join-Path $webRoot 'releases')) + '\'
    if (-not $release.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid release selection.' }
    $settings = Get-Content -LiteralPath (Join-Path $webRoot 'private\server-env.json') -Raw | ConvertFrom-Json
    foreach ($property in $settings.PSObject.Properties) { [Environment]::SetEnvironmentVariable($property.Name, [string]$property.Value, 'Process') }
    Set-Location -LiteralPath $release
    $nodeProcess = Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList @('--max-old-space-size=256', ('"' + (Join-Path $release 'hosting\server.mjs') + '"')) -WorkingDirectory $release -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $webRoot 'logs\web.stdout.log') -RedirectStandardError (Join-Path $webRoot 'logs\web.stderr.log')
    $nodeProcess.WaitForExit()
    exit $nodeProcess.ExitCode
} catch {
    Add-Content -LiteralPath (Join-Path $webRoot 'logs\launcher.log') -Value ([DateTime]::UtcNow.ToString('o') + ' launcher-failed')
    exit 1
}
