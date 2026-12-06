// Official percentage-method period tables, Rates A/B (effective Oct 1, 2020).
// https://nj.gov/treasury/taxation/pdf/withholdingtables.pdf
// Published period bases have independent rounding; annualizing differs by cents.
const tables = {
 A: {
  rates:[.015,.02,.039,.061,.07,.099,.118],
  weekly:[[0,385,673,769,1442,9615,19231],[0,5.77,11.54,15.29,56.35,628.46,1580.38]],
  biweekly:[[0,769,1346,1538,2885,19231,38462],[0,12,23,31,113,1257,3161]],
  semimonthly:[[0,833,1458,1667,3125,20833,41667],[0,13,25,33,122,1362,3424]],
  monthly:[[0,1667,2917,3333,6250,41667,83333],[0,25,50,66,244,2723,6848]],
 },
 B: {
  rates:[.015,.02,.027,.039,.061,.07,.099,.118],
  weekly:[[0,385,962,1346,1538,2885,9615,19231],[0,5.77,17.31,27.69,35.19,117.31,588.46,1540.38]],
  biweekly:[[0,769,1923,2692,3077,5769,19231,38462],[0,12,35,55,70,235,1177,3081]],
  semimonthly:[[0,833,2083,2917,3333,6250,20833,41667],[0,12.5,37.5,59.99,76.25,254.19,1275,3338]],
  monthly:[[0,1667,4167,5833,6667,12500,41667,83333],[0,25,75,120,153,508,2550,6675]],
 },
}
const allowance = {weekly:19.2,biweekly:38.4,semimonthly:41.6,monthly:83.3}
export function njResidentWithholding({grossPay,rate='A',period='weekly',allowances=0,additional=0,exempt=false}) {
 if(exempt) return 0
 const table=tables[rate]?.[period]
 if(!table) throw Error('Unsupported NJ withholding table')
 const taxable=Math.max(0,grossPay-allowances*allowance[period])
 const [limits,bases]=table
 for(let index=limits.length-1;index>=0;index--){
  if(taxable>limits[index]) return Math.round((bases[index]+(taxable-limits[index])*tables[rate].rates[index]+additional+Number.EPSILON)*100)/100
 }
 return Math.round((additional+Number.EPSILON)*100)/100
}
