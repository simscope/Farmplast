import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {fileInventory,checkCompatibility} from './compatibility.mjs'

test('readiness fails closed for absent provenance, schema drift, and altered web/handlers',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmplast-compat-'))
 t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('farmplast-compat-'));await fs.rm(root,{recursive:true})})
 const webRoot=path.join(root,'web'),appRoot=path.join(root,'app')
 await fs.mkdir(webRoot);await fs.mkdir(appRoot)
 await fs.writeFile(path.join(webRoot,'index.html'),'tested');await fs.writeFile(path.join(appRoot,'handler.mjs'),'tested')
 const options={state:{snapshotAt:'2026-12-01T00:00:00Z',snapshotHash:'snapshot'},webRoot,appRoot,schemaFingerprint:'schema'}
 assert.equal((await checkCompatibility(options)).compatibilityStatus,'unverified')
 const manifest={appCommitSha:'a'.repeat(40),appBuiltAt:'2026-12-01T00:00:00Z',schemaFingerprint:'schema',testsPassed:true,webFiles:await fileInventory(webRoot),appFiles:await fileInventory(appRoot)}
 await fs.writeFile(path.join(webRoot,'build-manifest.json'),JSON.stringify(manifest))
 assert.equal((await checkCompatibility(options)).compatibilityStatus,'verified')
 assert.equal((await checkCompatibility({...options,schemaFingerprint:'new-schema'})).compatibilityStatus,'unverified')
 await fs.writeFile(path.join(webRoot,'unexpected.js'),'altered')
 assert.equal((await checkCompatibility(options)).compatibilityStatus,'unverified')
 await fs.unlink(path.join(webRoot,'unexpected.js'))
 await fs.writeFile(path.join(appRoot,'handler.mjs'),'altered')
 assert.equal((await checkCompatibility(options)).compatibilityStatus,'unverified')
})
