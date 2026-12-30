import { useEffect, useRef, useSyncExternalStore } from 'react'
import { Icon } from './Icon.tsx'
import { toast } from './Toast.tsx'

// One shared player, so starting a preview stops the previous one.
let audio: HTMLAudioElement | undefined
let playing: string | undefined
const listeners = new Set<() => void>()
const setPlaying = (url?: string) => {
  playing = url
  listeners.forEach((notify) => notify())
}

export function stopPreview() {
  audio?.pause()
  setPlaying(undefined)
}

function play(url: string) {
  audio ??= new Audio()
  audio.onended = () => setPlaying(undefined)
  audio.src = url
  setPlaying(url)
  audio.play().catch((error: Error) => {
    if (error.name === 'AbortError') return // Another preview started first.
    setPlaying(undefined)
    toast("Couldn't play that preview. Reload the page and try again.", 'error')
  })
}

/** How far the playing preview is. Drawn every frame, because the player only reports it four times a second. */
function Progress() {
  const ring = useRef<SVGCircleElement>(null)
  useEffect(() => {
    let frame = 0
    const draw = () => {
      const done = audio?.duration ? audio.currentTime / audio.duration : 0
      ring.current?.style.setProperty('stroke-dashoffset', String(1 - done))
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <svg className="progress-ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r="17" />
      <circle ref={ring} cx="22" cy="22" r="17" pathLength="1" strokeDasharray="1" strokeDashoffset="1" />
    </svg>
  )
}

export function PreviewButton({ url, title }: { url?: string; title: string }) {
  const active = useSyncExternalStore(
    (notify) => (listeners.add(notify), () => listeners.delete(notify)),
    () => url !== undefined && playing === url,
  )
  if (!url) return <span className="preview-gap" />
  return (
    <button
      className={`preview ${active ? 'active' : ''}`}
      aria-label={active ? `Stop ${title}` : `Preview ${title}`}
      onClick={() => (active ? stopPreview() : play(url))}
    >
      {active && <Progress />}
      <Icon name={active ? 'pause' : 'play'} />
    </button>
  )
}
