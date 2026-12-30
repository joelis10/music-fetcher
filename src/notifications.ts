import type { PushSettings } from '../shared/types.ts'
import { api, send } from './api.ts'

export type PushState = 'on' | 'off' | 'blocked' | 'insecure' | 'install' | 'unsupported'

const registration = () => navigator.serviceWorker.getRegistration()

export async function pushState(): Promise<PushState> {
  if (!window.isSecureContext) return 'insecure'
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    // iPhones and iPads only offer notifications to apps on the home screen. iPads say they're Macs.
    const apple = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    return apple ? 'install' : 'unsupported'
  }
  if (Notification.permission === 'denied') return 'blocked'
  const worker = await registration()
  if (!worker) return 'unsupported'
  return Notification.permission === 'granted' && (await worker.pushManager.getSubscription()) ? 'on' : 'off'
}

const toBase64Url = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Makes sure this device is subscribed with the server's current key, and that the server knows. */
async function subscribe() {
  const worker = (await registration())!
  const { publicKey } = await api<PushSettings>('notifications')
  let subscription = await worker.pushManager.getSubscription()
  const key = subscription?.options.applicationServerKey
  // The server has a new key if its account was made again.
  if (subscription && key && toBase64Url(key) !== publicKey) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
  await send('notifications', 'POST', subscription.toJSON())
}

/** Has to be called from a tap, or browsers won't ask. */
export async function turnOn() {
  // An unanswered question isn't an error. The button just stays as it was.
  if ((await Notification.requestPermission()) !== 'granted') return
  await subscribe()
}

export async function turnOff() {
  await send('notifications', 'DELETE')
  await forgetDevice()
}

/** Without telling the server, for when it has already dropped this session. */
export async function forgetDevice() {
  if (!('serviceWorker' in navigator)) return
  const subscription = await (await registration())?.pushManager?.getSubscription()
  await subscription?.unsubscribe()
}

/** A subscription belongs to a session, so after signing in again the server needs it again. */
export async function resumeNotifications() {
  if ((await pushState()) === 'on') await subscribe()
}
