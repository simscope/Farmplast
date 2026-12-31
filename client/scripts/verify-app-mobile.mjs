// The actual application, synthetic local data only. No request can reach production.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'

const client = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(`${client}/package.json`)
const runtimeRequire = createRequire(process.env.FARMPLAST_PLAYWRIGHT_PACKAGE || 'C:/Users/Owner/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')
const { chromium, webkit } = runtimeRequire('playwright')
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const origin = 'http://127.0.0.1:4193', api = 'http://127.0.0.1:4194'
process.env.VITE_SUPABASE_URL = api
process.env.VITE_SUPABASE_ANON_KEY = 'synthetic-public-key'
process.env.VITE_MSI_FRONTEND_FAILOVER_ENABLED = '0'
const server = await createServer({ root: client, server: { host: '127.0.0.1', port: 4193, strictPort: true } })
const output = fileURLToPath(new URL('../../.private-work/app-mobile-browser/', import.meta.url))
await fs.mkdir(output, { recursive: true })
const admin = '00000000-0000-4000-8000-000000000001'
const nj = '00000000-0000-4000-8000-000000000101', pa = '00000000-0000-4000-8000-000000000102', former = '00000000-0000-4000-8000-000000000103'
const base = { active: true, hire_date: '2026-01-01', position: 'Operator', pay_type: 'hourly', hourly_rate: 25, monthly_salary: 0, employer_form: 'W2', downtime_enabled: false, overtime_enabled: true, default_lunch_hours: 0, zkt_enabled: false, shift_type: 'day', tax_profile: { federal_filing_status: 'single', nj_withholding_rate: 'A', nj_allowances: 0 } }
const employees = [{ ...base, id: nj, employee_number: 101, first_name: 'Synthetic', last_name: 'New Jersey', plant_location: 'NJ' }, { ...base, id: pa, employee_number: 102, first_name: 'Synthetic', last_name: 'Pennsylvania', plant_location: 'PA' }, { ...base, id: former, employee_number: 103, first_name: 'Synthetic', last_name: 'Former', plant_location: 'NJ', active: false, termination_date: '2026-11-29' }]
const logs = employees.flatMap(employee => Array.from({ length: 5 }, (_, index) => ({ id: employee.id + '-' + index, employee_id: employee.id, work_date: `2026-11-${23 + index}`, time_in: '08:00:00', time_out: '16:00:00', lunch_hours: 0, downtime_hours: 0, reg_hours: 8, labor_amount: 200, source: 'zkt', manually_edited: false, is_deleted: false })))
const results = { states: [], errors: [], unexpected: [], failures: [], mockedMutations: [] }
const stamp = '2026-12-05T17:00:00Z'
const user = { id: admin, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.invalid', user_metadata: {} }
const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'), Buffer.from(JSON.stringify({ sub: admin, exp: 4102444800 })).toString('base64url'), 'synthetic'].join('.')

async function setup(browser, { role = 'admin', width = 390, iphone = false, standalone = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'America/New_York', serviceWorkers: 'block', ...(iphone ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', isMobile: true, hasTouch: true } : {}) })
  if (role !== 'anonymous') await context.addInitScript(({ token, user }) => localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: token, refresh_token: 'synthetic', expires_at: 4102444800, expires_in: 3600, token_type: 'bearer', user })), { token, user })
  await context.addInitScript(({ standalone }) => {
    window.print = () => { window.__printCalls = (window.__printCalls || 0) + 1 }
    if (standalone) Object.defineProperty(navigator, 'standalone', { value: true })
  }, { standalone })
  await context.routeWebSocket('**/*', socket => socket.url().startsWith(origin.replace('http:', 'ws:')) ? socket.connectToServer() : socket.close())
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), resource = url.pathname.split('/').at(-1), method = request.method()
    if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
    if (![origin, api].includes(url.origin)) { results.unexpected.push(url.href); return route.abort() }
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS', 'content-range': '0-0/0' }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = () => JSON.parse(request.postData() || '{}')
    if (method !== 'GET') results.mockedMutations.push({ resource, method })
    const match = rows => rows.filter(row => ['id', 'employee_id'].every(key => !url.searchParams.get(key)?.startsWith('eq.') || row[key] === url.searchParams.get(key).slice(3)))
    let data = []
    if (url.pathname.includes('/auth/')) data = user
    else if (resource === 'profiles') data = [{ id: admin, full_name: 'Synthetic Admin', role }]
    else if (resource === 'employee_feature_flags_status') data = { former_employees_archive_readonly: true, employee_terminate: false, employee_rehire: false, employee_number_reuse: false }
    else if (resource === 'employee_archive_capabilities') data = { lifecycle: false, identity: true }
    else if (resource === 'list_former_employees') data = [employees[2]]
    else if (['employees', 'employees_with_presence', 'v_employee_current_presence'].includes(resource)) data = match(employees).filter(row => url.searchParams.get('active') !== 'eq.true' || row.active)
    else if (resource === 'employee_tax_profiles') data = match(employees.map(row => ({ employee_id: row.id, ...row.tax_profile })))
    else if (resource === 'employee_work_logs') data = match(logs)
    else if (resource === 'employee_employment_periods') data = match([{ id: 1, employee_id: former, employee_number: 103, hire_date: '2026-01-01', termination_date: '2026-11-29', plant_location: 'NJ', position: 'Operator', hourly_rate: 25 }])
    else if (resource === 'employee_payments') data = []
    else if (resource === 'zkt_identity_review') data = [{ event_id: 1, reason: 'Synthetic review evidence', zkt_identity_events: { device_key: 'nj', terminal_user_id: '103', local_timestamp: '2026-11-25T08:00:00', zkt_event_ownership: [{ employee_id: former }] } }]
    else if (resource === 'list_printed_checks') data = { rows: [], count: 0 }
    else if (resource === 'reserve_check_number') data = { request_id: body().p_request_id, kind: body().p_kind, check_number: 15001, status: 'reserved', payload: null, receipt: null }
    else if (resource === 'cancel_check_print') data = { request_id: body().p_request_id, kind: 'manual', check_number: 15001, status: 'canceled', payload: null, receipt: null }
    else if (resource === 'pa_climate_map_layout') data = [{ positions: {}, revision: 1 }]
    else if (url.pathname === '/api/pa-climate-msi') data = { zones: Array.from({ length: 3 }, (_, i) => ({ id: `pa-zone-${i + 1}`, name: `Zone ${i + 1}`, online: true, device_id: `synthetic-${i}`, desired: { target_f: 60, mode: 'AUTO' }, reported: { sensor_1_f: 55, sensor_2_f: 56, temperature_f: 55.5, mode: 'AUTO', heat: false, sensor_count: 2 }, command_ack: { status: 'acknowledged' } })) }
    else if (url.pathname === '/api/pa-zone1') data = { at: Date.parse(stamp), temperature: 55, sensor_2_f: 56, target: 60, band: 2, revision: 1, mode: 0, output: false }
    else if (url.pathname === '/api/nj-control') data = { device: { version: 'synthetic', last_seen: stamp }, releases: [], jobs: [], commands: [] }
    else if (resource === 'v_nj_monitoring_overview') data = ['CH-NJ-01', 'CH-NJ-02', 'CH-NJ-03', 'BARREL-NJ-01', 'BARREL-NJ-02'].map((asset_code, i) => ({ asset_code, asset_name: i < 3 ? `Chiller ${i + 1}` : `Barrel ${i - 2}`, asset_type: i < 3 ? 'CHILLER' : 'BARREL', is_online: true, updated_at: stamp, level_percent: 62, comp_1_enabled: true, comp_2_enabled: false }))
    else if (/^v_ch[23]_dashboard$/.test(resource)) data = { asset_code: `CH-NJ-0${resource[4]}`, device_code: `ESP32-CH${resource[4]}-PLC`, latest_updated_at: stamp }
    else if (url.pathname.startsWith('/api/')) data = []
    if (request.headers().accept?.includes('vnd.pgrst.object') && Array.isArray(data)) data = data[0] || null
    await route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(data) })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => results.errors.push(error.message))
  await page.clock.setFixedTime(new Date(stamp))
  return { context, page }
}

