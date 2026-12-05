// Explicit operator workflow; never fetches/pulls or changes the production app.
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {ROOT,readJson,writeJson,run,sql,assertCluster} from './runtime-utils.mjs'
import {schemaSql,fingerprint,fileInventory,checkCompatibility} from './compatibility.mjs'

const arg=name=>process.argv[process.argv.indexOf(name)+1]
const copy=(from,to)=>fs.cp(from,to,{recursive:true,errorOnExist:true,force:false})
async function fenced() {
 await assertCluster()
 const config=await readJson(path.join(ROOT,'config.json')),state=await readJson(path.join(ROOT,'runtime/status.json'))
 if(config.mode!=='standby'||state.mode!=='standby'||(await sql(state.generation,'select mode from _farmplast_reserve.state where id;')).trim()!=='standby')throw Error('Expected fenced standby')
 return state
}
async function prepare() {
 const source=path.resolve(arg('--source')),commit=arg('--commit')
 if(!/^[0-9a-f]{40}$/.test(commit)|| (await run('git',['rev-parse','HEAD'],{cwd:source})).trim()!==commit)throw Error('Explicit source commit does not match HEAD')
 if((await run('git',['status','--porcelain','--untracked-files=no'],{cwd:source})).trim())throw Error('Commit changes before preparing a release')
 const state=await fenced(),build=await readJson(path.join(ROOT,'runtime/public-build.json'))
 if(build.url!=='https://msi.tail4626fb.ts.net:9444')throw Error('Unexpected local build destination')
 const baseline=await readJson(path.join(source,'standby/schema-baseline.json'))
 const beforeSchema=fingerprint(JSON.parse((await sql(state.generation,schemaSql)).trim()))
 if(beforeSchema!==baseline.schemaFingerprint)throw Error('Standby differs from the reviewed source schema baseline; refresh/audit before building')
 const localEnv={...process.env,VITE_PAYROLL_STANDBY:'1',VITE_SUPABASE_URL:build.url+'/supabase',VITE_SUPABASE_ANON_KEY:build.anonKey}
 const release=path.join(ROOT,'releases','web-'+commit.slice(0,12)+'-'+crypto.randomUUID())
 await fs.mkdir(release)
 const npm=async(args,cwd,env)=>{
  try{return await run(process.env.ComSpec||'cmd.exe',['/d','/s','/c','npm '+args.join(' ')],{cwd,env})}
  catch(error){await fs.writeFile(path.join(release,'failed-command.log'),(error.stdout||'')+'\n'+(error.diagnostic||''));throw Error('npm '+args[0]+' failed; inspect '+path.join(release,'failed-command.log'))}
 }
 await npm(['ci','--no-audit','--no-fund'],path.join(source,'client'))
 await npm(['ci','--no-audit','--no-fund'],path.join(source,'standby'))
 await npm(['ci','--no-audit','--no-fund'],path.join(source,'telemetry'))
 await fs.writeFile(path.join(release,'client-tests.log'),await npm(['test'],path.join(source,'client'),localEnv))
 const testFiles=(await fs.readdir(path.join(source,'standby'))).filter(f=>f.endsWith('.test.mjs')).map(f=>'standby/'+f)
 testFiles.push('backup/monthly-payroll.test.mjs','standby/integrations/sacs-sync/handler.test.mjs')
 await fs.writeFile(path.join(release,'reserve-tests.log'),await run(process.execPath,['--test',...testFiles],{cwd:source}))
 await npm(['run','build'],path.join(source,'client'),localEnv)
 const web=path.join(release,'web'),app=path.join(release,'app')
 await copy(path.join(source,'client/dist'),web);await fs.mkdir(app)
 const files=(await run('git',['ls-files','client/server','standby/api-handler.mjs'],{cwd:source})).trim().split(/\r?\n/)
 for(const file of files){await fs.mkdir(path.dirname(path.join(app,file)),{recursive:true});await fs.copyFile(path.join(source,file),path.join(app,file))}
 for(const file of ['package.json','package-lock.json'])await fs.copyFile(path.join(source,'standby',file),path.join(app,file))
 await npm(['ci','--omit=dev','--no-audit','--no-fund'],app)
 await import(pathToFileURL(path.join(app,'standby/api-handler.mjs')).href)
 for(const [file] of await fileInventory(web))if(/\.(js|html)$/.test(file)&&/https?:\/\/[a-z0-9-]+\.supabase\.co/i.test(await fs.readFile(path.join(web,file),'utf8')))throw Error('Cloud Supabase URL in reserve build')
 const schemaFingerprint=fingerprint(JSON.parse((await sql(state.generation,schemaSql)).trim()))
 if(schemaFingerprint!==baseline.schemaFingerprint)throw Error('Schema changed while testing the release')
 await writeJson(path.join(web,'build-manifest.json'),{appCommitSha:commit,appBuiltAt:new Date().toISOString(),schemaFingerprint,testsPassed:true,webFiles:await fileInventory(web),appFiles:await fileInventory(app)})
 console.log(JSON.stringify({prepared:release,commit,schemaFingerprint}))
}
async function apply() {
 const release=path.resolve(arg('--release'))
 if(path.dirname(release)!==path.resolve(ROOT,'releases')||!/^web-[a-f0-9]{12}-[a-f0-9-]{36}$/.test(path.basename(release)))throw Error('Unexpected release path')
 const lock=await fs.open(path.join(ROOT,'private/refresh.lock'),'wx')
 let rollback,saved=false
 try {
  await lock.writeFile(JSON.stringify({pid:process.pid,operation:'web-update',startedAt:new Date().toISOString()}))
  const state=await fenced(),schemaFingerprint=fingerprint(JSON.parse((await sql(state.generation,schemaSql)).trim()))
  const checked=await checkCompatibility({state,webRoot:path.join(release,'web'),appRoot:path.join(release,'app'),schemaFingerprint})
  if(checked.compatibilityStatus!=='verified')throw Error(checked.compatibilityReason)
  rollback=path.join(ROOT,'private','rollback-'+crypto.randomUUID());await fs.mkdir(rollback)
  for(const [from,to] of [['runtime/web','web'],['app','app'],['runtime/status.json','status.json'],['private/compose.json','compose.json']])await copy(path.join(ROOT,from),path.join(rollback,to))
  saved=true
  await writeJson(path.join(ROOT,'runtime/status.json'),{...state,ready:false,serviceReady:false,updatingWeb:true})
  // Keep old directories until acceptance; these two renames have local rollback.
  await fs.rename(path.join(ROOT,'runtime/web'),path.join(ROOT,'runtime','web-before-'+path.basename(rollback)))
  await fs.rename(path.join(ROOT,'app'),path.join(ROOT,'app-before-'+path.basename(rollback)))
  await copy(path.join(release,'web'),path.join(ROOT,'runtime/web'));await copy(path.join(release,'app'),path.join(ROOT,'app'))
  // ROOT grants LOCAL SERVICE traversal only. A newly created app directory
  // must retain the existing gateway's read access, including child modules.
  await run('icacls.exe',[path.join(ROOT,'app'),'/grant','*S-1-5-19:(OI)(CI)RX','/T','/Q'])
  await writeJson(path.join(ROOT,'runtime/status.json'),{...state,...checked,serviceReady:true,ready:true,rollbackDirectory:rollback})
  await writeJson(path.join(ROOT,'private/current-generation.json'),{...state,...checked,serviceReady:true,ready:true,rollbackDirectory:rollback})
  console.log(JSON.stringify({installed:checked.appCommitSha,rollbackDirectory:rollback,restartGatewayRequired:true}))
 } catch(error) {
  // Never delete a failed release. Restore the saved directories for inspection.
  if(saved) {
   for(const [target,saved] of [['runtime/web','web'],['app','app']]){
    try{await fs.rename(path.join(ROOT,target),path.join(ROOT,target+'-failed-'+crypto.randomUUID()))}catch(e){if(e.code!=='ENOENT')throw e}
    await copy(path.join(rollback,saved),path.join(ROOT,target))
   }
   await run('icacls.exe',[path.join(ROOT,'app'),'/grant','*S-1-5-19:(OI)(CI)RX','/T','/Q'])
   await fs.copyFile(path.join(rollback,'status.json'),path.join(ROOT,'runtime/status.json'))
  }
  throw error
 } finally {await lock.close();await fs.unlink(path.join(ROOT,'private/refresh.lock'))}
}
if(process.argv.includes('--prepare'))await prepare()
else if(process.argv.includes('--apply'))await apply()
else throw Error('Use --prepare --source PATH --commit SHA, then --apply --release PATH. See README_RU.md for rollback.')
