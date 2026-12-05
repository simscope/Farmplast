// Weekly reports show the current work log, including for already paid weeks.
// Keep these display fields separate from the recorded earnings/tax amounts.
export function payrollReportTimeFields(workTotals) {
  return {
    rows: workTotals.rows,
    totalReg: workTotals.totalReg,
    mainHours: workTotals.mainHours,
    overtimeHours: workTotals.overtimeHours,
  }
}
