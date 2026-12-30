export const flowRoute = '/monitoring/pa/barrels'

// Keep an explicit simulation choice for this user and tab only.
const simulationKey = user => 'farmplast.pa.material-flow.simulation.' + user.id

export function rememberFlowMode(mode, user) {
  if (!user?.id) return
  try {
    if (mode === 'simulation') sessionStorage.setItem(simulationKey(user), '1')
    else sessionStorage.removeItem(simulationKey(user))
  } catch { /* The URL still selects the mode if storage is unavailable. */ }
}

export function flowMode(search, user, loading) {
  const mode = new URLSearchParams(search).get('mode')
  if (mode === 'simulation' || mode === 'live') return mode
  if (!user?.id) return loading ? null : 'simulation'
  try {
    if (sessionStorage.getItem(simulationKey(user)) === '1') return 'simulation'
  } catch { /* Default to live monitoring for signed-in operators. */ }
  return 'live'
}
