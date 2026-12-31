// Exercise the real dashboard and employee routes against a local, read-only fixture.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const runtime = createRequire(join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json'))
const { chromium } = (() => {
  try { return require('playwright') } catch { return runtime('playwright') }
})()
const root = fileURLToPath(new URL('../',import.meta.url))
const port = 47988, origin = 'http://127.0.0.1:' + port, api = 'http://127.0.0.1:47989'
process.env.VITE_SUPABASE_URL = api
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic'
process.env.VITE_PAYROLL_STANDBY = '0'
const server = await createServer({ root,cacheDir:'node_modules/.vite-preparation',server:{ host:'127.0.0.1',port,strictPort:true } })
const user = { id:crypto.randomUUID(),aud:'authenticated',role:'authenticated',email:'synthetic@example.invalid' }
const employee = { id:crypto.randomUUID(),employee_number:1,active:true,first_name:'Synthetic',last_name:'Worker',
  plant_location:'PA',hire_date:'2026-01-01',pay_type:'hourly',hourly_rate:20,employer_form:'W2',shift_type:'day' }
const syntheticError = 'Could not read <b>payroll</b> records.'
let failingTable = ''
let holdLogs
let browser
try {
  await server.listen()
  browser = await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || 'msedge'})
  const context = await browser.newContext({timezoneId:'America/New_York',serviceWorkers:'block'})
  const errors = []
  context.on('page',p=>p.on('pageerror',error=>errors.push(error.message)))
  await context.addInitScript(({origin,user})=>{
    window.print = ()=>{ throw Error('Unexpected print') }
    if (location.origin===origin) localStorage.setItem('sb-127-auth-token',JSON.stringify({
      access_token:'synthetic',refresh_token:'synthetic',expires_at:4102444800,token_type:'bearer',user,
    }))
  },{origin,user})
  await context.routeWebSocket('**/*',socket=>socket.url().startsWith('ws://127.0.0.1:'+port+'/') ? socket.connectToServer() : socket.close())
  await context.route('**/*',async route=>{
    const request = route.request(), url = new URL(request.url()), method = request.method()
    if (url.origin===origin && !url.pathname.startsWith('/api/')) return route.continue()
    const resource = url.pathname.split('/').at(-1)
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}
    if (method==='OPTIONS') return route.fulfill({status:204,headers})
    const allowed = ['employee_feature_flags_status','employee_archive_capabilities']
    if (![origin,api].includes(url.origin) || (method!=='GET' && !allowed.includes(resource))) {
      errors.push('Unexpected request: '+method+' '+resource)
      return route.abort()
    }
    if (resource===failingTable) return route.fulfill({headers,status:400,json:{message:syntheticError}})
    if (resource==='employee_work_logs' && holdLogs) {
      await holdLogs
      return route.fulfill({headers,json:[{id:crypto.randomUUID(),employee_id:employee.id,
        work_date:'2026-12-21',time_in:'08:00',time_out:'16:30',lunch_hours:0.5,reg_hours:8,labor_amount:160}]})
    }
    let json = []
    if (url.pathname.startsWith('/auth/')) json=user
    else if (resource==='profiles') json=[{id:user.id,role:'admin',full_name:'Synthetic Admin'}]
    else if (resource==='employee_feature_flags_status') json={former_employees_archive_readonly:true}
    else if (resource==='employee_archive_capabilities') json={lifecycle:false}
    else if (['employees','v_employee_current_presence'].includes(resource)) json=[employee]
    else if (url.pathname.startsWith('/api/')) json={records:[],assignments:[],group_assignments:[],next_offset:null}
    if (request.headers().accept?.includes('vnd.pgrst.object') && Array.isArray(json)) json=json[0] || null
    return route.fulfill({headers,json})
  })
  const page = await context.newPage()
  context.setDefaultTimeout(10000)
  await page.clock.setFixedTime(new Date('2026-12-30T18:00:00Z'))
  async function expectFailure(button,expected) {
    const [popup] = await Promise.all([page.waitForEvent('popup'),button.click()])
    const alert = popup.getByRole('alert')
    await alert.waitFor()
    assert.match(await alert.innerText(),expected)
    assert.equal(await popup.locator('b').count(),0,'Errors are text, never HTML')
    assert.match(await popup.locator('body').innerText(),/12\/21\/2026 – 12\/27\/2026/)
    assert.equal(await popup.getByText('Preparing payroll checks...').count(),0)
    await Promise.all([popup.waitForEvent('close'),popup.getByRole('button',{name:'Close',exact:true}).click()])
  }
  await page.goto(origin+'/dashboard')
  const single = page.getByTitle('Print this check',{exact:true}).first()
  const batch = page.getByRole('button',{name:/Print selected checks/})
  await expectFailure(single,/This employee has no net pay/)
  await page.getByRole('checkbox').last().check()
  await expectFailure(batch,/selected employees have no net pay/)
  failingTable='employee_work_logs'
  await expectFailure(single,/Could not read <b>payroll<\/b>/)
  await expectFailure(batch,/Could not read <b>payroll<\/b>/)
  failingTable=''
  // The operator can dismiss the loading tab before a successful read returns.
  const pending = Promise.withResolvers()
  holdLogs = pending.promise
  const [loading] = await Promise.all([page.waitForEvent('popup'),single.click()])
  await loading.getByText('Preparing payroll checks...').waitFor()
  await Promise.all([loading.waitForEvent('close'),loading.getByRole('button',{name:'Close',exact:true}).click()])
  pending.resolve()
  await single.and(page.locator(':enabled')).waitFor()
  holdLogs = null
  await page.goto(origin+'/employees/'+employee.id)
  await page.getByRole('button',{name:'Last Week',exact:true}).click()
  failingTable='payroll_checks'
  await expectFailure(page.getByRole('button',{name:'Pay & Print',exact:true}),/Could not read <b>payroll<\/b>/)
  assert.deepEqual(errors,[])
  console.log('PASS single, selected and employee preparation failures, dates, escaped server text, Close, zero print or allocation requests')
} finally {
  await browser?.close()
  await server.close()
}
