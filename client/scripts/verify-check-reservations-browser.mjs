// Local synthetic regression: no production requests, real payments, or physical printing.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'

const client = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(`${client}/package.json`)
const runtimeRequire = createRequire('C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium } = runtimeRequire('playwright')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const appOrigin = 'http://127.0.0.1:4191', apiOrigin = 'http://127.0.0.1:4192'
const output = fileURLToPath(new URL('../../.private-work/check-reservations-browser/', import.meta.url))
await fs.mkdir(output, { recursive: true })
process.env.VITE_SUPABASE_URL = apiOrigin
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic-public-key'
const server = await createServer({ root: client, server: { host: '127.0.0.1', port: 4191, strictPort: true } })
await server.listen()
const browser = await chromium.launch({ headless: true, channel: 'msedge' })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/New_York', serviceWorkers: 'block' })
const state = { errors:[], unexpected:[], forbidden:[], checks:[], rpcCalls:[], reservations:[], ledger:[], payroll:[], payments:[], voids:[], printCalls:[], free:[], counter:15000, loseNextConfirm:false, loseNextCancel:false }
const adminId = '00000000-0000-4000-8000-000000000001', employeeId = '00000000-0000-4000-8000-000000000101'
const user = { id:adminId, aud:'authenticated', role:'authenticated', email:'synthetic@example.invalid', user_metadata:{role:'admin'} }
const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({sub:adminId,exp:4102444800})).toString('base64url'), 'synthetic'].join('.')
const employee = { id:employeeId, employee_number:1, first_name:'Synthetic', last_name:'Worker', active:true, hire_date:'2026-01-01', plant_location:'NJ', position:'worker', pay_type:'hourly', hourly_rate:20, employer_form:'W2', zkt_enabled:false, shift_type:'day' }
await context.exposeBinding('__recordSyntheticPrint', ({page}, snapshot) => state.printCalls.push({url:page.url(),snapshot,manual:state.ledger.length,payroll:state.payroll.length,payments:state.payments.length}))
await context.addInitScript(({token,user}) => {
  window.__syntheticPrintCalls = 0
  window.print = () => {
    const snapshot = {
      stocks:[...document.querySelectorAll('.payroll-check-stock')].map(element=>element.innerText),
      micr:[...document.querySelectorAll('.payroll-micr')].map(element=>element.innerText),
      draftMarks:document.querySelectorAll('[aria-label="Draft check preview"]').length,
    }
    window.__syntheticPrintSnapshot = snapshot
    window.__syntheticPrintCalls++
    void window.__recordSyntheticPrint(snapshot)
  }
  if(location.origin === 'http://127.0.0.1:4191') localStorage.setItem('sb-127-auth-token',JSON.stringify({access_token:token,refresh_token:'synthetic',expires_at:4102444800,expires_in:3600,token_type:'bearer',user}))
},{token,user})
context.on('page',page=>page.on('pageerror',error=>state.errors.push(error.message)))
await context.routeWebSocket('**/*',socket=>socket.url().startsWith(`${appOrigin.replace('http:','ws:')}/`) ? socket.connectToServer() : socket.close())
await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method()
  if(url.origin===appOrigin && !url.pathname.startsWith('/api/')) return route.continue()
  if(![appOrigin,apiOrigin].includes(url.origin)){state.unexpected.push(url.origin);return route.abort()}
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-expose-headers':'content-range'}
  if(method==='OPTIONS')return route.fulfill({status:204,headers})
  const respond=(data,status=200,extra={})=>route.fulfill({status,headers:{...headers,...extra},contentType:'application/json',body:JSON.stringify(data)})
  const resource=url.pathname.split('/').at(-1)
  if(method==='POST' && ['reserve_check_number','stage_check_print','confirm_check_printed','cancel_check_print'].includes(resource)){
    const args=JSON.parse(request.postData()),id=args.p_request_id
    state.rpcCalls.push({resource,...structuredClone(args)})
    let row=state.reservations.find(value=>value.request_id===id)
    if(resource==='reserve_check_number'){
      if(row && row.kind!==args.p_kind)return respond({message:'Request belongs to another kind.'},409)
      if(!row){row={request_id:id,kind:args.p_kind,check_number:state.free.length?state.free.shift():++state.counter,status:'reserved',payload:null,receipt:null,created_by:adminId,created_at:new Date().toISOString(),staged_at:null,completed_at:null};state.reservations.push(row)}
      return respond(structuredClone(row))
    }
    if(!row)return respond({message:'Reservation not found.'},404)
    if(resource==='stage_check_print'){
      if(row.status==='canceled')return respond({message:'Reservation canceled.'},409)
      if(row.payload && JSON.stringify(row.payload)!==JSON.stringify(args.p_payload))return respond({message:'Prepared payload is immutable.'},409)
      if(!row.payload){row.payload=structuredClone(args.p_payload);row.status='printing';row.staged_at=new Date().toISOString()}
      return respond(structuredClone(row))
    }
    if(resource==='cancel_check_print'){
      if(row.status==='confirmed')return respond({message:'Printed check cannot be released.'},409)
      if(row.status!=='canceled'){row.status='canceled';row.completed_at=new Date().toISOString();state.free.push(row.check_number);state.free.sort((a,b)=>a-b)}
      if(state.loseNextCancel){state.loseNextCancel=false;return respond({message:'Synthetic cancellation response lost.'},503)}
      return respond(structuredClone(row))
    }
    if(!['printing','confirmed'].includes(row.status))return respond({message:'Prepared print required.'},409)
    if(!row.receipt){
      const payload=row.payload
      if(row.kind==='manual'){
        const check={id:crypto.randomUUID(),request_id:id,check_number:row.check_number,payee:payload.payee,pay_date:payload.pay_date,amount_cents:payload.amount_cents,memo:payload.memo,created_by:adminId,created_at:new Date().toISOString()}
        state.ledger.push(check);row.receipt={kind:'manual',check,payments:[]}
      }else{
        const check={...payload,id:crypto.randomUUID(),check_number:row.check_number,status:'printed',printed_at:`${payload.pay_date}T17:00:00Z`,printed_confirmed_at:new Date().toISOString()}
        delete check.display;delete check.payments
        const payments=payload.payments.map(payment=>({...payment,id:crypto.randomUUID(),period_start:payload.pay_period_start,period_end:payload.pay_period_end,paid_at:`${payload.pay_date}T17:00:00Z`}))
        state.payroll.push(check);state.payments.push(...payments);row.receipt={kind:'payroll',check,payments}
      }
      row.status='confirmed';row.completed_at=new Date().toISOString()
    }
    if(state.loseNextConfirm){state.loseNextConfirm=false;return respond({message:'Synthetic confirmation response lost after commit.'},503)}
    return respond(structuredClone(row.receipt))
  }
  if(method==='POST' && resource==='void_manual_check'){
    const args=JSON.parse(request.postData()),check=state.ledger.find(row=>row.id===args.p_check_id)
    if(!check)return respond({message:'Check not found.'},404)
    let event=state.voids.find(row=>row.manual_check_id===check.id)
    if(!event){event={manual_check_id:check.id,voided_at:new Date().toISOString(),voided_by:adminId,reason:args.p_reason};state.voids.push(event)}
    return respond(event)
  }
  const readRpc=['employee_feature_flags_status','employee_archive_capabilities'].includes(resource)
  if(!['GET','HEAD'].includes(method) && !readRpc){state.forbidden.push({resource,method});return respond({message:'Legacy financial writes are forbidden in this flow.'},500)}
  let data=[]
  if(resource==='check_print_reservations'){
    data=state.reservations.filter(row=>['reserved','printing'].includes(row.status))
    const kind=url.searchParams.get('kind');if(kind)data=data.filter(row=>kind===`eq.${row.kind}`)
  }else if(resource==='manual_checks'){
    data=[...state.ledger].sort((a,b)=>b.check_number-a.check_number)
    const id=url.searchParams.get('id'),number=url.searchParams.get('check_number'),payee=url.searchParams.get('payee')
    if(id)data=data.filter(row=>id===`eq.${row.id}`)
    if(number)data=data.filter(row=>number===`eq.${row.check_number}`)
    if(payee){const term=payee.replace(/^(ilike|imatch)\./,'').replace(/[%*]/g,'').replace(/\\(.)/g,'$1').toLowerCase();data=data.filter(row=>row.payee.toLowerCase().includes(term))}
    const count=data.length,offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||1000)
    data=data.slice(offset,offset+limit).map(row=>({...row,void_record:state.voids.find(event=>event.manual_check_id===row.id)||null}))
    if(request.headers().accept?.includes('vnd.pgrst.object'))data=data[0]||null
    return respond(data,200,{'content-range':`${offset}-${offset+(Array.isArray(data)?data.length:1)-1}/${count}`})
  }else if(url.pathname.includes('/auth/'))data=user
  else if(resource==='profiles')data=[{id:adminId,role:'admin',full_name:'Synthetic Admin'}]
  else if(resource==='employee_feature_flags_status')data={former_employees_archive_readonly:true,employee_terminate:false,employee_rehire:false,employee_number_reuse:false}
  else if(resource==='employee_archive_capabilities')data={lifecycle:false}
  else if(['employees','v_employee_current_presence'].includes(resource))data=[employee]
  else if(resource==='payroll_checks')data=state.payroll
  else if(resource==='employee_payments')data=state.payments
  else if(url.pathname.startsWith('/api/'))data={records:[],assignments:[],group_assignments:[],next_offset:null}
  if(request.headers().accept?.includes('vnd.pgrst.object')&&Array.isArray(data))data=data[0]||null
  return respond(data)
})