async function widthCheck(page, label) {
  const geometry = await page.evaluate(() => {
    const root = document.documentElement
    const bad = [...document.querySelectorAll('body *')].filter(el => {
      const box = el.getBoundingClientRect(), css = getComputedStyle(el)
      if (!box.width || !box.height || css.position === 'fixed' || css.display === 'none' || box.right <= innerWidth + 2) return false
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(parent).overflowX)) return false
      return true
    }).slice(0, 5).map(el => ({ tag: el.tagName, class: el.className, text: el.textContent?.trim().slice(0, 45), right: el.getBoundingClientRect().right }))
    return { viewport: innerWidth, scroll: root.scrollWidth, bad }
  })
  if (geometry.scroll > geometry.viewport + 2) results.failures.push({ label, ...geometry })
  results.states.push(label)
  return geometry
}

const core = [['/', 'Employees'], ['/dashboard', 'Employees'], [`/employees/${nj}`, 'Synthetic New Jersey'], [`/employees/${pa}`, 'Synthetic Pennsylvania'], [`/employees/${pa}/paystub?periodStart=2026-11-23&periodEnd=2026-11-29`, null], ['/employees/former', 'Former Employees'], [`/employees/${former}`, 'Synthetic Former'], ['/employees/zkt-review', 'ZKT Attendance Review'], ['/admin/backup', 'Database Backup']]
const monitoringRoutes = ['/monitoring/nj', ...[1, 2, 3].map(i => `/monitoring/nj/chiller-${i}`), ...[1, 2].map(i => `/monitoring/nj/barrel-${i}`), '/monitoring/pa', ...['chillers', 'barrels', 'machines', 'climate', 'climate/programming'].map(section => '/monitoring/pa/' + section)]
const interactionsOnly = process.env.FARMPLAST_MOBILE_INTERACTIONS_ONLY === '1'
const navOnly = process.env.FARMPLAST_MOBILE_NAV_ONLY === '1'

