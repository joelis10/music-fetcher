import { useState } from 'react'
import type { Fact } from '../../shared/types.ts'
import { Dialog } from './Dialog.tsx'
import { Icon } from './Icon.tsx'

// Times come from the server as ISO dates, because only the browser knows your time zone.
const readable = (value: string) => (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? new Date(value).toLocaleString() : value)

/** An info button that opens the technical side of a problem. Nothing if there isn't any. */
export function Details({ about, facts }: { about: string; facts?: Fact[] }) {
  const [open, setOpen] = useState(false)
  if (!facts?.length) return null
  return (
    <>
      <button className="info" aria-label={`Technical details: ${about}`} title="Technical details" onClick={() => setOpen(true)}>
        <Icon name="info" />
      </button>
      {open && (
        <Dialog title="Technical details" onClose={() => setOpen(false)}>
          {(close) => (
            <>
              <dl className="facts">
                {facts.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{readable(value)}</dd>
                  </div>
                ))}
              </dl>
              <button className="button quiet" autoFocus onClick={close}>
                Close
              </button>
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
