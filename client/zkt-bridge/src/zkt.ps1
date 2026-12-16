$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$ip = [string]$request.ip
$port = [int]$request.port
$machine = [int]$request.machine
$zk = $null
$disabled = $false
$answer = $null
$stage='create_sdk'
$refreshUnverified=$false
$userWriteAttempted=$false
$userWriteVerified=$false
$identityDisable=([string]$request.operation -eq 'identity_disable_employee')
$absenceOnly=($identityDisable -and $request.absenceOnly -ne $false)
$clockLock=$null
$ownsClockLock=$false
try {
    # Share the NJ clock guard's lock while connected, including manual calls
    # during the spring and fall clock changes. Never interrupt a clock write.
    $stage='wait_for_clock_guard'
    $clockLock=[Threading.Mutex]::new($false,'Global\Farmplast_NJ_ZKT_AutoDST')
    try{$ownsClockLock=$clockLock.WaitOne(30000)}catch [Threading.AbandonedMutexException]{$ownsClockLock=$true}
    if(!$ownsClockLock){throw 'Terminal clock maintenance is in progress. Retry the command.'}
    $stage='create_sdk'
    $zk = New-Object -ComObject zkemkeeper.ZKEM
    $stage='connect'
    if (!$zk.Connect_Net($ip, $port)) { throw 'ZKT SDK Connect_Net failed' }
    $identitySerial=''
    if ([string]$request.expectedSerialNumber -ne '') {
        $stage='read_serial'
        if (!$zk.GetSerialNumber($machine,[ref]$identitySerial) -or $identitySerial -ne [string]$request.expectedSerialNumber) { throw 'Terminal serial identity mismatch' }
    }
    $requiresUserCache=($identityDisable -or [string]$request.operation -eq 'identity_activate_employee' -or $request.verifyUser -eq $true)
    if($requiresUserCache){
        # SSR_GetUserInfo reads the SDK's ReadAllUserID cache. Require a valid
        # cache before pausing the reader or attempting any account mutation.
        $stage='warm_user_cache_before_operation'
        if(!$zk.ReadAllUserID($machine)){throw 'SDK user cache could not be loaded'}
    }
    if ($request.readOnly -and $identityDisable -and !$absenceOnly) { throw 'Read-only SDK request cannot disable an account' }
    if (!$request.readOnly -and !$identityDisable) {
        try { $disabled = $true; $zk.EnableDevice($machine, $false) | Out-Null } catch {}
    } elseif (!$identityDisable -and [string]$request.operation -notin @('test','pull_attendance')) {
        throw 'Read-only SDK request cannot modify terminal accounts'
    }
    switch ([string]$request.operation) {
        'test' {
            $users=0; $logs=0; $serial=''; $firmware=''
            try { $zk.GetDeviceStatus($machine,2,[ref]$users) | Out-Null } catch {}
            try { $zk.GetDeviceStatus($machine,6,[ref]$logs) | Out-Null } catch {}
            try { $zk.GetSerialNumber($machine,[ref]$serial) | Out-Null } catch {}
            try { $zk.GetFirmwareVersion($machine,[ref]$firmware) | Out-Null } catch {}
            $answer=@{ok=$true;message='ZKT official SDK connection OK';device=@{ip=$ip;port=$port;machine=$machine};info=@{userCount=$users;logCount=$logs;serialNumber=$serial;firmware=$firmware}}
        }
        { $_ -in @('sync_one_employee','identity_activate_employee') } {
            $u=$request.user; $card=$true
            if ([string]$u.cardNo -ne '') { try { $card=$zk.SetStrCardNumber([string]$u.cardNo) } catch { $card=$false } }
            if([string]$request.operation -eq 'identity_activate_employee' -or $request.verifyUser){$userWriteAttempted=$true}
            $set=$zk.SSR_SetUserInfo($machine,[string]$u.userId,[string]$u.name,[string]$u.password,[int]$u.privilege,[bool]$u.enabled)
            $refresh=$false; try { $refresh=$zk.RefreshData($machine) } catch {}
            if([string]$request.operation -eq 'identity_activate_employee' -and [bool]$set -and !$refresh){
                $refreshUnverified=$true
                throw 'Terminal recognition cache refresh was not verified; further SDK operations are blocked'
            }
            $code=0; if(!$set){try{$zk.GetLastError([ref]$code)|Out-Null}catch{}}
            $answer=@{ok=[bool]$set;message=$(if($set){'SSR_SetUserInfo OK'}else{'SSR_SetUserInfo failed'});errorCode=$code;user=@{userId=$u.userId;name=$u.name;passwordSet=([string]$u.password -ne '');privilege=$u.privilege;cardNo=$u.cardNo;enabled=$u.enabled};sdk=@{cardResult=[bool]$card;setResult=[bool]$set;refreshResult=[bool]$refresh}}
            if ([string]$request.operation -eq 'identity_activate_employee' -or $request.verifyUser) {
                $stage='warm_user_cache_after_operation'
                if(!$zk.ReadAllUserID($machine)){throw 'SDK user cache could not be refreshed for readback'}
                $name='';$password='';$privilege=0;$enabled=$false
                $stage='verify_synced_account'
                $read=$zk.SSR_GetUserInfo($machine,[string]$u.userId,[ref]$name,[ref]$password,[ref]$privilege,[ref]$enabled)
                $nameMatches=[string]::Equals($name.Trim(),([string]$u.name).Trim(),[StringComparison]::Ordinal)
                $userWriteVerified=([bool]$set -and [bool]$read -and [bool]$enabled -and $nameMatches)
                $answer=@{ok=$userWriteVerified;userId=[string]$u.userId;name=$name;enabled=[bool]$enabled;readBackVerified=([bool]$read -and $nameMatches);serialNumber=$identitySerial}
            }
        }
        'identity_disable_employee' {
            $id=[string]$request.user.userId
            $name='';$password='';$privilege=0;$enabled=$false
            $stage='single_user_lookup'
            $found=$false
            try{$found=[bool]$zk.SSR_GetUserInfo($machine,$id,[ref]$name,[ref]$password,[ref]$privilege,[ref]$enabled)}catch{
                # Some SDK versions throw for a missing account. This is not
                # absence proof: the complete counted inventory below must pass.
                $found=$false
            }
            if ($found) {
                if ($absenceOnly) { throw 'Existing terminal account has no verified operation ownership' }
                $expectedName=[string]$request.user.expectedName
                if ($expectedName -ne '' -and ![string]::Equals($name.Trim(),$expectedName.Trim(),[StringComparison]::Ordinal)) { throw 'Terminal account name differs from the configured owned identity' }
                $alreadyDisabled=![bool]$enabled
                if (!$alreadyDisabled) {
                    # A lost lock ACK may still have paused the reader. Record
                    # the attempted lock first so finally always verifies unlock.
                    $disabled=$true
                    $stage='lock_reader'
                    if (!$zk.EnableDevice($machine,$false)) { throw 'Terminal could not be locked for identity verification' }
                    $stage='disable_owned_account'
                    $userWriteAttempted=$true
                    if (!$zk.SSR_EnableUser($machine,$id,$false)) { throw 'SSR_EnableUser failed' }
                    $stage='refresh_disabled_account'
                    $refreshed=$false
                    try{$refreshed=[bool]$zk.RefreshData($machine)}catch{}
                    if(!$refreshed){
                        $refreshUnverified=$true
                        throw 'Terminal recognition cache refresh was not verified; further SDK operations are blocked'
                    }
                }
                $enabled=$true
                $stage='warm_disabled_account_cache'
                if(!$zk.ReadAllUserID($machine)){throw 'SDK user cache could not be refreshed for disabled-state readback'}
                $stage='verify_disabled_account'
                $read=$zk.SSR_GetUserInfo($machine,$id,[ref]$name,[ref]$password,[ref]$privilege,[ref]$enabled)
                $nameMatches=($expectedName -eq '' -or [string]::Equals($name.Trim(),$expectedName.Trim(),[StringComparison]::Ordinal))
                if($userWriteAttempted){$userWriteVerified=([bool]$read -and !$enabled -and $nameMatches)}
                $answer=@{ok=([bool]$read -and !$enabled -and $nameMatches);userId=$id;enabled=[bool]$enabled;readBackVerified=([bool]$read -and $nameMatches);serialNumber=$identitySerial;state='disabled';alreadyDisabled=$alreadyDisabled}
            } else {
                # A failed single-user lookup is not proof of absence. Require a
                # successful full inventory with matching device count instead.
                $name='';$password='';$privilege=0;$enabled=$false;$enroll=''
                $expected=0;$countAfter=0
                $stage='inventory_count_before'
                if (!$zk.GetDeviceStatus($machine,2,[ref]$expected)) { throw 'Cannot verify complete terminal inventory' }
                $stage='read_all_user_ids'
                if (!$zk.ReadAllUserID($machine)) { throw 'Cannot verify complete terminal inventory' }
                $count=0;$present=$false
                $stage='scan_complete_inventory'
                while ($zk.SSR_GetAllUserInfo($machine,[ref]$enroll,[ref]$name,[ref]$password,[ref]$privilege,[ref]$enabled)) {
                    $count++
                    $numericAlias=($enroll -match '^[0-9]+$' -and $id -match '^[0-9]+$' -and [UInt64]::Parse($enroll) -eq [UInt64]::Parse($id))
                    if ($enroll -eq $id -or $numericAlias) {$present=$true}
                    if ($count -gt 100000) {throw 'Invalid terminal inventory count'}
                }
                $stage='inventory_count_after'
                if (!$zk.GetDeviceStatus($machine,2,[ref]$countAfter) -or $count -ne $expected -or $countAfter -ne $expected -or $present) { throw 'Terminal absence not verified' }
                $serialAfter=''
                $stage='verify_inventory_serial'
                if (!$zk.GetSerialNumber($machine,[ref]$serialAfter) -or $serialAfter -ne $identitySerial) { throw 'Terminal identity changed during absence verification' }
                $answer=@{ok=$true;userId=$id;enabled=$false;readBackVerified=$true;serialNumber=$identitySerial;state='absent';inventoryComplete=$true;inventoryCount=$count;inventoryCountBefore=$expected;inventoryCountAfter=$countAfter}
            }
        }
        'pull_attendance' {
            $users=New-Object 'System.Collections.Generic.List[object]'
            if($request.includeUsers){
                if(!$zk.ReadAllUserID($machine)){throw 'SDK user inventory read failed'}
                $id='';$name='';$password='';$privilege=0;$enabled=$false
                while($zk.SSR_GetAllUserInfo($machine,[ref]$id,[ref]$name,[ref]$password,[ref]$privilege,[ref]$enabled)){
                    $users.Add(@{id=[string]$id;name=$name;enabled=[bool]$enabled})
                    $id='';$name='';$password='';$privilege=0;$enabled=$false
                    if($users.Count -gt 5000){throw 'Invalid SDK user inventory size'}
                }
            }
            $rows=New-Object 'System.Collections.Generic.List[object]'
            $read=$zk.ReadGeneralLogData($machine)
            if($read){
                $enroll='';$verify=0;$direction=0;$year=0;$month=0;$day=0;$hour=0;$minute=0;$second=0;$work=0
                while($zk.SSR_GetGeneralLogData($machine,[ref]$enroll,[ref]$verify,[ref]$direction,[ref]$year,[ref]$month,[ref]$day,[ref]$hour,[ref]$minute,[ref]$second,[ref]$work)){
                    $stamp='{0:D4}-{1:D2}-{2:D2} {3:D2}:{4:D2}:{5:D2}' -f $year,$month,$day,$hour,$minute,$second
                    $rows.Add(@{userId=[string]$enroll;deviceUserId=[string]$enroll;timestamp=$stamp;verifyMode=[int]$verify;inOutMode=[int]$direction;workCode=[int]$work})
                    $enroll='';$verify=0;$direction=0;$year=0;$month=0;$day=0;$hour=0;$minute=0;$second=0;$work=0
                }
            }
            $code=0;if(!$read){try{$zk.GetLastError([ref]$code)|Out-Null}catch{}}
            $answer=@{ok=[bool]$read;message=$(if($read){'Attendance logs read OK'}else{'ReadGeneralLogData failed'});errorCode=$code;count=$rows.Count;logs=@($rows.ToArray())}
            if($request.includeUsers){$answer.users=@($users.ToArray())}
        }
        default { throw 'Unknown SDK operation' }
    }
    if ($identitySerial -ne '' -and !$answer.ContainsKey('serialNumber')) { $answer.serialNumber=$identitySerial }
} catch {
    $code=0;if($zk){try{$zk.GetLastError([ref]$code)|Out-Null}catch{}}
    $answer=@{ok=$false;error=$_.Exception.Message;errorCode=$code;stage=$stage;device=@{ip=$ip;port=$port;machine=$machine}}
    if($refreshUnverified){$answer.code='SDK_DEVICE_REFRESH_UNVERIFIED';$answer.deviceRefreshVerified=$false}
} finally {
    if($zk){
        if($disabled){
            $unlockVerified=$false
            try{$unlockVerified=[bool]$zk.EnableDevice($machine,$true)}catch{}
            if(!$unlockVerified){
                if(!$answer){$answer=@{}}
                $answer.ok=$false
                $answer.error='Terminal reader unlock was not verified; further SDK operations are blocked'
                $answer.code='SDK_DEVICE_UNLOCK_UNVERIFIED'
                $answer.deviceUnlockVerified=$false
            }else{$answer.deviceUnlockVerified=$true}
        }
        try{$zk.Disconnect()|Out-Null}catch{}
        try{[Runtime.InteropServices.Marshal]::FinalReleaseComObject($zk)|Out-Null}catch{}
    }
    if($ownsClockLock){$clockLock.ReleaseMutex()}
    if($clockLock){$clockLock.Dispose()}
}
if($userWriteAttempted -and !$userWriteVerified -and $answer.code -notin @('SDK_DEVICE_UNLOCK_UNVERIFIED','SDK_DEVICE_REFRESH_UNVERIFIED')){
    $answer.ok=$false
    $answer.error='Terminal account write outcome was not verified; further SDK operations are blocked'
    $answer.code='SDK_USER_WRITE_UNVERIFIED'
    $answer.userWriteVerified=$false
    $answer.stage=$stage
}
$answer | ConvertTo-Json -Depth 30 -Compress