const page=await context.newPage()
page.setDefaultTimeout(15000)
await page.clock.setFixedTime(new Date('2026-12-05T17:00:00Z'))
const dialog=()=>page.getByRole('dialog',{name:'Blank check',exact:true})
const field=label=>dialog().getByLabel(label,{exact:true})
const open=async()=>{await page.getByRole('button',{name:'Blank check',exact:true}).click();await dialog().waitFor();await eventually(async()=>Boolean(await field('Check number').inputValue()),'Opening did not display a reserved number')}
const eventually=async(condition,message)=>{for(let i=0;i<150;i++){if(await condition())return;await new Promise(resolve=>setTimeout(resolve,100))}throw Error(message)}
async function fillCheck(amount='1234.56'){
  await field('Pay to').fill('Vendor <Special> & Co')
  await field('Date').fill('2026-12-07')
  await field('Amount ($)').fill(amount)
  await field('Memo').fill('Equipment reimbursement')
}
async function newCheck(){await dialog().getByRole('button',{name:'New check',exact:true}).click();await eventually(async()=>Boolean(await field('Check number').inputValue()),'New number missing')}
async function printCheck(name=/^Print check(?: #\d+)?$|^Create and print$/){
  const opened=context.waitForEvent('page')
  await dialog().getByRole('button',{name}).click()
  const popup=await opened
  await popup.waitForFunction(()=>window.__syntheticPrintCalls===1,null,{timeout:25000})
  return popup
}
async function numberOnAllCopies(number,popup=page){
  const host=popup===page?dialog():popup
  await host.locator('.payroll-check-stock').getByText(String(number),{exact:true}).first().waitFor()
  assert.equal(await host.locator('.payroll-check-stock').count(),3)
  assert.equal(await host.locator('.payroll-check-stock').getByText(String(number),{exact:true}).count(),3)
  for(const value of await host.locator('.payroll-micr').allTextContents())assert.ok(value.startsWith(`C${String(number).padStart(6,'0')}C `))
}

async function checkPageGeometry(popup) {
  const geometry = await popup.locator('.print-payroll-sheet').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
  const stocks = await popup.locator('.payroll-check-stock').evaluateAll(elements => elements.map(el => {
    const rectangle = el.getBoundingClientRect(), sheet = el.closest('.print-payroll-sheet').getBoundingClientRect()
    return { width:rectangle.width, height:rectangle.height, x:rectangle.x - sheet.x, y:rectangle.y - sheet.y, text:el.innerText }
  }))
  assert.ok(Math.abs(geometry.width - 816) < 1 && Math.abs(geometry.height - 1056) < 1)
  assert.equal(stocks.length, 3, 'A manual check prints three copies on one Letter sheet')
  stocks.forEach((stock,index) => {
    assert.ok(Math.abs(stock.width - 816) < 1 && Math.abs(stock.height - 336) < 1)
    assert.ok(Math.abs(stock.x) < 1 && Math.abs(stock.y - index * 336) < 1, 'Copies must align with the three 88.9 mm sections')
    assert.ok(stock.y + stock.height <= geometry.height, 'Every copy must fit on the same page')
    assert.equal(stock.text, stocks[0].text, 'All three copies must contain the same saved check')
  })
  assert.equal(await popup.locator('.print-payroll-sheet').count(), 1)
  assert.equal(await popup.locator('input,button,textarea,select').count(), 0)
}

async function assertSingleLetterPdf(popup, filename) {
  const pdf = await popup.pdf({path:`${output}/${filename}`,preferCSSPageSize:true,printBackground:true})
  const raw = pdf.toString('latin1')
  assert.equal((raw.match(/\/Type\s*\/Page\b/g) || []).length,1, 'Three check copies must export as one PDF page')
  assert.match(raw,/\/MediaBox\s*\[\s*0\s+0\s+612\s+792\s*\]/, 'The PDF must retain US Letter stock')
}

async function assertUnifiedStockLayouts() {
  const [{default:PayrollCheck},{default:CompanyPayrollCheck}] = await Promise.all([
    server.ssrLoadModule('/src/components/payroll/PayrollCheck.jsx'),
    server.ssrLoadModule('/src/components/payroll/CompanyPayrollCheck.jsx'),
  ])
  const {createElement} = require('react'), {renderToStaticMarkup} = require('react-dom/server')
  const {parseManualCheckAmount} = await import(new URL('../src/utils/manualCheck.js',import.meta.url))
  const stylesheet = await fs.readFile(`${client}/src/components/payroll/PayrollCheck.css`,'utf8')
  const props = {fullName:'Unified Payee',employee:{first_name:'Unified',last_name:'Payee'},totals:{netPay:123.45,totalLabor:150},periodStart:'2026-12-01',periodEnd:'2026-12-07',checkNumber:12771,payDate:'2026-12-08'}
  const fixtures = [
    ['ordinary',createElement(PayrollCheck,props)],
    ['company',createElement(CompanyPayrollCheck,{...props,companyName:'Unified Payee'})],
    ['manual',createElement(PayrollCheck,{...props,manualFields:{payee:'Unified Payee',memo:'12/01/2026 - 12/07/2026',amount:parseManualCheckAmount('123.45')}})],
    ['company-fallback',createElement(CompanyPayrollCheck,{companyName:'Fallback Payee',totals:{totalLabor:78.90},periodStart:props.periodStart,periodEnd:props.periodEnd,checkNumber:12772,payDate:props.payDate})],
    ['company-payer',createElement(CompanyPayrollCheck,{...props,companyName:'Distinct Payee',payerName:'Override Payer',payerAddress1:'123 Payer Street',payerAddress2:'Payer City, PA 17756'})],
  ]
  const fixturePage = await context.newPage()
  try {
    await fixturePage.setContent(`<!doctype html><html><head><base href="${appOrigin}/"><style>html,body{margin:0;padding:0}${stylesheet}</style></head><body><main class="payroll-print-host">${fixtures.map(([id,element])=>`<section id="${id}">${renderToStaticMarkup(element)}</section>`).join('')}</main></body></html>`)
    await fixturePage.emulateMedia({media:'print'})
    await fixturePage.evaluate(()=>document.fonts.ready)
    const geometry = await fixturePage.locator('section').evaluateAll(sections=>Object.fromEntries(sections.map(section=>[section.id,{
      stock:[...section.querySelectorAll('.payroll-check-stock')].map(stock=>{
        const bounds=stock.getBoundingClientRect(),sheet=stock.closest('.print-payroll-sheet').getBoundingClientRect()
        return {text:stock.innerText,width:bounds.width,height:bounds.height,y:bounds.y-sheet.y,fields:[...stock.children].filter(element=>element.tagName!=='STYLE').map(element=>{
          const rectangle=element.getBoundingClientRect(),style=getComputedStyle(element)
          return {text:element.innerText,x:rectangle.x-bounds.x,y:rectangle.y-bounds.y,width:rectangle.width,height:rectangle.height,fontSize:parseFloat(style.fontSize),border:style.borderTopStyle}
        })}
      }),stubs:section.querySelectorAll('.payroll-stub-copy').length,
    }])))
    assert.equal(geometry.ordinary.stubs,2,'Ordinary payroll keeps both original payroll stubs')
    assert.equal(geometry.company.stubs,2,'Company payroll keeps both grouped payroll stubs')
    assert.equal(geometry.manual.stubs,0,'Manual checks use check copies in place of payroll stubs')
    assert.equal(geometry.ordinary.stock.length,1);assert.equal(geometry.company.stock.length,1);assert.equal(geometry.manual.stock.length,3)
    const ordinary=geometry.ordinary.stock[0]
    const amount=ordinary.fields.find(field=>field.text==='$123.45')
    assert.ok(amount && Math.abs((amount.y+amount.height/2)*25.4/96-45.72)<0.02)
    for (const field of ordinary.fields) {
      if (field===amount || field.y+field.height<=38.1*96/25.4 || field.y>=53.34*96/25.4) continue
      assert.ok((field.x+field.width)*25.4/96<152.4,'Keep the amount scan area clear of other text and rules')
    }
    const forLabel=ordinary.fields.find(field=>field.text==='FOR')
    assert.ok(Math.abs(forLabel.y-67*96/25.4)<0.1,'The common stock retains ordinary payroll FOR at67mm')
    const memo=ordinary.fields.find(field=>field.text==='12/01/2026 - 12/07/2026')
    assert.ok(Math.abs(memo.y-66*96/25.4)<0.1,'The common stock retains ordinary payroll Memo at66mm')
    for(const [kind,stocks] of [['company',geometry.company.stock],['manual',geometry.manual.stock]]) stocks.forEach((stock,index)=>{
      assert.equal(stock.text,ordinary.text,`${kind} bankcheck data and labels match the canonical ordinary check`)
      assert.equal(stock.fields.length,ordinary.fields.length)
      assert.ok(Math.abs(stock.y-index*336)<1,`${kind} copy retains its correct paper section under shared print CSS`)
      stock.fields.forEach((field,position)=>{
        const original=ordinary.fields[position]
        assert.equal(field.text,original.text)
        for(const coordinate of ['x','y','width','height','fontSize']) assert.ok(Math.abs(field[coordinate]-original[coordinate])<0.1,`${kind} field ${position} ${coordinate} matches ordinary payroll`)
        assert.equal(field.border,original.border)
      })
    })
    const fallback=geometry['company-fallback'].stock[0].text.replace(/\s+/g,'')
    assert.match(fallback,/\$78\.90/,'Company bankchecks keep the legacy totalLabor amount fallback')
    assert.match(geometry['company-payer'].stock[0].text,/Override Payer/)
    assert.match(geometry['company-payer'].stock[0].text,/123 Payer Street/)
    assert.match(geometry['company-payer'].stock[0].text,/Distinct Payee/,'Payer and payee must remain separate company values')
    await fs.writeFile(`${output}/unified-stock-geometry.json`,JSON.stringify(geometry,null,2)+'\n')
    state.checks.push('Ordinary, company and all three manual copies share canonical field coordinates, labels, six-digit MICR and paper size under the common print CSS; payroll stubs, payer values and company amount fallback are preserved')
  } finally {await fixturePage.close()}
}

try {
  await assertUnifiedStockLayouts()
  await page.goto(`${appOrigin}/dashboard`)
  await page.getByRole('heading',{name:'Payroll report',exact:true}).waitFor()
  await open()
  assert.equal(await field('Check number').inputValue(),'15001')
  assert.equal(await field('Check number').isEditable(),false)
  await numberOnAllCopies(15001)
  assert.equal(state.ledger.length,0)
  assert.equal(state.payroll.length,0)
  assert.equal(state.payments.length,0)
  assert.equal(state.reservations[0].status,'reserved')
  state.checks.push('Opening a new check reserves and visibly prints the same real number on all three preview copies, without creating a check or payment')

  await dialog().getByRole('button',{name:/^Print check(?: #\d+)?$|^Create and print$/}).click()
  await dialog().getByRole('alert').first().waitFor()
  assert.equal(state.rpcCalls.filter(call=>call.resource==='stage_check_print').length,0)
  await fillCheck()
  assert.equal(await field('Amount in words').inputValue(),'One thousand two hundred thirty-four dollars and 56/100')
  const popup=await printCheck()
  await numberOnAllCopies(15001,popup)
  await checkPageGeometry(popup)
  await assertSingleLetterPdf(popup,'three-copies-reserved.pdf')
  const atPrint=state.printCalls.at(-1)
  assert.equal(atPrint.manual,0)
  assert.equal(atPrint.payroll,0)
  assert.equal(atPrint.payments,0)
  assert.equal(atPrint.snapshot.draftMarks,0)
  assert.equal(state.reservations[0].status,'printing')
  assert.equal(state.ledger.length,0)
  await dialog().getByRole('button',{name:'Canceled — release number',exact:true}).click()
  await eventually(()=>state.reservations[0].status==='canceled','Cancel did not release the number')
  await eventually(()=>popup.isClosed(),'Cancel must close the old printable popup before releasing its number')
  await dialog().waitFor({state:'hidden'})
  assert.equal(state.ledger.length,0)
  state.checks.push('Invalid form never stages; browser print receives three fully numbered copies while history remains empty; explicit cancellation releases the number')

  await open()
  assert.equal(await field('Check number').inputValue(),'15001','Canceled number is reused')
  await fillCheck()
  const second=await printCheck()
  await numberOnAllCopies(15001,second)
  await second.close()
  state.loseNextConfirm=true
  await dialog().getByRole('button',{name:'Printed — save',exact:true}).click()
  await eventually(()=>state.ledger.length===1,'Printed check was not saved')
  await dialog().getByRole('alert').first().waitFor()
  assert.equal(await dialog().getByRole('button',{name:'Canceled — release number',exact:true}).isDisabled(),true)
  await dialog().getByRole('button',{name:'Printed — save',exact:true}).click()
  await eventually(async()=>Boolean(await dialog().getByRole('button',{name:/Reprint check #15001/}).count()),'Same-request retry did not recover the saved check')
  assert.equal(state.ledger.length,1)
  assert.equal(state.ledger[0].amount_cents,123456)
  const reservesBeforeReprint=state.rpcCalls.filter(call=>call.resource==='reserve_check_number').length
  const reprint=await printCheck(/Reprint check #15001/)
  await numberOnAllCopies(15001,reprint)
  await reprint.close()
  assert.equal(state.ledger.length,1)
  assert.equal(state.rpcCalls.filter(call=>call.resource==='reserve_check_number').length,reservesBeforeReprint)
  state.checks.push('Only Printed — save commits; a lost response is retried with the same UUID and creates exactly one check; saved reprint preserves its number with no reservation')

  await newCheck()
  const unused=Number(await field('Check number').inputValue())
  await dialog().getByRole('button',{name:'Close',exact:true}).click()
  await dialog().waitFor({state:'hidden'})
  await eventually(()=>state.reservations.some(row=>row.check_number===unused&&row.status==='canceled'),'Closing unused preview did not release its number')
  await open()
  assert.equal(Number(await field('Check number').inputValue()),unused)
  await fillCheck('10.25')
  const interrupted=await printCheck()
  await interrupted.close()
  const held=state.reservations.findLast(row=>row.status==='printing')
  const holdNumber=held.check_number
  await page.reload()
  await page.getByRole('heading',{name:'Payroll report',exact:true}).waitFor()
  await open()
  assert.equal(Number(await field('Check number').inputValue()),holdNumber)
  assert.equal(await field('Amount ($)').inputValue(),'10.25')
  assert.equal(await field('Pay to').isEditable(),false)
  assert.equal(state.ledger.length,1)
  state.loseNextCancel=true
  await dialog().getByRole('button',{name:'Canceled — release number',exact:true}).click()
  await dialog().getByRole('alert').first().waitFor()
  assert.equal(await dialog().getByRole('button',{name:'Printed — save',exact:true}).isDisabled(),true)
  await dialog().getByRole('button',{name:'Canceled — release number',exact:true}).click()
  await eventually(()=>held.status==='canceled','Cancellation retry failed')
  await dialog().waitFor({state:'hidden'})
  assert.equal(state.free.filter(number=>number===holdNumber).length,1)
  assert.equal(state.ledger.length,1)
  state.checks.push('Unused preview close frees its number; reload recovers the exact prepared number and immutable details; lost cancellation response cannot flip to Printed or duplicate the free pool')

  await open()
  const firstWindow=Number(await field('Check number').inputValue())
  const other=await context.newPage()
  await other.goto(`${appOrigin}/dashboard`)
  await other.getByRole('button',{name:'Blank check',exact:true}).click()
  const otherDialog=other.getByRole('dialog',{name:'Blank check',exact:true})
  await eventually(async()=>Boolean(await otherDialog.getByLabel('Check number',{exact:true}).inputValue()),'Second window number missing')
  const secondWindow=Number(await otherDialog.getByLabel('Check number',{exact:true}).inputValue())
  assert.notEqual(firstWindow,secondWindow,'Two active new previews must never share a reserved number')
  await otherDialog.getByRole('button',{name:'Close',exact:true}).click()
  await otherDialog.waitFor({state:'hidden'})
  assert.equal(state.reservations.findLast(row=>row.check_number===secondWindow).status,'canceled')
  await other.close()
  await dialog().getByRole('button',{name:'Close',exact:true}).click()
  await dialog().waitFor({state:'hidden'})
  state.checks.push('Concurrent new browser windows reserve distinct numbers and release unused reservations independently')

  // Existing archive remains complete and searchable as the print lifecycle changes.
  for(let index=0;index<1025;index++)state.ledger.push({id:crypto.randomUUID(),request_id:crypto.randomUUID(),check_number:5000+index,payee:index===0?'Old archive recipient':'Archive recipient '+index,pay_date:'2025-01-01',amount_cents:100,memo:'Historical check',created_by:adminId,created_at:'2025-01-01T17:00:00Z'})
  await open()
  await field('Search manual checks').fill('5000')
  await eventually(async()=>Boolean(await field('Saved manual checks').locator('option').filter({hasText:'#5000'}).count()),'Old archive check not searchable beyond first 1000 rows')
  await field('Saved manual checks').selectOption(state.ledger.find(row=>row.check_number===5000).id)
  await numberOnAllCopies(5000)
  await field('Search manual checks').fill('Vendor')
  await eventually(async()=>Boolean(await field('Saved manual checks').locator('option').filter({hasText:'#15001'}).count()),'Name search did not find saved check')
  await field('Saved manual checks').selectOption(state.ledger.find(row=>row.check_number===15001).id)
  await dialog().getByRole('button',{name:'Void check',exact:true}).click()
  await dialog().getByRole('button',{name:'Confirm void',exact:true}).click()
  await eventually(()=>state.voids.length===1,'Void not saved')
  await dialog().getByLabel('Manual check status',{exact:true}).getByText('VOID manual check #15001',{exact:true}).waitFor()
  assert.equal(await dialog().getByRole('button',{name:'Voided check',exact:true}).isDisabled(),true)
  assert.equal(state.free.includes(15001),false,'An issued VOID number must never reenter the free pool')
  assert.equal(state.ledger.find(row=>row.check_number===15001).amount_cents,123456)
  state.checks.push('Archive search finds checks older than 1000 records by number and name; VOID retains immutable history and cannot release or reprint an issued number')

  assert.deepEqual(state.forbidden,[],'Actual UI must not call legacy financial writes')
  assert.deepEqual(state.unexpected,[],'All requests remain local')
  assert.deepEqual(state.errors,[],'No browser runtime errors')
  await page.screenshot({path:`${output}/completed.png`,fullPage:true})
  const report={checks:state.checks,history:{manual:state.ledger.length,payroll:state.payroll.length,payments:state.payments.length},reservations:state.reservations.map(row=>({number:row.check_number,status:row.status,requestId:row.request_id})),rpcCalls:state.rpcCalls.map(call=>call.resource),errors:state.errors}
  await fs.writeFile(`${output}/report.json`,JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report,null,2))
}catch(error){
  await fs.writeFile(`${output}/failure.json`,JSON.stringify({message:error.message,stack:error.stack,state,body:await page.locator('body').innerText().catch(()=>'<closed>')},null,2))
  await page.screenshot({path:`${output}/failure.png`,fullPage:true}).catch(()=>{})
  throw error
}finally{await browser.close();await server.close()}
