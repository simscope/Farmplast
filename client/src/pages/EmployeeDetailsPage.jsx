import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { flushSync } from 'react-dom'
import {
  ArrowLeft,
  CalendarDays,
  Clock3,
  DollarSign,
  Edit3,
  Plus,
  Printer,
  Save,
  Trash2,
  Wallet,
  Hash,
  CheckCircle2,
  BadgeDollarSign,
  FileText,
  RefreshCw,
  History,
  ChevronDown,
  ChevronUp,
  Loader2,
  MapPin,
  X,
} from 'lucide-react'
import { supabase } from '../lib/supabase'
import FormerEmployeeDetails from '../components/FormerEmployeeDetails'
import EmployeeTerminationDialog from '../components/EmployeeTerminationDialog'
import EmployeePlantTransferHint from '../components/EmployeePlantTransferHint'
import { useAuth } from '../context/useAuth'
import useEmployeeFeatureFlags from '../hooks/useEmployeeFeatureFlags'
import useEmployeePlantTransfer from '../hooks/useEmployeePlantTransfer'
import { employeeNumberForSave } from '../utils/employeeNumber'
import {
  employeeAssignmentForEdit,
  employeeTransferNotice,
  saveEmployeeEdit,
} from '../utils/employeePlantTransfer'
import {
  calculatePayrollTotals,
  normalizePayrollRow,
  round2,
  roundDollar,
  roundHoursToNearestQuarter,
  calcDayHours,
  getAutomaticDowntimeHours,
  getShiftLetter,
  getWeeksInSelectedPeriod,
} from '../utils/payrollMath'
import {
  normalizePaymentHistory,
  saveEmployeePayment,
  assertNewPaPaymentPeriod,
} from '../utils/paymentHistory'
import {
  getPayrollPaymentDate,
  getPayrollPaymentTimestamp,
  getPayrollYtdTotals,
  loadPayrollPaymentHistory,
} from '../utils/payrollYtd'
import { calculatePaystubDetails, paPayrollCheckFields, assertPaPayrollReady, assertPaCheckAmount, findRecordedPaCheck, samePayrollSnapshot } from '../utils/payrollTaxSnapshot'
import { hydrateSavedPayrollRows, revalidateRecordedPayrollRow } from '../utils/savedPayrollChecks'
import PayrollCheck from '../components/payroll/PayrollCheck'
import PennsylvaniaTaxSettings from '../components/PennsylvaniaTaxSettings'
import '../components/payroll/PayrollCheck.css'

const pageCard =
  'rounded-xl border border-slate-800 bg-[#0f172a] shadow-[0_8px_24px_rgba(0,0,0,0.22)]'

const darkInput =
  'w-full rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-500'

