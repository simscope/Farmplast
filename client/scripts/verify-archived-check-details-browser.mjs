// Synthetic read-only archive detail/reprint regression. No live data or printer.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import fs from 'node:fs/promises'
const root=fileURLToPath(new URL('../',import.meta.url))
const require=createRequire(`${root}/package.json`)
const runtime=createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const {chromium}=runtime('playwright')
process.env.VITE_SUPABASE_URL='http://127.0.0.1:4208';process.env.VITE_SUPABASE_ANON_KEY='synthetic-public-key'
const {createServer}=await import(pathToFileURL(require.resolve('vite')).href)
const server=await createServer({root,server:{host:'127.0.0.1',port:4207,strictPort:true}});await server.listen()
const browser=await chromium.launch({headless:true,channel:'msedge'})
const context=await browser.newContext({viewport:{width:1440,height:1000}})
const errors=[],unexpected=[],stories=[]
context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)))
await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:4207' ? route.continue() : (unexpected.push(route.request().url()),route.abort()))
const page=await context.newPage();page.setDefaultTimeout(12000)
const output=fileURLToPath(new URL('../../.private-work/archived-check-details-browser/',import.meta.url));await fs.mkdir(output,{recursive:true})
const record=()=>page.getByTestId('archive-record').textContent().then(JSON.parse)
const stocks=()=>page.locator('.payroll-check-stock')
async function open(scenario) {
 await page.goto(`http://127.0.0.1:4207/tests/fixtures/archived-check-details.html?scenario=${scenario}`)
 if(scenario==='bad-frozen') await page.getByRole('alert').waitFor()
 else await page.locator('.archived-check-preview').waitFor()
}
async function reprint(expectedStocks) {
 const pending=page.waitForEvent('popup')
 await page.getByRole('button',{name:'Распечатать повторно',exact:true}).click()
 const popup=await pending
 await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-testid="archive-record"]').textContent).prints.length===1)
 const value=await record()
 assert.equal(value.prints[0].length,expectedStocks)
 value.prints[0].forEach(stock=>{assert.equal(stock.number,'12761');assert.ok(stock.micr.startsWith('C012761C '))})
 assert.ok(value.calls.every(call=>call.name==='get_printed_check_details'||call.table==='manual_checks'),'Viewing/reprinting must never reserve, stage or save')
 await popup.close()
 return value
}
try {
 await open('payroll')
 assert.equal(await stocks().count(),1);assert.equal(await page.locator('.payroll-stub-copy').count(),2)
 assert.match(await stocks().innerText(),/FARMPLAST LLC/)
 assert.match(await stocks().innerText(),/Original Worker/)
 assert.doesNotMatch(await stocks().innerText(),/Current Renamed/)
 await reprint(1)
 await page.screenshot({path:`${output}/payroll-original.png`,fullPage:true})
 stories.push('Frozen payroll preserves original payee, amount, date, number, MICR and both stubs; fresh reprint uses only reads')
 await open('company');await reprint(1)
 assert.match(await stocks().innerText(),/Original Company/)
 stories.push('Frozen company check uses its original company payee and component summary')
 await open('manual');assert.equal(await stocks().count(),3)
 for(const stock of await stocks().all()) {assert.match(await stock.innerText(),/Original Vendor/);assert.match(await stock.innerText(),/123/);assert.match(await stock.innerText(),/45\/100/)}
 const manual=await reprint(3);assert.equal(manual.calls.filter(call=>call.table==='manual_checks').length,1)
 stories.push('Saved manual check renders and reprints three original copies after its independent fresh VOID read')
 for(const scenario of ['legacy','draft','pending','void','manual-void']) {
  await open(scenario)
  assert.equal(await page.getByRole('button',{name:'Распечатать повторно',exact:true}).count(),0)
  if(scenario==='legacy') {await page.getByText(/Для этого старого чека не сохранилась подробная расчётная часть/).waitFor();assert.equal(await page.getByText('Saved original tax',{exact:true}).count(),0)}
  if(scenario==='pending') assert.equal(await page.getByLabel('PRINT RESULT PENDING check preview',{exact:true}).count(),1)
  if(scenario.includes('void')) assert.equal(await page.getByLabel('VOID check preview',{exact:true}).count(),scenario==='manual-void' ? 3 : 1)
  await page.emulateMedia({media:'print'});assert.equal(await page.locator('.archived-check-preview').isVisible(),false);await page.emulateMedia({media:'screen'})
  assert.equal((await record()).prints.length,0)
 }
 stories.push('Legacy payroll, drafts, pending and VOID stay read-only; missing historical tax/time/YTD is explicit and VOID covers the original check copies')
 await open('manual-void-race')
 const racePopup=page.waitForEvent('popup')
 await page.getByRole('button',{name:'Распечатать повторно',exact:true}).click();await racePopup
 await page.getByRole('alert').filter({hasText:'аннулирован'}).waitFor()
 assert.equal((await record()).prints.length,0);assert.equal(await page.getByLabel('VOID check preview',{exact:true}).count(),3)
 stories.push('A manual check voided after detail opening is blocked by the final independent read before native printing')
 await open('bad-frozen');assert.match(await page.getByRole('alert').innerText(),/Не удалось проверить/);assert.equal(await stocks().count(),0)
 stories.push('An inconsistent frozen amount is rejected instead of displaying or printing an invented bank check')
 assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[])
 const summary={passed:true,mode:'synthetic read-only; no real API or printer',stories}
 await fs.writeFile(`${output}/summary.json`,JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify(summary,null,2))
} catch(error) {await page.screenshot({path:`${output}/failure.png`,fullPage:true}).catch(()=>{});await fs.writeFile(`${output}/failure.json`,JSON.stringify({error:error.message,body:await page.locator('body').innerText(),errors,unexpected},null,2));throw error}
finally {await context.close();await browser.close();await server.close()}
