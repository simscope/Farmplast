param([string]$OutputDirectory = (Join-Path $PSScriptRoot '../../.private-work/windows-installer'))
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw '.NET Framework C# compiler is required on the build computer.' }
$output = [IO.Path]::GetFullPath($OutputDirectory)
$null = New-Item -ItemType Directory -Path $output -Force
$launcher = Join-Path $output 'Farmplast.exe'
$setup = Join-Path $output 'Farmplast-Setup.exe'
$icon = Join-Path $PSScriptRoot 'Farmplast.ico'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$dialogs = Join-Path $PSScriptRoot 'EnglishDialogs.cs'
$common = @('/nologo','/target:winexe','/platform:anycpu','/langversion:5','/codepage:65001','/optimize+',('/win32icon:' + $icon),('/win32manifest:' + $manifest),'/r:System.Windows.Forms.dll','/r:System.Drawing.dll')
& $compiler @common ('/out:' + $launcher) (Join-Path $PSScriptRoot 'FarmplastLauncher.cs') $dialogs
if ($LASTEXITCODE) { throw 'Launcher compilation failed.' }
& $compiler @common '/r:Microsoft.CSharp.dll' ('/out:' + $setup) ('/resource:' + $launcher + ',Farmplast.exe') ('/resource:' + $icon + ',Farmplast.ico') (Join-Path $PSScriptRoot 'FarmplastSetup.cs') $dialogs
if ($LASTEXITCODE) { throw 'Setup compilation failed.' }
$verification = Start-Process -FilePath $setup -ArgumentList '--verify-package' -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput (Join-Path $output 'package-verification.txt')
if ($verification.ExitCode) { throw 'Installer payload verification failed.' }
Get-Item -LiteralPath $setup | Select-Object FullName,Length,@{n='SHA256';e={(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}}
