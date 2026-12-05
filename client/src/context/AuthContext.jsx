import React, { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { AuthContext } from './authContextValue'
import { createAuthProfileLoader } from '../utils/authProfileLoader'

function buildFallbackProfile(authUser) {
  if (!authUser?.id) return null

  return {
    id: authUser.id,
    email: authUser.email || null,
    full_name: authUser.user_metadata?.full_name || '',
    role: authUser.user_metadata?.role || 'user',
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const [profileLoading, setProfileLoading] = useState(false)
  const profileLoaderRef = useRef(null)

  function applySession(nextSession) {
    const authUser = nextSession?.user || null

    setSession(nextSession || null)
    setUser(authUser)

    // The first profile load blocks the route; later checks for the same user
    // run in the background without replacing the page with Loading.
    void profileLoaderRef.current?.applyUser(authUser)
  }

  useEffect(() => {
    let mounted = true
    let authEventRevision = 0
    const profileLoader = createAuthProfileLoader({
      getFallbackProfile: buildFallbackProfile,
      async readProfile(authUser) {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', authUser.id)
          .maybeSingle()
        if (error) throw error
        return data
      },
      onChange(next) {
        if (!mounted) return
        setProfile(next.profile)
        setProfileLoading(next.loading)
      },
      onError: err => console.error('Error loading profile:', err),
    })
    profileLoaderRef.current = profileLoader

    async function initAuth() {
      const initialRevision = authEventRevision
      try {
        setLoading(true)

        const {
          data: { session: currentSession },
          error,
        } = await supabase.auth.getSession()

        if (!mounted || initialRevision !== authEventRevision) return

        if (error) {
          console.error('getSession error:', error)
          applySession(null)
          return
        }

        applySession(currentSession || null)
      } catch (err) {
        console.error('initAuth error:', err)

        if (mounted && initialRevision === authEventRevision) {
          applySession(null)
        }
      } finally {
        if (mounted) {
          setLoading(false)
        }
      }
    }

    initAuth()

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return
      authEventRevision += 1
      try {
        applySession(nextSession || null)
      } catch (err) {
        console.error('onAuthStateChange error:', err)
      } finally {
        if (mounted) {
          setLoading(false)
        }
      }
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
      profileLoader.dispose()
      if (profileLoaderRef.current === profileLoader) profileLoaderRef.current = null
    }
  }, [])

  async function signIn(email, password) {
    setLoading(true)

    try {
      const result = await supabase.auth.signInWithPassword({
        email,
        password,
      })

      if (result.error) {
        return result
      }

      applySession(result.data?.session || null)

      return result
    } catch (err) {
      console.error('signIn crash:', err)
      return {
        data: null,
        error: err,
      }
    } finally {
      setLoading(false)
    }
  }

  async function signOut() {
    setLoading(true)

    try {
      const result = await supabase.auth.signOut()
      applySession(null)
      return result
    } catch (err) {
      console.error('signOut crash:', err)
      return { error: err }
    } finally {
      setLoading(false)
    }
  }

  const value = useMemo(
    () => ({
      session,
      user,
      profile,
      loading: loading || profileLoading,
      signIn,
      signOut,
      isAuthenticated: !!user,
      role: profile?.role || 'user',
    }),
    [session, user, profile, loading, profileLoading]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
