// A renewed session for the same user must not unmount the current page.
export function createAuthProfileLoader({ readProfile, getFallbackProfile, onChange, onError = () => {} }) {
  let userId = null
  let generation = 0
  let pending = null
  let disposed = false
  let state = { profile: null, loading: false }

  function publish(next) {
    state = next
    onChange(next)
  }

  function applyUser(user) {
    if (disposed) return Promise.resolve(null)
    const nextId = user?.id || null
    if (!nextId) {
      generation += 1
      userId = null
      pending = null
      publish({ profile: null, loading: false })
      return Promise.resolve(null)
    }

    if (nextId !== userId) {
      generation += 1
      userId = nextId
      pending = null
      publish({ profile: getFallbackProfile(user), loading: true })
    }
    if (pending) return pending.promise

    const currentGeneration = generation
    const request = { promise: null }
    const isCurrent = () => !disposed && pending === request &&
      generation === currentGeneration && userId === nextId

    pending = request
    request.promise = Promise.resolve().then(() => readProfile(user)).then(profile => {
      const resolved = profile || getFallbackProfile(user)
      if (isCurrent()) publish({ profile: resolved, loading: false })
      return resolved
    }, error => {
      if (isCurrent()) {
        onError(error)
        // A failed background lookup keeps the already loaded profile.
        publish({ profile: state.profile || getFallbackProfile(user), loading: false })
      }
      return null
    }).finally(() => {
      if (pending === request) pending = null
    })
    return request.promise
  }

  return {
    applyUser,
    dispose() {
      disposed = true
      generation += 1
      pending = null
    },
  }
}
