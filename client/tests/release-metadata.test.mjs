import test from 'node:test'
import assert from 'node:assert/strict'
import {releaseMetadata,releaseMetadataPlugin} from '../build/releaseMetadata.mjs'
const working='1'.repeat(40),checkout='2'.repeat(40)
test('published release metadata comes from the Vercel commit, not a different checkout or arbitrary client environment',()=>{
 const value=releaseMetadata({env:{VERCEL_GIT_COMMIT_SHA:working,FARMPLAST_SOURCE_COMMIT:checkout,SECRET:'must-not-appear'},readCommit:()=>{throw Error('No checkout lookup needed')},now:()=>new Date('2026-12-06T20:00:00Z')})
 assert.equal(value.applicationCommit,working)
 assert.deepEqual(Object.keys(value).sort(),['applicationCommit','branch','builtAt','repository','schema'])
 assert.ok(!JSON.stringify(value).includes('must-not-appear'))
})
test('MSI builds use their exact supplied commit and reject malformed identifiers',()=>{
 assert.equal(releaseMetadata({env:{FARMPLAST_SOURCE_COMMIT:checkout}}).applicationCommit,checkout)
 assert.equal(releaseMetadata({env:{},readCommit:()=>working}).applicationCommit,working)
 assert.throws(()=>releaseMetadata({env:{FARMPLAST_SOURCE_COMMIT:'main'}}),/complete Git commit/)
 const emitted=[]
 const plugin=releaseMetadataPlugin({env:{FARMPLAST_SOURCE_COMMIT:working}})
 assert.equal(plugin.apply,'build')
 assert.equal(JSON.parse(plugin.config().define['import.meta.env.VITE_FARMPLAST_RELEASE_COMMIT']),working)
 plugin.generateBundle.call({emitFile:value=>emitted.push(value)})
 assert.equal(emitted[0].fileName,'version.json')
 assert.equal(JSON.parse(emitted[0].source).applicationCommit,working)
})
