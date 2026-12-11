import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ExternalLink,
  Hash,
  Loader2,
  Printer,
  Trash2,
  User,
} from 'lucide-react'
import ZktActionsMenu from './ZktActionsMenu'

const LAST_ACCESSED_EMPLOYEE_KEY = 'farmplast:last-accessed-employee-id'
const employeeColumnsClass = 'grid-cols-[60px_24px_minmax(190px,1fr)_80px_130px_160px_90px_90px_100px_200px_140px_minmax(190px,1fr)]'

function normalizePlantLocation(value) {
  return String(value || 'NJ').toUpperCase() === 'PA' ? 'PA' : 'NJ'
}

function getPlantLocationLabel(value) {
  return normalizePlantLocation(value) === 'PA' ? 'Pennsylvania' : 'New Jersey'
}

function EmployeePhoto({ employee, getFullName }) {
  if (!employee.photo_url) return null

  // Photos are compressed on upload, so serve the stored image directly.
  return (
    <img
      src={employee.photo_url}
      alt={getFullName(employee)}
      className="h-full w-full object-cover"
    />
  )
}

function SortIcon({ field, employeeSort }) {
  if (employeeSort.field !== field) return <ArrowUpDown size={12} />
  return employeeSort.direction === 'asc'
    ? <ArrowUp size={12} />
    : <ArrowDown size={12} />
}

function EmployeeName({ employee, getFullName, onEdit }) {
  return (
    <button
      type="button"
      onClick={() => onEdit(employee)}
      className="flex min-w-0 items-center gap-2 rounded-lg text-left font-semibold text-white transition hover:text-cyan-300 focus:outline-none focus:ring-2 focus:ring-cyan-500/60"
      title="Edit employee"
    >
      <div className="h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-[#07101d]">
        <EmployeePhoto employee={employee} getFullName={getFullName} />
      </div>
      <div className="min-w-0 leading-tight">
        <div className="truncate" title={getFullName(employee)}>{getFullName(employee)}</div>
        {employee.company_name ? (
          <div className="truncate text-[11px] font-normal text-slate-400">
            {employee.company_name}
          </div>
        ) : null}
      </div>
    </button>
  )
}

