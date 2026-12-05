import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuthProfileLoader } from '../src/utils/authProfileLoader.js'

const alice = { id: 'alice', email: 'alice@example.invalid' }
const bob = { id: 'bob', email: 'bob@example.invalid' }
const aliceProfile = { id: alice.id, email: alice.email, role: 'admin', full_name: 'Alice' }
const bobProfile = { id: bob.id, email: bob.email, role: 'user', full_name: 'Bob' }
const fallback = user => ({ id: user.id, email: user.email, role: 'user' })
const flush = async () => { await Promise.resolve(); await Promise.resolve() }

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function environment() {
  const requests = [], changes = [], errors = []
  let current
  const loader = createAuthProfileLoader({
    readProfile(user) {
      const pending = deferred()
      requests.push({ user, ...pending })
      return pending.promise
    },
    getFallbackProfile: fallback,
    onChange(value) {
      current = { profile: value.profile, loading: value.loading }
      changes.push(current)
    },
    onError(error) { errors.push(error) },
  })
  return { loader, requests, changes, errors, state: () => current }
}

test('a new identity blocks until its first profile read, then releases the initial loading state', async () => {
  const env = environment()
  const pending = env.loader.applyUser(alice)
  assert.deepEqual(env.state(), { profile: fallback(alice), loading: true })
  await flush()
  assert.equal(env.requests.length, 1)
  assert.equal(env.requests[0].user.id, alice.id)
  env.requests[0].resolve(aliceProfile)
  assert.deepEqual(await pending, aliceProfile)
  assert.deepEqual(env.state(), { profile: aliceProfile, loading: false })
  assert.deepEqual(env.errors, [])
  env.loader.dispose()
})

test('same-user session refresh keeps the displayed profile and never blocks the mounted page', async () => {
  const env = environment()
  const first = env.loader.applyUser(alice)
  await flush()
  env.requests[0].resolve(aliceProfile)
  await first
  env.changes.length = 0

  const pending = env.loader.applyUser({ ...alice, token_version: 'refreshed' })
  await flush()
  assert.equal(env.requests.length, 2)
  assert.ok(env.changes.every(change => change.loading === false))
  assert.ok(env.changes.every(change => change.profile === aliceProfile))
  const updated = { ...aliceProfile, full_name: 'Alice Updated' }
  env.requests[1].resolve(updated)
  assert.deepEqual(await pending, updated)
  assert.deepEqual(env.state(), { profile: updated, loading: false })
  assert.ok(env.changes.every(change => change.loading === false))
  env.loader.dispose()
})

test('overlapping initial and background events share one profile read per in-flight identity', async () => {
  const env = environment()
  const first = env.loader.applyUser(alice)
  const duplicate = env.loader.applyUser({ ...alice })
  await flush()
  assert.equal(env.requests.length, 1)
  env.requests[0].resolve(aliceProfile)
  assert.deepEqual(await Promise.all([first, duplicate]), [aliceProfile, aliceProfile])

  env.changes.length = 0
  const refresh = env.loader.applyUser(alice)
  const duplicateRefresh = env.loader.applyUser({ ...alice })
  await flush()
  assert.equal(env.requests.length, 2)
  assert.ok(env.changes.every(change => change.loading === false))
  env.requests[1].resolve(aliceProfile)
  assert.deepEqual(await Promise.all([refresh, duplicateRefresh]), [aliceProfile, aliceProfile])
  assert.ok(env.changes.every(change => change.loading === false))
  env.loader.dispose()
})

test('sign-out clears immediately and a pending read cannot restore the former user', async () => {
  const env = environment()
  const pending = env.loader.applyUser(alice)
  await flush()
  const signedOut = env.loader.applyUser(null)
  assert.deepEqual(env.state(), { profile: null, loading: false })
  assert.equal(await signedOut, null)
  const changesAfterSignOut = env.changes.length
  env.requests[0].resolve(aliceProfile)
  await pending
  assert.equal(env.changes.length, changesAfterSignOut)
  assert.deepEqual(env.state(), { profile: null, loading: false })
  env.loader.dispose()
})

test('switching users ignores the previous response without releasing the new user loading state', async () => {
  const env = environment()
  const first = env.loader.applyUser(alice)
  await flush()
  const second = env.loader.applyUser(bob)
  await flush()
  assert.equal(env.requests.length, 2)
  assert.deepEqual(env.state(), { profile: fallback(bob), loading: true })
  const changesAfterSwitch = env.changes.length
  env.requests[0].resolve(aliceProfile)
  await first
  assert.equal(env.changes.length, changesAfterSwitch)
  assert.deepEqual(env.state(), { profile: fallback(bob), loading: true })
  env.requests[1].resolve(bobProfile)
  assert.deepEqual(await second, bobProfile)
  assert.deepEqual(env.state(), { profile: bobProfile, loading: false })
  env.loader.dispose()
})

