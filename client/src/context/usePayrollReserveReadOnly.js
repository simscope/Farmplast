import { useSyncExternalStore } from 'react'

// A shared external store also reaches the check preview's separate React root.
// Only the gateway's explicit active status unlocks a standby build.
export function createPayrollReserveState(standbyBuild) {
  let mode = null
  const listeners = new Set()
  const getSnapshot = () => Boolean(standbyBuild && mode !== 'active')
  return {
    getSnapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    updateStatus(status) {
      const previous = getSnapshot()
      mode = status?.mode === 'active' ? 'active' : null
      if (previous !== getSnapshot()) listeners.forEach(listener => listener())
    },
  }
}
const state = createPayrollReserveState(import.meta.env?.VITE_PAYROLL_STANDBY === '1')
export const updatePayrollReserveStatus = status => state.updateStatus(status)
export const getPayrollReserveReadOnly = () => state.getSnapshot()
export function usePayrollReserveReadOnly() {
  return useSyncExternalStore(state.subscribe, state.getSnapshot, state.getSnapshot)
}
