param([switch]$Receive)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$webRoot = 'E:\SimScopeData\Farmplast\Web'

function Assert-PrivateAcl([string]$Path) {
    $acl = Get-Acl -LiteralPath $Path
    $allowed = @('S-1-5-18','S-1-5-32-544','S-1-5-19')
    $writeRights = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
        [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor
        [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -ne 'Allow') { continue }
        if ($rule.IdentityReference.Value -notin $allowed -or
            ($rule.IdentityReference.Value -eq 'S-1-5-19' -and ($rule.FileSystemRights -band $writeRights))) {
            throw 'Private configuration ACL requires administrator review.'
        }
    }
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-19') { throw 'Service must not own private configuration.' }
    $acl
}

if ($Receive) {
    $temporary = $null
    $pinText = $null
    $configuration = $null
    try {
        if ($env:COMPUTERNAME -ine 'MSI') { throw 'Unexpected destination.' }
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = [Security.Principal.WindowsPrincipal]::new($identity)
        if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator access is required.' }
        $destination = Join-Path $webRoot 'private\server-env.json'
        $cursor = $destination
        while ($cursor) {
            if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected destination path.' }
            $parent = [IO.Path]::GetDirectoryName($cursor)
            if ($parent -eq $cursor) { break }
            $cursor = $parent
        }
        $null = Assert-PrivateAcl (Join-Path $webRoot 'private')
        $originalAcl = Assert-PrivateAcl $destination
        $configuration = Get-Content -LiteralPath $destination -Raw | ConvertFrom-Json
        if ($configuration.VITE_SUPABASE_URL -cne 'https://eeobivvwjzakbweluwtm.supabase.co' -or
            $configuration.FARMPLAST_HOST -ne '127.0.0.1' -or [string]$configuration.FARMPLAST_PORT -ne '18650') { throw 'Unexpected cloud project or web binding.' }
        $restart = Join-Path $webRoot 'scripts\Restart-HostedFarmplast.ps1'
        $null = & $restart -ValidateOnly
        $pinText = [Console]::ReadLine()
        if ($pinText -cnotmatch '\A[0-9]{4}\z' -or $null -ne [Console]::ReadLine()) { throw 'Expected exactly one four-digit PIN.' }
        $configuration | Add-Member -NotePropertyName PA_CLIMATE_TARGET_PIN -NotePropertyValue $pinText -Force
        $temporary = Join-Path $webRoot ('private\pin-update-' + [Guid]::NewGuid().ToString('N') + '.tmp')
        $backup = Join-Path $webRoot ('private\server-env-before-pin-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N') + '.json')
        $stream = [IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        $stream.Dispose()
        Set-Acl -LiteralPath $temporary -AclObject $originalAcl
        [IO.File]::WriteAllText($temporary,($configuration | ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
        [IO.File]::Replace($temporary,$destination,$backup)
        $temporary = $null
        foreach ($file in @($destination,$backup)) {
            Set-Acl -LiteralPath $file -AclObject $originalAcl
            $null = Assert-PrivateAcl $file
            if ((Get-Acl -LiteralPath $file).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne
                $originalAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)) { throw 'Configuration ACL did not remain unchanged.' }
        }
        $pinText = $null
        $configuration = $null
        $null = & $restart
        $health = Invoke-RestMethod 'http://127.0.0.1:18650/healthz' -TimeoutSec 5
        if ($health.status -ne 'ok' -or -not $health.missingFeatureKeys -or
            -not $health.missingFeatureKeys.PSObject.Properties['climate'] -or
            'PA_CLIMATE_TARGET_PIN' -in @($health.missingFeatureKeys.climate)) { throw 'PIN readiness was not confirmed.' }
        [pscustomobject]@{ configured=$true; app='farmplast'; status='ok'; pinSettingPresent=$true } | ConvertTo-Json -Compress
    } catch {
        [Console]::Error.WriteLine('MSI PIN setup did not complete. A configuration backup is retained after an update; ask an administrator to inspect Farmplast-Web before retrying.')
        exit 1
    } finally {
        $pinText = $null
        $configuration = $null
        if ($temporary -and (Test-Path -LiteralPath $temporary)) { Remove-Item -LiteralPath $temporary -Force }
    }
    return
}

$securePin = $null
$pinPointer = [IntPtr]::Zero
$pinText = $null
$sshProcess = $null
try {
    if ($env:COMPUTERNAME -ieq 'MSI') { throw 'Run the owner entry step from the verified Owner computer.' }
    $ssh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
    $keygen = Join-Path $env:WINDIR 'System32\OpenSSH\ssh-keygen.exe'
    $aliasConfig = Join-Path $env:USERPROFILE '.ssh\farmplast-msi.conf'
    $knownHosts = Join-Path $env:USERPROFILE '.ssh\known_hosts_farmplast_msi'
    foreach ($file in @($ssh,$keygen,$aliasConfig,$knownHosts)) { if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'The existing pinned MSI SSH setup is required.' } }
    $fingerprints = @(& $keygen -l -E sha256 -f $knownHosts 2>$null)
    if ($LASTEXITCODE -ne 0 -or $fingerprints.Count -ne 1 -or
        $fingerprints[0] -notmatch '(^|\s)SHA256:8EM1rhP93SDagJOuA0rsp0RLJ4WyF\+g96NuBiloKFds(\s|$)') { throw 'The existing MSI host pin did not match.' }
    $arguments = @('-F',$aliasConfig,'-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o',('UserKnownHostsFile=' + $knownHosts.Replace('\','/')),'-o','GlobalKnownHostsFile=NUL','-o','HostKeyAlias=farmplast-msi',
        '-o','HostKeyAlgorithms=ssh-ed25519','-o','PreferredAuthentications=publickey','-o','IdentitiesOnly=yes',
        '-o','ConnectTimeout=15','farmplast-msi',
        'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File E:/SimScopeData/Farmplast/Web/scripts/Set-ClimatePin.ps1 -Receive')
    $securePin = Read-Host 'Existing PA climate PIN (four digits; hidden)' -AsSecureString
    $pinPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePin)
    $pinText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pinPointer)
    if ($pinText -cnotmatch '\A[0-9]{4}\z') { throw 'Enter the existing four-digit PIN.' }
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $ssh
    $start.Arguments = ($arguments | ForEach-Object { '"' + $_.Replace('"','\"') + '"' }) -join ' '
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $sshProcess = [Diagnostics.Process]::new()
    $sshProcess.StartInfo = $start
    if (-not $sshProcess.Start()) { throw 'Could not start the encrypted MSI connection.' }
    $output = $sshProcess.StandardOutput.ReadToEndAsync()
    $errors = $sshProcess.StandardError.ReadToEndAsync()
    $sshProcess.StandardInput.WriteLine($pinText)
    $sshProcess.StandardInput.Close()
    $pinText = $null
    if (-not $sshProcess.WaitForExit(120000)) { throw 'MSI setup timed out; inspect Farmplast-Web before retrying.' }
    if ($sshProcess.ExitCode -ne 0) { throw 'MSI rejected the setup or could not complete its guarded restart.' }
    $result = $output.Result.Trim() | ConvertFrom-Json
    if (-not $result.configured -or -not $result.pinSettingPresent -or $result.status -ne 'ok' -or $result.app -ne 'farmplast') { throw 'MSI did not confirm readiness.' }
    Write-Output 'PA climate PIN configured on MSI; Farmplast-Web restarted and health confirmed.'
} catch {
    [Console]::Error.WriteLine('PIN setup did not complete. Check the pinned MSI connection and Farmplast-Web with the administrator; no PIN or configuration values were printed.')
    exit 1
} finally {
    $pinText = $null
    if ($pinPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pinPointer) }
    if ($securePin) { $securePin.Dispose() }
    if ($sshProcess) { $sshProcess.Dispose() }
}
