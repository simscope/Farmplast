# Build a private controller image from the unmodified R8 V8 distribution.
# Keep the build tree, credentials, and binary outside the repository.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$PrivateRoot,
    [string]$Cli="$env:USERPROFILE\Documents\farmplast\.arduino-cli\arduino-cli.exe"
)
$ErrorActionPreference = 'Stop'
$PrivateRoot = (Resolve-Path -LiteralPath $PrivateRoot).Path
$controller = Join-Path $PrivateRoot 'controller'
$src = Join-Path $controller 'Waveshare_R8'
$repo = (Resolve-Path "$PSScriptRoot/../..").Path
if ($PrivateRoot.StartsWith($repo,[StringComparison]::OrdinalIgnoreCase)) {throw 'Use a private directory outside Git'}
$token = [IO.File]::ReadAllText("$PrivateRoot/device.key").Trim()
if ($token -cnotmatch '^[0-9a-f]{64}$') {throw 'Expected an independent provisioned R8 key'}
$certs = @()
foreach ($fp in @('CABD2A79A1076A31F21D253635CB039D4329A5E8','BDB1B93CD5978D45C6261455F8DB95C75AD153AF')) {
    $cert = Get-ChildItem Cert:/LocalMachine/Root,Cert:/CurrentUser/Root | Where-Object Thumbprint -eq $fp | Select-Object -First 1
    if (!$cert -or $cert.NotAfter -lt (Get-Date)) { throw 'Missing ISRG X1/X2 root' }
    $certs += $cert.ExportCertificatePem()
}
New-Item -ItemType Directory -Path $src,"$PrivateRoot/JC8012P4A1_HMI" -Force | Out-Null
foreach($name in @('BenchOnly.cpp','R8LinkProtocol.h','R8LinkRtu.h','R8PlcWire.h','R8StoreIO.h','R8Store.cpp','R8Config.h','R8Model.h','R8Tuning.h')){
    Copy-Item -LiteralPath "$Source/JC8012P4A1_HMI/$name" -Destination "$PrivateRoot/JC8012P4A1_HMI" -Force
}
Copy-Item -LiteralPath "$Source/controller/build.ps1" -Destination $controller -Force
Get-ChildItem "$Source/controller/Waveshare_R8" -File -Filter '*.h' | Copy-Item -Destination $src -Force
Copy-Item -LiteralPath "$PSScriptRoot/MaterialFlowEth.h","$PSScriptRoot/MaterialFlowFrame.h" -Destination $src -Force
$ino="$Source/controller/Waveshare_R8/Waveshare_R8.ino"
if((Get-FileHash $ino).Hash -ne '16431CCF517BDCE14E1396B0D1A36157E06F7F0009A8E27FB50F5C60098BFA89'){throw 'Unexpected controller revision'}
$lf=[char]10
$body=[IO.File]::ReadAllText($ino).Replace([string][char]13,'')
$body=$body.Replace('#include <esp_random.h>','#include <esp_random.h>'+$lf+'#include "MaterialFlowEth.h"')
$body=$body.Replace('r8::buswire::PlcTx);','r8::buswire::PlcTx);'+$lf+'    material::start();')
$body=$body.Replace('    static uint32_t lastLog', '    material::tick(server, now, uptime, di);'+$lf+'    static uint32_t lastLog')
$body=$body.Replace('char line[170]', 'char line[228]').Replace('active=%d\n','active=%d eth=%d sent=%lu\n')
$body=$body.Replace('int(server.p1.active));','int(server.p1.active), material::status.load(), (unsigned long)material::sent.load());')
foreach($hook in @('material::start(', 'material::tick(', 'material::sent.load()', 'eth=%d')){
    if(($body.Split([string[]]@($hook),[StringSplitOptions]::None)).Length -ne 2){throw "Unexpected insertion of $hook"}
}
[IO.File]::WriteAllText("$src/Waveshare_R8.ino",$body)
[IO.File]::WriteAllText("$src/Provisioned.h",@"
#pragma once
namespace material {
static constexpr char authorization[] = "Bearer $token";
static constexpr char trust[] = R"PEM(
$($certs -join $lf)
)PEM";
}
"@)
& "$controller/build.ps1" -Paired -Cli $Cli
if($LASTEXITCODE -ne 0){throw 'Private build failed'}
Get-FileHash -LiteralPath "$controller/out/paired/Waveshare_R8.ino.bin"
