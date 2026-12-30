import { useEffect, useRef, useState } from 'react'

const waiting = new WeakMap<Element, () => void>()
const observer = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue
    observer.unobserve(target)
    waiting.get(target)?.()
  }
})

/** Whether an element has been on screen yet, so its entrance isn't over before anyone gets to it. */
export function useSeen<T extends Element>() {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = ref.current!
    waiting.set(element, () => setSeen(true))
    observer.observe(element)
    return () => observer.unobserve(element)
  }, [])
  return [ref, seen] as const
}

// Which pictures this device has shown before. Browsers don't tell in advance whether something is in
// their cache, and by the time a picture has loaded it's too late to show it at once.
const KEY = 'pictures'
const MOST = 1500
const pictures = new Set<string>()
try {
  for (const id of (localStorage.getItem(KEY) ?? '').split(' ')) if (id) pictures.add(id)
} catch {} // Storage is blocked, so this only lasts until a reload.

/** Short, and the same for every size of a picture. */
function pictureId(src: string): string {
  let hash = 0
  for (const char of src.replace(/\/(250|500)$|&size=\d+$/, '')) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0
  return (hash >>> 0).toString(36)
}
export const isFamiliar = (src: string) => pictures.has(pictureId(src))

let saving: ReturnType<typeof setTimeout> | undefined
export function remember(src: string) {
  const id = pictureId(src)
  if (pictures.has(id)) return
  pictures.add(id)
  saving ??= setTimeout(() => {
    saving = undefined
    try {
      localStorage.setItem(KEY, [...pictures].slice(-MOST).join(' '))
    } catch {}
  }, 500)
}

/** True from opening the app until you scroll or go somewhere, once per session. Reloading doesn't count as opening. */
let opening = false
try {
  opening = !sessionStorage.getItem('opened')
  sessionStorage.setItem('opened', 'yes')
} catch {}
export const isOpening = () => opening
export const endOpening = () => {
  opening = false
}
addEventListener('scroll', endOpening, { once: true, passive: true })
