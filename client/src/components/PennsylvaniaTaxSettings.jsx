import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { normalizeTaxAddress, taxAddressErrors } from '../utils/taxAddress'
import {
  getMuncyTaxSettings,
  MUNCY_PSD_CODES,
  isMuncyPreset,
  muncyLstRules,
  selectPaOpeningYear,
  normalizePaTaxSettings,
} from '../utils/paTaxProfile'

const inputClass =
  'w-full rounded-lg border border-slate-700 bg-[#08101c] px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-500'

function TaxInput({ name, label, value, onChange, help, ...inputProps }) {
  const id = `pa-tax-${name}`
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs text-slate-300">{label}</label>
      <input
        id={id}
        className={inputClass}
        value={value ?? ''}
        onChange={event => onChange(event.target.value)}
        aria-describedby={help ? `${id}-help` : undefined}
        {...inputProps}
      />
      {help && <p id={`${id}-help`} className="mt-1 text-[11px] text-slate-400">{help}</p>}
    </div>
  )
}

export default function PennsylvaniaTaxSettings({ form, setForm }) {
  const [lookup, setLookup] = useState({ status:'idle' })
  const previousLookup = useRef(null)
  const manualRateRevision = useRef(0)
  const address = normalizeTaxAddress(form.residence_address)
  const addressKey = JSON.stringify(address)
  const employeeId = form.id
  const lookupKey = JSON.stringify([employeeId ?? null, addressKey])
  const lookingUp = lookup.key === lookupKey && lookup.status === 'loading'
  const lookupError = lookup.key === lookupKey ? lookup.error : ''
  const lookupResult = lookup.key === lookupKey ? lookup.result : null
  const settings = normalizePaTaxSettings(form.pa_tax_settings)
  const locationSource = settings.location_source
  const usingMuncySettings = isMuncyPreset(settings.local_rate_preset)
  const fixedLst = muncyLstRules(settings,settings.opening_year)
  const update = (key, value) => {
    if (['resident_psd','resident_eit_rate','work_psd','work_eit_rate','lst_annual','lst_low_income_threshold','lst_nonexempt_annual'].includes(key)) {
      manualRateRevision.current++
      setLookup({status:'idle'})
    }
    setForm(previous => {
    const nextSettings = {
      ...normalizePaTaxSettings(previous.pa_tax_settings),
      [key]: value,
      ...(['resident_psd','resident_eit_rate','work_psd','work_eit_rate','lst_annual'].includes(key) ? { location_verified:false } : {}),
    }
    if (isMuncyPreset(nextSettings.local_rate_preset)) {
      const next = normalizePaTaxSettings(nextSettings)
      const matchesMuncy = next.resident === true &&
        (!next.resident_psd || MUNCY_PSD_CODES.includes(next.resident_psd)) &&
        next.resident_eit_rate === 1.75 && next.work_psd === '410601' &&
        next.work_eit_rate === 0.5 && next.lst_annual === 52
      if (!matchesMuncy) nextSettings.local_rate_preset = ''
    }
    return { ...previous, pa_tax_settings: nextSettings }
    })
  }
  const updateAddress = (key, value) => {
    setLookup({status:'idle'})
    setForm(previous => {
      const previousAddress = normalizeTaxAddress(previous.residence_address)
      const nextAddress = { ...previousAddress, [key]:value }
      const next = normalizePaTaxSettings(previous.pa_tax_settings)
      const stateChanged = key === 'state' && nextAddress.state !== previousAddress.state
      return { ...previous, residence_address:nextAddress, pa_tax_settings:{ ...next,
        residence_state:nextAddress.state, resident:nextAddress.state === 'PA', location_verified:false,
        location_source:'', local_rate_preset:'',
        ...(stateChanged ? {
          resident_psd:nextAddress.state === 'NJ' ? '880000' : '',
          ...(nextAddress.state === 'NJ' ? { resident_eit_rate:0 }
            : previousAddress.state === 'NJ' ? { resident_eit_rate:'' } : {}),
          nj_reciprocity_on_file:false, nj_reciprocity_date:'',
        } : {}),
      } }
    })
  }
  useEffect(() => {
    const previous = previousLookup.current
    previousLookup.current = { key:lookupKey, employeeId }
    // Reopening a previously looked-up or manually configured address preserves
    // its rates. An unsourced saved address retries without another edit.
    if (locationSource && (!previous || previous.key === lookupKey || previous.employeeId !== employeeId)) return
    const requestAddress = JSON.parse(addressKey)
    if (taxAddressErrors(requestAddress).length) return
    let active = true
    const controller = new AbortController()
    const revision = manualRateRevision.current
    const timer = setTimeout(async () => {
      if (!active || manualRateRevision.current !== revision) return
      setLookup({key:lookupKey,status:'loading'})
      try {
        const { data, error } = await supabase.auth.getSession()
        if (error) throw error
        if (!active || manualRateRevision.current !== revision) return
        const response = await fetch('/api/pa-tax-lookup', { method:'POST', signal:controller.signal, headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${data.session?.access_token || ''}` }, body:JSON.stringify({ address:requestAddress }) })
        const result = await response.json()
        if (!response.ok) throw Error(result.error || 'Tax lookup failed.')
        if (!active || manualRateRevision.current !== revision) return
        setForm(previousForm => JSON.stringify(normalizeTaxAddress(previousForm.residence_address)) !== addressKey || previousForm.id !== employeeId ? previousForm : ({ ...previousForm, pa_tax_settings:{ ...normalizePaTaxSettings(previousForm.pa_tax_settings),
          resident:requestAddress.state === 'PA', residence_state:requestAddress.state, resident_psd:result.home.psd,
          resident_eit_rate:result.home.resident_eit_rate, work_psd:result.work.psd, work_eit_rate:result.work.nonresident_eit_rate,
          lst_annual:result.work.lst_annual, lst_low_income_threshold:result.work.lst_low_income_threshold,
          lst_nonexempt_annual:result.work.lst_nonexempt_annual, location_verified:false,
          location_source:result.source, local_rate_preset:'',
        } }))
        setLookup({key:lookupKey,status:'ready',result})
      } catch (error) {
        if (active && manualRateRevision.current === revision) setLookup({key:lookupKey,status:'error',error:`Could not automatically update PA tax rates. ${error.message} Current rates are unchanged. Saving and printing remain available.`})
      }
    }, 700)
    return () => { active = false; clearTimeout(timer); controller.abort() }
  }, [addressKey, employeeId, locationSource, lookupKey, setForm])
  const exemptionLabels = {
    none: 'No exemption',
    low_income: 'Low-income exemption',
    other_employer: 'LST paid through another employer',
    military: 'Military exemption',
  }

  return (
    <section aria-labelledby="pa-tax-heading" className="mt-1 border-t border-slate-800 pt-3">
      <h4 id="pa-tax-heading" className="text-sm font-semibold text-emerald-300">Pennsylvania taxes</h4>
      <p className="mt-1 text-xs text-slate-300">The payment date selects the 2026 or 2027 tax rules. Review local rates and LST exemptions for each new year.</p>
      <label className="mt-3 flex items-start gap-2 text-xs text-slate-200">
        <input type="checkbox" checked={settings.federal_w4_step2_2027} onChange={event=>update('federal_w4_step2_2027',event.target.checked)} />
        Use the W-4 Step 2(c) multiple jobs schedule for 2027 payments. Select only if the employee checked that box.
      </label>
      <div className="mt-3 rounded-lg border border-slate-700 p-3">
        <h5 className="text-sm font-medium text-white">Employee home address</h5>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <TaxInput name="home-street" label="Street address" value={address.street} onChange={value=>updateAddress('street',value)} autoComplete="address-line1" maxLength={160} />
          <TaxInput name="home-unit" label="Apartment / unit (optional)" value={address.unit} onChange={value=>updateAddress('unit',value)} autoComplete="address-line2" maxLength={160} />
          <TaxInput name="home-city" label="City" value={address.city} onChange={value=>updateAddress('city',value)} autoComplete="address-level2" maxLength={160} />
          <div><label htmlFor="pa-home-state" className="mb-1 block text-xs text-slate-300">Home state</label><select id="pa-home-state" className={inputClass} value={address.state} onChange={event=>updateAddress('state',event.target.value)}><option value="">Choose state</option><option value="PA">Pennsylvania</option><option value="NJ">New Jersey</option></select></div>
          <TaxInput name="home-zip" label="ZIP code" value={address.zip} onChange={value=>updateAddress('zip',value)} autoComplete="postal-code" maxLength={10} />
          <TaxInput name="address-effective" label="Address applies from" value={settings.address_effective_date} onChange={value=>update('address_effective_date',value)} type="date" />
        </div>
        <p className="mt-2 text-xs text-slate-400">Workplace: 100 Sherman Street, Muncy, PA 17756. Verify the home municipality even when the mailing city is Muncy.</p>
        <p role="status" className="mt-3 text-xs text-cyan-200">{lookingUp ? 'Looking up official PA tax rates automatically…' : lookupResult ? 'Official PA tax rates filled automatically.' : 'PA tax rates update automatically after the home address is complete.'}</p>
        <p className="mt-1 text-[11px] text-slate-400">PA addresses are sent to the state DCED lookup automatically. Review the returned location when updating rates. Saving and printing remain available while details are unconfirmed.</p>
        {lookupError && <p role="alert" className="mt-2 text-xs text-amber-200">{lookupError}</p>}
        {lookupResult && <div className="mt-2 text-xs text-slate-300"><p>Home match: {lookupResult.home.matched_address} — {lookupResult.home.municipality} / {lookupResult.home.school_district} — PSD {lookupResult.home.psd}</p><p>Work match: {lookupResult.work.matched_address} — {lookupResult.work.municipality} — PSD {lookupResult.work.psd}</p><p>Official rates as of {new Date(lookupResult.checked_at).toLocaleDateString('en-US',{timeZone:'America/New_York'})} ({lookupResult.rates_year}).</p></div>}
        <label className="mt-3 flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" checked={settings.location_verified} disabled={taxAddressErrors(address).length > 0 || lookingUp} onChange={event=>setForm(previous=>({ ...previous, pa_tax_settings:{ ...normalizePaTaxSettings(previous.pa_tax_settings), residence_state:address.state, resident:address.state === 'PA', location_verified:event.target.checked, location_verified_at:event.target.checked ? new Date().toISOString() : '', location_source:settings.location_source || 'manual DCED verification' } }))} />I verified that this home address, municipality, PSD and the local rates below are correct.</label>
      </div>
      <p className="mt-1 text-xs text-slate-400">
        Local rates depend on the employee’s residence and work location. Use their confirmed PSD codes and rates from the{' '}
        <a
          href="https://apps.dced.pa.gov/munstats-public/FindLocalTax.aspx"
          target="_blank"
          rel="noreferrer"
          className="text-cyan-300 underline"
        >Pennsylvania local tax lookup</a>.
        {' '}You can save this setup with fields still blank. Payroll uses the currently configured rates until you update them.
      </p>

      <div className="mt-3 rounded-lg border border-slate-700 bg-slate-900/30 p-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={address.state !== 'PA'}
            onClick={() => {
              manualRateRevision.current++
              setLookup({status:'idle'})
              setForm(previous => ({
              ...previous,
              pa_tax_settings: getMuncyTaxSettings(previous.pa_tax_settings),
              }))
            }}
            className="rounded-lg border border-cyan-700 bg-cyan-950/40 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:border-cyan-400 disabled:opacity-50"
          >
            Use Muncy — 2027 settings
          </button>
          {usingMuncySettings && <span className="text-xs font-semibold text-emerald-300">Muncy rates selected for 2026 and 2027</span>}
        </div>
        <p className="mt-2 text-[11px] text-slate-400">Apply for confirmed residents of Muncy Borough, Muncy Creek Township or Muncy Township working at 100 Sherman St.</p>
        {usingMuncySettings && !settings.resident_psd && (
          <p role="status" className="mt-2 text-xs text-amber-200">Residence PSD not recorded; review the home address and PSD for local reporting. Saving and printing remain available.</p>
        )}
      </div>

      <label htmlFor="pa-tax-resident" className="mt-3 flex items-start gap-2 text-sm text-slate-300">
        <input
          id="pa-tax-resident"
          type="checkbox"
          checked={settings.resident === true}
          disabled
          className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-[#08101c]"
        />
        Pennsylvania resident (determined from home address)
      </label>
      {address.state === 'NJ' && <div className="mt-3 rounded-lg border border-amber-700/50 p-3 text-xs text-slate-300">
        <p>NJ residents pay NJ income tax under reciprocity and PA unemployment, local EIT and LST. Until a signed REV-419EX is recorded, PA state withholding continues. Saving and printing remain available.</p>
        <label className="mt-2 flex gap-2"><input type="checkbox" checked={settings.nj_reciprocity_on_file} onChange={event=>update('nj_reciprocity_on_file',event.target.checked)} />Signed REV-419EX on file</label>
        <div className="mt-3 grid gap-3 md:grid-cols-2"><TaxInput name="reciprocity-date" label="Certificate received on" type="date" value={settings.nj_reciprocity_date} onChange={value=>update('nj_reciprocity_date',value)} />
          <div><label htmlFor="pa-nj-rate">NJ-W4 rate</label><select id="pa-nj-rate" className={inputClass} value={form.nj_withholding_rate || 'A'} onChange={event=>setForm(previous=>({...previous,nj_withholding_rate:event.target.value}))}><option value="A">A</option><option value="B">B</option></select></div>
          <TaxInput name="nj-allowances" label="NJ-W4 allowances" type="number" min="0" step="1" value={form.nj_allowances ?? '0'} onChange={value=>setForm(previous=>({...previous,nj_allowances:value}))} />
          <TaxInput name="nj-extra" label="Additional NJ withholding ($)" type="number" min="0" step="0.01" value={form.nj_additional_withholding ?? '0'} onChange={value=>setForm(previous=>({...previous,nj_additional_withholding:value}))} />
          <label className="flex gap-2"><input type="checkbox" checked={form.nj_exempt === true} onChange={event=>setForm(previous=>({...previous,nj_exempt:event.target.checked}))} />NJ-W4 exempt (certificate on file)</label>
        </div>
      </div>}

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <TaxInput
          name="resident-psd"
          label="Residence PSD code"
          value={settings.resident_psd}
          onChange={value => update('resident_psd', value)}
          inputMode="numeric"
          maxLength={6}
          placeholder="Six-digit code"
        />
        <TaxInput
          name="resident-eit-rate"
          label="Resident earned income tax rate (%)"
          value={settings.resident_eit_rate}
          onChange={value => update('resident_eit_rate', value)}
          type="number"
          min="0"
          step="0.0001"
          placeholder="For example, 1.75"
          help="Enter a percentage: 1.75 means 1.75%."
        />
        <TaxInput
          name="work-psd"
          label="Work location PSD code"
          value={settings.work_psd}
          onChange={value => update('work_psd', value)}
          inputMode="numeric"
          maxLength={6}
          placeholder="Six-digit code"
        />
        <TaxInput
          name="work-eit-rate"
          label="Work location nonresident EIT rate (%)"
          value={settings.work_eit_rate}
          onChange={value => update('work_eit_rate', value)}
          type="number"
          min="0"
          step="0.0001"
          placeholder="Enter the confirmed rate"
        />
        <TaxInput
          name="lst-annual"
          label="Annual local services tax (LST) ($)"
          value={settings.lst_annual}
          onChange={value => update('lst_annual', value)}
          type="number"
          min="0"
          step="0.01"
          placeholder="For example, 52.00"
          help="Use the annual amount for the work location, or enter 0 if none applies."
        />
        <div>
          <label htmlFor="pa-tax-opening-year" className="mb-1 block text-xs text-slate-300">LST opening balance year</label>
          <select id="pa-tax-opening-year" className={inputClass} value={settings.opening_year}
            onChange={event => {
              const year = Number(event.target.value)
              setForm(prev => ({ ...prev, pa_tax_settings:selectPaOpeningYear(prev.pa_tax_settings,year) }))
            }}>
            {![2026,2027].includes(settings.opening_year) && <option value={settings.opening_year}>{settings.opening_year || 'Choose year'}</option>}
            <option value="2026">2026</option>
            <option value="2027">2027</option>
          </select>
          <p className="mt-1 text-[11px] text-slate-400">Switch years to review balances and exemption certificates. The check date selects the applicable year.</p>
        </div>
        <div className="md:col-span-2">
          <TaxInput
            name="lst-prior-withheld"
            label={`LST already withheld in ${settings.opening_year} before PA setup ($)`}
            value={settings.lst_prior_withheld}
            onChange={value => update('lst_prior_withheld', value)}
            type="number"
            min="0"
            step="0.01"
            placeholder="Enter the amount, or 0 if none"
            help="Opening amount for the payroll year above. Include LST already withheld before Farmplast starts these calculations; enter 0 if none."
          />
        </div>
      </div>

      <details className="mt-4 rounded-lg border border-slate-700 bg-slate-900/30 p-3">
        <summary className="cursor-pointer text-xs font-semibold text-slate-300">
          LST exemptions and payroll options
          {settings.lst_exemption !== 'none' && exemptionLabels[settings.lst_exemption]
            ? ` — ${exemptionLabels[settings.lst_exemption]}`
            : ''}
        </summary>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="pa-tax-lst-exemption" className="mb-1 block text-xs text-slate-300">LST exemption</label>
            <select
              id="pa-tax-lst-exemption"
              className={inputClass}
              value={settings.lst_exemption || 'none'}
              onChange={event => update('lst_exemption', event.target.value)}
            >
              {Object.entries(exemptionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {settings.lst_exemption !== 'none' && (
            <TaxInput
              name="lst-exemption-year"
              label="Exemption certificate year"
              help="Choose the matching opening balance year above before entering a certificate."
              value={settings.lst_exemption_year}
              onChange={value => update('lst_exemption_year', value)}
              type="number"
              min="2000"
              max="2100"
              step="1"
            />
          )}
          {settings.lst_exemption === 'low_income' && (
            <>
              <TaxInput
                name="lst-prior-local-wages"
                label="Worksite wages before PA setup (low-income LST) ($)"
                value={settings.lst_prior_local_wages}
                onChange={value => update('lst_prior_local_wages', value)}
                type="number"
                min="0"
                step="0.01"
                placeholder="Enter the amount, or 0 if none"
                help="Wages earned at this worksite earlier in the payroll year, before PA setup. Enter 0 if none."
              />
              <TaxInput
                name="lst-low-income-threshold"
                label="Annual low-income exemption threshold ($)"
                value={fixedLst?.lst_low_income_threshold ?? settings.lst_low_income_threshold}
                readOnly={!!fixedLst}
                onChange={value => update('lst_low_income_threshold', value)}
                type="number"
                min="0"
                step="0.01"
              />
              <TaxInput
                name="lst-nonexempt-annual"
                label="Annual LST portion still due during exemption ($)"
                value={fixedLst?.lst_nonexempt_annual ?? settings.lst_nonexempt_annual}
                readOnly={!!fixedLst}
                onChange={value => update('lst_nonexempt_annual', value)}
                type="number"
                min="0"
                step="0.01"
                help={fixedLst ? 'Muncy Borough 2027. The $12,000 municipal exemption leaves the $5 school tax due.' : 'Enter 0 if the exemption covers the full amount.'}
              />
              <TaxInput
                name="lst-prior-exempt-periods"
                label={`Earlier exempt pay periods in ${settings.opening_year}`}
                value={settings.lst_prior_exempt_periods}
                onChange={value => update('lst_prior_exempt_periods', value)}
                type="number"
                min="0"
                step="1"
                help="Pay periods before PA setup in which the low-income exemption was applied."
              />
            </>
          )}
          <div>
            <label htmlFor="pa-tax-pay-frequency" className="mb-1 block text-xs text-slate-300">Pay frequency</label>
            <select
              id="pa-tax-pay-frequency"
              className={inputClass}
              value={settings.pay_frequency || 'weekly'}
              onChange={event => update('pay_frequency', event.target.value)}
            >
              <option value="weekly">Weekly</option>
              <option value="biweekly">Every two weeks</option>
              <option value="semimonthly">Twice a month</option>
              <option value="monthly">Monthly</option>
            </select>
          </div>
        </div>
      </details>
    </section>
  )
}
