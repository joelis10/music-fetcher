import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Escape and tapping outside both close it. `children` gets a function that does too. */
export function Dialog(props: { title: string; onClose: () => void; children: (close: () => void) => ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  const close = () => dialog.current?.close()
  // Outside the page, so the styles of wherever it was opened don't reach it.
  return createPortal(
    <dialog
      ref={dialog}
      className="dialog"
      aria-label={props.title}
      onClose={props.onClose}
      onClick={(event) => event.target === dialog.current && close()}
    >
      <div>
        <h2>{props.title}</h2>
        {props.children(close)}
      </div>
    </dialog>,
    document.body,
  )
}