export default function WorkersList({
  canTerminate = false,
  cardClass,
  counts,
  employeeSort,
  error,
  filteredEmployees,
  formatPresenceTime,
  formatReportDate,
  getFullName,
  getOvertimeBadgeClass,
  getOvertimeLabel,
  getPayLabel,
  getPresenceBadgeClass,
  getPresenceLabel,
  getPresenceTitle,
  getShiftBadgeClass,
  getShiftLabel,
  handleDelete,
  handleDeleteFromZkt,
  handleEmployeeSort,
  handlePrintSelectedChecks,
  handlePrintSingleCheck,
  handleShiftChange,
  handleSyncEmployeeToZkt,
  handleVerifyEmployeeInZkt,
  loading,
  normalizeShiftType,
  openEditModal,
  reportError,
  reportLoading,
  renderPlantActions,
  checksReadOnly = false,
  search,
  selectedCheckIds,
  setSearch,
  toggleAllVisibleChecks,
  toggleSelectedCheck,
  zkLoading,
}) {
  const [lastAccessedEmployeeId, setLastAccessedEmployeeId] = useState(() => {
    if (typeof window === 'undefined') return ''
    return window.localStorage.getItem(LAST_ACCESSED_EMPLOYEE_KEY) || ''
  })

  function rememberEmployeeAccess(employee) {
    const id = String(employee?.id || '')
    if (!id) return
    setLastAccessedEmployeeId(id)
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LAST_ACCESSED_EMPLOYEE_KEY, id)
    }
  }

  function handleEditEmployee(employee) {
    rememberEmployeeAccess(employee)
    openEditModal(employee)
  }

  const hasPlantActions = typeof renderPlantActions === 'function'
  const employeeSections = useMemo(() => {
    return ['NJ', 'PA']
      .map((location) => {
        const employees = filteredEmployees.filter(
          (employee) => normalizePlantLocation(employee.plant_location) === location
        )

        return {
          key: location,
          label: getPlantLocationLabel(location),
          employees,
        }
      })
      .filter((section) => hasPlantActions || section.employees.length > 0)
  }, [filteredEmployees, hasPlantActions])

  return (
    <div className={cardClass}>
      <div className="employee-workers-toolbar flex flex-col gap-2 border-b border-slate-800 px-3 py-2 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-base font-semibold text-white">Workers list</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Employees + presence from the latest ZKT status update
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
          <input
            type="text"
            aria-label="Search workers by number, name or presence"
            placeholder="Search by number, name, presence..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="employee-workers-search h-9 w-full min-w-0 rounded-lg border border-slate-700 bg-[#08101c] px-3 py-1.5 text-sm text-white outline-none focus:border-cyan-500 sm:w-60"
          />
          <button
            onClick={handlePrintSelectedChecks}
            disabled={checksReadOnly || reportLoading || selectedCheckIds.length === 0}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 transition hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-60"
            title={selectedCheckIds.length === 0 ? 'Select employees first' : `Print ${selectedCheckIds.length} selected checks`}
          >
            {reportLoading ? <Loader2 size={16} className="shrink-0 animate-spin" /> : <Printer size={16} className="shrink-0" />}
            <span className="whitespace-nowrap">Print selected checks{selectedCheckIds.length ? ` (${selectedCheckIds.length})` : ''}</span>
          </button>
        </div>
      </div>

      <div className="p-3">
        {error ? (
          <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error}
          </div>
        ) : null}

        {reportError ? (
          <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            Payroll report error: {reportError}
          </div>
        ) : null}

        {loading ? (
          <div className="rounded-xl border border-slate-800 bg-[#08101c] px-4 py-10 text-center text-sm text-slate-400">
            Loading employees...
          </div>
        ) : (
          <div className="hidden overflow-x-auto rounded-xl border border-slate-800 lg:block">
            <div className="min-w-[1530px]">
              <div className={`grid ${employeeColumnsClass} bg-slate-900/70 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-300`}>
                <button
                  type="button"
                  onClick={() => handleEmployeeSort('number')}
                  className="inline-flex items-center gap-1 text-left uppercase tracking-wide text-slate-300 transition hover:text-cyan-300"
                  title="Sort by employee number"
                >
                  No.
                  <SortIcon field="number" employeeSort={employeeSort} />
                </button>
                <div
                  className="flex items-center justify-center"
                  title="Excluded from payroll report"
                  aria-label="Excluded from payroll report"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-400/70" />
                </div>
                <button
                  type="button"
                  onClick={() => handleEmployeeSort('name')}
                  className="inline-flex items-center gap-1 text-left uppercase tracking-wide text-slate-300 transition hover:text-cyan-300"
                  title="Sort by name"
                >
                  Name
                  <SortIcon field="name" employeeSort={employeeSort} />
                </button>
                <div>Open</div>
                <div>Presence ({counts.presenceOnline})</div>
                <div>Last punch</div>
                <div>Shift</div>
                <div>Payment</div>
                <div>Overtime</div>
                <div>Actions</div>
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={filteredEmployees.length > 0 && filteredEmployees.every((employee) => selectedCheckIds.includes(employee.id))}
                    onChange={toggleAllVisibleChecks}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-cyan-500"
                  />
                  <span>Print check</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleEmployeeSort('name')}
                  className="inline-flex items-center gap-1 text-left uppercase tracking-wide text-slate-300 transition hover:text-cyan-300"
                  title="Sort by name"
                >
                  Name
                  <SortIcon field="name" employeeSort={employeeSort} />
                </button>
              </div>

              {employeeSections.length === 0 ? (
                <div className="bg-[#08101c] px-4 py-8 text-center text-sm text-slate-400">
                  No employees found
                </div>
              ) : (
                employeeSections.map((section) => (
                  <Fragment key={section.key}>
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-slate-700/80 bg-slate-900 px-3 py-2 text-xs font-extrabold uppercase tracking-wide text-cyan-200">
                      <div className="min-w-56">
                        {section.label}
                        <span className="ml-2 font-semibold normal-case text-slate-400">
                          {section.employees.length} worker{section.employees.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      {renderPlantActions?.(section.key)}
                    </div>

                    {section.employees.map((employee) => {
                  const isLastAccessed = String(employee.id) === lastAccessedEmployeeId
                  const isInactive = employee.active === false

                  return (
                  <div
                    key={employee.id}
                    className={`grid ${employeeColumnsClass} items-center border-t border-slate-800 px-3 py-2 text-xs text-slate-200 ${
                      isLastAccessed
                        ? `${isInactive ? 'border-l-4 border-l-orange-400 bg-orange-900/45' : 'bg-cyan-500/10'} ring-1 ring-inset ring-cyan-400/50`
                        : isInactive
                          ? 'border-l-4 border-l-orange-400 bg-orange-900/45 ring-1 ring-inset ring-orange-500/25'
                          : 'bg-[#08101c]'
                    }`}
                  >
                    <div className="font-semibold text-cyan-300">
                      {employee.employee_number ?? 'вЂ”'}
                    </div>

                    <div className="flex items-center justify-center">
                      {employee.exclude_from_payroll_report ? (
                        <span
                          className="h-2 w-2 rounded-full bg-rose-400 shadow-[0_0_10px_rgba(251,113,133,0.75)]"
                          title="Excluded from payroll report"
                          aria-label="Excluded from payroll report"
                        />
                      ) : (
                        <span className="h-2 w-2" aria-hidden="true" />
                      )}
                    </div>

                    <EmployeeName
                      employee={employee}
                      getFullName={getFullName}
                      onEdit={handleEditEmployee}
                    />

                    <div>
                      <Link
                        to={`/employees/${employee.id}`}
                        onClick={() => rememberEmployeeAccess(employee)}
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-600/10 px-2 py-1.5 text-cyan-300 transition hover:bg-cyan-600/20"
                      >
                        <ExternalLink size={13} />
                        Open
                      </Link>
                    </div>

                    <div>
                      <span
                        title={getPresenceTitle(employee)}
                        className={`inline-flex rounded-full px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${getPresenceBadgeClass(employee)}`}
                      >
                        {getPresenceLabel(employee)}
                      </span>
                    </div>

                    <div className="truncate whitespace-nowrap font-semibold text-slate-200">
                      {formatPresenceTime(employee.last_punch_time)}
                    </div>

                    <div>
                      <select
                        className={`rounded-lg border px-2 py-1 text-[11px] font-bold uppercase outline-none ${getShiftBadgeClass(employee)} bg-[#08101c]`}
                        value={normalizeShiftType(employee.shift_type)}
                        onChange={(event) => handleShiftChange(employee.id, event.target.value)}
                      >
                        <option value="day">DAY</option>
                        <option value="night">NIGHT</option>
                      </select>
                    </div>

                    <div className="truncate whitespace-nowrap font-semibold text-cyan-300">
                      {getPayLabel(employee)}
                    </div>

                    <div>
                      <span
                        className={`inline-flex rounded-full border px-2 py-1 text-[10px] font-semibold uppercase tracking-wide ${getOvertimeBadgeClass(employee)}`}
                      >
                        {getOvertimeLabel(employee)}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <ZktActionsMenu
                        employee={employee}
                        disabled={zkLoading}
                        onSync={handleSyncEmployeeToZkt}
                        onDelete={handleDeleteFromZkt}
                        onVerify={handleVerifyEmployeeInZkt}
                      />

                      <button
                        title="Terminate Employee"
                        aria-label="Terminate Employee"
                        disabled={!canTerminate}
                        onClick={() => handleDelete(employee.id)}
                        className="rounded-lg border border-red-500/30 bg-red-600/10 px-2 py-1.5 text-red-300 transition hover:bg-red-600/20"
                      >
                        <Trash2 size={13} />
                      </button>

                      <div className="ml-4">
                        <button
                          type="button"
                          onClick={() => handlePrintSingleCheck(employee)}
                          disabled={checksReadOnly || reportLoading}
                          className="inline-flex items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1.5 text-cyan-300 transition hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                          title="Print this check"
                        >
                          <Printer size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedCheckIds.includes(employee.id)}
                        onChange={() => toggleSelectedCheck(employee.id)}
                        className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-cyan-500"
                      />
                      <div className="min-w-0 leading-tight">
                        <div className="text-[11px] font-semibold text-slate-200">
                          {employee.last_payment_date ? formatReportDate(new Date(`${employee.last_payment_date}T00:00:00`)) : 'Not printed'}
                        </div>
                        {employee.last_check_number ? (
                          <div className="text-[10px] text-slate-500">
                            Check #{employee.last_check_number}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <EmployeeName
                      employee={employee}
                      getFullName={getFullName}
                      onEdit={handleEditEmployee}
                    />
                  </div>
                  )
                })}
                  </Fragment>
                ))
              )}
            </div>
          </div>
        )}

        <div className="space-y-3 lg:hidden">
          {employeeSections.map((section) => (
            <Fragment key={section.key}>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-slate-700/80 bg-slate-900 px-3 py-2 text-xs font-extrabold uppercase tracking-wide text-cyan-200">
                <div className="min-w-56">
                  {section.label}
                  <span className="ml-2 font-semibold normal-case text-slate-400">
                    {section.employees.length} worker{section.employees.length === 1 ? '' : 's'}
                  </span>
                </div>
                {renderPlantActions?.(section.key)}
              </div>

              {section.employees.map((employee) => {
            const isLastAccessed = String(employee.id) === lastAccessedEmployeeId
            const isInactive = employee.active === false

            return (
            <div
              key={employee.id}
              className={`rounded-xl border p-3 ${
                isLastAccessed
                  ? `${isInactive ? 'bg-orange-900/45' : 'bg-cyan-500/10'} border-cyan-400/50 ring-1 ring-cyan-400/40`
                  : isInactive
                    ? 'border-orange-400/45 bg-orange-900/45 ring-1 ring-orange-500/25'
                    : 'border-slate-800 bg-[#08101c]'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <button
                  type="button"
                  onClick={() => handleEditEmployee(employee)}
                  className="flex min-w-0 gap-3 rounded-xl text-left transition hover:text-cyan-300 focus:outline-none focus:ring-2 focus:ring-cyan-500/60"
                  title="Edit employee"
                >
                  <div className="employee-worker-photo h-12 w-12 overflow-hidden rounded-xl border border-slate-700 bg-[#07101d]">
                    <EmployeePhoto employee={employee} getFullName={getFullName} />
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs text-cyan-300">
                      <Hash size={13} />
                      {employee.employee_number ?? '--'}
                    </div>
                    <div className="employee-worker-name mt-1 flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
                      <User size={14} />
                      {getFullName(employee)}
                      {employee.exclude_from_payroll_report ? (
                        <span
                          className="h-2 w-2 shrink-0 rounded-full bg-rose-400 shadow-[0_0_10px_rgba(251,113,133,0.75)]"
                          title="Excluded from payroll report"
                          aria-label="Excluded from payroll report"
                        />
                      ) : null}
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      {getPlantLocationLabel(employee.plant_location)} В· {employee.position || 'worker'} В· {getShiftLabel(employee)} В· {getPayLabel(employee)} В· {getOvertimeLabel(employee)}
                    </div>
                  </div>
                </button>

                <span
                  className={`employee-presence-badge inline-flex rounded-full px-2 py-1 text-[10px] font-bold uppercase ${getPresenceBadgeClass(employee)}`}
                >
                  {getPresenceLabel(employee)}
                </span>
              </div>

              <div className="mt-3 grid gap-2 text-xs text-slate-300">
                <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
                  <span className="text-slate-400">Presence</span>
                  <span
                    className={`inline-flex rounded-full px-2 py-1 text-[10px] font-bold uppercase tracking-wide ${getPresenceBadgeClass(employee)}`}
                  >
                    {getPresenceLabel(employee)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
                  <span className="text-slate-400">Last punch</span>
                  <span className="font-semibold text-white">{formatPresenceTime(employee.last_punch_time)}</span>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
                  <span className="text-slate-400">Shift</span>
                  <select
                    className={`rounded-lg border px-2 py-1 text-[11px] font-bold uppercase outline-none ${getShiftBadgeClass(employee)} bg-[#08101c]`}
                    value={normalizeShiftType(employee.shift_type)}
                    onChange={(event) => handleShiftChange(employee.id, event.target.value)}
                  >
                    <option value="day">DAY</option>
                    <option value="night">NIGHT</option>
                  </select>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
                  <span className="text-slate-400">Print check</span>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <input
                      type="checkbox"
                      checked={selectedCheckIds.includes(employee.id)}
                      onChange={() => toggleSelectedCheck(employee.id)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-cyan-500"
                    />
                    {employee.last_payment_date ? formatReportDate(new Date(`${employee.last_payment_date}T00:00:00`)) : 'Not printed'}
                  </label>
                </div>
              </div>

              {employee.zkt_sync_error ? (
                <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {employee.zkt_sync_error}
                </div>
              ) : null}

              <div className="mt-3 flex flex-wrap gap-2">
                <Link
                  to={`/employees/${employee.id}`}
                  onClick={() => rememberEmployeeAccess(employee)}
                  className="rounded-lg border border-cyan-500/30 bg-cyan-600/10 px-3 py-2 text-xs font-semibold text-cyan-300"
                >
                  Open
                </Link>
                <ZktActionsMenu
                  employee={employee}
                  disabled={zkLoading}
                  onSync={handleSyncEmployeeToZkt}
                  onDelete={handleDeleteFromZkt}
                  onVerify={handleVerifyEmployeeInZkt}
                  mobile
                />
                <button
                  onClick={() => handleDelete(employee.id)}
                  disabled={!canTerminate}
                  className="rounded-lg border border-red-500/30 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-300"
                >
                  Terminate Employee
                </button>
              </div>
            </div>
            )
          })}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  )
}
