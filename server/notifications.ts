import { Router } from 'express'
import { sendNotification, type PushSubscription } from 'web-push'
import type { PushSettings } from '../shared/types.ts'
import { dropPush, pushKeys, pushSubscriptions, readAccount, saveProgress, savePush } from './account.ts'
import { tokenOf } from './auth.ts'
import { HttpError, inBackground, sleep } from './http.ts'
import * as lidarr from './lidarr.ts'
import { describeError, log } from './log.ts'
import { begin, check, type Notice } from './watcher.ts'

const CHECK_MS = 30_000
/** Push services want a contact for the app sending. Apple refuses made-up ones. */
const SUBJECT = 'https://github.com/joelis10/music-fetcher'

function parse(body: any): PushSubscription {
  const { endpoint, keys } = body ?? {}
  const short = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
  if (!short(endpoint, 2000) || !URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:') {
    throw new HttpError('Not a push subscription', 400)
  }
  if (!short(keys?.p256dh, 200) || !short(keys?.auth, 100)) throw new HttpError('Not a push subscription', 400)
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

/** Whether the push service took it. A device that has unsubscribed is forgotten. */
async function send(subscription: PushSubscription, notice: Notice): Promise<boolean> {
  const { publicKey, privateKey } = pushKeys()
  const service = new URL(subscription.endpoint).hostname
  for (let attempt = 1; ; attempt++) {
    try {
      await sendNotification(subscription, JSON.stringify({ ...notice, url: '/activity' }), {
        vapidDetails: { subject: SUBJECT, publicKey, privateKey },
        TTL: 86_400,
        urgency: 'high', // Android holds others back while the phone is idle.
        timeout: 15_000,
      })
      return true
    } catch (error) {
      const { statusCode: status, message } = error as Error & { statusCode?: number }
      if (status === 404 || status === 410) {
        dropPush(subscription.endpoint)
        log('A device no longer accepts notifications, so it was removed')
        return false
      }
      const passing = !status || status === 429 || status >= 500
      if (!passing || attempt === 3) {
        log(`Couldn't send a notification through ${service}: ${status ?? message}`)
        return false
      }
      await sleep(attempt * 5000)
    }
  }
}

async function checkDownloads() {
  const subscriptions = pushSubscriptions()
  if (!subscriptions.length || !lidarr.enabled()) return
  const before = readAccount()?.push?.progress
  if (!before) return saveProgress(begin(await lidarr.latestEvent(), await lidarr.troubles()))
  const [history, troubles] = await Promise.all([lidarr.eventsSince(before.date), lidarr.troubles()])
  const { notices, after } = check(before, history, troubles)
  // Saved first: a crash while sending should lose a notification rather than repeat it forever.
  if (JSON.stringify(after) !== JSON.stringify(before)) saveProgress(after)
  for (const notice of notices) log(`Notifying ${subscriptions.length} device${subscriptions.length > 1 ? 's' : ''}: ${notice.title}`)
  await Promise.all(subscriptions.flatMap((s) => notices.map((notice) => send(s, notice))))
}

/** Lidarr can't reach us without being set up to, so ask it. Does nothing until someone turns notifications on. */
export function watchDownloads() {
  let lastProblem = ''
  const run = async () => {
    try {
      await inBackground(checkDownloads)
      lastProblem = ''
    } catch (error) {
      const problem = describeError(error)
      if (problem !== lastProblem) log(`Can't check downloads for notifications: ${problem}`)
      lastProblem = problem
    }
    setTimeout(run, CHECK_MS).unref()
  }
  void run()
}

export const notifications = Router()

notifications.get('/', (_req, res) => void res.json({ publicKey: pushKeys().publicKey } satisfies PushSettings))

notifications.post('/', (req, res) => {
  const first = !pushSubscriptions().length
  savePush(tokenOf(req)!, parse(req.body))
  // Start from now, not from when notifications were last on.
  if (first) saveProgress(undefined)
  if (first) void inBackground(checkDownloads).catch(() => {}) // Tried again by the timer.
  res.json({ ok: true })
})

notifications.delete('/', (req, res) => {
  savePush(tokenOf(req)!, undefined)
  res.json({ ok: true })
})

notifications.post('/test', async (req, res) => {
  const [mine] = pushSubscriptions(tokenOf(req))
  if (!mine) throw new HttpError('Notifications are off on this device', 409)
  const sent = await send(mine, { title: 'Notifications are working', body: 'You’ll hear about your downloads here.', tag: 'test' })
  if (!sent) throw new HttpError('The push service didn’t accept it. Turn notifications off and on again.', 502)
  res.json({ ok: true })
})
