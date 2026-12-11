param([switch]$Apply)
$ErrorActionPreference='Stop'
if($env:COMPUTERNAME -ne 'NJ-5591-TL'){throw 'Unexpected bridge computer'}
$root='C:\ProgramData\Farmplast\ZktMaintenance'
$subgroup='238c9fa8-0aad-41ed-83f4-97be242c8f20'
$setting='7bc4a2f9-d8fc-4469-b07b-33eb785aaca0'
function Invoke-PowerCfg([string[]]$Arguments){
 $output=@(& powercfg.exe @Arguments 2>&1)
 if($LASTEXITCODE -ne 0){throw 'Power policy command failed'}
 return $output
}
function Read-ActiveScheme {
 $text=(Invoke-PowerCfg -Arguments @('/getactivescheme')) -join "`n"
 if($text -notmatch '(?i)\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b'){throw 'Active power scheme could not be verified'}
 return $Matches[1].ToLowerInvariant()
}
function Read-Unattended([string]$Scheme){
 $text=(Invoke-PowerCfg -Arguments @('/qh',$Scheme,$subgroup,$setting)) -join "`n"
 if($text -notmatch '(?im)Current AC Power Setting Index:\s*(0x[0-9a-f]+)'){throw 'Unattended AC policy could not be verified'}
 $ac=[Convert]::ToUInt32($Matches[1].Substring(2),16)
 if($text -notmatch '(?im)Current DC Power Setting Index:\s*(0x[0-9a-f]+)'){throw 'Unattended DC policy could not be verified'}
 $dc=[Convert]::ToUInt32($Matches[1].Substring(2),16)
 return @{acSeconds=$ac;dcSeconds=$dc}
}
$scheme=Read-ActiveScheme
$before=Read-Unattended $scheme
if(!$Apply){
 @{host=$env:COMPUTERNAME;scheme=$scheme;setting=$setting;current=$before;desired=@{acSeconds=0;dcSeconds=0};changesApplied=$false}|ConvertTo-Json -Depth 4 -Compress|ForEach-Object{[Console]::WriteLine([string]$_)}
 exit 0
}
New-Item -ItemType Directory -Path $root -Force|Out-Null
if((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Power policy snapshot directory cannot be a link'}
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
foreach($sid in @('S-1-5-18','S-1-5-32-544',[Security.Principal.WindowsIdentity]::GetCurrent().User.Value)){
 $identity=New-Object Security.Principal.SecurityIdentifier($sid)
 $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
}
Set-Acl -LiteralPath $root -AclObject $acl
$snapshot=Join-Path $root 'unattended-sleep-before.json'
if(Test-Path -LiteralPath $snapshot){
 $info=Get-Item -LiteralPath $snapshot
 if(!$info.PSIsContainer -and !($info.Attributes -band [IO.FileAttributes]::ReparsePoint)){$original=Get-Content -LiteralPath $snapshot -Raw|ConvertFrom-Json}else{throw 'Invalid original power policy snapshot'}
 if($original.version -ne 1 -or $original.host -ne $env:COMPUTERNAME -or $original.scheme -ne $scheme -or $original.setting -ne $setting -or
  $null -eq $original.acSeconds -or $null -eq $original.dcSeconds){throw 'Original power policy snapshot does not match the active scheme'}
}else{
 $original=@{version=1;host=$env:COMPUTERNAME;createdAtUtc=[DateTime]::UtcNow.ToString('o');scheme=$scheme;setting=$setting;acSeconds=$before.acSeconds;dcSeconds=$before.dcSeconds}
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($original|ConvertTo-Json -Compress)+"`n")
 $stream=[IO.File]::Open($snapshot,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
if((Read-ActiveScheme) -ne $scheme){throw 'Active power scheme changed before repair'}
$changed=$false
try{
 if($before.acSeconds -ne 0){$changed=$true;Invoke-PowerCfg -Arguments @('/setacvalueindex',$scheme,$subgroup,$setting,'0')|Out-Null}
 if($before.dcSeconds -ne 0){$changed=$true;Invoke-PowerCfg -Arguments @('/setdcvalueindex',$scheme,$subgroup,$setting,'0')|Out-Null}
 if((Read-ActiveScheme) -ne $scheme){throw 'Active power scheme changed during repair'}
 if($changed){Invoke-PowerCfg -Arguments @('/setactive',$scheme)|Out-Null}
 $after=Read-Unattended $scheme
 if($after.acSeconds -ne 0 -or $after.dcSeconds -ne 0){throw 'Unattended sleep repair did not verify'}
}catch{
 if($changed){
  try{
   Invoke-PowerCfg -Arguments @('/setacvalueindex',$scheme,$subgroup,$setting,[string]$before.acSeconds)|Out-Null
   Invoke-PowerCfg -Arguments @('/setdcvalueindex',$scheme,$subgroup,$setting,[string]$before.dcSeconds)|Out-Null
   if((Read-ActiveScheme) -eq $scheme){Invoke-PowerCfg -Arguments @('/setactive',$scheme)|Out-Null}
  }catch{throw 'Unattended sleep repair failed and its previous values require inspection; the original snapshot is retained'}
 }
 throw
}
@{host=$env:COMPUTERNAME;scheme=$scheme;setting=$setting;current=$after;changesApplied=$changed;originalSnapshot=$snapshot}|ConvertTo-Json -Depth 4 -Compress|ForEach-Object{[Console]::WriteLine([string]$_)}
