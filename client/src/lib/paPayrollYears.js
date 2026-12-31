// Select by the New York pay date. Previously issued checks use their stored snapshot.
// PA DOR Employer Withholding and PA DLI UC employee contributions on gross wages.
// Federal limits: IRS Pub. 15, section 6, and https://www.ssa.gov/oact/cola/cbb.html
export const PA_PAYROLL_YEARS = Object.freeze({
  2026: { incomePercent: 3.07, ucPercent: 0.07, socialSecurityWageBase: 184500 },
  2027: { incomePercent: 3.07, ucPercent: 0.07, socialSecurityWageBase: 192300 },
})

// 2027 IRS Pub. 15-T, Worksheet 1A (p. 10) and automated schedules (p. 12).
// https://www.irs.gov/publications/p15t
// Each row holds the annual lower bound, base withholding and marginal percent.
const standard = {
  single: [
    [0, 0, 0], [8000, 0, 10], [20800, 1280, 12], [60025, 5987, 22],
    [117125, 18549, 24], [216325, 42357, 32], [272550, 60349, 35], [669375, 199237.75, 37],
  ],
  married: [
    [0, 0, 0], [20300, 0, 10], [45900, 2560, 12], [124350, 11974, 22],
    [238550, 37098, 24], [436950, 84714, 32], [549400, 120698, 35], [813950, 213290.50, 37],
  ],
  headOfHousehold: [
    [0, 0, 0], [16325, 0, 10], [34575, 1825, 12], [85975, 7993, 22],
    [125425, 16672, 24], [224625, 40480, 32], [280875, 58480, 35], [677675, 197360, 37],
  ],
}
const multipleJobs = {
  single: [
    [0, 0, 0], [8300, 0, 10], [14700, 640, 12], [34313, 2993.50, 22],
    [62863, 9274.50, 24], [112463, 21178.50, 32], [140575, 30174.50, 35], [338988, 99618.88, 37],
  ],
  married: [
    [0, 0, 0], [16600, 0, 10], [29400, 1280, 12], [68625, 5987, 22],
    [125725, 18549, 24], [224925, 42357, 32], [281150, 60349, 35], [413425, 106645.25, 37],
  ],
  headOfHousehold: [
    [0, 0, 0], [12463, 0, 10], [21588, 912.50, 12], [47288, 3996.50, 22],
    [67013, 8336, 24], [116613, 20240, 32], [144738, 29240, 35], [343138, 98680, 37],
  ],
}

// Work in hundredths of a cent until the final per-paycheck rounding.
export function federalWithholding2027({
  grossPay, periodsPerYear, filingStatus, step2, otherIncome, deductions, credits, additional,
}) {
  const cents = value => Math.round(value * 100)
  const adjustment = step2 ? 0 : filingStatus === 'married' ? 12900 : 8600
  const wages = Math.max(0, cents(grossPay) * periodsPerYear + cents(otherIncome)
    - cents(deductions) - cents(adjustment))
  const schedule = (step2 ? multipleJobs : standard)[filingStatus]
  const [floor, base, rate] = schedule.findLast(([limit]) => wages >= cents(limit))
  const annualTax = cents(base) * 100 + (wages - cents(floor)) * rate
  const afterCredits = Math.max(0, annualTax - cents(credits) * 100)
  return (Math.round(afterCredits / (100 * periodsPerYear)) + cents(additional)) / 100
}
