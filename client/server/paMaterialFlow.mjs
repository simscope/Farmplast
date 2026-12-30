import { limitedBytes, MSI_ORIGIN } from './climateWire.mjs'

// Called only after the PA operator login and allowlist have been verified.
// The gateway read key and the user's login never cross into each other's API.
export async function readMaterialFlow(env) {
  if (env.NJ_TELEMETRY_UPSTREAM !== MSI_ORIGIN || !env.NJ_TELEMETRY_READ_KEY) {
    throw new Error('MSI telemetry not configured')
  }
  const response = await fetch(MSI_ORIGIN + '/v1/read/pa-r8', {
    headers: { Authorization: 'Bearer ' + env.NJ_TELEMETRY_READ_KEY },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(2500),
  })
  if (!response.ok) throw new Error('MSI telemetry unavailable')
  const { online, ageMs, frame } = JSON.parse((await limitedBytes(response.body, 1024)).toString('utf8'))
  const validAge = Number.isSafeInteger(ageMs) && ageMs >= 0
  if (online === false && (ageMs === null || validAge) && frame === null) return { online, ageMs, frame }
  if (online !== true || !validAge || ageMs >= 3500 ||
      typeof frame !== 'string' || !/^[A-Za-z0-9+/]{283}=$/.test(frame)) {
    throw new Error('Invalid MSI telemetry')
  }
  return { online, ageMs, frame }
}
