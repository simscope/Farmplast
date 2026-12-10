export class SacsOpenError extends Error {
  constructor(status = 0) {
    super('Safety could not be opened')
    this.status = status
  }
}

export function getSacsLoginUrl(adminUrl, origin) {
  try {
    const base = new URL(adminUrl)
    if (base.protocol !== 'https:' || base.origin !== origin || base.username || base.password
      || base.search || base.hash || !['/sacs', '/sacs/'].includes(base.pathname)) throw new SacsOpenError()
    base.pathname = '/sacs/'
    return new URL('login', base).href
  } catch { throw new SacsOpenError() }
}

export async function createEmbeddedSacsHandoff({ adminUrl, origin, client, fetchImpl = fetch, signal }) {
  getSacsLoginUrl(adminUrl, origin)
  signal?.throwIfAborted()
  const { data, error } = await client.auth.getSession()
  signal?.throwIfAborted()
  if (error || !data?.session?.access_token) throw new SacsOpenError(401)
  const response = await fetchImpl('/api/sacs-sso', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
    body: '{}', cache: 'no-store', signal,
  })
  if (!response.ok) throw new SacsOpenError(response.status)
  const result = await response.json()
  signal?.throwIfAborted()
  let target
  try { target = new URL(result.url) } catch { throw new SacsOpenError() }
  if (target.protocol !== 'https:' || target.origin !== origin || target.pathname !== '/auth/farmplast'
    || target.username || target.password || target.hash
    || [...target.searchParams.keys()].join() !== 'code'
    || !/^[a-f0-9]{64}$/.test(target.searchParams.get('code') || '')) throw new SacsOpenError()
  return target.href
}
