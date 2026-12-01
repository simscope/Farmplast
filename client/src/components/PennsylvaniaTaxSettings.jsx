import {
  getMuncyTaxSettings,
  MUNCY_2026_PSD_CODES,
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
  const settings = normalizePaTaxSettings(form.pa_tax_settings)
  const usingMuncySettings = settings.local_rate_preset === 'muncy_2026'
  const update = (key, value) => setForm(previous => {
    const nextSettings = {
      ...normalizePaTaxSettings(previous.pa_tax_settings),
      [key]: value,
    }
    if (nextSettings.local_rate_preset === 'muncy_2026') {
      const next = normalizePaTaxSettings(nextSettings)
      const matchesMuncy = next.resident === true &&
        (!next.resident_psd || MUNCY_2026_PSD_CODES.includes(next.resident_psd)) &&
        next.resident_eit_rate === 1.75 && next.work_psd === '410601' &&
        next.work_eit_rate === 0.5 && next.lst_annual === 52
      if (!matchesMuncy) nextSettings.local_rate_preset = ''
    }
    return { ...previous, pa_tax_settings: nextSettings }
  })
  const exemptionLabels = {
    none: 'No exemption',
    low_income: 'Low-income exemption',
    other_employer: 'LST paid through another employer',
    military: 'Military exemption',
  }

  return (
    <section aria-labelledby="pa-tax-heading" className="mt-1 border-t border-slate-800 pt-3">
      <h4 id="pa-tax-heading" className="text-sm font-semibold text-emerald-300">Pennsylvania taxes</h4>
      <p className="mt-1 text-xs text-slate-400">
        Local rates depend on the employee’s residence and work location. Use their confirmed PSD codes and rates from the{' '}
        <a
          href="https://munstats.pa.gov/Public/FindLocalTax.aspx"
          target="_blank"
          rel="noreferrer"
          className="text-cyan-300 underline"
        >Pennsylvania local tax lookup</a>.
        {' '}You can save this setup with fields still blank.
      </p>

      <div className="mt-3 rounded-lg border border-slate-700 bg-slate-900/30 p-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setForm(previous => ({
              ...previous,
              pa_tax_settings: getMuncyTaxSettings(previous.pa_tax_settings),
            }))}
            className="rounded-lg border border-cyan-700 bg-cyan-950/40 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:border-cyan-400 disabled:opacity-50"
          >
            Use Muncy — 2026 settings
          </button>
          {usingMuncySettings && <span className="text-xs font-semibold text-emerald-300">Muncy 2026 settings selected</span>}
        </div>
        <p className="mt-2 text-[11px] text-slate-400">Apply for confirmed residents of Muncy Borough, Muncy Creek Township or Muncy Township working at 100 Sherman St.</p>
        {usingMuncySettings && !settings.resident_psd && (
          <p role="status" className="mt-2 text-xs text-amber-200">Residence PSD not recorded; confirm before local tax filing.</p>
        )}
      </div>

      <label htmlFor="pa-tax-resident" className="mt-3 flex items-start gap-2 text-sm text-slate-300">
        <input
          id="pa-tax-resident"
          type="checkbox"
          checked={settings.resident === true}
          onChange={event => update('resident', event.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-[#08101c]"
        />
        Pennsylvania residency confirmed for this employee
      </label>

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
        <TaxInput
          name="opening-year"
          label="Payroll year for PA setup"
          value={settings.opening_year}
          onChange={value => update('opening_year', value)}
          type="number"
          min="2000"
          max="2100"
          step="1"
        />
        <div className="md:col-span-2">
          <TaxInput
            name="lst-prior-withheld"
            label="LST already withheld this year before PA setup ($)"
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
                value={settings.lst_low_income_threshold}
                onChange={value => update('lst_low_income_threshold', value)}
                type="number"
                min="0"
                step="0.01"
              />
              <TaxInput
                name="lst-nonexempt-annual"
                label="Annual LST portion still due during exemption ($)"
                value={settings.lst_nonexempt_annual}
                onChange={value => update('lst_nonexempt_annual', value)}
                type="number"
                min="0"
                step="0.01"
                help="For example, a school district portion that remains due. Enter 0 if the exemption covers the full amount."
              />
              <TaxInput
                name="lst-prior-exempt-periods"
                label="Earlier exempt pay periods this year"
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
