import type { ReactNode } from 'react'
import { Dialog } from './Dialog.tsx'

export function Confirm(props: { title: string; children: ReactNode; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      {(close) => (
        <>
          {props.children}
          <div className="actions">
            <button
              className="button"
              onClick={() => {
                props.onConfirm()
                close()
              }}
            >
              {props.action}
            </button>
            <button className="button quiet" autoFocus onClick={close}>
              Cancel
            </button>
          </div>
        </>
      )}
    </Dialog>
  )
}