async function noRemovedNavigation(page) {
  assert.equal(await page.locator('.farmplast-sidebar a[href="/"], .farmplast-bottom-nav a[href="/"], .farmplast-menu-dialog a[href="/"]').count(), 0, 'Navigation must not expose the removed Home page')
  assert.equal(await page.getByRole('link', { name: /^(Home|Back to Home|Farmplast home)$/i }).count(), 0)
  assert.equal(await page.locator('.farmplast-breadcrumb').filter({ hasText: /\bHome\b/ }).count(), 0)
  assert.equal(await page.getByRole('link', { name: 'Payroll & checks', exact: true }).count(), 0, 'Payroll tools must not have a duplicate menu link')
  assert.equal(await page.locator('.farmplast-sidebar a[href="/dashboard#payroll"], .farmplast-menu-dialog a[href="/dashboard#payroll"]').count(), 0)
  assert.equal(await page.locator('.farmplast-sidebar a[href="/employees/zkt-review"], .farmplast-menu-dialog a[href="/employees/zkt-review"]').count(), 0, 'ZKT attendance must not appear in navigation')
}

async function dashboardAdministration(page, iphone) {
  // Wait for the actual admin profile before checking role-dependent controls.
  await page.locator('.farmplast-sidebar a[href="/employees/former"]').waitFor({ state: 'attached' })
  const header = page.locator('.employee-dashboard > div > div').first()
  assert.equal(await header.locator('a[href="/employees/former"], a[href="/admin/backup"]').count(), 0, 'Dashboard header must not duplicate administration tabs')
  for (const role of ['link', 'button']) assert.equal(await header.getByRole(role, { name: /^(Former employees|Database backup)$/i }).count(), 0)
  for (const [label, route, heading] of [['Former employees', '/employees/former', 'Former Employees'], ['Database backup', '/admin/backup', 'Database Backup']]) {
    let navigation
    if (iphone) {
      await page.getByRole('button', { name: 'More', exact: true }).click()
      navigation = page.getByRole('dialog', { name: 'All Farmplast sections' })
    } else navigation = page.locator('.farmplast-sidebar')
    await noRemovedNavigation(page)
    const link = navigation.getByRole('link', { name: label, exact: true })
    assert.ok(await link.isVisible(), `${label} remains available as a separate administration tab`)
    await link.click()
    await page.waitForURL(origin + route)
    await page.getByRole('heading', { name: heading, exact: true }).waitFor()
  }
}

