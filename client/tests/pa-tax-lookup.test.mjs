import test from 'node:test'
import assert from 'node:assert/strict'
import { createPaTaxLookup, parseDcedResult, lookupDcedAddress } from '../server/paTaxLookup.mjs'

const values={lblHomePSD:'410601',lblWorkPSD:'410601',lblHomeAddress:'100 Sherman St, Muncy, Pennsylvania, 17756',lblWorkAddress:'100 Sherman St, Muncy, Pennsylvania, 17756',lblHomeMuniName:'MUNCY BORO',lblHomeSchoolDistrictName:'MUNCY SD',lblWorkMuniName:'MUNCY BORO',lblWorkSchoolDistrictName:'MUNCY SD',lblHomeREIT:'0.500 %',lblHomeSchoolReit:'1.250 %',lblWorkNREIT:'0.500 %',lblWorkLST:'$47.00',lblWorkLSTLow:'$12,000.00',lblWorkSchoolLST:'$5.00',lblWorkSchoolLSTLow:'$0.00',lblLSTTotal:'$52.00',lblRates:'as of 12/5/2026'}
const html=(overrides={})=>Object.entries({...values,...overrides}).map(([id,value])=>`<span id="ContentPlaceHolder1_${id}">${value}</span>`).join('')
const address={street:'100 Sherman Street',unit:'',city:'Muncy',state:'PA',zip:'17756'}

test('official response separates municipal/school EIT and preserves the nonexempt school LST portion',()=>{
 const result=parseDcedResult(html(),address)
 assert.equal(result.home.resident_eit_rate,1.75)
 assert.equal(result.work.nonresident_eit_rate,.5)
 assert.equal(result.work.lst_annual,52)
 assert.equal(result.work.lst_nonexempt_annual,5)
 assert.equal(result.work.lst_low_income_threshold,12000)
 assert.equal(result.rates_year,2026)
 const nj=parseDcedResult(html(),{...address,state:'NJ',city:'Example NJ town',zip:'07001'})
 assert.equal(nj.home.psd,'880000')
 assert.equal(nj.home.resident_eit_rate,0)
 assert.equal(nj.work.nonresident_eit_rate,.5)
})

test('ambiguous, incomplete, Philadelphia or inconsistent official responses fail without invented rates',()=>{
 for(const changed of [{lblHomeValidation:'Address not found'},{lblHomePSD:''},{lblHomePSD:'510101'},{lblLSTTotal:'$50.00'},{lblHomeREIT:''},{lblWorkMuniName:''}])assert.throws(()=>parseDcedResult(html(changed),address))
})

test('only a signed-in administrator can send a home address to the official lookup',async()=>{
 let calls=0
 const client={auth:{getUser:async()=>({data:{user:{id:'admin'}}})},rpc:async()=>({data:false})}
 const lookup=createPaTaxLookup({clientForToken:()=>client,lookup:async()=>{calls++;return {ok:true}}})
 assert.equal((await lookup({method:'GET'})).status,405)
 assert.equal((await lookup({method:'POST',body:{address}})).status,401)
 assert.equal((await lookup({method:'POST',authorization:'Bearer token',body:{address}})).status,403)
 assert.equal(calls,0)
 client.rpc=async()=>({data:true})
 assert.equal((await lookup({method:'POST',authorization:'Bearer token',body:{address:{...address,zip:'bad'}}})).status,400)
 assert.equal((await lookup({method:'POST',authorization:'Bearer token',body:{address}})).status,200)
 assert.equal(calls,1)
})

test('server posts viewstate and factory work address, and never submits an NJ home to the PA-only geocoder',async()=>{
 const requests=[]
 const fetchImpl=async(url,options)=>{
  requests.push({url,options})
  return new Response(options.method==='POST'?html():'<input type="hidden" name="__VIEWSTATE" value="a&amp;b" />',{status:200})
 }
 await lookupDcedAddress({...address,state:'NJ',street:'PRIVATE NJ HOME'},{fetchImpl})
 const form=requests[1].options.body
 assert.equal(form.get('__VIEWSTATE'),'a&b')
 assert.equal(form.get('ctl00$ContentPlaceHolder1$txtWorkStreet'),'100 Sherman Street')
 assert.equal(form.get('ctl00$ContentPlaceHolder1$txtHomeStreet'),'100 Sherman Street')
 assert.ok(!form.toString().includes('PRIVATE'))
})
