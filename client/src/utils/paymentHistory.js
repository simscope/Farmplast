function getPaymentPeriodKey(row) {
  return [row?.employee_id, row?.period_start, row?.period_end].join('|')
}

function getPaymentSortTime(row) {
  const paidTime = row?.paid_at ? new Date(row.paid_at).getTime() : 0
  const createdTime = row?.created_at ? new Date(row.created_at).getTime() : 0

  return Math.max(
    Number.isNaN(paidTime) ? 0 : paidTime,
    Number.isNaN(createdTime) ? 0 : createdTime
  )
}

export function normalizePaymentHistory(rows) {
  const latestByPeriod = new Map()

  ;(rows || []).forEach((row) => {
    const key = getPaymentPeriodKey(row)
    const current = latestByPeriod.get(key)

    if (!current || getPaymentSortTime(row) >= getPaymentSortTime(current)) {
      latestByPeriod.set(key, row)
    }
  })

  return Array.from(latestByPeriod.values()).sort(
    (a, b) => getPaymentSortTime(b) - getPaymentSortTime(a)
  )
}

export async function saveEmployeePayment(supabase, payload) {
  const { data: existingRows, error: lookupError } = await supabase
    .from('employee_payments')
    .select('id,paid_at,created_at,total_labor,employee_tax,rent,electric,water,clean,transport,net_pay,tax_snapshot')
    .eq('employee_id', payload.employee_id)
    .eq('period_start', payload.period_start)
    .eq('period_end', payload.period_end)
    .order('paid_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false, nullsFirst: false })
    .limit(1)

  if (lookupError) throw lookupError

  const existingId = existingRows?.[0]?.id

  if (existingId) {
    const existing = existingRows[0]
    if (payload.tax_snapshot?.jurisdiction === 'PA' || existing.tax_snapshot?.jurisdiction === 'PA') {
      const fields = ['total_labor', 'employee_tax', 'rent', 'electric', 'water', 'clean', 'transport', 'net_pay']
      const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
      const isSamePayment = fields.every(key => Number(existing[key] || 0) === Number(payload[key] || 0)) &&
        new Date(existing.paid_at).getTime() === new Date(payload.paid_at).getTime() &&
        JSON.stringify(stable(existing.tax_snapshot)) === JSON.stringify(stable(payload.tax_snapshot))
      if (isSamePayment) return
      throw new Error('This PA period already has a saved payment. Its amounts and tax calculation cannot be replaced by a new calculation.')
    }
    const { error } = await supabase
      .from('employee_payments')
      .update(payload)
      .eq('id', existingId)

    if (error) throw error
    return
  }

  const { error } = await supabase.from('employee_payments').insert(payload)

  if (error) throw error
}

export async function assertNewPaPaymentPeriod(supabase, employeeId, periodStart, periodEnd, totals) {
  if (totals?.taxMeta?.jurisdiction !== 'PA' || totals.taxMeta.recorded) return
  const { data, error } = await supabase.from('employee_payments').select('id')
    .eq('employee_id', employeeId).eq('period_start', periodStart).eq('period_end', periodEnd).limit(1)
  if (error) throw error
  if (data?.length) throw new Error('This PA period has already been paid. Refresh the card to reprint the saved check.')
}

// Use the amounts actually withheld/paid on the current printed check.
export function calculatePrintedCheckYtd(priorTax, taxWithheld, priorNetPay, netPay) {
  const money = (value) => Number((Number(value) || 0).toFixed(2))

  return {
    ytdEmployeeTaxes: money(Number(priorTax || 0) + Number(taxWithheld || 0)),
    ytdNetPay: money(Number(priorNetPay || 0) + Number(netPay || 0)),
  }
}