async function installGuide(page, iphone) {
  await page.getByRole('button', { name: 'Install Farmplast app', exact: true }).click()
  const guide = page.getByRole('dialog', { name: 'Install Farmplast', exact: true })
  await guide.waitFor()
  if (iphone) await guide.getByText('Add to Home Screen', { exact: true }).waitFor()
  await guide.getByRole('button', { name: 'Got it', exact: true }).click()
  assert.equal(await guide.isVisible(), false)
}

async function navigationAcceptance(browser, engine, width) {
  const iphone = width === 390
  const authenticated = await setup(browser, { width, iphone })
  const page = authenticated.page
  try {
    await page.goto(origin + '/')
    await page.waitForURL('**/dashboard')
    await page.getByRole('heading', { name: 'Employees', exact: true }).waitFor()
    await noRemovedNavigation(page)
    await dashboardAdministration(page, iphone)
    await page.goto(origin + '/dashboard')
    await page.getByRole('heading', { name: 'Employees', exact: true }).waitFor()
    await widthCheck(page, `${engine} ${width} authenticated root opens Employees`)
    const currentSection = origin + '/monitoring/pa?view=summary#farmplast-route'
    await page.goto(currentSection)
    await page.getByRole('heading', { name: 'PA PLANT', exact: true }).waitFor()
    assert.equal(await page.getByRole('link', { name: /Back to Home/i }).count(), 0)
    const brands = iphone ? ['.farmplast-mobile-brand'] : ['.farmplast-brand', '.farmplast-breadcrumb-brand']
    const pageLoads = []
    const trackRefresh = request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) pageLoads.push(request.url())
    }
    page.on('request', trackRefresh)
    for (const selector of brands) {
      const brand = page.locator(selector)
      assert.equal(await brand.getAttribute('title'), 'Refresh page')
      const before = await page.evaluate(() => history.length)
      await Promise.all([
        page.waitForEvent('load'),
        selector === '.farmplast-breadcrumb-brand' ? brand.press('Enter') : brand.click(),
      ])
      await page.getByRole('heading', { name: 'PA PLANT', exact: true }).waitFor()
      assert.equal(page.url(), currentSection)
      assert.equal(await page.evaluate(() => history.length), before)
      assert.deepEqual(pageLoads.splice(0).map(url => url.split('#')[0]), [currentSection.split('#')[0]])
    }
    page.off('request', trackRefresh)
    await page.getByRole('navigation', {name:iphone ? 'Mobile navigation' : 'Main navigation', exact:true})
      .getByRole('link', {name:'Employees', exact:true}).click()
    await page.waitForURL('**/dashboard')
    await page.getByRole('heading', { name: 'Employees', exact: true }).waitFor()
    results.states.push(`${engine} ${width} Farmplast reloads the current section and Employees opens the dashboard`)
    if (iphone) {
      await page.getByRole('button', { name: 'More', exact: true }).click()
      const menu = page.getByRole('dialog', { name: 'All Farmplast sections' })
      await noRemovedNavigation(page)
      await menu.getByRole('link', { name: 'Employees', exact: true }).click()
      assert.equal(await menu.isVisible(), false)
      const bottom = page.getByRole('navigation', { name: 'Mobile navigation', exact: true })
      assert.deepEqual(await bottom.getByRole('link').allTextContents(), ['Employees', 'NJ', 'PA', 'Safety'])
    }
    await page.goto(origin + '/dashboard#payroll')
    await page.waitForURL('**/dashboard#payroll')
    await page.locator('#payroll').waitFor()
    await page.waitForFunction(() => document.querySelector('.farmplast-sidebar .farmplast-nav-link[href="/dashboard"]')?.getAttribute('aria-current') === 'page')
    assert.equal(await page.locator('.farmplast-sidebar .farmplast-nav-link[href="/dashboard"]').getAttribute('aria-current'), 'page')
    assert.equal(await page.locator('.farmplast-breadcrumb strong').textContent(), 'Employees')
    await page.waitForFunction(() => {
      const anchor = document.getElementById('payroll')?.getBoundingClientRect()
      return anchor && anchor.top >= 0 && anchor.top < innerHeight
    })
    await page.locator('#payroll').getByRole('heading', { name: 'Payroll report', exact: true }).waitFor()
    for (const name of ['Blank check', 'Printed checks']) assert.ok(await page.getByRole('button', { name, exact: true }).isVisible())
    if (iphone) {
      assert.equal(await page.getByRole('navigation', { name: 'Mobile navigation', exact: true }).getByRole('link', { name: 'Employees', exact: true }).getAttribute('aria-current'), 'page')
      assert.ok(!(await page.getByRole('button', { name: 'More', exact: true }).getAttribute('class')).includes('is-active'), 'Payroll is part of Employees, not a separate More section')
      await page.getByRole('button', { name: 'More', exact: true }).click()
      const menu = page.getByRole('dialog', { name: 'All Farmplast sections' })
      assert.equal(await menu.getByRole('link', { name: 'Employees', exact: true }).getAttribute('aria-current'), 'page')
      assert.equal(await menu.getByRole('link', { name: 'Payroll & checks', exact: true }).count(), 0)
      await page.getByRole('button', { name: 'Close navigation', exact: true }).click()
    }
    await widthCheck(page, `${engine} ${width} legacy payroll anchor retains Employees selection and payroll/check tools`)
    await noRemovedNavigation(page)
    await page.screenshot({ path: `${output}/nav-only-${engine}-${width}-employees.png`, fullPage: false })
  } finally { await authenticated.context.close() }

  const anonymous = await setup(browser, { role: 'anonymous', width, iphone })
  try {
    await anonymous.page.goto(origin + '/')
    await anonymous.page.waitForURL('**/login')
    await anonymous.page.getByPlaceholder('Enter your email').waitFor()
    await noRemovedNavigation(anonymous.page)
    await widthCheck(anonymous.page, `${engine} ${width} anonymous root opens Login`)
    await installGuide(anonymous.page, iphone)
    results.states.push(`${engine} ${width} installation guide from Login`)
    for (const [route, title] of [['/monitoring/nj', 'Plant HMI Dashboard'], ['/monitoring/pa', 'PA PLANT']]) {
      await anonymous.page.goto(origin + route)
      await anonymous.page.getByRole('heading', { name: title, exact: true }).waitFor()
      await anonymous.page.waitForLoadState('networkidle')
      assert.equal(new URL(anonymous.page.url()).pathname, route)
      await noRemovedNavigation(anonymous.page)
      assert.equal(await anonymous.page.getByRole('link', { name: /Back to Home/i }).count(), 0)
      await widthCheck(anonymous.page, `${engine} ${width} anonymous direct ${route}`)
    }
    await installGuide(anonymous.page, iphone)
    results.states.push(`${engine} ${width} installation guide from Monitoring`)
    await anonymous.page.screenshot({ path: `${output}/nav-only-${engine}-${width}-monitoring-pa.png`, fullPage: false })
  } finally { await anonymous.context.close() }
}

