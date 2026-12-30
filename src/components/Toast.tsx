import { useEffect, useSyncExternalStore } from 'react'

type Message = { id: number; text: string; tone: 'ok' | 'error' }
let current: Message | undefined
const listeners = new Set<() => void>()
const set = (next?: Message) => {
  current = next
  listeners.forEach((notify) => notify())
}

export const toast = (text: string, tone: Message['tone'] = 'ok') =>
  set({ id: (current?.id ?? 0) + 1, text, tone })

export function Toaster() {
  const message = useSyncExternalStore(
    (notify) => (listeners.add(notify), () => listeners.delete(notify)),
    () => current,
  )
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => set(undefined), message.tone === 'error' ? 8000 : 3500)
    return () => clearTimeout(timer)
  }, [message])
  return (
    <div className="toaster" role="status">
      {message && (
        <button key={message.id} className={`toast ${message.tone}`} onClick={() => set(undefined)}>
          {message.text}
        </button>
      )}
    </div>
  )
}
