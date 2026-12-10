import React, { Suspense, lazy } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'

import ProtectedRoute from './components/ProtectedRoute'
import PayrollReserveBoundary from './components/PayrollReserveBoundary'
import AppShell from './components/AppShell'

const LoginPage = lazy(() => import('./pages/LoginPage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const SafetyPage = lazy(() => import('./pages/SafetyPage'))
const MonitoringPage = lazy(() => import('./pages/MonitoringPage'))
const MonitoringNJPage = lazy(() => import('./pages/MonitoringNJPage'))
const MonitoringPAPage = lazy(() => import('./pages/MonitoringPAPage'))
const ClimateProgramming = lazy(() => import('./pages/ClimateProgramming'))
const MonitoringPASectionPage = lazy(() => import('./pages/MonitoringPASectionPage'))
const FormerEmployeesPage = lazy(() => import('./pages/FormerEmployeesPage'))
const ZktReviewPage = lazy(() => import('./pages/ZktReviewPage'))
const EmployeeDetailsPage = lazy(() => import('./pages/EmployeeDetailsPage'))
const EmployeePayStubPage = lazy(() => import('./pages/EmployeePayStubPage'))
const Chiller1HMIPage = lazy(() => import('./pages/Chiller1HMIPage'))
const Chiller2HMIPage = lazy(() => import('./pages/Chiller2HMIPage'))
const Chiller3HMIPage = lazy(() => import('./pages/Chiller3HMIPage'))
const BarrelDetailPage = lazy(() => import('./pages/BarrelDetailPage'))
const BackupPage = lazy(() => import('./pages/BackupPage'))

function PageFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#020817] px-4 text-sm font-semibold text-slate-300">
      Loading...
    </div>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell>
      <PayrollReserveBoundary>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/login" element={<LoginPage />} />

          <Route path="/monitoring" element={<MonitoringPage />} />
          <Route path="/monitoring/nj" element={<MonitoringNJPage />} />
          <Route path="/monitoring/nj/barrel-1" element={<BarrelDetailPage key="barrel-1" barrelNumber={1} />} />
          <Route path="/monitoring/nj/barrel-2" element={<BarrelDetailPage key="barrel-2" barrelNumber={2} />} />
          <Route path="/monitoring/pa" element={<MonitoringPAPage />} />
          <Route path="/monitoring/pa/chillers" element={<MonitoringPASectionPage section="chillers" />} />
          <Route path="/monitoring/pa/barrels" element={<MonitoringPASectionPage section="barrels" />} />
          <Route path="/monitoring/pa/machines" element={<MonitoringPASectionPage section="machines" />} />
          <Route path="/monitoring/pa/climate/programming" element={<ProtectedRoute roles={['admin']}><ClimateProgramming /></ProtectedRoute>} />
          <Route path="/monitoring/pa/climate" element={<MonitoringPASectionPage section="climate" />} />

          <Route
            path="/monitoring/nj/chiller-1"
            element={<Chiller1HMIPage />}
          />

          <Route
            path="/monitoring/nj/chiller-2"
            element={<Chiller2HMIPage />}
          />

          <Route
            path="/monitoring/nj/chiller-3"
            element={<Chiller3HMIPage />}
          />

          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/safety"
            element={<ProtectedRoute roles={['admin']}><SafetyPage /></ProtectedRoute>}
          />

          <Route
            path="/admin/backup"
            element={
              <ProtectedRoute roles={['admin']}>
                <BackupPage />
              </ProtectedRoute>
            }
          />

          <Route path="/employees" element={<Navigate to="/dashboard" replace />} />

          <Route
            path="/employees/former"
            element={
              <ProtectedRoute roles={['admin']}>
                <FormerEmployeesPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/employees/:employeeId/paystub"
            element={
              <ProtectedRoute>
                <EmployeePayStubPage />
              </ProtectedRoute>
            }
          />

          <Route path="/employees/zkt-review" element={<ProtectedRoute roles={['admin']}><ZktReviewPage /></ProtectedRoute>} />

          <Route
            path="/employees/:id"
            element={
              <ProtectedRoute>
                <EmployeeDetailsPage />
              </ProtectedRoute>
            }
          />
        </Routes>
      </Suspense>
      </PayrollReserveBoundary>
      </AppShell>
    </AuthProvider>
  )
}
