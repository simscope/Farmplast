import test from 'node:test'
import assert from 'node:assert/strict'
import { calculatePaystubDetails } from '../src/lib/payrollTaxMath.js'

// Complete output captured before PA changes at c4c8ff9bb00d2e04f456c09294400864af871a54.
const cases = [
  {
    "name": "weekly single",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29"
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 1000,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 62,
          "taxableWages": 1000
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 4.25,
          "taxableWages": 1000
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.9,
          "taxableWages": 1000
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.3,
          "taxableWages": 1000
        }
      ],
      "totalEmployeeTaxes": 192.36,
      "ytdEmployeeTaxes": 192.36,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 807.64,
      "ytdNetPay": 807.64,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 1000,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "biweekly W4 adjustments",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 2400
      },
      "taxProfile": {
        "federal_filing_status": "headOfHousehold",
        "federal_w4_step3": 1200,
        "federal_w4_step4a": 5000,
        "federal_w4_step4b": 1200,
        "federal_w4_step4c": 15,
        "nj_withholding_rate": "B",
        "nj_allowances": 2,
        "nj_additional_withholding": 8
      },
      "periodStart": "2026-11-16",
      "periodEnd": "2026-11-29"
    },
    "expected": {
      "rows": [],
      "grossPay": 2400,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 2400,
      "overtimeLabor": 0,
      "ytdGrossPay": 2400,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 149.29
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 148.8,
          "taxableWages": 2400
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 34.8,
          "taxableWages": 2400
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 53.42
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 10.2,
          "taxableWages": 2400
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 4.56,
          "taxableWages": 2400
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 5.52,
          "taxableWages": 2400
        }
      ],
      "totalEmployeeTaxes": 406.59,
      "ytdEmployeeTaxes": 406.59,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 1993.41,
      "ytdNetPay": 1993.41,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "biweekly",
        "periodsPerYear": 26,
        "federalFilingStatus": "headOfHousehold",
        "njRateCode": "B",
        "njAllowances": 2,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 2400,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "monthly salary",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "monthly",
        "monthly_salary": 5200
      },
      "taxProfile": {
        "federal_filing_status": "married",
        "nj_withholding_rate": "B"
      },
      "periodStart": "2026-11-01",
      "periodEnd": "2026-11-30"
    },
    "expected": {
      "rows": [],
      "grossPay": 6500,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 6500,
      "overtimeLabor": 0,
      "ytdGrossPay": 6500,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 416.7
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 403,
          "taxableWages": 6500
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 94.25,
          "taxableWages": 6500
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 146
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 27.62,
          "taxableWages": 6500
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 12.35,
          "taxableWages": 6500
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 14.95,
          "taxableWages": 6500
        }
      ],
      "totalEmployeeTaxes": 1114.87,
      "ytdEmployeeTaxes": 1114.87,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 5385.13,
      "ytdNetPay": 5385.13,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "monthly",
        "periodsPerYear": 12,
        "federalFilingStatus": "married",
        "njRateCode": "B",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 6500,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "social security cap",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "priorYtdGross": 184450
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 185450,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 3.1,
          "taxableWages": 50
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 0,
          "taxableWages": 0
        }
      ],
      "totalEmployeeTaxes": 125.01,
      "ytdEmployeeTaxes": 125.01,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 874.99,
      "ytdNetPay": 874.99,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 184450,
        "ytdGrossAfter": 185450,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "additional medicare crossing",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "priorYtdGross": 199500
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 200500,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "medicare",
          "label": "Medicare + Additional Medicare",
          "amount": 19,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 0,
          "taxableWages": 0
        }
      ],
      "totalEmployeeTaxes": 126.41,
      "ytdEmployeeTaxes": 126.41,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 873.59,
      "ytdNetPay": 873.59,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 199500,
        "ytdGrossAfter": 200500,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "NJ wage bases crossing",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "priorYtdGross": 44750
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 45750,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 62,
          "taxableWages": 1000
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 0.21,
          "taxableWages": 50
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.9,
          "taxableWages": 1000
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.3,
          "taxableWages": 1000
        }
      ],
      "totalEmployeeTaxes": 188.32,
      "ytdEmployeeTaxes": 188.32,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 811.68,
      "ytdNetPay": 811.68,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 44750,
        "ytdGrossAfter": 45750,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "NJ DI FLI cap crossing",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "priorYtdGross": 171050
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 172050,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 62,
          "taxableWages": 1000
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 0.1,
          "taxableWages": 50
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 0.12,
          "taxableWages": 50
        }
      ],
      "totalEmployeeTaxes": 184.13,
      "ytdEmployeeTaxes": 184.13,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 815.87,
      "ytdNetPay": 815.87,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 171050,
        "ytdGrossAfter": 172050,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "contractor",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "1099",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "deductions": {
        "rent": 40,
        "water": 2.5
      }
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 1000,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 0
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 0,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 0
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 0,
          "taxableWages": 0
        }
      ],
      "totalEmployeeTaxes": 0,
      "ytdEmployeeTaxes": 0,
      "deductions": {
        "rent": 40,
        "electric": 0,
        "water": 2.5,
        "clean": 0,
        "transport": 0,
        "ytdRent": 40,
        "ytdElectric": 0,
        "ytdWater": 2.5,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 42.5,
        "ytdTotal": 42.5
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 957.5,
      "ytdNetPay": 957.5,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 1000,
        "isTaxExempt": true
      }
    }
  },
  {
    "name": "other employer form",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "Other",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "reimbursements": 17.75
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 1000,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 0
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 0,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 0
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 0,
          "taxableWages": 0
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 0,
          "taxableWages": 0
        }
      ],
      "totalEmployeeTaxes": 0,
      "ytdEmployeeTaxes": 0,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 17.75,
      "ytdReimbursements": 17.75,
      "netPay": 1017.75,
      "ytdNetPay": 1017.75,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 1000,
        "isTaxExempt": true
      }
    }
  },
  {
    "name": "NJ exemption",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "taxProfile": {
        "nj_exempt": true
      }
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 1000,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 62,
          "taxableWages": 1000
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 0
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 4.25,
          "taxableWages": 1000
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.9,
          "taxableWages": 1000
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.3,
          "taxableWages": 1000
        }
      ],
      "totalEmployeeTaxes": 162.99,
      "ytdEmployeeTaxes": 162.99,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 837.01,
      "ytdNetPay": 837.01,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 1000,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "recorded payment",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "priorYtdGross": 6000,
      "priorYtdEmployeeTaxes": 1200,
      "priorYtdNetPay": 4800,
      "recordedPayment": {
        "employee_tax": 150,
        "net_pay": 850
      }
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 7000,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 62,
          "taxableWages": 1000
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 4.25,
          "taxableWages": 1000
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.9,
          "taxableWages": 1000
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.3,
          "taxableWages": 1000
        }
      ],
      "totalEmployeeTaxes": 192.36,
      "ytdEmployeeTaxes": 1350,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 807.64,
      "ytdNetPay": 5650,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 6000,
        "ytdGrossAfter": 7000,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "missing location retains NJ",
    "input": {
      "employee": {
        "employer_form": "W2",
        "pay_type": "one_time",
        "monthly_salary": 1000
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29"
    },
    "expected": {
      "rows": [],
      "grossPay": 1000,
      "mainHours": 0,
      "overtimeHours": 0,
      "regularRate": 0,
      "overtimeRate": 0,
      "mainLabor": 1000,
      "overtimeLabor": 0,
      "ytdGrossPay": 1000,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 78.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 62,
          "taxableWages": 1000
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 14.5,
          "taxableWages": 1000
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 29.37
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 4.25,
          "taxableWages": 1000
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.9,
          "taxableWages": 1000
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.3,
          "taxableWages": 1000
        }
      ],
      "totalEmployeeTaxes": 192.36,
      "ytdEmployeeTaxes": 192.36,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 807.64,
      "ytdNetPay": 807.64,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 1000,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "hourly overtime false",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "hourly",
        "monthly_salary": 1000,
        "hourly_rate": 20,
        "overtime_enabled": false,
        "downtime_enabled": false
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "logs": [
        {
          "work_date": "2026-11-23",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-24",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-25",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-26",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-27",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        }
      ]
    },
    "expected": {
      "rows": [
        {
          "work_date": "2026-11-23",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-24",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-25",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-26",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-27",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        }
      ],
      "grossPay": 900,
      "mainHours": 45,
      "overtimeHours": 0,
      "regularRate": 20,
      "overtimeRate": 0,
      "mainLabor": 900,
      "overtimeLabor": 0,
      "ytdGrossPay": 900,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 66.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 55.8,
          "taxableWages": 900
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 13.05,
          "taxableWages": 900
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 23.27
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 3.82,
          "taxableWages": 900
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.71,
          "taxableWages": 900
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.07,
          "taxableWages": 900
        }
      ],
      "totalEmployeeTaxes": 165.76,
      "ytdEmployeeTaxes": 165.76,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 734.24,
      "ytdNetPay": 734.24,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 900,
        "isTaxExempt": false
      }
    }
  },
  {
    "name": "hourly overtime true",
    "input": {
      "employee": {
        "plant_location": "NJ",
        "employer_form": "W2",
        "pay_type": "hourly",
        "monthly_salary": 1000,
        "hourly_rate": 20,
        "overtime_enabled": true,
        "downtime_enabled": false
      },
      "periodStart": "2026-11-23",
      "periodEnd": "2026-11-29",
      "logs": [
        {
          "work_date": "2026-11-23",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-24",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-25",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-26",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        },
        {
          "work_date": "2026-11-27",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0
        }
      ]
    },
    "expected": {
      "rows": [
        {
          "work_date": "2026-11-23",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-24",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-25",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-26",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        },
        {
          "work_date": "2026-11-27",
          "time_in": "08:00",
          "time_out": "17:00",
          "source": "manual",
          "lunch_hours": 0,
          "downtime_hours": 0,
          "shift_letter": "D",
          "reg_hours": 9,
          "labor_amount": 180
        }
      ],
      "grossPay": 950,
      "mainHours": 40,
      "overtimeHours": 5,
      "regularRate": 20,
      "overtimeRate": 30,
      "mainLabor": 800,
      "overtimeLabor": 150,
      "ytdGrossPay": 950,
      "employeeTaxes": [
        {
          "key": "federalIncomeTax",
          "label": "Federal Income Tax",
          "amount": 72.04
        },
        {
          "key": "socialSecurity",
          "label": "Social Security",
          "amount": 58.9,
          "taxableWages": 950
        },
        {
          "key": "medicare",
          "label": "Medicare",
          "amount": 13.78,
          "taxableWages": 950
        },
        {
          "key": "njStateIncomeTax",
          "label": "NJ State Income Tax",
          "amount": 26.32
        },
        {
          "key": "njSuiWorkforce",
          "label": "NJ SUI / Workforce Development",
          "amount": 4.04,
          "taxableWages": 950
        },
        {
          "key": "njDisabilityInsurance",
          "label": "NJ Disability Insurance",
          "amount": 1.81,
          "taxableWages": 950
        },
        {
          "key": "njFamilyLeaveInsurance",
          "label": "NJ Family Leave Insurance",
          "amount": 2.19,
          "taxableWages": 950
        }
      ],
      "totalEmployeeTaxes": 179.08,
      "ytdEmployeeTaxes": 179.08,
      "deductions": {
        "rent": 0,
        "electric": 0,
        "water": 0,
        "clean": 0,
        "transport": 0,
        "ytdRent": 0,
        "ytdElectric": 0,
        "ytdWater": 0,
        "ytdClean": 0,
        "ytdTransport": 0,
        "total": 0,
        "ytdTotal": 0
      },
      "reimbursements": 0,
      "ytdReimbursements": 0,
      "netPay": 770.92,
      "ytdNetPay": 770.92,
      "taxMeta": {
        "year": 2026,
        "payPeriod": "weekly",
        "periodsPerYear": 52,
        "federalFilingStatus": "single",
        "njRateCode": "A",
        "njAllowances": 0,
        "ytdGrossBefore": 0,
        "ytdGrossAfter": 950,
        "isTaxExempt": false
      }
    }
  }
]

for (const { name, input, expected } of cases) {
  test(`NJ unchanged: ${name}`, () => {
    assert.deepEqual(calculatePaystubDetails(input), expected)
  })
}
