// Synthetic standby and recovery UI. No MSI, live database, or printer access.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import fs from 'node:fs/promises'
const root=fileURLToPath(new URL('../',import.meta.url)),require=createRequire(`${root}/package.json`)
const runtime=createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'),{chromium}=runtime('playwright')
process.env.VITE_PAYROLL_STANDBY='1';process.env.VITE_SUPABASE_URL='http://127.0.0.1:4216';process.env.VITE_SUPABASE_ANON_KEY='synthetic-public-key'
const {createServer}=await import(pathToFileURL(require.resolve('vite')).href),origin='http://127.0.0.1:4215'
const server=await createServer({root,server:{host:'127.0.0.1',port:4215,strictPort:true}});await server.listen()
const browser=await chromium.launch({headless:true,channel:'msedge'}),context=await browser.newContext({viewport:{width:1440,height:1000}})
const errors=[],unexpected=[],stories=[]
context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)))
await context.route('**/*',route=>{
 const url=new URL(route.request().url())
 if(url.origin!==origin){unexpected.push(url.href);return route.abort()}
 if(url.pathname==='/api/standby-status')return route.fulfill({json:{mode:'standby',ready:true,snapshotAt:'2026-12-06T18:00:00Z'}})
 return route.continue()
})
const page=await context.newPage();page.setDefaultTimeout(10000)
const record=()=>page.getByTestId('standby-record').textContent().then(JSON.parse)
const allowed=new Set(['list_printed_checks','get_printed_check_details','get_archived_check_reconstruction'])
async function open(scenario){await page.goto(`${origin}/tests/fixtures/standby-check-guards.html?scenario=${scenario}`);await page.getByTestId('readonly-state').filter({hasText:'true'}).waitFor();await page.getByRole('status').filter({hasText:'Payroll reserve'}).first().waitFor()}
try{
 await open('report')
 assert.equal(await page.getByRole('button',{name:'Blank check',exact:true}).isDisabled(),true)
 assert.equal(await page.getByRole('button',{name:'Printed checks',exact:true}).isEnabled(),true)
 await page.evaluate(()=>window.__setReserveMode('active'))
 await page.waitForFunction(()=>document.querySelector('[data-testid="readonly-state"]').textContent==='false')
 assert.equal(await page.getByRole('button',{name:'Blank check',exact:true}).isEnabled(),true)
 await page.evaluate(()=>window.__setReserveMode('standby'))
 await page.waitForFunction(()=>document.querySelector('[data-testid="readonly-state"]').textContent==='true')
 assert.equal(await page.getByRole('button',{name:'Blank check',exact:true}).isDisabled(),true)
 assert.equal((await record()).calls.filter(call=>call.name).length,0)
 stories.push('Standby fails closed, active mode unlocks and returning to standby relocks Blank check without allocating a number')
 await open('archive')
 await page.getByRole('table',{name:'Printed checks list',exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'Printed — save check #12761',exact:true}).isDisabled(),true)
 await page.getByRole('button',{name:'Open check #12761',exact:true}).first().click()
 await page.locator('.archived-check-preview').waitFor()
 assert.equal(await page.getByRole('button',{name:'Print copy',exact:true}).isDisabled(),true)
 assert.equal(await page.locator('.payroll-check-stock').count(),3)
 assert.ok((await record()).calls.every(call=>!call.name||allowed.has(call.name)))
 stories.push('Archive list and original check details remain readable, but confirmation and reprint are disabled')
 for(const scenario of ['manual','manual-pending']){
  await open(scenario)
  await page.getByRole('heading',{name:'Blank check',exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'New check',exact:true}).isDisabled(),true)
  await page.getByRole('button',{name:'Close',exact:true}).click()
  await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-testid="standby-record"]').textContent).closed===1)
  assert.equal((await record()).calls.filter(call=>call.name).length,0,'Accidental manual mount and Close must not reserve, stage, confirm, cancel or void')
 }
 stories.push('Accidentally mounting new or pending ManualCheckDialog makes no mutating RPC; Close preserves pending claims')
 await open('payroll')
 await page.getByText('Payroll reserve is read-only. Open Printed checks to view saved checks.',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'Print new originals',exact:true}).isDisabled(),true)
 await page.getByRole('button',{name:'Close',exact:true}).click()
 assert.equal((await record()).calls.filter(call=>call.name).length,0)
 stories.push('Accidental payroll preview mount cannot reserve or print, and readonly Close never cancels a number')
 await open('resume-manual')
 await page.evaluate(()=>window.__setReserveMode('active'))
 const manual=page.getByRole('dialog',{name:'Blank check',exact:true})
 async function resumeManual(){
  await page.getByRole('button',{name:'Blank check',exact:true}).click()
  await manual.getByRole('button',{name:'Printed — save',exact:true}).and(page.locator(':enabled')).waitFor()
  assert.equal(await manual.getByRole('button',{name:'Print check #12761',exact:true}).isDisabled(),true)
  assert.equal(await manual.getByLabel('Pay to',{exact:true}).inputValue(),'Original Vendor')
 }
 await resumeManual()
 for(const action of ['Close','Close blank check','Escape']){
  if(action==='Escape')await page.keyboard.press('Escape')
  else await manual.getByRole('button',{name:action,exact:true}).click()
  await manual.waitFor({state:'hidden'})
  await page.getByRole('status').filter({hasText:'Manual check #12761 needs a print result'}).waitFor()
  await resumeManual()
  assert.equal((await record()).calls.filter(call=>call.name).length,0,'Closing and reopening must not issue a new number or decide the print result')
 }
 stories.push('Close, X and Escape dismiss an active pending print and reopen the same check with original printing disabled')
 assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[])
 const output=fileURLToPath(new URL('../../.private-work/standby-check-guards-browser/',import.meta.url));await fs.mkdir(output,{recursive:true})
 const summary={passed:true,mode:'synthetic standby and active recovery',stories};await fs.writeFile(`${output}/summary.json`,JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify(summary,null,2))
}finally{await context.close();await browser.close();await server.close()}
