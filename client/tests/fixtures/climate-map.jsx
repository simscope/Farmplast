// Synthetic localhost data only; this fixture never reads cloud settings.
import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import ClimateMap from '../../src/components/monitoring/pa/ClimateMap'
import {AuthContext} from '../../src/context/authContextValue'

const params = new URLSearchParams(location.search)
const endpoint = '/__synthetic__/climate-map?client=' + encodeURIComponent(params.get('client') || 'default')
window.climateMapFixture = {reads: 0, saves: 0}
async function request(method, payload) {
  const response = await fetch(endpoint, {method, cache: 'no-store',
    headers: {'Content-Type': 'application/json'}, body: payload ? JSON.stringify(payload) : undefined})
  const value = await response.json()
  if (!response.ok) throw Object.assign(new Error(value.error), {code: value.code})
  return value
}
const layoutStore = {
  read() { window.climateMapFixture.reads++; return request('GET') },
  save(positions, revision) { window.climateMapFixture.saves++; return request('PATCH', {positions, revision}) },
}
const zones = [
  {id: 'pa-zone-1', name: 'Zone 1', temperatureF: 55, secondTemperatureF: 57, connection: 'ONLINE'},
  {id: 'pa-zone-2', name: 'Zone 2', temperatureF: 56, secondTemperatureF: 58, connection: 'ONLINE'},
]
export default function Fixture() {
  const [selected, setSelected] = useState('')
  const profile = params.has('viewer') ? null : {id: 'synthetic-admin', role: 'admin'}
  return <AuthContext.Provider value={{profile, user: profile ? {id: profile.id} : null}}>
    <ClimateMap zones={zones} onOpen={setSelected} layoutStore={layoutStore} />
    <output aria-label="Selected zone">{selected}</output>
  </AuthContext.Provider>
}
createRoot(document.getElementById('root')).render(<Fixture />)