test('signing back in with the same ID starts a fresh generation rather than reusing a pre-sign-out read', async () => {
  const env = environment()
  const oldRead = env.loader.applyUser(alice)
  await flush()
  await env.loader.applyUser(null)
  const freshRead = env.loader.applyUser({ ...alice })
  await flush()
  assert.equal(env.requests.length, 2)
  const changesAfterSignIn = env.changes.length
  env.requests[0].resolve({ ...aliceProfile, full_name: 'Obsolete profile' })
  await oldRead
  assert.equal(env.changes.length, changesAfterSignIn)
  assert.deepEqual(env.state(), { profile: fallback(alice), loading: true })
  env.requests[1].resolve(aliceProfile)
  await freshRead
  assert.deepEqual(env.state(), { profile: aliceProfile, loading: false })
  env.loader.dispose()
})

test('a background failure retains the last profile, stays nonblocking and permits another refresh', async () => {
  const env = environment()
  const first = env.loader.applyUser(alice)
  await flush()
  env.requests[0].resolve(aliceProfile)
  await first
  env.changes.length = 0

  const failed = env.loader.applyUser(alice)
  await flush()
  const error = new Error('profile temporarily unavailable')
  env.requests[1].reject(error)
  await failed
  assert.deepEqual(env.state(), { profile: aliceProfile, loading: false })
  assert.ok(env.changes.every(change => change.loading === false))
  assert.deepEqual(env.errors, [error])

  const retry = env.loader.applyUser(alice)
  await flush()
  assert.equal(env.requests.length, 3)
  const updated = { ...aliceProfile, full_name: 'Recovered profile' }
  env.requests[2].resolve(updated)
  await retry
  assert.deepEqual(env.state(), { profile: updated, loading: false })
  assert.ok(env.changes.every(change => change.loading === false))
  env.loader.dispose()
})

test('an initial failure releases loading with the fallback profile and allows a successful retry', async () => {
  const env = environment()
  const first = env.loader.applyUser(alice)
  await flush()
  const error = new Error('initial profile failure')
  env.requests[0].reject(error)
  await first
  assert.deepEqual(env.state(), { profile: fallback(alice), loading: false })
  assert.deepEqual(env.errors, [error])

  env.changes.length = 0
  const retry = env.loader.applyUser(alice)
  await flush()
  assert.equal(env.requests.length, 2)
  env.requests[1].resolve(aliceProfile)
  await retry
  assert.deepEqual(env.state(), { profile: aliceProfile, loading: false })
  assert.ok(env.changes.every(change => change.loading === false))
  env.loader.dispose()
})

test('a missing initial database profile resolves to the fallback without trapping the page in loading', async () => {
  const env = environment()
  const first = env.loader.applyUser(alice)
  await flush()
  env.requests[0].resolve(null)
  await first
  assert.deepEqual(env.state(), { profile: fallback(alice), loading: false })
  assert.deepEqual(env.errors, [])
  env.loader.dispose()
})

test('stale errors and disposed callbacks cannot update the current page', async () => {
  const env = environment()
  const oldRead = env.loader.applyUser(alice)
  await flush()
  const currentRead = env.loader.applyUser(bob)
  await flush()
  env.requests[0].reject(new Error('old user error'))
  await oldRead
  assert.deepEqual(env.errors, [])
  assert.deepEqual(env.state(), { profile: fallback(bob), loading: true })

  env.loader.dispose()
  const changeCount = env.changes.length
  env.requests[1].resolve(bobProfile)
  await currentRead
  assert.equal(env.changes.length, changeCount)
  assert.deepEqual(env.errors, [])
  await env.loader.applyUser(alice)
  assert.equal(env.requests.length, 2)
  assert.equal(env.changes.length, changeCount)
})

test('a request rejected after disposal does not report an error or publish another state', async () => {
  const env = environment()
  const pending = env.loader.applyUser(alice)
  await flush()
  env.loader.dispose()
  const changeCount = env.changes.length
  env.requests[0].reject(new Error('abandoned request'))
  await pending
  assert.equal(env.changes.length, changeCount)
  assert.deepEqual(env.errors, [])
})
