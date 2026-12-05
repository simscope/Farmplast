param([switch]$ValidateOnly)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
$listenAddress='192.168.22.69';$listenPort=9447
$upstreamAddress='100.96.132.122';$upstreamPort=9447
$authority='msi.tail4626fb.ts.net:9447'
$expectedCommit='deadb0851a4ceda295d8eb84c36b92705103f039'
$ruleName='Farmplast-NJ-Shared-HTTPS-9447'
$mappingName="$listenAddress/$listenPort";$mappingValue="$upstreamAddress/$upstreamPort"
$registryPath='HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
$addedMapping=$false;$addedRule=$false
function Get-Mappings {
 $result=@{}
 if(Test-Path -LiteralPath $registryPath){
  $key=Get-Item -LiteralPath $registryPath
  foreach($name in $key.GetValueNames()){$result[$name]=[string]$key.GetValue($name)}
 }
 return ,$result
}
function Assert-Mappings($Expected){
 $current=Get-Mappings
 if($current.Count -ne $Expected.Count){throw 'Portproxy inventory changed'}
 foreach($key in $Expected.Keys){if(-not $current.ContainsKey($key) -or $current[$key] -cne $Expected[$key]){throw 'Portproxy mapping changed'}}
}
function Assert-Rule {
 $rule=Get-NetFirewallRule -Name $ruleName
 $address=$rule|Get-NetFirewallAddressFilter
 $port=$rule|Get-NetFirewallPortFilter
 $interface=$rule|Get-NetFirewallInterfaceFilter
 if([string]$rule.Enabled -ne 'True' -or [string]$rule.Direction -ne 'Inbound' -or [string]$rule.Action -ne 'Allow' -or
    @($address.LocalAddress).Count -ne 1 -or $address.LocalAddress -cne $listenAddress -or
    @($address.RemoteAddress).Count -ne 1 -or $address.RemoteAddress -cne '192.168.22.0/255.255.255.0' -and $address.RemoteAddress -cne '192.168.22.0/24' -or
    [string]$port.Protocol -ne 'TCP' -or [string]$port.LocalPort -ne '9447' -or [string]$interface.InterfaceAlias -ne 'Wi-Fi' -or
    [string]$rule.EdgeTraversalPolicy -ne 'Block'){throw 'Unexpected shared HTTPS firewall rule'}
}
if($env:COMPUTERNAME -ine 'NJ-5591-TL'){throw 'Unexpected NJ computer'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if(-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Administrative access required'}
$adapter=Get-NetAdapter -InterfaceAlias 'Wi-Fi'
$ip=@(Get-NetIPAddress -InterfaceAlias 'Wi-Fi' -AddressFamily IPv4|Where-Object {$_.IPAddress -ceq $listenAddress -and $_.PrefixLength -eq 24})
if($ip.Count -ne 1){throw 'NJ LAN address changed'}
$service=Get-Service iphlpsvc
if([string]$service.Status -ne 'Running' -or [string]$service.StartType -ne 'Automatic'){throw 'Existing IP Helper must be running and automatic'}
$original=Get-Mappings
if(-not $original.ContainsKey('0.0.0.0/8791') -or $original['0.0.0.0/8791'] -cne '192.168.22.201/4370'){throw 'Existing ZKT forwarding differs'}
$alreadyMapped=$original.ContainsKey($mappingName)
if($alreadyMapped -and $original[$mappingName] -cne $mappingValue){throw 'Shared HTTPS port already maps elsewhere'}
foreach($name in $original.Keys){if($name -match '/9447$' -and $name -cne $mappingName){throw 'Conflicting portproxy listener'}}
$listeners=@(Get-NetTCPConnection -State Listen -LocalPort $listenPort -ErrorAction SilentlyContinue)
if(-not $alreadyMapped -and $listeners.Count){throw 'Shared HTTPS port already used'}
$existingRule=Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
if($existingRule){Assert-Rule}
$health=Invoke-RestMethod "https://$authority/version" -TimeoutSec 20
if($health.status -ne 'ok' -or $health.sourceCommit -cne $expectedCommit){throw 'Unexpected MSI web version'}
if($ValidateOnly){
 [pscustomobject]@{validated=$true;alreadyMapped=$alreadyMapped;ruleExists=[bool]$existingRule;listen="$listenAddress`:$listenPort";upstream="$upstreamAddress`:$upstreamPort";adapterMac=$adapter.MacAddress;changed=$false}|ConvertTo-Json -Compress
 return
}
try {
 if(-not $existingRule){
  $null=New-NetFirewallRule -Name $ruleName -DisplayName 'Farmplast NJ shared HTTPS only' -Group 'Farmplast' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $listenPort -LocalAddress $listenAddress -RemoteAddress '192.168.22.0/24' -InterfaceAlias 'Wi-Fi' -Profile Any -EdgeTraversalPolicy Block
  $addedRule=$true
 }
 Assert-Rule
 if(-not $alreadyMapped){
  & netsh.exe interface portproxy add v4tov4 listenaddress=$listenAddress listenport=$listenPort connectaddress=$upstreamAddress connectport=$upstreamPort protocol=tcp|Out-Null
  if($LASTEXITCODE -ne 0){throw 'Could not add fixed HTTPS forwarding'}
  $addedMapping=$true
 }
 $expected=@{};foreach($name in $original.Keys){$expected[$name]=$original[$name]};$expected[$mappingName]=$mappingValue
 Assert-Mappings $expected
 $deadline=[DateTime]::UtcNow.AddSeconds(12)
 do {
  $listeners=@(Get-NetTCPConnection -State Listen -LocalPort $listenPort -ErrorAction SilentlyContinue)
  if($listeners.Count -eq 1 -and $listeners[0].LocalAddress -ceq $listenAddress){break}
  Start-Sleep -Milliseconds 300
 }while([DateTime]::UtcNow -lt $deadline)
 if($listeners.Count -ne 1 -or $listeners[0].LocalAddress -cne $listenAddress){throw 'Expected HTTPS listener absent'}
 $resolve="$authority`:$listenAddress"
 $response=& curl.exe --silent --show-error --noproxy '*' --connect-timeout 5 --max-time 20 --resolve $resolve "https://$authority/version"
 if($LASTEXITCODE -ne 0){throw 'TLS-protected LAN forward failed'}
 $forwardHealth=($response -join "`n")|ConvertFrom-Json
 if($forwardHealth.status -ne 'ok' -or $forwardHealth.sourceCommit -cne $expectedCommit){throw 'Forwarded application version mismatch'}
 $status=& curl.exe --silent --show-error --noproxy '*' --connect-timeout 5 --max-time 20 --resolve $resolve --output NUL --write-out '%{http_code}' "https://$authority/api/pa-climate-msi"
 if($LASTEXITCODE -ne 0 -or $status -cne '401'){throw 'Anonymous API protection check failed'}
 Assert-Mappings $expected;Assert-Rule
 [pscustomobject]@{installed=$true;sourceCommit=$forwardHealth.sourceCommit;listen="$listenAddress`:$listenPort";upstream="$upstreamAddress`:$upstreamPort";tlsVerified=$true;anonymousProtectedApiHttp=401;zktForwardingPreserved=$true;adapterMac=$adapter.MacAddress;routerDnsChanged=$false;allClientAcceptancePending=$true}|ConvertTo-Json -Compress
}catch{
 $installError=$_
 if($addedMapping){$current=Get-Mappings;if($current.ContainsKey($mappingName) -and $current[$mappingName] -ceq $mappingValue){& netsh.exe interface portproxy delete v4tov4 listenaddress=$listenAddress listenport=$listenPort protocol=tcp|Out-Null;if($LASTEXITCODE -ne 0){throw 'Shared HTTPS failed and mapping rollback requires review'}}}
 if($addedRule){Remove-NetFirewallRule -Name $ruleName}
 Assert-Mappings $original
 throw $installError
}