let chromiumBrowser, webkitBrowser
try {
  await server.listen()
  chromiumBrowser = await chromium.launch({ headless: true, channel: 'msedge' })
  if (navOnly) {
    results.mode = 'navigation-only'
    webkitBrowser = await webkit.launch({ headless: true })
    for (const [engine, browser] of [['edge', chromiumBrowser], ['webkit', webkitBrowser]]) {
      for (const width of [1440, 390]) await navigationAcceptance(browser, engine, width)
      console.log(`${engine} navigation-only acceptance passed at 1440px and 390px`)
    }
    assert.deepEqual(results.mockedMutations.filter(({ resource }) => ['reserve_check_number', 'cancel_check_print', 'create_payroll_check', 'mark_payroll_check_printed'].includes(resource)), [], 'Navigation must not reserve or issue financial records')
  } else {
  const { context, page } = await setup(chromiumBrowser)
  for (const width of interactionsOnly ? [] : [320, 375, 390, 430, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, heading] of core) {
      await page.goto(origin + path)
      if (heading) await page.getByRole('heading', { name: heading, exact: true }).first().waitFor()
      else await page.getByText('Net pay', { exact: true }).first().waitFor()
      await page.waitForTimeout(80)
      await widthCheck(page, `chromium ${width} ${path}`)
      if ([390, 1440].includes(width) && ['/dashboard', `/employees/${pa}`].includes(path) || [390, 1440].includes(width) && path.includes('/paystub')) await page.screenshot({ path: `${output}/${width}-${path.includes('/paystub') ? 'paystub' : path === '/dashboard' ? 'dashboard' : 'employee'}.png`, fullPage: true })
    }
    console.log(`Chromium core routes at ${width}px checked; overflow findings: ${results.failures.length}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of interactionsOnly ? [] : monitoringRoutes) {
    await page.goto(origin + path)
    await page.locator('#farmplast-route h1, #farmplast-route .text-2xl').first().waitFor()
    await page.waitForTimeout(80)
    await widthCheck(page, 'chromium 390 ' + path)
  }
  await page.goto(origin + '/dashboard')
  await page.getByRole('button', { name: 'Add employee', exact: true }).waitFor()
  await page.getByRole('button', { name: 'More', exact: true }).click()
  const allSections = page.getByRole('dialog', { name: 'All Farmplast sections' })
  await allSections.getByRole('link', { name: 'Former employees', exact: true }).waitFor()
  assert.equal(await allSections.getByRole('link', { name: 'Payroll & checks', exact: true }).count(), 0)
  await allSections.getByRole('link', { name: 'Employees', exact: true }).click()
  assert.equal(await allSections.isVisible(), false)
  await page.goto(origin + '/dashboard#payroll')
  await page.waitForURL('**/dashboard#payroll')
  await page.waitForFunction(() => {
    const position = document.getElementById('payroll')?.getBoundingClientRect()
    return position && position.top >= 0 && position.top < 200
  })
  assert.equal(await allSections.isVisible(), false)
  await page.getByRole('button', { name: 'Add employee', exact: true }).click()
  await page.getByRole('heading', { name: 'Add employee', exact: true }).waitFor()
  await widthCheck(page, 'Add employee dialog 390')
  await page.screenshot({ path: `${output}/390-add-employee.png`, fullPage: true })
  await page.keyboard.press('Escape')
  await page.goto(origin + `/employees/${pa}`)
  const firstTimeIn = page.getByLabel('Time in', { exact: true }).first()
  await firstTimeIn.fill('08:15 AM')
  await firstTimeIn.blur()
  await page.getByLabel('Time out', { exact: true }).first().fill('04:00 PM')
  await page.getByLabel('Time out', { exact: true }).first().blur()
  assert.equal(Number(await page.getByLabel('Regular hours', { exact: true }).first().inputValue()), 7.75)
  assert.ok(Number.parseFloat(await firstTimeIn.evaluate(el => getComputedStyle(el).fontSize)) >= 16)
  await widthCheck(page, 'Employee worklog edit 390')
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('button', { name: 'W4', exact: true }).click()
  await page.getByRole('heading', { name: 'Employee home address', exact: true }).waitFor()
  await widthCheck(page, 'Employee W4 dialog 390')
  await page.screenshot({ path: `${output}/390-employee-w4.png`, fullPage: true })
  await page.goto(origin + '/dashboard')
  await page.getByRole('button', { name: 'Blank check', exact: true }).click()
  const blank = page.getByRole('dialog', { name: 'Blank check', exact: true })
  await blank.getByLabel('Pay to', { exact: true }).fill('Synthetic recipient')
  await blank.getByLabel('Amount ($)', { exact: true }).fill('125.50')
  await page.waitForFunction(() => document.querySelector('[aria-labelledby="manual-check-title"] input[readonly]')?.value === '15001')
  await widthCheck(page, 'Blank check dialog 390')
  await page.screenshot({ path: `${output}/390-blank-check.png`, fullPage: true })
  await blank.getByRole('button', { name: 'Close blank check', exact: true }).click()
  await blank.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Printed checks', exact: true }).click()
  const checks = page.getByRole('dialog', { name: 'Printed checks', exact: true })
  await checks.getByText('No printed checks yet.', { exact: true }).waitFor()
  await checks.getByLabel('Search checks', { exact: true }).fill('15001')
  await checks.getByText('No matching checks found.', { exact: true }).waitFor()
  await widthCheck(page, 'Printed checks dialog 390')
  await page.screenshot({ path: `${output}/390-printed-checks.png`, fullPage: true })
  await checks.getByRole('button', { name: 'Close printed checks', exact: true }).click()
  await page.goto(origin + '/monitoring/pa/climate')
  await page.locator('.cl-zone-list-item').first().click()
  await page.locator('.cl-zone-dialog[open]').waitFor()
  await widthCheck(page, 'PA zone controls dialog 390')
  await page.locator('.cl-zone-dialog .cl-zone-close').click()
  // Lazy route CSS can arrive after the map styles in production. A later
  // general container reset must not shrink the floor plan to phone width.
  const lateReset = await page.addStyleTag({ content: '.pa-dashboard :where(div, section, article, header, main) { min-width: 0; }' })
  await page.getByRole('button', { name: 'Show map', exact: true }).click()
  await page.locator('.cl-map-scroll').waitFor({ state: 'visible' })
  const mapGeometry = await page.locator('.cl-map-scroll').evaluate(el => ({
    width: el.clientWidth, scroll: el.scrollWidth,
    minimum: Number.parseFloat(getComputedStyle(el.querySelector('.cl-map-surface')).minWidth),
  }))
  assert.ok(mapGeometry.minimum >= 560, 'Late route CSS must preserve the readable floor plan minimum width')
  assert.ok(mapGeometry.scroll > mapGeometry.width, 'Floor plan must scroll inside its local region')
  await widthCheck(page, 'PA floor plan after late container CSS 390')
  await lateReset.evaluate(el => el.remove())
  await page.goto(origin + `/employees/${pa}/paystub?periodStart=2026-11-23&periodEnd=2026-11-29`)
  await page.getByText('Net pay', { exact: true }).first().waitFor()
  await page.emulateMedia({ media: 'print' })
  assert.equal(await page.locator('.farmplast-topbar').isVisible(), false)
  assert.equal(await page.locator('.farmplast-sidebar').isVisible(), false)
  assert.equal(await page.locator('.farmplast-bottom-nav').isVisible(), false)
  assert.equal(await page.locator('.farmplast-app').evaluate(el => getComputedStyle(el).paddingLeft), '0px')
  await page.emulateMedia({ media: 'screen' })
  await context.close()

  const ordinaryUser = await setup(chromiumBrowser, { role: 'user' })
  await ordinaryUser.page.goto(origin + '/dashboard')
  await ordinaryUser.page.getByRole('heading', { name: 'Employees', exact: true }).waitFor()
  await ordinaryUser.page.getByRole('button', { name: 'More', exact: true }).click()
  assert.equal(await ordinaryUser.page.getByRole('dialog', { name: 'All Farmplast sections' }).getByRole('link', { name: 'Former employees', exact: true }).count(), 0)
  assert.equal(await ordinaryUser.page.getByRole('dialog', { name: 'All Farmplast sections' }).getByRole('link', { name: 'Database backup', exact: true }).count(), 0)
  await ordinaryUser.context.close()

  // Anonymous navigation and browser-independent installation guidance.
  const anonymous = await setup(chromiumBrowser, { role: 'anonymous', iphone: true })
  for (const width of [320, 375, 390, 430, 768, 1440]) {
    await anonymous.page.setViewportSize({ width, height: 900 })
    await anonymous.page.goto(origin + '/login')
    await anonymous.page.getByPlaceholder('Enter your email').waitFor()
    await widthCheck(anonymous.page, `Anonymous login ${width}`)
  }
  await anonymous.page.setViewportSize({ width: 390, height: 844 })
  await anonymous.page.getByRole('button', { name: 'More', exact: true }).click()
  assert.equal(await anonymous.page.getByRole('dialog', { name: 'All Farmplast sections' }).getByRole('link', { name: 'Former employees', exact: true }).count(), 0)
  await anonymous.page.getByRole('button', { name: 'Close navigation', exact: true }).click()
  await anonymous.page.getByRole('button', { name: 'Install Farmplast app', exact: true }).click()
  const guide = anonymous.page.getByRole('dialog', { name: 'Install Farmplast', exact: true })
  await guide.waitFor()
  await guide.getByText('Add to Home Screen', { exact: true }).waitFor()
  await anonymous.page.screenshot({ path: `${output}/390-install-iphone.png`, fullPage: true })
  await guide.getByRole('button', { name: 'Got it', exact: true }).click()
  assert.equal(await guide.isVisible(), false)
  await anonymous.page.evaluate(() => {
    window.__nativePromptCalls = 0
    const event = new Event('beforeinstallprompt', { cancelable: true })
    event.prompt = () => { window.__nativePromptCalls++; return Promise.resolve() }
    event.userChoice = Promise.resolve({ outcome: 'accepted' })
    dispatchEvent(event)
  })
  await anonymous.page.getByRole('button', { name: 'Install Farmplast app', exact: true }).click()
  assert.equal(await anonymous.page.evaluate(() => window.__nativePromptCalls), 1)
  assert.equal(await anonymous.page.getByRole('button', { name: 'Install Farmplast app', exact: true }).isVisible(), true)
  await anonymous.page.evaluate(() => dispatchEvent(new Event('appinstalled')))
  assert.equal(await anonymous.page.getByRole('button', { name: 'Install Farmplast app', exact: true }).count(), 0)
  await anonymous.context.close()
  const installed = await setup(chromiumBrowser, { role: 'anonymous', standalone: true })
  await installed.page.goto(origin)
  await installed.page.waitForURL('**/login')
  await installed.page.getByPlaceholder('Enter your email').waitFor()
  assert.equal(await installed.page.getByRole('button', { name: 'Install Farmplast app', exact: true }).count(), 0)
  await installed.context.close()

  webkitBrowser = await webkit.launch({ headless: true })
  const iphone = await setup(webkitBrowser, { iphone: true })
  for (const [path, heading] of core.slice(0, 5)) {
    await iphone.page.goto(origin + path)
    if (heading) await iphone.page.getByRole('heading', { name: heading, exact: true }).first().waitFor()
    else await iphone.page.getByText('Net pay', { exact: true }).first().waitFor()
    await widthCheck(iphone.page, 'webkit 390 ' + path)
  }
  await iphone.page.getByRole('button', { name: 'Install Farmplast app', exact: true }).click()
  await iphone.page.getByRole('dialog', { name: 'Install Farmplast', exact: true }).getByText('Add to Home Screen', { exact: true }).waitFor()
  await iphone.page.screenshot({ path: `${output}/webkit-iphone-install.png`, fullPage: true })
  await iphone.context.close()
  }
  await fs.writeFile(`${output}/results.json`, JSON.stringify(results, null, 2))
  assert.deepEqual(results.unexpected, [], 'No production or other remote request may escape interception')
  assert.deepEqual(results.errors, [], 'Actual app must have no runtime errors')
  assert.deepEqual(results.failures, [], 'No global horizontal overflow')
  console.log(JSON.stringify({ checkedStates: results.states.length, screenshots: output, browsers: ['Chromium Edge', 'WebKit'], unexpectedRequests: results.unexpected.length, runtimeErrors: results.errors.length }, null, 2))
} finally {
  await fs.writeFile(`${output}/results.json`, JSON.stringify(results, null, 2))
  await chromiumBrowser?.close()
  await webkitBrowser?.close()
  await server.close()
}
