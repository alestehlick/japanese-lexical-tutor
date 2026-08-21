import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import App from '../App'
import { cloudConfiguration } from './config'
import { getSupabaseClient } from './supabase'
import { getSyncState, hasStagedMediaForAnotherAccount, listOutbox } from '../persistence/syncDb'
import { clearLocalDeviceData } from '../persistence/db'

export function AuthGate() {
  const localOnlyTest = import.meta.env.VITE_E2E_LOCAL_ONLY === 'true'
  const configured = !localOnlyTest && cloudConfiguration() !== null
  const [loading, setLoading] = useState(configured)
  const [session, setSession] = useState<Session | null>(null)
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [linkedToOtherAccount, setLinkedToOtherAccount] = useState(false)
  const [checkingDeviceLink, setCheckingDeviceLink] = useState(configured)

  useEffect(() => {
    if (!configured) return
    const client = getSupabaseClient()
    void client.auth.getSession().then(({ data, error }) => {
      if (error) setMessage(error.message)
      setSession(data.session)
      if (!data.session) { setLinkedToOtherAccount(false); setCheckingDeviceLink(false) }
      setLoading(false)
    })
    const { data } = client.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      setCheckingDeviceLink(Boolean(next))
      if (!next) setLinkedToOtherAccount(false)
      setLoading(false)
    })
    return () => data.subscription.unsubscribe()
  }, [configured])

  useEffect(() => {
    if (!session) return
    void Promise.all([getSyncState(), hasStagedMediaForAnotherAccount(session.user.id)]).then(([state, stagedForOtherAccount]) => {
      setLinkedToOtherAccount(Boolean((state && state.userId !== session.user.id) || stagedForOtherAccount))
      setCheckingDeviceLink(false)
    })
  }, [session])

  async function requestLink() {
    setMessage('')
    const normalized = email.trim().toLowerCase()
    if (!normalized) return
    const redirect = new URL(import.meta.env.BASE_URL, window.location.origin).href
    const { error } = await getSupabaseClient().auth.signInWithOtp({
      email: normalized,
      options: { emailRedirectTo: redirect, shouldCreateUser: true },
    })
    setMessage(error ? error.message : 'Check your email on this device, then return here.')
  }

  if (!configured && (import.meta.env.DEV || localOnlyTest)) return <App />
  if (!configured) {
    return <div className="app"><main className="auth-shell"><div><span>Private collection</span><h1>Cloud setup required</h1><p>This production build has no private database connection. Study remains locked so it cannot create a second local-only collection.</p></div></main></div>
  }
  if (loading || checkingDeviceLink) return <div className="app"><main className="loading-shell"><p>Unlocking your private collection…</p></main></div>
  if (!session) {
    return (
      <div className="app">
        <main className="auth-shell">
          <form onSubmit={(event) => { event.preventDefault(); void requestLink() }}>
            <span>Japanese lexical tutor</span>
            <h1>Private collection</h1>
            <p>Enter your email. We’ll send a secure sign-in link; no password is stored by this app.</p>
            <label><span>Email</span><input type="email" inputMode="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
            <button className="primary-action" type="submit">Send secure link</button>
            {message && <p className="auth-message" role="status">{message}</p>}
          </form>
        </main>
      </div>
    )
  }
  if (linkedToOtherAccount) {
    return (
      <div className="app"><main className="auth-shell"><div>
        <span>Device privacy</span><h1>Another account used this device</h1>
        <p>The previous account’s encrypted-in-transit offline cache is still on this device. It will not be merged with this account.</p>
        <button className="primary-action" type="button" onClick={() => void (async () => {
          if (!window.confirm('Remove the previous account’s offline collection from this device? This cannot recover unsynchronized work.')) return
          await clearLocalDeviceData()
          window.location.reload()
        })()}>Remove old offline copy</button>
      </div></main></div>
    )
  }
  return <App cloudUserId={session.user.id} cloudEmail={session.user.email ?? ''} onSignOut={async () => {
    const pending = await listOutbox()
    if (pending.length) { window.alert('This device still has unsynchronized work. Reconnect and wait for “Private collection synced” before locking it.'); return }
    if (!window.confirm('Lock this device? The offline copy stays on this device and remains inaccessible until this account signs in again.')) return
    const { error } = await getSupabaseClient().auth.signOut()
    if (error) setMessage(error.message)
  }} />
}
