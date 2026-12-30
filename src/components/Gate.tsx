import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AuthState } from '../../shared/types.ts'
import { api, onSignedOut, saveTheme, send } from '../api.ts'
import { currentTheme, keepTheme } from '../theme.ts'
import { Dialog } from './Dialog.tsx'
import { Logo } from './Logo.tsx'

/** Browsers count localhost as secure, since nothing leaves the machine. */
const isExposed = () => location.protocol === 'http:' && !window.isSecureContext

function InsecureWarning() {
  const [open, setOpen] = useState(isExposed)
  if (!open) return null
  return (
    <Dialog title="This connection isn’t secure" onClose={() => setOpen(false)}>
      {(close) => (
        <>
          <p>You’re using HTTP, so others on the network could read your password. HTTPS is safer, especially away from home.</p>
          <button className="button" onClick={close}>
            Continue anyway
          </button>
        </>
      )}
    </Dialog>
  )
}

function SignIn({ isNew, onDone }: { isNew: boolean; onDone: (state: AuthState) => void }) {
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const { username, password, again } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>
    if (isNew && password !== again) return setError("Those passwords don't match")
    setBusy(true)
    setError(undefined)
    try {
      onDone(await send<AuthState>(isNew ? 'auth/account' : 'auth/sign-in', 'POST', { username, password }))
    } catch (problem) {
      setError((problem as Error).message)
      setBusy(false)
    }
  }
  return (
    <form className="sign-in" onSubmit={submit}>
      <Logo />
      <h1>{isNew ? 'Create your account' : 'Sign in'}</h1>
      {isNew && <p>This will be the only account. Nobody else can sign up after you.</p>}
      <label>
        Username
        <input name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required maxLength={64} autoFocus />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          autoComplete={isNew ? 'new-password' : 'current-password'}
          required
          minLength={isNew ? 8 : undefined}
          maxLength={256}
          aria-describedby={isNew ? 'password-hint' : undefined}
        />
        {isNew && <small id="password-hint">At least 8 characters</small>}
      </label>
      {isNew && (
        <label>
          Password again
          <input name="again" type="password" autoComplete="new-password" required maxLength={256} />
        </label>
      )}
      {error && (
        <p className="wrong" role="alert">
          {error}
        </p>
      )}
      <button className="button" disabled={busy}>
        {busy ? 'One moment…' : isNew ? 'Create account' : 'Sign in'}
      </button>
    </form>
  )
}

/** Shows the app only once the server has confirmed who you are. */
export function Gate({ children }: { children: (username: string) => ReactNode }) {
  const [auth, setAuth] = useState<AuthState>()
  const [error, setError] = useState<Error>()
  const accept = (next: AuthState) => {
    if (next.state === 'in') {
      const { colour, accent } = currentTheme()
      if (next.theme) keepTheme(next.theme)
      // Nothing chosen for the account yet, so it starts with what this device has.
      else if (colour || accent) saveTheme({ colour, accent })
    }
    setAuth(next)
  }
  const check = () => {
    setError(undefined)
    api<AuthState>('auth').then(accept, setError)
  }
  useEffect(() => {
    check()
    return onSignedOut(() => setAuth({ state: 'out' }))
  }, [])
  if (error) {
    return (
      <div className="sign-in">
        <Logo />
        <p role="alert">{error.message}</p>
        <button className="button" onClick={check}>
          Try again
        </button>
      </div>
    )
  }
  if (!auth) return null
  if (auth.state === 'in') return children(auth.username)
  return (
    <>
      <SignIn key={auth.state} isNew={auth.state === 'new'} onDone={accept} />
      <InsecureWarning />
    </>
  )
}