function toLocalDateString(date) {
  const d = date instanceof Date ? date : new Date(date)

  if (Number.isNaN(d.getTime())) {
    return ''
  }

  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

function formatMoney(value, preserveCents = false) {
  const num = preserveCents ? Number(value || 0) : Math.round(Number(value || 0))
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: preserveCents ? 2 : 0, maximumFractionDigits: preserveCents ? 2 : 0 })}`
}

function formatDate(value) {
  if (!value) return '—'

  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-')
    return `${month}/${day}/${year}`
  }

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value

  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

function formatDateTime(value) {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
  } catch {
    return value
  }
}

function formatDateInputUS(value) {
  if (!value) return ''

  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-')
    return `${month}/${day}/${year}`
  }

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''

  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

function parseUSDateInput(value) {
  const text = String(value || '').trim()
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/)

  if (!match) return null

  const month = Number(match[1])
  const day = Number(match[2])
  let year = Number(match[3])

  if (year < 100) year += 2000

  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900) return null

  const date = new Date(year, month - 1, day)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function formatTimeInputUS(value) {
  if (!value) return ''

  const text = String(value).trim()
  const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/)
  if (!match) return text

  let hour = Number(match[1])
  const minute = match[2]

  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return text

  const suffix = hour >= 12 ? 'PM' : 'AM'
  hour = hour % 12
  if (hour === 0) hour = 12

  return `${String(hour).padStart(2, '0')}:${minute} ${suffix}`
}

function parseUSTimeInput(value) {
  const text = String(value || '').trim().toUpperCase()
  const match = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/)

  if (!match) return null

  let hour = Number(match[1])
  const minute = Number(match[2] || 0)
  const suffix = match[3]

  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null

  if (suffix === 'AM' && hour === 12) hour = 0
  if (suffix === 'PM' && hour !== 12) hour += 12

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function getManualEditLabel(row) {
  const manualIn = row?.manual_time_in === true
  const manualOut = row?.manual_time_out === true

  if (manualIn && manualOut) return 'IN + OUT'
  if (manualIn) return 'IN'
  if (manualOut) return 'OUT'
  return '—'
}

function rowHasAnyTime(row) {
  return Boolean(row?.time_in || row?.time_out)
}

function rowHasWorkData(row) {
  return (
    rowHasAnyTime(row) ||
    Number(row?.reg_hours || 0) > 0 ||
    Number(row?.labor_amount || 0) > 0
  )
}

function getDeductionNumber(value) {
  const num = Number(value || 0)
  return Number.isFinite(num) ? num : 0
}

function sumDeductionRows(rows = []) {
  return rows.reduce(
    (acc, row) => ({
      rent: acc.rent + getDeductionNumber(row?.rent),
      electric: acc.electric + getDeductionNumber(row?.electric),
      water: acc.water + getDeductionNumber(row?.water),
      clean: acc.clean + getDeductionNumber(row?.clean),
      transport: acc.transport + getDeductionNumber(row?.transport),
    }),
    {
      rent: 0,
      electric: 0,
      water: 0,
      clean: 0,
      transport: 0,
    }
  )
}

import { normalizePaTaxSettings, isPennsylvaniaEmployee } from '../utils/paTaxProfile'
import { normalizeTaxAddress, loadTaxAddress, saveTaxAddress } from '../utils/taxAddress'

const defaultTaxProfile = {
  federal_filing_status: 'single',
  federal_w4_step3: '0',
  federal_w4_step4a: '0',
  federal_w4_step4b: '0',
  federal_w4_step4c: '0',
  nj_withholding_rate: 'A',
  nj_allowances: '0',
  nj_additional_withholding: '0',
  nj_exempt: false,
  pa_tax_settings: null,
}

function normalizeTaxProfile(profile = {}) {
  return {
    residence_address: normalizeTaxAddress(profile.residence_address),
    federal_filing_status: profile.federal_filing_status || 'single',
    federal_w4_step3: String(profile.federal_w4_step3 ?? '0'),
    federal_w4_step4a: String(profile.federal_w4_step4a ?? '0'),
    federal_w4_step4b: String(profile.federal_w4_step4b ?? '0'),
    federal_w4_step4c: String(profile.federal_w4_step4c ?? '0'),
    nj_withholding_rate: profile.nj_withholding_rate || 'A',
    nj_allowances: String(profile.nj_allowances ?? '0'),
    nj_additional_withholding: String(profile.nj_additional_withholding ?? '0'),
    nj_exempt: profile.nj_exempt === true,
    pa_tax_settings: normalizePaTaxSettings(profile.pa_tax_settings),
  }
}

function buildTaxProfilePayload(form, employeeId, addressVersion) {
  return {
    employee_id: employeeId,
    federal_filing_status: form.federal_filing_status || 'single',
    federal_w4_step3: Number(form.federal_w4_step3 || 0),
    federal_w4_step4a: Number(form.federal_w4_step4a || 0),
    federal_w4_step4b: Number(form.federal_w4_step4b || 0),
    federal_w4_step4c: Number(form.federal_w4_step4c || 0),
    nj_withholding_rate: form.nj_withholding_rate || 'A',
    nj_allowances: Number(form.nj_allowances || 0),
    nj_additional_withholding: Number(form.nj_additional_withholding || 0),
    nj_exempt: form.nj_exempt === true,
    ...(isPennsylvaniaEmployee(form) ? { pa_tax_settings: normalizePaTaxSettings({ ...form.pa_tax_settings,
      ...(addressVersion ? { address_version:addressVersion } : {}),
      residence_state:normalizeTaxAddress(form.residence_address).state,
      resident:normalizeTaxAddress(form.residence_address).state === 'PA',
    }) } : {}),
  }
}

function normalizeShiftType(value) {
  return value === 'night' ? 'night' : 'day'
}

function normalizeDefaultLunchHours(value) {
  const hours = Number(value)
  return [0, 0.5, 1].includes(hours) ? hours : 1
}

function normalizePlantLocation(value) {
  return String(value || 'NJ').toUpperCase() === 'PA' ? 'PA' : 'NJ'
}

function getPlantLocationLabel(value) {
  return normalizePlantLocation(value) === 'PA' ? 'Pennsylvania' : 'New Jersey'
}

function buildEmployeeEditForm(employee = {}, profile = {}) {
  const originalAssignment = employeeAssignmentForEdit(employee, normalizePlantLocation(employee.plant_location))
  return {
    id: employee.id,
    originalAssignment,
    ...originalAssignment,
    first_name: employee.first_name || '',
    last_name: employee.last_name || '',
    phone: employee.phone || '',
    email: employee.email || '',
    position: employee.position || 'worker',
    pay_type: employee.pay_type || 'hourly',
    hourly_rate: employee.hourly_rate ?? '',
    monthly_salary: employee.monthly_salary ?? '',
    overtime_enabled: employee.overtime_enabled === true,
    downtime_enabled: employee.downtime_enabled !== false,
    default_lunch_hours: String(normalizeDefaultLunchHours(employee.default_lunch_hours)),
    shift_type: normalizeShiftType(employee.shift_type),
    active: employee.active === true,
    exclude_from_payroll_report: employee.exclude_from_payroll_report === true,
    hire_date: employee.hire_date || '',
    employer_form: employee.employer_form || 'W2',
    company_id: employee.company_id || null,
    company_name: employee.company_name || '',
    zkt_enabled: employee.zkt_enabled !== false || employee.zkt_sync_status === 'pending',
    zkt_name: employee.zkt_name || '',
    zkt_password: employee.zkt_password || '',
    zkt_card_number: employee.zkt_card_number ?? '',
    zkt_privilege: employee.zkt_privilege ?? '0',
    ...defaultTaxProfile,
    ...normalizeTaxProfile(profile),
  }
}

function buildEmptyRow(defaultLunchHours = 1) {
  return {
    id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    work_date: toLocalDateString(new Date()),
    time_in: '',
    time_out: '',
    lunch_hours: String(normalizeDefaultLunchHours(defaultLunchHours)),
    downtime_hours: '0',
    reg_hours: '0',
    labor_amount: '0',
    manual_time_in: false,
    manual_time_out: false,
    manually_edited: false,
    is_dirty: true,
  }
}

function getPayrollWeekRange(type = 'last', baseDate = new Date()) {
  const today = new Date(baseDate)
  today.setHours(0, 0, 0, 0)

  const day = today.getDay()
  const diffToMonday = day === 0 ? -6 : 1 - day

  const thisMonday = new Date(today)
  thisMonday.setDate(today.getDate() + diffToMonday)
  thisMonday.setHours(0, 0, 0, 0)

  const start = new Date(thisMonday)

  if (type === 'last') {
    start.setDate(thisMonday.getDate() - 7)
  }

  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  end.setHours(23, 59, 59, 999)

  return {
    start: toLocalDateString(start),
    end: toLocalDateString(end),
  }
}

function waitForNextPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(resolve)
    })
  })
}

function PrintPreviewModal({
  open,
  onClose,
  onPrintAndSave,
  printing,
  employee,
  fullName,
  totals,
  periodStart,
  periodEnd,
  checkNumber,
  checkStatus,
  confirmationPending,
  error,
  payDate,
  checkAmount,
  onPayDateChange,
  onCheckAmountChange,
}) {
  if (!open) return null
  const checkVoided = ['void', 'voided'].includes(checkStatus)

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/75 p-4">
      <div className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#07111f] shadow-2xl">
        <div className="no-print flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-xl font-bold text-white">Print preview</h2>
            <p aria-label="Employee check status" className="mt-1 text-sm text-slate-300">{checkVoided
              ? `VOID check #${checkNumber}. This number stays in history and cannot be printed as an active check.`
              : confirmationPending
              ? `Check #${checkNumber}: confirmation is not finished. Retry Save and Print keeps this number.`
              : checkStatus === 'draft'
                ? `New draft #${checkNumber}. The number is already assigned. Print confirms the check; closing voids the draft.`
                : `Saved check #${checkNumber}. Printing keeps the original number and payment details.`}</p>
          </div>

          <div className="flex flex-wrap items-end justify-end gap-3">
            <label className="block text-xs font-semibold text-slate-300">
              Date
              <input
                type="date"
                value={payDate || ''}
                disabled={printing || confirmationPending || checkStatus !== 'draft'}
                onChange={(event) => onPayDateChange(event.target.value)}
                className="mt-1 w-[150px] rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-500"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-300">
              Amount
              <input
                type="number"
                step="0.01"
                min="0"
                value={checkAmount ?? ''}
                disabled={printing || confirmationPending || checkStatus !== 'draft' || totals?.taxMeta?.jurisdiction === 'PA'}
                onChange={(event) => onCheckAmountChange(event.target.value)}
                className="mt-1 w-[130px] rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-500"
              />
            </label>

            <button
              onClick={onPrintAndSave}
              disabled={printing || checkVoided || totals?.taxMeta?.isReady === false}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-60"
            >
              <Printer size={16} />
              {printing ? 'Preparing...' : checkVoided ? 'Voided check' : confirmationPending ? 'Retry Save and Print' : 'Print'}
            </button>

            <button
              onClick={onClose}
              disabled={printing || confirmationPending}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:border-red-500"
            >
              <X size={16} />
              Close
            </button>
          </div>
        </div>

        {totals?.taxMeta?.isReady === false && <p role="alert" className="border-b border-amber-500/30 bg-amber-500/10 px-5 py-3 text-sm text-amber-200">PA payroll calculation needs review: {(totals.taxMeta.errors || []).join(' ')}</p>}
        {totals?.taxMeta?.warnings?.length > 0 && <div role="status" className="border-b border-amber-500/30 bg-amber-500/10 px-5 py-3 text-sm text-amber-200"><p className="font-semibold">PA tax details need review</p><p>{totals.taxMeta.recorded ? 'These notes belong to the original payment. Its saved amounts are preserved.' : 'Payroll uses the currently configured rates. Saving and printing remain available.'}</p><p className="mt-1">{totals.taxMeta.warnings.join(' ')}</p></div>}
        {error && <p role="alert" className="border-b border-red-500/30 bg-red-500/10 px-5 py-3 text-sm text-red-200">{error}</p>}

        <div className="flex-1 overflow-auto bg-white p-0">
          <div className="payroll-print-host mx-auto w-fit bg-white">
            {checkNumber ? (
              <PayrollCheck
                employee={employee}
                fullName={fullName}
                totals={totals}
                periodStart={periodStart}
                periodEnd={periodEnd}
                checkNumber={checkNumber}
                payDate={payDate}
                checkAmount={checkAmount}
              />
            ) : (
              <div
                className="flex items-center justify-center bg-white text-black"
                style={{
                  width: '215.9mm',
                  height: '279.4mm',
                  minWidth: '215.9mm',
                  minHeight: '279.4mm',
                }}
              >
                <div className="max-w-md rounded-xl border border-slate-300 p-6 text-center">
                  <div className="text-2xl font-bold">Check number pending</div>
                  <div className="mt-3 text-sm text-slate-700">
                    The check number must be created by the database before preview opens.
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function ActiveEmployeeDetailsPage() {
  const { id } = useParams()
  const { role } = useAuth()
  const { flags, loading: flagsLoading } = useEmployeeFeatureFlags()
  const defaultPayrollPeriod = getPayrollWeekRange('last')

  const [employee, setEmployee] = useState(null)
  const money = value => formatMoney(value, isPennsylvaniaEmployee(employee) || totals.taxMeta?.jurisdiction === 'PA')
  const [terminationOpen, setTerminationOpen] = useState(false)
  const archiveReadOnly = employee?.active !== true
  const [taxProfile, setTaxProfile] = useState(null)
  const [logs, setLogs] = useState([])
  const [payments, setPayments] = useState([])
  const [paymentsOpen, setPaymentsOpen] = useState(false)
  const [printModalOpen, setPrintModalOpen] = useState(false)
  const [printCheckId, setPrintCheckId] = useState(null)
  const [printCheckNumber, setPrintCheckNumber] = useState(null)
  const [printCheckStatus, setPrintCheckStatus] = useState(null)
  const [confirmedPaPrintTotals, setConfirmedPaPrintTotals] = useState(null)
  const [printPayDate, setPrintPayDate] = useState(() => getPayrollPaymentDate(new Date()))
  const [printCheckAmount, setPrintCheckAmount] = useState('')
  const [printAmountEdited, setPrintAmountEdited] = useState(false)
  const pendingPrintedPayment = useRef(null)
  const recordedNjPrintRow = useRef(null)
  const [printConfirmationPending, setPrintConfirmationPending] = useState(false)
  const [editEmployeeOpen, setEditEmployeeOpen] = useState(false)
  const [editEmployeeForm, setEditEmployeeForm] = useState(() => buildEmployeeEditForm())
  const transfer = useEmployeePlantTransfer({
    open: editEmployeeOpen,
    allowed: role === 'admin',
    form: editEmployeeForm,
    setForm: setEditEmployeeForm,
  })
  const [editEmployeeW4Open, setEditEmployeeW4Open] = useState(false)
  const [savingEmployee, setSavingEmployee] = useState(false)

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [paying, setPaying] = useState(false)
  const [refreshingPayments, setRefreshingPayments] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const [periodMode, setPeriodMode] = useState('last')
  const [periodStart, setPeriodStart] = useState(defaultPayrollPeriod.start)
  const [periodEnd, setPeriodEnd] = useState(defaultPayrollPeriod.end)
  const [periodStartDisplay, setPeriodStartDisplay] = useState(formatDateInputUS(defaultPayrollPeriod.start))
  const [periodEndDisplay, setPeriodEndDisplay] = useState(formatDateInputUS(defaultPayrollPeriod.end))
  const periodStartPickerRef = useRef(null)
  const periodEndPickerRef = useRef(null)

  const [employeeTax, setEmployeeTax] = useState('0')
  const [rent, setRent] = useState('0')
  const [electric, setElectric] = useState('0')
  const [water, setWater] = useState('0')
  const [clean, setClean] = useState('0')
  const [transport, setTransport] = useState('0')

  const employeeEditInput =
    'w-full rounded-lg border border-slate-700 bg-[#0b1220] px-3 py-2 text-sm text-white outline-none transition focus:border-cyan-500 disabled:cursor-not-allowed disabled:opacity-60'

  useEffect(() => {
    loadPage()
  }, [id])

  useEffect(() => {
    loadDeductionsForPeriod()
  }, [id, periodStart, periodEnd])

  useEffect(() => {
    setPeriodStartDisplay(formatDateInputUS(periodStart))
  }, [periodStart])

  useEffect(() => {
    setPeriodEndDisplay(formatDateInputUS(periodEnd))
  }, [periodEnd])

  async function loadDeductionsForPeriod() {
    try {
      if (!id || !periodStart || !periodEnd) {
        setRent('0')
        setElectric('0')
        setWater('0')
        setClean('0')
        setTransport('0')
        return
      }

      const { data: exactData, error: exactError } = await supabase
        .from('employee_payroll_deductions')
        .select('rent,electric,water,clean,transport')
        .eq('employee_id', id)
        .eq('period_start', periodStart)
        .eq('period_end', periodEnd)
        .maybeSingle()

      if (exactError) throw exactError

      let deductions = exactData

      if (!deductions) {
        const { data: rangeData, error: rangeError } = await supabase
          .from('employee_payroll_deductions')
          .select('rent,electric,water,clean,transport')
          .eq('employee_id', id)
          .gte('period_start', periodStart)
          .lte('period_end', periodEnd)

        if (rangeError) throw rangeError

        deductions = sumDeductionRows(rangeData || [])
      }

      setRent(String(getDeductionNumber(deductions?.rent)))
      setElectric(String(getDeductionNumber(deductions?.electric)))
      setWater(String(getDeductionNumber(deductions?.water)))
      setClean(String(getDeductionNumber(deductions?.clean)))
      setTransport(String(getDeductionNumber(deductions?.transport)))
    } catch (err) {
      console.error('loadDeductionsForPeriod error:', err)
      setRent('0')
      setElectric('0')
      setWater('0')
      setClean('0')
      setTransport('0')
      setError(err.message || 'Failed to load payroll deductions')
    }
  }

  async function loadPaymentsOnly() {
    try {
      setRefreshingPayments(true)

      const paymentsData = await loadPayrollPaymentHistory(supabase, { employeeIds: [id] })
      setPayments(normalizePaymentHistory(paymentsData))
    } catch (err) {
      console.error('loadPaymentsOnly error:', err)
      setError(err.message || 'Failed to load payment history')
    } finally {
      setRefreshingPayments(false)
    }
  }

  async function loadPage() {
    try {
      setLoading(true)
      setError('')
      setSuccess('')

      const { data: employeeData, error: employeeError } = await supabase
        .from('employees')
        .select('*')
        .eq('id', id)
        .maybeSingle()

      if (employeeError) throw employeeError

      if (!employeeData) {
        setEmployee(null)
        setLogs([])
        setPayments([])
        setError('Employee not found')
        return
      }

      if (employeeData.active !== true) {
        const availability = await supabase.rpc('employee_feature_flags_status')
        if (availability.error || availability.data?.former_employees_archive_readonly !== true) {
          setEmployee(null); setLogs([]); setPayments([])
          throw Error('Former Employees archive is disabled.')
        }
      }

      setEmployee(employeeData)

      const { data: taxProfileData, error: taxProfileError } = await supabase
        .from('employee_tax_profiles')
        .select('*')
        .eq('employee_id', id)
        .maybeSingle()

      if (taxProfileError) {
        console.warn('employee_tax_profiles load skipped:', taxProfileError)
        setTaxProfile(null)
      } else {
        setTaxProfile(taxProfileData || null)
      }

      const { data: logsData, error: logsError } = await supabase
        .from('employee_work_logs')
        .select('*')
        .eq('employee_id', id)
        .or('is_deleted.is.null,is_deleted.eq.false')
        .order('work_date', { ascending: false })
        .order('created_at', { ascending: false })

      if (logsError) {
        console.error('employee_work_logs load error:', logsError)
        setLogs([])
      } else {
        const defaultLunch = normalizeDefaultLunchHours(employeeData.default_lunch_hours)
        setLogs(
          (logsData || []).map((row) => {
            const fromZkt = String(row.source || '').toLowerCase() === 'zkt'
            const manuallyEdited = row.manually_edited === true

            if (!fromZkt || manuallyEdited) return row

            return {
              ...row,
              lunch_hours: defaultLunch,
            }
          })
        )
      }

      const paymentsData = await loadPayrollPaymentHistory(supabase, { employeeIds: [id] })
      setPayments(normalizePaymentHistory(paymentsData))
    } catch (err) {
      console.error('loadPage error:', err)
      setError(err.message || 'Failed to load employee page')
    } finally {
      setLoading(false)
    }
  }

  function applyPayrollPeriod(mode) {
    setPeriodMode(mode)

    if (mode === 'custom') return

    const range = getPayrollWeekRange(mode)
    setPeriodStart(range.start)
    setPeriodEnd(range.end)
  }

  async function openEditEmployeeModal() {
    if (archiveReadOnly) return
    setError('')
    setSuccess('')
    let addressData = {}
    if (isPennsylvaniaEmployee(employee)) {
      try { addressData = await loadTaxAddress(supabase, employee.id) }
      catch { setError('Unable to load the private home address. Try opening the employee again.'); return }
    }
    setEditEmployeeForm({ ...buildEmployeeEditForm(employee || {}, taxProfile || {}), ...addressData })
    setEditEmployeeW4Open(false)
    setEditEmployeeOpen(true)
  }

  function closeEditEmployeeModal() {
    if (savingEmployee) return
    setEditEmployeeOpen(false)
  }

  function updateEditEmployeeForm(field, value) {
    setEditEmployeeForm((prev) => ({ ...prev, [field]: value }))
  }

  async function handleSaveEmployeeDetails(event) {
    if (archiveReadOnly) { event.preventDefault(); return }
    event.preventDefault()

    if (!employee?.id) return

    if (editEmployeeForm.employee_number === '' || Number.isNaN(Number(editEmployeeForm.employee_number))) {
      setError('Employee number is required')
      return
    }

    if (!String(editEmployeeForm.first_name || '').trim()) {
      setError('First name is required')
      return
    }

    if (editEmployeeForm.zkt_enabled && editEmployeeForm.zkt_user_id === '') {
      setError('ZKT user ID is required when ZKT is enabled')
      return
    }

    try {
      setSavingEmployee(true)
      setError('')
      setSuccess('')

      const firstName = String(editEmployeeForm.first_name || '').trim()
      const lastName = String(editEmployeeForm.last_name || '').trim()
      const fullEmployeeName = `${firstName} ${lastName}`.trim()
      const payType = editEmployeeForm.pay_type || 'hourly'

      const payload = {
        employee_number: employeeNumberForSave(editEmployeeForm),
        first_name: firstName,
        last_name: lastName || null,
        phone: String(editEmployeeForm.phone || '').trim() || null,
        email: String(editEmployeeForm.email || '').trim() || null,
        position: String(editEmployeeForm.position || '').trim() || 'worker',
        pay_type: payType,
        hourly_rate:
          payType === 'hourly' && editEmployeeForm.hourly_rate !== ''
            ? Number(editEmployeeForm.hourly_rate)
            : null,
        monthly_salary:
          (payType === 'monthly' || payType === 'one_time') &&
          editEmployeeForm.monthly_salary !== ''
            ? Number(editEmployeeForm.monthly_salary)
            : null,
        overtime_enabled: editEmployeeForm.overtime_enabled === true,
        downtime_enabled: editEmployeeForm.downtime_enabled !== false,
        default_lunch_hours: normalizeDefaultLunchHours(editEmployeeForm.default_lunch_hours),
        plant_location: normalizePlantLocation(editEmployeeForm.plant_location),
        shift_type: normalizeShiftType(editEmployeeForm.shift_type),
        active: editEmployeeForm.active === true,
        exclude_from_payroll_report: editEmployeeForm.exclude_from_payroll_report === true,
        hire_date: editEmployeeForm.hire_date || null,
        employer_form: editEmployeeForm.employer_form || null,
        company_id:
          editEmployeeForm.employer_form === 'Other'
            ? editEmployeeForm.company_id || null
            : null,
        company_name:
          editEmployeeForm.employer_form === 'Other'
            ? String(editEmployeeForm.company_name || '').trim() || null
            : null,
        zkt_enabled: editEmployeeForm.zkt_enabled !== false,
        zkt_user_id:
          editEmployeeForm.zkt_user_id !== ''
            ? Number(editEmployeeForm.zkt_user_id)
            : Number(editEmployeeForm.employee_number),
        zkt_name: String(editEmployeeForm.zkt_name || '').trim() || fullEmployeeName.slice(0, 24),
        zkt_password: String(editEmployeeForm.zkt_password || '').trim() || null,
        zkt_card_number:
          editEmployeeForm.zkt_card_number !== ''
            ? Number(editEmployeeForm.zkt_card_number)
            : null,
        zkt_privilege:
          editEmployeeForm.zkt_privilege !== ''
            ? Number(editEmployeeForm.zkt_privilege)
            : 0,
      }

      const data = await saveEmployeeEdit(supabase, editEmployeeForm, payload)

      const addressVersion = isPennsylvaniaEmployee(editEmployeeForm) ? await saveTaxAddress(supabase, employee.id, editEmployeeForm) : null
      const taxPayload = buildTaxProfilePayload(editEmployeeForm, employee.id, addressVersion)
      const { data: savedTaxProfile, error: taxProfileError } = await supabase
        .from('employee_tax_profiles')
        .upsert(taxPayload, {
          onConflict: 'employee_id',
        })
        .select('*')
        .single()

      if (taxProfileError && !transfer.active) throw taxProfileError

      setEmployee((prev) => ({ ...(prev || {}), ...(data || payload) }))
      if (taxProfileError) {
        setError(`Employee transfer saved. Tax details could not be saved: ${taxProfileError.message}`)
      } else {
        setTaxProfile(savedTaxProfile || taxPayload)
      }
      setEditEmployeeOpen(false)
      setSuccess(transfer.active ? employeeTransferNotice(data) : 'Employee details saved')
    } catch (err) {
      console.error('handleSaveEmployeeDetails error:', err)
      setError(err.message || 'Failed to save employee details')
    } finally {
      setSavingEmployee(false)
    }
  }

  function updatePeriodDateInput(field, displayValue) {
    const parsedDate = parseUSDateInput(displayValue)

    setPeriodMode('custom')

    if (field === 'start') {
      setPeriodStartDisplay(displayValue)
      if (parsedDate) setPeriodStart(parsedDate)
      return
    }

    setPeriodEndDisplay(displayValue)
    if (parsedDate) setPeriodEnd(parsedDate)
  }

  function finishPeriodDateInput(field) {
    const displayValue = field === 'start' ? periodStartDisplay : periodEndDisplay
    const currentValue = field === 'start' ? periodStart : periodEnd
    const setDisplayValue = field === 'start' ? setPeriodStartDisplay : setPeriodEndDisplay
    const parsedDate = parseUSDateInput(displayValue)

    if (parsedDate) {
      if (field === 'start') setPeriodStart(parsedDate)
      else setPeriodEnd(parsedDate)
      setDisplayValue(formatDateInputUS(parsedDate))
      return
    }

    setDisplayValue(formatDateInputUS(currentValue))
  }

  function updatePeriodDateFromPicker(field, value) {
    if (!value) return

    setPeriodMode('custom')

    if (field === 'start') {
      setPeriodStart(value)
      setPeriodStartDisplay(formatDateInputUS(value))
      return
    }

    setPeriodEnd(value)
    setPeriodEndDisplay(formatDateInputUS(value))
  }

  function openPeriodDatePicker(ref) {
    const picker = ref.current
    if (!picker) return

    if (typeof picker.showPicker === 'function') {
      picker.showPicker()
      return
    }

    picker.focus()
    picker.click()
  }

  function addRow() {
    if (archiveReadOnly) return
    setLogs((prev) => [
      buildEmptyRow(
        employee?.default_lunch_hours
      ),
      ...prev,
    ])
  }

  function buildDraftRowForDate(rowId) {
    const dateStr = String(rowId || '').startsWith('empty-')
      ? String(rowId).replace('empty-', '')
      : toLocalDateString(new Date())

    return {
      id: rowId,
      work_date: dateStr,
      time_in: '',
      time_out: '',
      lunch_hours: '',
      downtime_hours: employee?.downtime_enabled === false ? '0' : '',
      reg_hours: '0',
      labor_amount: '0',
      manual_time_in: false,
      manual_time_out: false,
      manually_edited: false,
      is_deleted: false,
      is_empty: true,
      is_dirty: false,
    }
  }

  function ensureEditableLogsRow(prev, rowId) {
    if (!String(rowId || '').startsWith('empty-')) return prev

    const exists = prev.some((row) => row.id === rowId)
    if (exists) return prev

    return [buildDraftRowForDate(rowId), ...prev]
  }

  function updateRowValue(rowId, field, value) {
    setLogs((prev) => {
      const editableLogs = ensureEditableLogsRow(prev, rowId)

      return editableLogs.map((row) => {
        if (row.id !== rowId) return row

        const nextRow = { ...row, [field]: value, is_dirty: true }

        if (
          field === 'lunch_hours' ||
          field === 'downtime_hours' ||
          field === 'reg_hours' ||
          field === 'labor_amount'
        ) {
          nextRow.manually_edited = true
          nextRow.is_empty = false
        }

        if (field === 'downtime_hours') {
          nextRow.source = 'manual_downtime'
        } else if (employee?.downtime_enabled === false) {
          nextRow.downtime_hours = '0'
        }

        if (
          field === 'time_in' ||
          field === 'time_out' ||
          field === 'lunch_hours' ||
          field === 'downtime_hours'
        ) {
          const computedHours = calcDayHours(
            nextRow.time_in,
            nextRow.time_out,
            nextRow.lunch_hours,
            employee?.downtime_enabled === false ? 0 : nextRow.downtime_hours
          )

          nextRow.reg_hours = String(computedHours)

          if (employee?.pay_type === 'hourly') {
            const hourlyRate = Number(employee?.hourly_rate || 0)
            nextRow.labor_amount = String(round2(computedHours * hourlyRate))
          }
        }

        if (field === 'reg_hours' && employee?.pay_type === 'hourly') {
          const hourlyRate = Number(employee?.hourly_rate || 0)
          const reg = roundHoursToNearestQuarter(value)
          nextRow.reg_hours = String(reg)
          nextRow.labor_amount = String(round2(reg * hourlyRate))
        }

        return nextRow
      })
    })
  }

  function updateUsDateInput(rowId, displayValue) {
    const parsedDate = parseUSDateInput(displayValue)

    setLogs((prev) => {
      const editableLogs = ensureEditableLogsRow(prev, rowId)

      return editableLogs.map((row) => {
        if (row.id !== rowId) return row

        return {
          ...row,
          work_date_display: displayValue,
          work_date: parsedDate || row.work_date,
          manually_edited: true,
          is_empty: false,
          is_dirty: true,
        }
      })
    })
  }

  function finishUsDateInput(rowId) {
    setLogs((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row

        return {
          ...row,
          work_date_display: undefined,
        }
      })
    )
  }

  function updateUsTimeInput(rowId, field, displayField, displayValue) {
    const parsedTime = parseUSTimeInput(displayValue)

    setLogs((prev) => {
      const editableLogs = ensureEditableLogsRow(prev, rowId)

      return editableLogs.map((row) => {
        if (row.id !== rowId) return row

        const nextRow = {
          ...row,
          [displayField]: displayValue,
        }

        if (parsedTime) {
          nextRow[field] = parsedTime
          nextRow.is_dirty = true
          nextRow.is_empty = false

          if (nextRow.lunch_hours === '' || nextRow.lunch_hours === null || nextRow.lunch_hours === undefined) {
            nextRow.lunch_hours = String(normalizeDefaultLunchHours(employee?.default_lunch_hours))
          }

          nextRow.source = 'manual'
          nextRow.downtime_hours = String(
            getAutomaticDowntimeHours(
              field === 'time_in' ? parsedTime : nextRow.time_in,
              field === 'time_out' ? parsedTime : nextRow.time_out,
              employee?.downtime_enabled !== false
            )
          )

          if (field === 'time_in') {
            nextRow.manual_time_in = true
            nextRow.manually_edited = true
          }

          if (field === 'time_out') {
            nextRow.manual_time_out = true
            nextRow.manually_edited = true
          }

          const computedHours = calcDayHours(
            field === 'time_in' ? parsedTime : nextRow.time_in,
            field === 'time_out' ? parsedTime : nextRow.time_out,
            nextRow.lunch_hours,
            employee?.downtime_enabled === false ? 0 : nextRow.downtime_hours
          )

          nextRow.reg_hours = String(computedHours)

          if (employee?.pay_type === 'hourly') {
            const hourlyRate = Number(employee?.hourly_rate || 0)
            nextRow.labor_amount = String(round2(computedHours * hourlyRate))
          }
        }

        return nextRow
      })
    })
  }

  function finishUsTimeInput(rowId, displayField) {
    setLogs((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row

        return {
          ...row,
          [displayField]: undefined,
        }
      })
    )
  }

  function buildWorkLogPayload(row) {
    const hasAnyTime = rowHasAnyTime(row)
    const hasManualDowntimeOverride =
      String(row?.source || '').toLowerCase() === 'manual_downtime'

    return {
      employee_id: id,
      work_date: row.work_date,
      time_in: row.time_in || null,
      time_out: row.time_out || null,
      lunch_hours: hasAnyTime ? Number(row.lunch_hours || 0) : 0,
      downtime_hours: hasAnyTime
        ? employee?.downtime_enabled === false
          ? 0
          : hasManualDowntimeOverride
            ? Number(row.downtime_hours || 0)
            : getAutomaticDowntimeHours(row.time_in, row.time_out, true)
        : 0,
      reg_hours: hasAnyTime ? Number(row.reg_hours || 0) : 0,
      labor_amount: hasAnyTime ? Number(row.labor_amount || 0) : 0,
      source: hasManualDowntimeOverride ? 'manual_downtime' : 'manual',
      manually_edited:
        row.manually_edited === true ||
        row.manual_time_in === true ||
        row.manual_time_out === true,
      manual_time_in: row.manual_time_in === true,
      manual_time_out: row.manual_time_out === true,
      is_deleted: false,
      updated_at: new Date().toISOString(),
    }
  }

  function isRowChanged(row) {
    const rowId = String(row?.id || '')
    return (
      row?.is_dirty === true ||
      rowId.startsWith('new-') ||
      (rowId.startsWith('empty-') && row?.is_empty !== true)
    )
  }

  function buildDeductionsPayload() {
    if (!periodStart || !periodEnd) {
      throw new Error('Payroll period is required to save deductions')
    }

    return {
      employee_id: id,
      period_start: periodStart,
      period_end: periodEnd,
      rent: getDeductionNumber(rent),
      electric: getDeductionNumber(electric),
      water: getDeductionNumber(water),
      clean: getDeductionNumber(clean),
      transport: getDeductionNumber(transport),
      updated_at: new Date().toISOString(),
    }
  }

  async function saveChangedRows() {
    if (archiveReadOnly) return
    try {
      setSaving(true)
      setError('')
      setSuccess('')

      const rowsToSave = logs.filter((row) => {
        if (!row?.work_date) return false
        if (row?.is_deleted === true) return false
        if (!isRowChanged(row)) return false
        if (!rowHasWorkData(row)) return false
        if (periodStart && row.work_date < periodStart) return false
        if (periodEnd && row.work_date > periodEnd) return false
        return true
      })

      for (const row of rowsToSave) {
        if (!row.work_date) {
          throw new Error('Date is required')
        }

        const payload = buildWorkLogPayload(row)

        if (String(row.id).startsWith('new-') || String(row.id).startsWith('empty-')) {
          const { error } = await supabase
            .from('employee_work_logs')
            .insert(payload)

          if (error) throw error
        } else {
          const { error } = await supabase
            .from('employee_work_logs')
            .update(payload)
            .eq('id', row.id)

          if (error) throw error
        }
      }

      const deductionsPayload = buildDeductionsPayload()

      const { error: deductionsError } = await supabase
        .from('employee_payroll_deductions')
        .upsert(deductionsPayload, {
          onConflict: 'employee_id,period_start,period_end',
        })

      if (deductionsError) throw deductionsError

      setSuccess(
        `${rowsToSave.length} changed work row${rowsToSave.length === 1 ? '' : 's'} saved. ` +
          `Deductions saved for selected payroll period.`
      )

      await Promise.all([loadPage(), loadDeductionsForPeriod()])
    } catch (err) {
      console.error('saveChangedRows error:', err)
      setError(err.message || 'Failed to save changed rows')
    } finally {
      setSaving(false)
    }
  }

  async function deleteRow(row) {
    if (archiveReadOnly) return
    try {
      setError('')
      setSuccess('')

      if (String(row.id).startsWith('new-') || String(row.id).startsWith('empty-')) {
        setLogs((prev) => prev.filter((item) => item.id !== row.id))
        return
      }

      const ok = window.confirm('Delete this work row?')
      if (!ok) return

      const { error } = await supabase
        .from('employee_work_logs')
        .delete()
        .eq('id', row.id)

      if (error) throw error

      setSuccess('Row deleted')
      await loadPage()
    } catch (err) {
      console.error('deleteRow error:', err)
      setError(err.message || 'Failed to delete row')
    }
  }

  async function rebuildRowFromZkt(row) {
    if (archiveReadOnly) return
    try {
      setError('')
      setSuccess('')

      if (!row.work_date) {
        setError('Date is required')
        return
      }

      const ok = window.confirm('Delete this row and rebuild it from ZKT punches?')
      if (!ok) return

      const { error } = await supabase.rpc('rebuild_employee_work_log_day_from_zkt', {
        p_employee_id: id,
        p_work_date: row.work_date,
      })

      if (error) throw error

      const { error: lunchError } = await supabase
        .from('employee_work_logs')
        .update({
          lunch_hours: normalizeDefaultLunchHours(employee?.default_lunch_hours),
        })
        .eq('employee_id', id)
        .eq('work_date', row.work_date)
        .eq('source', 'zkt')
        .or('manually_edited.is.null,manually_edited.eq.false')

      if (lunchError) throw lunchError

      setSuccess('Row rebuilt from ZKT')
      await loadPage()
    } catch (err) {
      console.error('rebuildRowFromZkt error:', err)
      setError(err.message || 'Failed to rebuild row from ZKT')
    }
  }

  const filteredLogs = useMemo(() => {
    return logs.filter((row) => {
      if (!row.work_date) return true
      if (periodStart && row.work_date < periodStart) return false
      if (periodEnd && row.work_date > periodEnd) return false
      return true
    })
  }, [logs, periodStart, periodEnd])

  const totals = useMemo(() => {
    const roundPayrollMoney = isPennsylvaniaEmployee(employee) ? round2 : roundDollar
    const sorted = [...filteredLogs].sort((a, b) =>
      String(a.work_date || '').localeCompare(String(b.work_date || ''))
    )

    const recalculated = sorted.map((row) =>
      normalizePayrollRow(row, employee)
    )

    const payrollTotals = calculatePayrollTotals(recalculated, employee)

    const weeksCount = getWeeksInSelectedPeriod(periodStart, periodEnd)

    const rentNum = roundPayrollMoney(rent)
    const electricNum = roundPayrollMoney(electric)
    const waterNum = roundPayrollMoney(water)
    const cleanNum = roundPayrollMoney(clean)
    const transportNum = roundPayrollMoney(transport)

    const employeeDeductions = roundPayrollMoney(
      rentNum + electricNum + waterNum + cleanNum + transportNum
    )

    const {
      priorYtdGross,
      priorYtdEmployeeTaxes,
      priorYtdDeductions,
      priorYtdDeductionBreakdown,
      priorYtdNetPay,
      referencePayment,
      paymentDate,
      priorPayments,
    } = getPayrollYtdTotals(payments, {
      employeeId: id,
      periodStart,
      periodEnd,
      paymentDate: printModalOpen && printCheckStatus === 'draft' ? printPayDate : undefined,
    })

    const payrollTaxTotals = calculatePaystubDetails({
      employee,
      taxProfile,
      logs: recalculated,
      deductions: {
        rent: rentNum,
        electric: electricNum,
        water: waterNum,
        clean: cleanNum,
        transport: transportNum,
      },
      periodStart,
      periodEnd,
      priorYtdGross,
      priorYtdEmployeeTaxes,
      priorYtdDeductions,
      priorYtdDeductionBreakdown,
      priorYtdNetPay,
      paymentDate,
      priorPayments,
      recordedPayment: printModalOpen && printCheckStatus === 'draft' ? null : referencePayment,
    })

    const employeeTaxNum = Number(payrollTaxTotals.totalEmployeeTaxes || 0)
    const mainTax = 0
    const overtimeTax = 0

    const totalDeductions = roundPayrollMoney(
      employeeTaxNum + employeeDeductions
    )

    const netPay = roundPayrollMoney(Number(payrollTaxTotals.netPay || 0))

    return {
      filteredForView: recalculated.sort((a, b) =>
        String(b.work_date || '').localeCompare(String(a.work_date || ''))
      ),
      weeksCount,
      ...payrollTotals,
      employeeTaxNum,
      mainTax,
      overtimeTax,
      employeeTaxes: payrollTaxTotals.employeeTaxes || [],
      ytdEmployeeTaxes: payrollTaxTotals.ytdEmployeeTaxes || employeeTaxNum,
      ytdNetPay: payrollTaxTotals.ytdNetPay || netPay,
      taxableHours: payrollTotals.mainHours,
      taxableLabor: payrollTotals.mainLabor,
      rentNum,
      electricNum,
      waterNum,
      cleanNum,
      transportNum,
      ytdRent: payrollTaxTotals.deductions?.ytdRent || rentNum,
      ytdElectric: payrollTaxTotals.deductions?.ytdElectric || electricNum,
      ytdWater: payrollTaxTotals.deductions?.ytdWater || waterNum,
      ytdClean: payrollTaxTotals.deductions?.ytdClean || cleanNum,
      ytdTransport: payrollTaxTotals.deductions?.ytdTransport || transportNum,
      employeeDeductions,
      totalDeductions,
      netPay,
      ...paPayrollCheckFields(payrollTaxTotals),
    }
  }, [filteredLogs, employee, taxProfile, rent, electric, water, clean, transport, periodStart, periodEnd, payments, id, printModalOpen, printPayDate, printCheckStatus])

  useEffect(() => {
    if (printModalOpen && printCheckStatus === 'draft' && !printConfirmationPending && !printAmountEdited) {
      setPrintCheckAmount(String(Number(totals.netPay || 0).toFixed(2)))
    }
  }, [printModalOpen, printCheckStatus, printConfirmationPending, printAmountEdited, totals.netPay])

  useEffect(() => {
    setEmployeeTax(String(totals.employeeTaxNum || 0))
  }, [totals.employeeTaxNum])

  const paymentStats = useMemo(() => {
    const totalPaid = payments.reduce((sum, row) => sum + Number(row.net_pay || 0), 0)
    const totalLaborPaid = payments.reduce(
      (sum, row) => sum + Number(row.total_labor || 0),
      0
    )

    return {
      count: payments.length,
      totalPaid,
      totalLaborPaid,
    }
  }, [payments])

  const fullName =
    [employee?.first_name, employee?.last_name].filter(Boolean).join(' ') || '—'

  async function handleOpenPrintModal() {
    if (archiveReadOnly) return
    if (pendingPrintedPayment.current) {
      setError('Finish saving the confirmed payment by pressing Retry Save and Print.')
      return
    }
    try {
      setPaying(true)
      setError('')
      setSuccess('')
      setPrintCheckId(null)
      setPrintCheckNumber(null)
      setPrintCheckStatus(null)
      setConfirmedPaPrintTotals(null)
      setPrintConfirmationPending(false)
      recordedNjPrintRow.current = null
      setPrintAmountEdited(false)
      setPrintPayDate(getPayrollPaymentDate(new Date()))
      setPrintCheckAmount(String(Number(totals.netPay || 0).toFixed(2)))

      assertPaPayrollReady(totals)
      if (totals.taxMeta?.recorded) {
        const savedCheck = await findRecordedPaCheck(supabase, id, periodStart, periodEnd, totals)
        flushSync(() => {
          setPrintCheckId(savedCheck.id)
          setPrintCheckNumber(savedCheck.check_number)
          setPrintCheckStatus('printed')
          setConfirmedPaPrintTotals(totals)
          setPrintPayDate(totals.taxMeta.paymentDate)
          setPrintCheckAmount(String(Number(totals.netPay).toFixed(2)))
          setPrintModalOpen(true)
        })
        setSuccess(`Reprinting saved check #${savedCheck.check_number}.`)
        return
      }

      // Reopening an issued NJ check must use the saved period's number and
      // amounts instead of issuing another draft. Grouped company checks need
      // their complete member list, which is supplied by the dashboard flow.
      const groupedCompanyEmployee = employee?.employer_form === 'Other' &&
        (employee.company_id || employee.company_name)
      if (totals.taxMeta?.jurisdiction !== 'PA' && !groupedCompanyEmployee) {
        const [savedRow] = await hydrateSavedPayrollRows(supabase, {
          startText:periodStart, endText:periodEnd,
        }, [{ employee, fullName, checkTotals:totals, paymentDate:getPayrollPaymentDate(new Date()) }], payments)
        const savedCheck = savedRow.recordedCheck
        if (savedCheck) {
          recordedNjPrintRow.current = savedRow
          flushSync(() => {
            setPrintCheckId(savedCheck.id)
            setPrintCheckNumber(savedCheck.check_number)
            setPrintCheckStatus('printed')
            setConfirmedPaPrintTotals(savedRow.checkTotals)
            setPrintPayDate(savedRow.paymentDate)
            setPrintCheckAmount(String(Number(savedCheck.net_pay).toFixed(2)))
            setPrintModalOpen(true)
          })
          setSuccess(`Reprinting saved check #${savedCheck.check_number}.`)
          return
        }
      }

      const netPay = Number(totals.netPay || 0)

      if (netPay <= 0) {
        setError('Net pay must be greater than 0')
        return
      }

      await assertNewPaPaymentPeriod(supabase, id, periodStart, periodEnd, totals)

      const { data: createdCheck, error: checkError } = await supabase.rpc(
        'create_payroll_check',
        {
          p_employee_id: id,
          p_pay_period_start: periodStart,
          p_pay_period_end: periodEnd,
          p_regular_hours: Number(totals.mainHours || 0),
          p_overtime_hours: Number(totals.overtimeHours || 0),
          p_regular_labor: Number(totals.mainLabor || 0),
          p_overtime_labor: Number(totals.overtimeLabor || 0),
          p_gross_pay: Number(totals.totalLabor || 0),
          p_employee_tax: Number(totals.employeeTaxNum || 0),
          p_rent: Number(totals.rentNum || 0),
          p_electric: Number(totals.electricNum || 0),
          p_water: Number(totals.waterNum || 0),
          p_clean: Number(totals.cleanNum || 0),
          p_transport: Number(totals.transportNum || 0),
          p_net_pay: netPay,
        }
      )

      if (checkError) throw checkError
      if (!createdCheck?.id) throw new Error('Check record was not created')
      if (!createdCheck?.check_number) throw new Error('Check number was not created')

      const payDateSource =
        createdCheck.printed_at || createdCheck.created_at || new Date().toISOString()
      const payDate = getPayrollPaymentDate(payDateSource)

      flushSync(() => {
        setPrintCheckId(createdCheck.id)
        setPrintCheckNumber(createdCheck.check_number)
        setPrintCheckStatus(createdCheck.status || 'draft')
        setPrintPayDate(payDate)
        setPrintCheckAmount(String(Number(createdCheck.net_pay ?? netPay).toFixed(2)))
        setEmployee((prev) =>
          prev
            ? {
                ...prev,
                last_payment_date: payDate,
                last_payment_amount: createdCheck.net_pay ?? netPay,
                last_check_number: createdCheck.check_number,
              }
            : prev
        )
        setPrintModalOpen(true)
      })

      setSuccess(`Draft check #${createdCheck.check_number} created. Print to confirm, or close to void.`)
    } catch (err) {
      console.error('handleOpenPrintModal error:', err)
      setError(err.message || 'Failed to create check')
    } finally {
      setPaying(false)
    }
  }

  async function handleClosePrintModal() {
    if (pendingPrintedPayment.current) {
      setError('Finish saving the confirmed payment by pressing Retry Save and Print before closing.')
      return
    }
    try {
      setError('')

      if (printCheckId && printCheckStatus === 'draft') {
        const { error: voidError } = await supabase.rpc('void_payroll_check', {
          p_check_id: printCheckId,
        })

        if (voidError) throw voidError
        setSuccess(`Draft check #${printCheckNumber} voided`)
      }
    } catch (err) {
      console.error('handleClosePrintModal error:', err)
      setError(err.message || 'Failed to void draft check')
    } finally {
      setPrintModalOpen(false)
      setPrintCheckId(null)
      setPrintCheckNumber(null)
      setPrintCheckStatus(null)
      setPrintCheckAmount('')
      setConfirmedPaPrintTotals(null)
      recordedNjPrintRow.current = null
    }
  }

  async function handleSaveAndPrint() {
    if (archiveReadOnly) return
    try {
      setPaying(true)
      setError('')

      if (!printCheckId || !printCheckNumber) {
        setError('Check number was not created')
        return
      }

      let confirmation = pendingPrintedPayment.current
      const retryingUncertainConfirmation = Boolean(confirmation && !confirmation.confirmed)
      if (printCheckStatus === 'printed' && !confirmation) {
        if (recordedNjPrintRow.current) {
          await revalidateRecordedPayrollRow(supabase, {
            startText:periodStart, endText:periodEnd,
          }, recordedNjPrintRow.current)
        }
        if (document?.fonts?.ready) await document.fonts.ready
        await waitForNextPaint()
        window.print()
        return
      }

      if (!confirmation) {
        const paymentDate = getPayrollPaymentDate(printPayDate)
        const paidAt = getPayrollPaymentTimestamp(paymentDate)
        if (!paidAt) throw new Error('Choose a valid payment date')

        const printedAmount = Number(printCheckAmount || totals.netPay || 0)
        if (!Number.isFinite(printedAmount) || printedAmount < 0) {
          throw new Error('Enter a valid check amount')
        }
        assertPaCheckAmount(totals, printedAmount)
        await assertNewPaPaymentPeriod(supabase, id, periodStart, periodEnd, totals)

        // The payment date can be changed after the draft was created. Refresh
        // that draft with the preview's date-based YTD before confirming it.
        const draftValues = {
          regular_hours: Number(totals.mainHours || 0),
          overtime_hours: Number(totals.overtimeHours || 0),
          regular_labor: Number(totals.mainLabor || 0),
          overtime_labor: Number(totals.overtimeLabor || 0),
          gross_pay: Number(totals.totalLabor || 0),
          employee_tax: Number(totals.employeeTaxNum || 0),
          rent: Number(totals.rentNum || 0),
          electric: Number(totals.electricNum || 0),
          water: Number(totals.waterNum || 0),
          clean: Number(totals.cleanNum || 0),
          transport: Number(totals.transportNum || 0),
          net_pay: printedAmount,
          ...(totals.taxSnapshot ? { tax_snapshot: totals.taxSnapshot } : {}),
        }
        const { data: updatedDraft, error: updateDraftError } = await supabase
          .from('payroll_checks')
          .update(draftValues)
          .eq('id', printCheckId)
          .eq('employee_id', id)
          .eq('status', 'draft')
          .select('id')
          .maybeSingle()

        if (updateDraftError) throw updateDraftError
        if (!updatedDraft) throw new Error('This draft check is no longer available. Reopen the print preview.')

        const payload = {
          employee_id: id,
          period_start: periodStart,
          period_end: periodEnd,
          total_labor: Number(totals.totalLabor || 0),
          employee_tax: Number(totals.employeeTaxNum || 0),
          rent: Number(totals.rentNum || 0),
          electric: Number(totals.electricNum || 0),
          water: Number(totals.waterNum || 0),
          clean: Number(totals.cleanNum || 0),
          transport: Number(totals.transportNum || 0),
          net_pay: printedAmount,
          paid_at: paidAt,
          ...(totals.taxSnapshot ? { tax_snapshot: totals.taxSnapshot } : {}),
        }

        // Freeze the attempt BEFORE calling the confirmation RPC: its database
        // transaction may commit even when the response is lost in transit.
        confirmation = {
          checkId: printCheckId,
          checkNumber: printCheckNumber,
          paymentDate,
          payload: Object.freeze(payload),
          draftValues: Object.freeze(draftValues),
          paPrintTotals: totals.taxMeta?.jurisdiction === 'PA' ? JSON.parse(JSON.stringify(totals)) : null,
          confirmed: false,
        }
        pendingPrintedPayment.current = confirmation
        setPrintConfirmationPending(true)
      }

      if (confirmation.checkId !== printCheckId) throw new Error('Confirmed payment does not match this check')

      if (retryingUncertainConfirmation) {
        const { data: existingCheck, error: existingCheckError } = await supabase
          .from('payroll_checks')
          .select('id,employee_id,pay_period_start,pay_period_end,status,voided_at,regular_hours,overtime_hours,regular_labor,overtime_labor,gross_pay,employee_tax,rent,electric,water,clean,transport,net_pay,tax_snapshot')
          .eq('id', confirmation.checkId)
          .eq('employee_id', confirmation.payload.employee_id)
          .maybeSingle()

        if (existingCheckError) throw existingCheckError
        if (existingCheck?.voided_at || ['void', 'voided'].includes(existingCheck?.status)) {
          pendingPrintedPayment.current = null
          setPrintConfirmationPending(false)
          setPrintCheckStatus(existingCheck.status || 'voided')
          throw new Error('This check was voided. Close the preview and create a new check.')
        }

        const matchesAttempt = existingCheck &&
          existingCheck.pay_period_start === confirmation.payload.period_start &&
          existingCheck.pay_period_end === confirmation.payload.period_end &&
          Object.entries(confirmation.draftValues).every(([key, value]) =>
            Object.hasOwn(existingCheck, key) &&
            (key === 'tax_snapshot' ? samePayrollSnapshot(existingCheck[key], value) :
              Number.isFinite(Number(existingCheck[key])) &&
              Math.abs(Number(existingCheck[key]) - value) < 0.000001)
          )
        if (!matchesAttempt || !['draft', 'printed'].includes(existingCheck.status)) {
          const reviewError = new Error('Check values or status changed after confirmation was attempted. Verify this check before continuing.')
          reviewError.name = 'PayrollCheckRecoveryError'
          throw reviewError
        }
        confirmation.confirmed = existingCheck.status === 'printed'
      }

      if (!confirmation.confirmed) {
        const { data: printedCheck, error: printedError } = await supabase.rpc(
          'mark_payroll_check_printed',
          { p_check_id: confirmation.checkId }
        )
        if (printedError) throw printedError
        if (printedCheck?.id !== confirmation.checkId) throw new Error('Check confirmation was not returned')
        confirmation.confirmed = true
      }

      await saveEmployeePayment(supabase, confirmation.payload)
      pendingPrintedPayment.current = null

      flushSync(() => {
        setPrintConfirmationPending(false)
        setPrintCheckStatus('printed')
        setConfirmedPaPrintTotals(confirmation.paPrintTotals)
        setPrintPayDate(confirmation.paymentDate)
        setPrintCheckAmount(String(Number(confirmation.payload.net_pay || 0).toFixed(2)))
      })

      await loadPaymentsOnly()
      setSuccess(`Check #${confirmation.checkNumber} marked as printed`)

      if (document?.fonts?.ready) {
        await document.fonts.ready
      }

      await waitForNextPaint()
      window.print()
    } catch (err) {
      console.error('handleSaveAndPrint error:', err)
      setError(err.name === 'PayrollCheckRecoveryError'
        ? err.message
        : pendingPrintedPayment.current
          ? pendingPrintedPayment.current.confirmed
            ? 'Check confirmed, but payment history was not saved. Press Retry Save and Print to finish.'
            : 'Check confirmation could not be verified. Press Retry Save and Print to check its status and finish.'
          : err.message || 'Failed to print check')
    } finally {
      setPaying(false)
    }
  }

  const displayLogs = useMemo(() => {
    // Work-log editing keeps live row IDs; printed checks use the saved snapshot.
    const editableRows = totals.taxMeta?.recorded
      ? filteredLogs.map(row => normalizePayrollRow(row, employee))
      : totals.filteredForView || []
    if (!periodStart) return editableRows

    const map = {}

    ;editableRows.forEach((row) => {
      if (row.work_date) map[row.work_date] = row
    })

    const result = []
    const start = new Date(`${periodStart}T00:00:00`)
    const end = periodEnd
      ? new Date(`${periodEnd}T00:00:00`)
      : new Date(start)

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return editableRows
    }

    let current = new Date(start)

    while (current <= end) {
      const dateStr = toLocalDateString(current)

      result.push(
        map[dateStr] || {
          id: `empty-${dateStr}`,
          work_date: dateStr,
          time_in: '',
          time_out: '',
          lunch_hours: '',
          downtime_hours: employee?.downtime_enabled === false ? '0' : '',
          reg_hours: '',
          labor_amount: '',
                              manual_time_in: false,
          manual_time_out: false,
          manually_edited: false,
          is_empty: true,
        }
      )

      current.setDate(current.getDate() + 1)
    }

    return result.sort((a, b) =>
      String(b.work_date || '').localeCompare(String(a.work_date || ''))
    )
  }, [totals.filteredForView, totals.taxMeta?.recorded, filteredLogs, periodStart, periodEnd, employee])

  if (employee && archiveReadOnly && (flagsLoading || !flags.former_employees_archive_readonly)) return <p className="p-6 text-white">{flagsLoading ? 'Checking archive availability…' : 'Former Employees archive is disabled.'}</p>
  return (
    <div className="min-h-screen bg-[#020817] text-white print:bg-white print:text-black">
      {terminationOpen && employee && <EmployeeTerminationDialog employee={employee} onClose={() => setTerminationOpen(false)} onArchived={() => window.location.assign(`/employees/${id}`)} />}
      <style>{`
        input[type="date"]::-webkit-calendar-picker-indicator,
        input[type="time"]::-webkit-calendar-picker-indicator {
          filter: invert(1);
          opacity: 1;
          cursor: pointer;
        }
      `}</style>

      <div className="mx-auto max-w-[1800px] px-3 py-4 sm:px-4 lg:px-5">
        <Link to="/employees/former" className="text-cyan-300 no-print">Former Employees</Link>
        <div className="mb-4 flex flex-wrap gap-2 no-print">
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-semibold text-white transition hover:border-cyan-500"
          >
            <ArrowLeft size={16} />
            Back
          </Link>

          {employee?.active && flags.employee_terminate && <button type="button" onClick={() => setTerminationOpen(true)} className="inline-flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-600/10 px-3 py-2 text-sm font-semibold text-red-300"><Trash2 size={16} />Terminate employee</button>}

          <button
            onClick={addRow}
            disabled={archiveReadOnly}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-cyan-500"
          >
            <Plus size={16} />
            Add row
          </button>

          <div className="inline-flex overflow-hidden rounded-lg border border-slate-700 bg-slate-900">
            <button
              type="button"
              onClick={() => applyPayrollPeriod('last')}
              className={`px-3 py-2 text-sm font-semibold transition ${
                periodMode === 'last'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              Last Week
            </button>

            <button
              type="button"
              onClick={() => applyPayrollPeriod('this')}
              className={`border-l border-slate-700 px-3 py-2 text-sm font-semibold transition ${
                periodMode === 'this'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              This Week
            </button>

            <button
              type="button"
              onClick={() => applyPayrollPeriod('custom')}
              className={`border-l border-slate-700 px-3 py-2 text-sm font-semibold transition ${
                periodMode === 'custom'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              Custom
            </button>
          </div>

          <button
            onClick={handleOpenPrintModal}
            disabled={archiveReadOnly}
            className="inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-300 transition hover:bg-amber-500/20"
          >
            <Printer size={16} />
            Pay & Print
          </button>

          <Link
            to={`/employees/${id}/paystub?periodStart=${periodStart}&periodEnd=${periodEnd}`}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
          >
            <BadgeDollarSign size={16} />
            Pay Stub
          </Link>
        </div>

        {loading ? (
          <div className={`${pageCard} p-8 text-center text-slate-400`}>
            Loading employee...
          </div>
        ) : error && !employee ? (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-5 text-red-300">
            {error}
          </div>
        ) : (
          <div className="space-y-4">
            <div className={`${pageCard} p-4 no-print`}>
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="flex items-center gap-4">
                  <div className="h-40 w-40 shrink-0 overflow-hidden rounded-2xl border border-slate-700 bg-[#07101d]">
                    {employee?.photo_url ? (
                      <img
                        src={employee.photo_url}
                        alt={fullName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-sm text-slate-500">
                        No photo
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-2xl font-bold text-white">{fullName}</h1>
                      <button
                        type="button"
                        onClick={openEditEmployeeModal}
                        disabled={archiveReadOnly}
                        className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-sm font-semibold text-cyan-300 transition hover:bg-cyan-500/20"
                      >
                        <Edit3 size={15} />
                        Edit
                      </button>
                    </div>
                    <p className="mt-1 text-sm text-slate-400">
                      Payroll card. Default period is last week, Monday → Sunday.
                    </p>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-7">
                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <Hash size={14} />
                      Employee #
                    </div>
                    <div className="mt-1 text-lg font-bold text-white">
                      {employee?.employee_number ?? '—'}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <MapPin size={14} />
                      Location
                    </div>
                    <div className="mt-1 text-lg font-bold text-white">
                      {getPlantLocationLabel(employee?.plant_location)}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <Wallet size={14} />
                      Pay type
                    </div>
                    <div className="mt-1 text-lg font-bold capitalize text-white">
                      {employee?.pay_type || '—'}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <BadgeDollarSign size={14} />
                      Employer form
                    </div>
                    <div className="mt-1 text-lg font-bold text-white">
                      {employee?.employer_form || '—'}
                    </div>
                    {employee?.employer_form === 'Other' && employee?.company_name ? (
                      <div className="mt-1 text-[11px] leading-tight text-slate-500">
                        {employee.company_name}
                      </div>
                    ) : null}
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <CalendarDays size={14} />
                      Hire date
                    </div>
                    <div className="mt-1 text-lg font-bold text-white">
                      {formatDate(employee?.hire_date)}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <DollarSign size={14} />
                      Rate / Salary
                    </div>
                    <div className="mt-1 text-lg font-bold text-cyan-300">
                      {employee?.pay_type === 'monthly' || employee?.pay_type === 'one_time'
                        ? money(employee?.monthly_salary)
                        : money(employee?.hourly_rate)}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <CheckCircle2 size={14} />
                      Last payment
                    </div>
                    <div className="mt-1 text-sm font-bold text-white">
                      {formatDate(employee?.last_payment_date)}
                    </div>
                    <div className="mt-1 text-lg font-bold text-emerald-300">
                      {money(employee?.last_payment_amount)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-8">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Period start</label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="MM/DD/YYYY"
                      value={periodStartDisplay}
                      onFocus={() => setPeriodMode('custom')}
                      onChange={(e) => updatePeriodDateInput('start', e.target.value)}
                      onBlur={() => finishPeriodDateInput('start')}
                      className={`${darkInput} pr-10`}
                    />
                    <input
                      ref={periodStartPickerRef}
                      type="date"
                      value={periodStart || ''}
                      onChange={(e) => updatePeriodDateFromPicker('start', e.target.value)}
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      onClick={() => openPeriodDatePicker(periodStartPickerRef)}
                      className="absolute inset-y-1 right-1 inline-flex w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300"
                      aria-label="Choose period start date"
                    >
                      <CalendarDays size={16} />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">Period end</label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="MM/DD/YYYY"
                      value={periodEndDisplay}
                      onFocus={() => setPeriodMode('custom')}
                      onChange={(e) => updatePeriodDateInput('end', e.target.value)}
                      onBlur={() => finishPeriodDateInput('end')}
                      className={`${darkInput} pr-10`}
                    />
                    <input
                      ref={periodEndPickerRef}
                      type="date"
                      value={periodEnd || ''}
                      onChange={(e) => updatePeriodDateFromPicker('end', e.target.value)}
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      onClick={() => openPeriodDatePicker(periodEndPickerRef)}
                      className="absolute inset-y-1 right-1 inline-flex w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300"
                      aria-label="Choose period end date"
                    >
                      <CalendarDays size={16} />
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Clock3 size={14} />
                    Total reg
                  </div>
                  <div className="mt-1 text-xl font-bold text-white">
                    {totals.totalReg.toFixed(2)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Clock3 size={14} />
                    Lunch h
                  </div>
                  <div className="mt-1 text-xl font-bold text-slate-200">
                    {totals.totalLunch.toFixed(2)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Clock3 size={14} />
                    Downtime h
                  </div>
                  <div className="mt-1 text-xl font-bold text-orange-200">
                    {totals.totalDowntime.toFixed(2)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Clock3 size={14} />
                    Overtime h
                  </div>
                  <div className="mt-1 text-xl font-bold text-yellow-200">
                    {totals.overtimeHours.toFixed(2)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <DollarSign size={14} />
                    Total labor
                  </div>
                  <div className="mt-1 text-xl font-bold text-cyan-300">
                    {money(totals.totalLabor)}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-500/30 bg-emerald-600/10 p-3">
                  <div className="flex items-center gap-2 text-xs text-emerald-300">
                    <Wallet size={14} />
                    Net Pay
                  </div>
                  <div className="mt-1 text-xl font-bold text-emerald-200">
                    {money(totals.netPay)}
                  </div>
                </div>
              </div>
            </div>

            {error ? (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300 no-print">
                {error}
              </div>
            ) : null}

            {success ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300 no-print">
                {success}
              </div>
            ) : null}

            <div className={`${pageCard} overflow-hidden no-print`}>
              <button
                type="button"
                onClick={() => setPaymentsOpen((prev) => !prev)}
                className="flex w-full items-center justify-between border-b border-slate-800 px-5 py-4 text-left transition hover:bg-white/5"
              >
                <div className="flex items-center gap-3">
                  <div className="rounded-xl bg-cyan-500/10 p-2.5 text-cyan-400">
                    <History size={18} />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">Payment history</h2>
                    <p className="text-sm text-slate-400">When and how much was paid</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-sm text-slate-400">
                    {paymentsOpen ? 'Hide' : 'Show'}
                  </span>
                  {paymentsOpen ? (
                    <ChevronUp size={18} className="text-slate-300" />
                  ) : (
                    <ChevronDown size={18} className="text-slate-300" />
                  )}
                </div>
              </button>

              {paymentsOpen && (
                <>
                  <div className="flex justify-end border-b border-slate-800 bg-[#0b1220] px-5 py-3">
                    <button
                      onClick={loadPaymentsOnly}
                      disabled={refreshingPayments}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-semibold text-white transition hover:border-cyan-500 disabled:opacity-60"
                    >
                      <RefreshCw
                        size={14}
                        className={refreshingPayments ? 'animate-spin' : ''}
                      />
                      Refresh
                    </button>
                  </div>

                  <div className="grid gap-3 border-b border-slate-800 bg-[#0b1220] px-5 py-3 lg:grid-cols-3">
                    <div className="rounded-xl border border-slate-800 bg-[#07101d] p-3">
                      <div className="text-xs text-slate-400">Payments count</div>
                      <div className="mt-1 text-xl font-bold text-white">
                        {paymentStats.count}
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-[#07101d] p-3">
                      <div className="text-xs text-slate-400">Total paid</div>
                      <div className="mt-1 text-xl font-bold text-emerald-300">
                        {money(paymentStats.totalPaid)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-[#07101d] p-3">
                      <div className="text-xs text-slate-400">Total labor paid</div>
                      <div className="mt-1 text-xl font-bold text-cyan-300">
                        {money(paymentStats.totalLaborPaid)}
                      </div>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <div className="min-w-[1120px]">
                      <div className="grid grid-cols-[1fr_1fr_0.9fr_0.9fr_0.9fr_0.8fr_0.8fr_0.8fr] bg-slate-900/70 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-300">
                        <div>Date paid</div>
                        <div>Period</div>
                        <div>Net pay</div>
                        <div>Total labor</div>
                        <div>Employee tax</div>
                        <div>Rent</div>
                        <div>Utilities</div>
                        <div>Transport</div>
                      </div>

                      {payments.length === 0 ? (
                        <div className="bg-[#0b1220] px-4 py-8 text-center text-sm text-slate-400">
                          No payment history yet
                        </div>
                      ) : (
                        payments.map((row) => (
                          <div
                            key={row.id}
                            className="grid grid-cols-[1fr_1fr_0.9fr_0.9fr_0.9fr_0.8fr_0.8fr_0.8fr] items-center border-t border-slate-800 bg-[#0b1220] px-4 py-3 text-sm text-slate-200"
                          >
                            <div>{formatDateTime(row.paid_at)}</div>
                            <div>
                              {formatDate(row.period_start)} - {formatDate(row.period_end)}
                            </div>
                            <div className="font-semibold text-emerald-300">
                              {money(row.net_pay)}
                            </div>
                            <div className="font-semibold text-cyan-300">
                              {money(row.total_labor)}
                            </div>
                            <div>{money(row.employee_tax)}</div>
                            <div>{money(row.rent)}</div>
                            <div>
                              {money(
                                Number(row.electric || 0) +
                                  Number(row.water || 0) +
                                  Number(row.clean || 0)
                              )}
                            </div>
                            <div>{money(row.transport)}</div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className={`${pageCard} overflow-hidden no-print`}>
              <div className="border-b border-slate-800 px-5 py-4">
                <div className="flex items-center gap-3">
                  <div className="rounded-xl bg-cyan-500/10 p-2.5 text-cyan-400">
                    <CalendarDays size={18} />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">Work log</h2>
                    <p className="text-sm text-slate-400">
                      Max 12h/day, rounded to nearest 15 min. Lunch and downtime are deducted. Employee tax is calculated from the employee W-4 and {isPennsylvaniaEmployee(employee) ? 'PA tax setup' : 'NJ-W4 profile'}.
                    </p>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <div className="min-w-[1280px]">
                  <div className="grid grid-cols-[0.9fr_0.8fr_0.8fr_0.35fr_0.55fr_0.65fr_0.55fr_0.7fr_0.65fr_1fr] bg-slate-900/70 px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-300">
                    <div>Date</div>
                    <div>Time In</div>
                    <div>Time Out</div>
                    <div>S</div>
                    <div>Lunch</div>
                    <div>Downtime</div>
                    <div>Reg</div>
                    <div>Labor</div>
                    <div>Manual</div>
                    <div>Delete</div>
                  </div>

                  {displayLogs.length === 0 ? (
                    <div className="bg-[#0b1220] px-4 py-8 text-center text-sm text-slate-400">
                      No rows in selected period
                    </div>
                  ) : (
                    displayLogs.map((row) => (
                      <div
                        key={row.id}
                        className="grid grid-cols-[0.9fr_0.8fr_0.8fr_0.35fr_0.55fr_0.65fr_0.55fr_0.7fr_0.65fr_1fr] items-center gap-2 border-t border-slate-800 bg-[#0b1220] px-4 py-2.5"
                      >
                        <div className="relative">
                          <input
                            type="text"
                            inputMode="numeric"
                            placeholder="MM/DD/YYYY"
                            value={
                              row.work_date_display !== undefined
                                ? row.work_date_display
                                : formatDateInputUS(row.work_date)
                            }
                            onChange={(e) => updateUsDateInput(row.id, e.target.value)}
                            onBlur={() => finishUsDateInput(row.id)}
                            className={`${darkInput} pr-16`}
                          />

                          <div className="pointer-events-none absolute right-10 top-1/2 -translate-y-1/2 text-[11px] font-semibold tracking-wide text-white">
                            {row.work_date
                              ? ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][
                                  new Date(`${row.work_date}T00:00:00`).getDay()
                                ]
                              : ''}
                          </div>
                        </div>

                        <input
                          type="text"
                          placeholder="HH:MM AM"
                          value={
                            row.time_in_display !== undefined
                              ? row.time_in_display
                              : formatTimeInputUS(row.time_in)
                          }
                          onChange={(e) =>
                            updateUsTimeInput(
                              row.id,
                              'time_in',
                              'time_in_display',
                              e.target.value
                            )
                          }
                          onBlur={() => finishUsTimeInput(row.id, 'time_in_display')}
                          className={darkInput}
                        />

                        <input
                          type="text"
                          placeholder="HH:MM PM"
                          value={
                            row.time_out_display !== undefined
                              ? row.time_out_display
                              : formatTimeInputUS(row.time_out)
                          }
                          onChange={(e) =>
                            updateUsTimeInput(
                              row.id,
                              'time_out',
                              'time_out_display',
                              e.target.value
                            )
                          }
                          onBlur={() => finishUsTimeInput(row.id, 'time_out_display')}
                          className={darkInput}
                        />

                        <div className="rounded-lg border border-slate-800 bg-[#07101d] px-3 py-2 text-center text-sm font-bold text-cyan-300">
                          {getShiftLetter(row.time_in)}
                        </div>

                        <input
                          type="number"
                          step="0.25"
                          min="0"
                          value={
                            rowHasAnyTime(row)
                              ? row.lunch_hours ?? String(normalizeDefaultLunchHours(employee?.default_lunch_hours))
                              : ''
                          }
                          onChange={(e) =>
                            updateRowValue(row.id, 'lunch_hours', e.target.value)
                          }
                          className={darkInput}
                        />

                        <input
                          type="number"
                          step="0.25"
                          min="0"
                          disabled={employee?.downtime_enabled === false}
                          value={
                            employee?.downtime_enabled === false
                              ? '0'
                              : rowHasAnyTime(row)
                                ? String(row?.source || '').toLowerCase() === 'manual_downtime'
                                  ? row.downtime_hours ?? '0'
                                  : String(
                                      getAutomaticDowntimeHours(
                                        row.time_in,
                                        row.time_out,
                                        true
                                      )
                                    )
                                : ''
                          }
                          onChange={(e) =>
                            updateRowValue(row.id, 'downtime_hours', e.target.value)
                          }
                          className={`${darkInput} ${
                            employee?.downtime_enabled === false
                              ? 'cursor-not-allowed opacity-60'
                              : ''
                          }`}
                        />

                        <input
                          type="number"
                          step="0.25"
                          min="0"
                          value={row.reg_hours ?? '0'}
                          onChange={(e) =>
                            updateRowValue(row.id, 'reg_hours', e.target.value)
                          }
                          className={darkInput}
                        />

                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={row.labor_amount ?? '0'}
                          onChange={(e) =>
                            updateRowValue(row.id, 'labor_amount', e.target.value)
                          }
                          className={darkInput}
                        />

                        <div
                          className={`rounded-lg border px-2 py-2 text-center text-xs font-bold ${
                            row.manual_time_in || row.manual_time_out || row.manually_edited
                              ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                              : 'border-slate-800 bg-[#07101d] text-slate-500'
                          }`}
                          title="Manual correction"
                        >
                          {row.manually_edited && !row.manual_time_in && !row.manual_time_out
                            ? 'EDIT'
                            : getManualEditLabel(row)}
                        </div>

                        <div className="flex gap-1">
                          <button
                            onClick={saveChangedRows}
                            disabled={archiveReadOnly || saving}
                            className="rounded-lg bg-cyan-600 px-2 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-60"
                          >
                            Save All
                          </button>

                          <button
                            onClick={() => rebuildRowFromZkt(row)}
                            disabled={archiveReadOnly}
                            className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-2 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/20"
                            title="Rebuild this day from ZKT punches"
                          >
                            ZKT
                          </button>

                          <button
                            onClick={() => deleteRow(row)}
                            disabled={archiveReadOnly}
                            className="rounded-lg border border-red-500/30 bg-red-600/10 px-2 py-2 text-red-300 transition hover:bg-red-600/20"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className={`${pageCard} p-4 no-print`}>
              <h2 className="mb-4 text-xl font-bold text-white">Deductions</h2>

              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">Employee tax amount</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={employeeTax}
                    readOnly
                    className={`${darkInput} cursor-not-allowed text-yellow-200`}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">Rent</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={rent}
                    onChange={(e) => setRent(e.target.value)}
                    className={darkInput}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">Electric</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={electric}
                    onChange={(e) => setElectric(e.target.value)}
                    className={darkInput}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">Water</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={water}
                    onChange={(e) => setWater(e.target.value)}
                    className={darkInput}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">Clean</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={clean}
                    onChange={(e) => setClean(e.target.value)}
                    className={darkInput}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs text-slate-300">Transport</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={transport}
                    onChange={(e) => setTransport(e.target.value)}
                    className={darkInput}
                  />
                </div>
              </div>

              {employee?.pay_type === 'monthly' ? (
                <div className="mt-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 px-4 py-3 text-sm text-cyan-200">
                  Monthly pay calculation: {money(employee?.monthly_salary)} / 4 ×{' '}
                  {totals.weeksCount} week(s) ={' '}
                  <span className="font-bold">{money(totals.totalLabor)}</span>
                </div>
              ) : null}

              {totals.taxMeta?.isReady === false && (
                <div role="alert" className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                  <strong>PA payroll calculation needs review.</strong>
                  <p className="mt-1">{(totals.taxMeta.errors || []).join(' ')}</p>
                  <p className="mt-1">Review the payment date and calculation details.</p>
                </div>
              )}
              {totals.taxMeta?.warnings?.length > 0 && (
                <div role="status" className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
                  <strong>PA tax details need review.</strong>
                  <p className="mt-1">{totals.taxMeta.recorded ? 'These notes belong to the original payment. Its saved amounts are preserved.' : 'Payroll uses the currently configured rates. Saving and printing remain available.'}</p>
                  <p className="mt-1">{totals.taxMeta.warnings.join(' ')}</p>
                  <p className="mt-1">Open Edit employee → W4 to update the address and local tax details.</p>
                </div>
              )}
              {totals.taxMeta?.recorded && (
                <p className="mt-3 text-xs text-slate-400">
                  Amounts are from the saved payment. {totals.taxMeta.historicalBreakdownUnavailable ? 'The original tax breakdown was not recorded.' : 'The original PA tax calculation is preserved.'}
                </p>
              )}
              <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="text-xs text-slate-400">Employee payroll taxes</div>
                  <div className="mt-1 text-xl font-bold text-yellow-200">
                    {money(totals.employeeTaxNum)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {isPennsylvaniaEmployee(employee) ? 'Federal, FICA, state income tax, PA UC, local EIT and LST' : 'Federal, FICA, and NJ employee withholding'}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="text-xs text-slate-400">YTD employee taxes</div>
                  <div className="mt-1 text-xl font-bold text-orange-300">
                    {money(totals.ytdEmployeeTaxes)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    Current period tax: {money(totals.employeeTaxNum)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1220] p-3">
                  <div className="text-xs text-slate-400">Employee deductions</div>
                  <div className="mt-1 text-xl font-bold text-red-300">
                    {money(totals.employeeDeductions)}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-500/30 bg-emerald-600/10 p-3">
                  <div className="text-xs text-emerald-300">Net Pay</div>
                  <div className="mt-1 text-2xl font-bold text-emerald-200">
                    {money(totals.netPay)}
                  </div>
                  <div className="mt-1 text-[11px] text-emerald-300/80">
                    Total labor {money(totals.totalLabor)} - tax {money(totals.employeeTaxNum)} - deductions {money(totals.employeeDeductions)}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {editEmployeeOpen ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-3 py-4 backdrop-blur-sm no-print">
            <div className="max-h-[95vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-slate-700 bg-[#07111f] shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                <div>
                  <h2 className="text-lg font-bold text-white">Edit employee</h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Update worker information without leaving payroll details.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={closeEditEmployeeModal}
                  disabled={savingEmployee}
                  className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 transition hover:border-red-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleSaveEmployeeDetails} className="space-y-4 px-4 py-4 pb-6">
                {error && <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <label htmlFor="edit-employee-number" className="mb-1 block text-xs text-slate-300">Employee number</label>
                    <input
                      id="edit-employee-number"
                      type="number"
                      value={editEmployeeForm.employee_number}
                      readOnly={!transfer.active}
                      required
                      min="1"
                      max="2147483647"
                      step="1"
                      onChange={(e) => transfer.changeNumber(e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                    <EmployeePlantTransferHint transfer={transfer} saving={savingEmployee} />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">First name</label>
                    <input
                      value={editEmployeeForm.first_name}
                      onChange={(e) => updateEditEmployeeForm('first_name', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Last name</label>
                    <input
                      value={editEmployeeForm.last_name}
                      onChange={(e) => updateEditEmployeeForm('last_name', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Phone</label>
                    <input
                      value={editEmployeeForm.phone}
                      onChange={(e) => updateEditEmployeeForm('phone', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Email</label>
                    <input
                      type="email"
                      value={editEmployeeForm.email}
                      onChange={(e) => updateEditEmployeeForm('email', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Position</label>
                    <input
                      value={editEmployeeForm.position}
                      onChange={(e) => updateEditEmployeeForm('position', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                  </div>

                  <div>
                    <label htmlFor="employee-details-hire-date" className="mb-1 block text-xs text-slate-300">Hire date</label>
                    <input
                      id="employee-details-hire-date"
                      type="date"
                      value={editEmployeeForm.hire_date}
                      readOnly={transfer.active || editEmployeeForm.active !== true}
                      onChange={(e) => updateEditEmployeeForm('hire_date', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Pay type</label>
                    <select
                      value={editEmployeeForm.pay_type}
                      onChange={(e) => updateEditEmployeeForm('pay_type', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    >
                      <option value="hourly">Hourly</option>
                      <option value="monthly">Monthly fixed</option>
                      <option value="one_time">One-time</option>
                    </select>
                  </div>

                  {editEmployeeForm.pay_type === 'hourly' ? (
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">Hourly rate</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={editEmployeeForm.hourly_rate}
                        onChange={(e) => updateEditEmployeeForm('hourly_rate', e.target.value)}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">
                        {editEmployeeForm.pay_type === 'monthly' ? 'Monthly salary' : 'One-time amount'}
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={editEmployeeForm.monthly_salary}
                        onChange={(e) => updateEditEmployeeForm('monthly_salary', e.target.value)}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      />
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Employer form</label>
                    <select
                      value={editEmployeeForm.employer_form}
                      onChange={(e) => updateEditEmployeeForm('employer_form', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    >
                      <option value="W2">W2</option>
                      <option value="1099">1099</option>
                      <option value="Cash">Cash</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>

                  {editEmployeeForm.employer_form === 'Other' ? (
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">Company name</label>
                      <input
                        value={editEmployeeForm.company_name}
                        onChange={(e) => updateEditEmployeeForm('company_name', e.target.value)}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      />
                    </div>
                  ) : null}

                  <div>
                    <label htmlFor="edit-employee-plant" className="mb-1 block text-xs text-slate-300">Plant</label>
                    <select
                      id="edit-employee-plant"
                      value={normalizePlantLocation(editEmployeeForm.plant_location)}
                      onChange={(e) => transfer.changePlant(e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee || !transfer.available}
                    >
                      <option value="NJ">New Jersey</option>
                      <option value="PA">Pennsylvania</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Shift</label>
                    <select
                      value={normalizeShiftType(editEmployeeForm.shift_type)}
                      onChange={(e) => updateEditEmployeeForm('shift_type', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    >
                      <option value="day">DAY 7 AM to 7 PM</option>
                      <option value="night">NIGHT 7 PM to 7 AM</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Overtime</label>
                    <select
                      value={editEmployeeForm.overtime_enabled ? 'true' : 'false'}
                      onChange={(e) => updateEditEmployeeForm('overtime_enabled', e.target.value === 'true')}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    >
                      <option value="false">No overtime</option>
                      <option value="true">With overtime</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Downtime</label>
                    <select
                      value={editEmployeeForm.downtime_enabled ? 'true' : 'false'}
                      onChange={(e) => updateEditEmployeeForm('downtime_enabled', e.target.value === 'true')}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    >
                      <option value="true">Downtime enabled</option>
                      <option value="false">No downtime / always 0</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-300">Default lunch</label>
                    <select
                      value={editEmployeeForm.default_lunch_hours ?? '1'}
                      onChange={(e) => updateEditEmployeeForm('default_lunch_hours', e.target.value)}
                      className={employeeEditInput}
                      disabled={savingEmployee}
                    >
                      <option value="1">1 hour</option>
                      <option value="0.5">0.5 hour</option>
                      <option value="0">0 hour</option>
                    </select>
                  </div>
                </div>

                <div className="border-t border-slate-800 pt-4">
                  <button
                    type="button"
                    onClick={() => setEditEmployeeW4Open((prev) => !prev)}
                    className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition ${
                      editEmployeeW4Open
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500 hover:text-white'
                    }`}
                  >
                    <FileText size={16} />
                    W4
                    {editEmployeeW4Open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>

                  {editEmployeeW4Open ? (
                    <div className="mt-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3">
                      <div>
                        <h3 className="text-sm font-bold text-emerald-300">{isPennsylvaniaEmployee(editEmployeeForm) ? 'W-4 / Pennsylvania tax setup' : 'W-4 / NJ-W4 tax setup'}</h3>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {isPennsylvaniaEmployee(editEmployeeForm) ? 'Confirm residency and enter the local tax rates for this employee.' : 'Defaults are Single, no credits, no extra withholding, NJ Rate A, 0 allowances.'}
                        </p>
                      </div>

                      <div className="mt-3 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-300">Federal filing status</label>
                          <select
                            value={editEmployeeForm.federal_filing_status || 'single'}
                            onChange={(e) => updateEditEmployeeForm('federal_filing_status', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          >
                            <option value="single">Single / Married filing separately</option>
                            <option value="married">Married filing jointly</option>
                            <option value="headOfHousehold">Head of household</option>
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-slate-300">W-4 Step 3 credits</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editEmployeeForm.federal_w4_step3 ?? '0'}
                            onChange={(e) => updateEditEmployeeForm('federal_w4_step3', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-slate-300">W-4 Step 4(a) other income</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editEmployeeForm.federal_w4_step4a ?? '0'}
                            onChange={(e) => updateEditEmployeeForm('federal_w4_step4a', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-slate-300">W-4 Step 4(b) deductions</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editEmployeeForm.federal_w4_step4b ?? '0'}
                            onChange={(e) => updateEditEmployeeForm('federal_w4_step4b', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-slate-300">W-4 Step 4(c) extra withholding</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editEmployeeForm.federal_w4_step4c ?? '0'}
                            onChange={(e) => updateEditEmployeeForm('federal_w4_step4c', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          />
                        </div>

                        {isPennsylvaniaEmployee(editEmployeeForm) ? (
                          <fieldset disabled={savingEmployee} className="md:col-span-2 lg:col-span-3">
                            <PennsylvaniaTaxSettings form={editEmployeeForm} setForm={setEditEmployeeForm} />
                          </fieldset>
                        ) : (<>
                        <div>
                          <label className="mb-1 block text-xs text-slate-300">NJ-W4 rate</label>
                          <select
                            value={editEmployeeForm.nj_withholding_rate || 'A'}
                            onChange={(e) => updateEditEmployeeForm('nj_withholding_rate', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          >
                            <option value="A">Rate A</option>
                            <option value="B">Rate B</option>
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-slate-300">NJ allowances</label>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={editEmployeeForm.nj_allowances ?? '0'}
                            onChange={(e) => updateEditEmployeeForm('nj_allowances', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-xs text-slate-300">NJ additional withholding</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editEmployeeForm.nj_additional_withholding ?? '0'}
                            onChange={(e) => updateEditEmployeeForm('nj_additional_withholding', e.target.value)}
                            className={employeeEditInput}
                            disabled={savingEmployee}
                          />
                        </div>

                        <label className="flex items-center gap-2 text-sm text-slate-300 md:col-span-2 lg:col-span-3">
                          <input
                            type="checkbox"
                            checked={editEmployeeForm.nj_exempt === true}
                            onChange={(e) => updateEditEmployeeForm('nj_exempt', e.target.checked)}
                            className="h-4 w-4 rounded border-slate-600 bg-[#08101c]"
                            disabled={savingEmployee}
                          />
                          NJ exempt from state income tax withholding
                        </label>
                        </>)}
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="border-t border-slate-800 pt-4">
                  <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                    <Hash size={15} />
                    ZKT settings
                  </div>

                  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-xs text-slate-300">ZKT enabled</label>
                      <select
                        value={editEmployeeForm.zkt_enabled ? 'true' : 'false'}
                        onChange={(e) => updateEditEmployeeForm('zkt_enabled', e.target.value === 'true')}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      >
                        <option value="true">{transfer.active ? 'Request synchronization' : 'Enabled'}</option>
                        <option value="false">Disabled</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs text-slate-300">ZKT user ID</label>
                      <input
                        type="number"
                        value={editEmployeeForm.zkt_user_id}
                        readOnly
                        onChange={(e) => updateEditEmployeeForm('zkt_user_id', e.target.value)}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs text-slate-300">ZKT name</label>
                      <input
                        value={editEmployeeForm.zkt_name}
                        onChange={(e) => updateEditEmployeeForm('zkt_name', e.target.value)}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs text-slate-300">Card number</label>
                      <input
                        type="number"
                        value={editEmployeeForm.zkt_card_number}
                        onChange={(e) => updateEditEmployeeForm('zkt_card_number', e.target.value)}
                        className={employeeEditInput}
                        disabled={savingEmployee}
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2 border-t border-slate-800 pt-4">
                  <button
                    type="button"
                    onClick={closeEditEmployeeModal}
                    disabled={savingEmployee}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-300 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    Cancel
                  </button>

                  <button
                    type="submit"
                    disabled={savingEmployee || (transfer.active && !editEmployeeForm.employee_number)}
                    className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {savingEmployee ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <Save size={16} />
                    )}
                    {savingEmployee ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : null}

        <PrintPreviewModal
          open={printModalOpen}
          onClose={handleClosePrintModal}
          onPrintAndSave={handleSaveAndPrint}
          printing={paying}
          employee={employee}
          fullName={fullName}
          totals={confirmedPaPrintTotals || totals}
          periodStart={periodStart}
          periodEnd={periodEnd}
          checkNumber={printCheckNumber}
          checkStatus={printCheckStatus}
          confirmationPending={printConfirmationPending}
          error={error}
          payDate={printPayDate}
          checkAmount={printCheckAmount}
          onPayDateChange={setPrintPayDate}
          onCheckAmountChange={(value) => {
            setPrintAmountEdited(true)
            setPrintCheckAmount(value)
          }}
        />
      </div>
    </div>
  )
}

export default function EmployeeDetailsPage() {
  const { id } = useParams()
  const [profile, setProfile] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    supabase.from('employees').select('*').eq('id', id).maybeSingle().then(result => {
      if (cancelled) return
      if (result.error || !result.data) setError(result.error?.message || 'Employee not found')
      else setProfile({ id, employee: result.data })
    })
    return () => { cancelled = true }
  }, [id])
  if (error) return <p role="alert" className="p-6 text-red-300">{error}</p>
  if (profile?.id !== id) return <p className="p-6 text-slate-300">Loading employee…</p>
  return profile.employee.active === true
    ? <ActiveEmployeeDetailsPage key={id} />
    : <FormerEmployeeDetails key={id} employee={profile.employee} />
}
