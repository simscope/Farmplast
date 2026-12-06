import test from 'node:test'
import assert from 'node:assert/strict'
import {createPayrollReserveState} from '../src/context/usePayrollReserveReadOnly.js'

test('standby starts read-only and only explicit active mode unlocks check actions',()=>{
 const state=createPayrollReserveState(true)
 assert.equal(state.getSnapshot(),true)
 for(const status of [null,{}, {ready:true}, {mode:'standby'}, {mode:'unknown'}]){state.updateStatus(status);assert.equal(state.getSnapshot(),true)}
 state.updateStatus({mode:'active'});assert.equal(state.getSnapshot(),false)
 state.updateStatus(null);assert.equal(state.getSnapshot(),true,'A failed status refresh must fail closed')
})
test('mode changes reach separate preview-root subscribers and cleanup removes subscribers',()=>{
 const state=createPayrollReserveState(true),observed=[]
 const unsubscribe=state.subscribe(()=>observed.push(state.getSnapshot()))
 state.updateStatus({mode:'active'});state.updateStatus({mode:'active'});state.updateStatus({mode:'standby'})
 assert.deepEqual(observed,[false,true])
 unsubscribe();state.updateStatus({mode:'active'});assert.deepEqual(observed,[false,true])
})
test('ordinary production builds remain writable and do not depend on a standby endpoint',()=>{
 const state=createPayrollReserveState(false)
 for(const status of [null,{mode:'standby'},{mode:'active'}]){state.updateStatus(status);assert.equal(state.getSnapshot(),false)}
})
