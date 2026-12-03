$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$webRoot = 'E:\SimScopeData\Farmplast\Web'
$cloud = [Console]::ReadLine() | ConvertFrom-Json
if ($cloud.SUPABASE_URL.TrimEnd('/') -ne 'https://eeobivvwjzakbweluwtm.supabase.co' -or
    [string]::IsNullOrWhiteSpace($cloud.SUPABASE_SERVICE_ROLE_KEY) -or
    [string]::IsNullOrWhiteSpace($cloud.VITE_SUPABASE_ANON_KEY)) { throw 'Cloud settings failed destination validation.' }
$tokenParts = $cloud.SUPABASE_SERVICE_ROLE_KEY.Split('.')
if ($tokenParts.Count -ne 3) { throw 'Expected the existing cloud service credential.' }
$payload = $tokenParts[1].Replace('-','+').Replace('_','/')
while ($payload.Length % 4) { $payload += '=' }
$claims = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
if ($claims.role -ne 'service_role' -or ($claims.ref -and $claims.ref -ne 'eeobivvwjzakbweluwtm')) { throw 'Unexpected cloud credential role or project.' }
$settings = @{}
$reserve = Get-Content -LiteralPath 'E:\SimScopeData\Farmplast\PayrollStandby\private\server-env.json' -Raw | ConvertFrom-Json
foreach ($property in $reserve.PSObject.Properties) { if ($property.Name -like 'SACS_*' -or $property.Name -eq 'VITE_SACS_ADMIN_URL') { $settings[$property.Name] = [string]$property.Value } }
$telemetry = Get-Content -LiteralPath 'E:\SimScopeData\Farmplast\NJTelemetry\private\config.json' -Raw | ConvertFrom-Json
$allow = @($telemetry.climateProxy.allowedUserIds)
if (-not $allow.Count -or @($allow | Where-Object { $_ -notmatch '^[0-9a-fA-F-]{36}$' }).Count) { throw 'Existing operator list is invalid.' }
$settings.VITE_SUPABASE_URL = $cloud.SUPABASE_URL.TrimEnd('/')
$settings.VITE_SUPABASE_ANON_KEY = [string]$cloud.VITE_SUPABASE_ANON_KEY
$settings.FARMPLAST_SERVICE_ROLE_KEY = [string]$cloud.SUPABASE_SERVICE_ROLE_KEY
$settings.NJ_TELEMETRY_UPSTREAM = 'https://msi.tail4626fb.ts.net:10000'
$settings.NJ_TELEMETRY_ALLOWED_USER_IDS = $allow -join ','
$settings.NJ_TELEMETRY_READ_KEY = [string]$telemetry.readKey
$settings.NJ_CONTROL_API_KEY = [string]$telemetry.control.apiKey
$settings.PA_CLIMATE_TRANSPORT_KEY = [string]$telemetry.climateProxy.secret
$settings.PA_CLIMATE_ALLOWED_USER_IDS = $allow -join ','
$settings.FARMPLAST_HOST = '127.0.0.1'
$settings.FARMPLAST_PORT = '18650'
$settings.FARMPLAST_RELEASE_COMMIT = '2070ac55814c4fbc688f7fcbfe6b415a466847ff'
foreach ($key in @('NJ_TELEMETRY_READ_KEY','NJ_CONTROL_API_KEY','PA_CLIMATE_TRANSPORT_KEY')) {
    if ($settings[$key] -notmatch '^[a-f0-9]{64}$') { throw ('Existing setting is invalid: ' + $key) }
}
foreach ($sub in @('private','runtime','logs','scripts','releases')) { New-Item -ItemType Directory -Path (Join-Path $webRoot $sub) -Force | Out-Null }
& icacls.exe $webRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:RX' /q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not restrict application directory permissions.' }
foreach ($sub in @('private','runtime','scripts','releases')) {
    & icacls.exe (Join-Path $webRoot $sub) /grant:r '*S-1-5-19:(OI)(CI)RX' /q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant service read access.' }
}
& icacls.exe (Join-Path $webRoot 'logs') /grant:r '*S-1-5-19:(OI)(CI)M' /q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not grant service log access.' }
$destination = Join-Path $webRoot 'private\server-env.json'
if (Test-Path -LiteralPath $destination) {
    $backup = Join-Path $webRoot ('private\server-env-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
    Copy-Item -LiteralPath $destination -Destination $backup
}
[IO.File]::WriteAllText($destination, ($settings | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))
$public = @{}
foreach ($key in @('VITE_SUPABASE_URL','VITE_SUPABASE_ANON_KEY','VITE_SACS_ADMIN_URL')) { $public[$key] = $settings[$key] }
[IO.File]::WriteAllText((Join-Path $webRoot 'runtime\build-public.json'), ($public | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
[pscustomobject]@{prepared=$true; cloudProject='eeobivvwjzakbweluwtm'; envKeys=@($settings.Keys | Sort-Object); privateAcl='Administrators,System,LocalService'; missingLegacyPin=(-not $settings.ContainsKey('PA_CLIMATE_TARGET_PIN')); missingSacsHistory=(-not $settings.ContainsKey('SACS_EMPLOYEE_HISTORY_URL'))} | ConvertTo-Json -Compress
