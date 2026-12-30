import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { ServiceStatus, Theme } from '../../shared/types.ts'
import { api, saveTheme, send, signOut } from '../api.ts'
import { Problem } from '../components/Cards.tsx'
import { Details } from '../components/Details.tsx'
import { Icon } from '../components/Icon.tsx'
import { toast } from '../components/Toast.tsx'
import { pushState, turnOff, turnOn, type PushState } from '../notifications.ts'
import { COLOURS, DEFAULT_ACCENT, currentTheme, keepTheme, palette, readable } from '../theme.ts'

/** `none` is the choice that leaves it up to the app. */
function Swatches(props: {
  none: { name: string; background: string }
  value?: string
  onChoose: (colour?: string) => void
}) {
  const { none, value, onChoose } = props
  const custom = value && !COLOURS.some((c) => c.colour === value) ? value : undefined
  const options = [{ ...none, colour: undefined }, ...COLOURS.map((c) => ({ ...c, background: c.colour }))]
  return (
    <div className="swatches">
      {options.map(({ name, colour, background }) => (
        <button
          key={name}
          type="button"
          className="swatch"
          style={{ background }}
          title={name}
          aria-label={name}
          aria-pressed={value === colour}
          onClick={() => onChoose(colour)}
        >
          {value === colour && <Icon name="check" />}
        </button>
      ))}
      <label className="custom-colour">
        <span className="swatch" style={custom ? { background: readable(custom) } : undefined}>
          <Icon name={custom ? 'check' : 'plus'} />
        </span>
        Custom
        <input type="color" value={value ?? DEFAULT_ACCENT} onChange={(event) => onChoose(event.target.value)} />
      </label>
    </div>
  )
}

function AppColour() {
  const [theme, setTheme] = useState(currentTheme)
  const [startOpen] = useState(Boolean(theme.accent))
  const change = (part: Theme) => {
    const next = { ...theme, ...part }
    setTheme(next)
    keepTheme(next)
    saveTheme(next)
  }
  const matching = palette({ colour: theme.colour }).accent
  return (
    <section>
      <header className="section-head">
        <h2>App colour</h2>
      </header>
      <Swatches
        none={{ name: 'Original', background: `linear-gradient(135deg, #6fb598 50%, ${DEFAULT_ACCENT} 50%)` }}
        value={theme.colour}
        onChoose={(colour) => change({ colour })}
      />
      <details className="expand" open={startOpen}>
        <summary>Use a different accent</summary>
        <p className="muted">For buttons, links and progress bars. The first one matches your app colour.</p>
        <Swatches
          none={{ name: 'Match app colour', background: matching }}
          value={theme.accent}
          onChoose={(accent) => change({ accent })}
        />
        {theme.accent && palette(theme).accent !== theme.accent && (
          <p className="muted">Lightened a little so text stays readable.</p>
        )}
      </details>
    </section>
  )
}

const label = { ok: 'Working', error: 'Problem', off: 'Not set up' }

function Services() {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['status'],
    queryFn: ({ signal }) => api<ServiceStatus[]>('status', { signal }),
    staleTime: 0,
  })
  return (
    <section>
      <header className="section-head">
        <h2>Services</h2>
      </header>
      {error ? (
        <Problem what="Can't check services right now" error={error} retry={refetch} />
      ) : (
        <>
          <ul className="services">
            {data?.map((service) => (
              <li key={service.name}>
                <div>
                  <strong>{service.name}</strong>
                  <span className={`health ${service.state}`}>{label[service.state]}</span>
                </div>
                <div className="note">
                  <p>{service.detail}</p>
                  <Details about={service.name} facts={service.details} />
                </div>
                {service.env.length > 0 && <code>{service.env.join('  ')}</code>}
              </li>
            ))}
          </ul>
          <button className="button quiet" disabled={isFetching} onClick={() => refetch()}>
            {isFetching ? 'Checking…' : 'Check again'}
          </button>
        </>
      )}
    </section>
  )
}

const pushHelp: Record<PushState, string> = {
  on: 'This device is told when a download finishes, fails or needs your help.',
  off: 'Hear on this device when a download finishes, fails or needs your help.',
  blocked: 'Notifications are blocked. Allow them for this site in your browser or phone settings, then come back.',
  insecure: 'Notifications need a secure connection. Open the app at an address that starts with https://.',
  install: 'On iPhone and iPad, add the app to your home screen first: Share > Add to Home Screen. Then open it from there.',
  unsupported: 'This browser doesn’t support notifications.',
}

function Notifications() {
  const client = useQueryClient()
  const { data: state } = useQuery({
    queryKey: ['push'],
    queryFn: pushState,
    staleTime: 0,
    refetchOnWindowFocus: 'always', // They may be back from changing the permission.
  })
  const toggle = useMutation({
    mutationFn: () => (state === 'on' ? turnOff() : turnOn()),
    onError: (error) => toast(`Couldn’t turn notifications ${state === 'on' ? 'off' : 'on'}. ${error.message}`, 'error'),
    onSettled: () => client.invalidateQueries({ queryKey: ['push'] }),
  })
  const test = useMutation({
    mutationFn: () => send('notifications/test', 'POST'),
    onError: (error) => toast(`Couldn’t send a test. ${error.message}`, 'error'),
  })
  if (!state) return null
  return (
    <section>
      <header className="section-head">
        <h2>Notifications</h2>
      </header>
      <div className="setting">
        <p>{pushHelp[state]}</p>
        {(state === 'on' || state === 'off') && (
          <div>
            {state === 'on' && (
              <button className="button quiet" disabled={test.isPending} onClick={() => test.mutate()}>
                Send a test
              </button>
            )}
            <button className={state === 'on' ? 'button quiet' : 'button'} disabled={toggle.isPending} onClick={() => toggle.mutate()}>
              {state === 'on' ? 'Turn off' : 'Turn on'}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

function Account({ username }: { username: string }) {
  const leave = useMutation({ mutationFn: signOut, onError: (error) => toast(`Couldn't sign out. ${error.message}`, 'error') })
  return (
    <section>
      <header className="section-head">
        <h2>Account</h2>
      </header>
      <div className="setting">
        <p>
          Signed in as <strong>{username}</strong>
        </p>
        <button className="button quiet" disabled={leave.isPending} onClick={() => leave.mutate()}>
          Sign out
        </button>
      </div>
    </section>
  )
}

export function Settings({ username }: { username: string }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>Settings</h1>
      </header>
      <AppColour />
      <Notifications />
      <Services />
      <Account username={username} />
    </div>
  )
}
