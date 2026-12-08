// Actual monitoring screens and shell with an isolated synthetic account.
import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter, Route, Routes} from 'react-router-dom'
import {AuthContext} from '../../src/context/authContextValue'
import {supabase} from '../../src/lib/supabase'
import AppShell from '../../src/components/AppShell'
import MonitoringNJPage from '../../src/pages/MonitoringNJPage'
import MonitoringPAPage from '../../src/pages/MonitoringPAPage'
import MonitoringPASectionPage from '../../src/pages/MonitoringPASectionPage'
import Chiller1HMIPage from '../../src/pages/Chiller1HMIPage'
import Chiller2HMIPage from '../../src/pages/Chiller2HMIPage'
import Chiller3HMIPage from '../../src/pages/Chiller3HMIPage'
import BarrelDetailPage from '../../src/pages/BarrelDetailPage'
import ClimateProgramming from '../../src/pages/ClimateProgramming'
import '../../src/index.css'

const user={id:'synthetic-monitoring-admin',email:'synthetic@example.invalid'}
supabase.auth.getSession=async()=>({data:{session:{access_token:'synthetic-local-token',user}},error:null})
const route=new URLSearchParams(location.search).get('route')||'/monitoring/nj'
createRoot(document.getElementById('root')).render(<AuthContext.Provider value={{user,profile:{...user,role:'admin'}}}>
  <MemoryRouter initialEntries={[route]}><AppShell><Routes>
    <Route path="/monitoring/nj" element={<MonitoringNJPage/>}/>
    <Route path="/monitoring/nj/chiller-1" element={<Chiller1HMIPage/>}/>
    <Route path="/monitoring/nj/chiller-2" element={<Chiller2HMIPage/>}/>
    <Route path="/monitoring/nj/chiller-3" element={<Chiller3HMIPage/>}/>
    <Route path="/monitoring/nj/barrel-1" element={<BarrelDetailPage barrelNumber={1}/>}/>
    <Route path="/monitoring/nj/barrel-2" element={<BarrelDetailPage barrelNumber={2}/>}/>
    <Route path="/monitoring/pa" element={<MonitoringPAPage/>}/>
    {['chillers','barrels','machines','climate'].map(section=><Route key={section} path={'/monitoring/pa/'+section} element={<MonitoringPASectionPage section={section}/>}/>)}
    <Route path="/monitoring/pa/climate/programming" element={<ClimateProgramming/>}/>
  </Routes></AppShell></MemoryRouter>
</AuthContext.Provider>)
