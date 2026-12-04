import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/pa-climate-device.js'

test('Zone 3 exchange requests close their connection while preserving response bytes',async t=>{
  const originalFetch=globalThis.fetch
  const originalSecret=process.env.PA_CLIMATE_TRANSPORT_KEY
  process.env.PA_CLIMATE_TRANSPORT_KEY='a'.repeat(64)
  t.after(()=>{
    globalThis.fetch=originalFetch
    if(originalSecret===undefined)delete process.env.PA_CLIMATE_TRANSPORT_KEY
    else process.env.PA_CLIMATE_TRANSPORT_KEY=originalSecret
  })
  const bytes=Buffer.from('{"ota":{"url":"https://example.invalid/firmware?a=1&b=2"}, "desired": {"revision":20}}\n')
  let status=200,expectedBody
  globalThis.fetch=async(_url,init)=>{
    assert.deepEqual(Buffer.from(init.body),expectedBody)
    return new Response(bytes,{status,headers:{'content-type':'application/json'}})
  }
  async function run(device,route='v1/exchange'){
    expectedBody=Buffer.from(JSON.stringify({device_id:device}))
    const req={method:'POST',query:{route},headers:{'content-type':'application/json'},async *[Symbol.asyncIterator](){yield expectedBody}}
    const res={headers:{},setHeader(name,value){this.headers[name.toLowerCase()]=value},status(value){this.code=value;return this},end(value){this.bytes=value},json(value){this.bytes=Buffer.from(JSON.stringify(value))}}
    await handler(req,res)
    return res
  }
  for(const responseStatus of [200,401,503]){
    status=responseStatus
    const result=await run('PA-CLIM-209BA98CD258')
    assert.equal(result.headers.connection,'close')
    assert.equal(result.code,responseStatus)
    assert.deepEqual(result.bytes,bytes)
  }
  assert.equal((await run('PA-CLIM-209BA98CD370')).headers.connection,undefined)
  assert.equal((await run('PA-CLIM-209BA98CD258','workstation/devices')).headers.connection,undefined)
})

