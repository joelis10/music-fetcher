import { AsyncLocalStorage } from 'node:async_hooks'
import type { Fact } from '../shared/types.ts'
import { userAgent } from './config.ts'
import type { DiskPool } from './disk.ts'
import { countAnswer, debug } from './log.ts'

export class HttpError extends Error {
  status: number
  body: unknown
  /** The technical side, for the details dialog. */
  details?: Fact[]
  constructor(message: string, status: number, body?: unknown, details?: Fact[]) {
    super(message)
    this.status = status
    this.body = body
    this.details = details
  }
}

export class NotJsonError extends HttpError {
  constructor(service: string, details?: Fact[]) {
    super(`${service} didn't return JSON. Check its URL.`, 502, undefined, details)
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface Options {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  timeout?: number
}

function explainStatus(service: string, status: number): string {
  if (status === 404) return `${service} doesn't have this`
  if (status === 401 || status === 403) return `${service} refused access`
  if (status === 429) return `${service} is limiting how often this app can ask`
  return status >= 500 ? `${service} is having problems right now` : `${service} didn't accept the request`
}

/** What the service itself said about an error. Services differ in where they put it. */
const said = (body: any): string | undefined => {
  const parts = [body?.message ?? body?.error, body?.description].filter((p) => typeof p === 'string' && p)
  return parts.length ? parts.join('\n').slice(0, 2000) : undefined
}

/** `service` names the upstream in error messages, so URLs (which may hold keys) never leak. */
export async function fetchJson<T = any>(service: string, url: string, options: Options = {}): Promise<T> {
  const start = Date.now()
  // Never the query: it can hold keys.
  const request = `${service} ${options.method ?? 'GET'} ${new URL(url).pathname}`
  const facts = (response: string, extra: [string, string | undefined][] = []): Fact[] =>
    [
      ['Service', service],
      ['Request', `${options.method ?? 'GET'} ${new URL(url).pathname}`],
      ['Response', `${response} after ${Date.now() - start} ms`],
      ['Time', new Date().toISOString()],
      ...extra,
    ].filter((fact): fact is Fact => Boolean(fact[1]))
  let response: Response
  try {
    response = await fetch(url, {
      method: options.method,
      headers: {
        accept: 'application/json',
        'user-agent': userAgent,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...options.headers,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeout ?? 20_000),
    })
  } catch (error) {
    const timedOut = (error as Error).name === 'TimeoutError'
    debug(`${request}: ${timedOut ? 'timed out' : 'unreachable'} after ${Date.now() - start}ms`)
    // The code only, such as ECONNREFUSED: the message has the address.
    const cause = ((error as Error).cause as { code?: string } | undefined)?.code
    throw new HttpError(
      timedOut ? `${service} took too long to respond` : `Can't reach ${service}`,
      502,
      undefined,
      facts(timedOut ? 'None, gave up' : 'None, connection failed', [['Cause', cause]]),
    )
  }
  const text = await response.text()
  countAnswer(service)
  debug(`${request}: ${response.status} in ${Date.now() - start}ms`)
  let body: any
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    if (response.ok) throw new NotJsonError(service, facts(`${response.status}, but not JSON`))
  }
  if (!response.ok) {
    const status = `${response.status} ${response.statusText}`.trim()
    throw new HttpError(explainStatus(service, response.status), response.status, body, facts(status, [['Message', said(body)]]))
  }
  return body as T
}

interface Entry {
  expires: number
  /** When a value being replaced expired. */
  staleSince?: number
  value?: unknown
  pending?: Promise<unknown>
}
const store = new Map<string, Entry>()
const MAX_ENTRIES = 3000

/**
 * Results that live this long are reference data: they're kept on disk across restarts, and an expired
 * one is served straight away while a new one loads. Shorter ones, like library status, are neither.
 */
const LONG_LIVED_SECONDS = 1800
let disk: DiskPool | undefined
export const persistTo = (pool: DiskPool | undefined) => {
  disk = pool
}

async function readDisk(key: string): Promise<Entry | undefined> {
  try {
    const saved = JSON.parse((await disk?.get(key))?.toString() ?? 'null')
    if (saved?.key === key) return { expires: saved.expires, value: saved.value }
  } catch {} // Unreadable, so load it again.
}

function remember(key: string, entry: Entry) {
  store.delete(key)
  store.set(key, entry)
  if (store.size > MAX_ENTRIES) store.delete(store.keys().next().value!)
}

/**
 * `load` must return plain JSON data. Results outlive updates of this app, so use a new key whenever
 * their shape changes. Memoise with a TTL, share in-flight calls, and serve the
 * last good value if a refresh fails.
 */
export function cached<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
  /** How long after expiry to keep answering with the old value while a new one loads. */
  staleSeconds = ttlSeconds >= LONG_LIVED_SECONDS ? Infinity : 0,
): Promise<T> {
  const longLived = ttlSeconds >= LONG_LIVED_SECONDS
  const hit = store.get(key)
  const known = hit !== undefined && 'value' in hit
  const usable = known && (hit.staleSince ?? hit.expires) + staleSeconds * 1000 > Date.now()
  if (known && (hit.expires > Date.now() || (usable && hit.pending))) return Promise.resolve(hit.value as T)
  if (hit?.pending) return hit.pending as Promise<T>

  // Stands for this load. If an invalidation removes it meanwhile, the result must not be stored.
  const entry: Entry = { ...hit, expires: 0, staleSince: hit?.staleSince ?? hit?.expires }
  store.set(key, entry)

  const refresh = async (previous?: Entry): Promise<T> => {
    try {
      const value = await load()
      if (store.get(key) === entry) {
        const expires = Date.now() + ttlSeconds * 1000
        remember(key, { value, expires })
        if (longLived) void disk?.set(key, JSON.stringify({ key, expires, value }))
      }
      return value
    } catch (error) {
      const current = store.get(key) === entry
      if (previous) {
        const retryIn = longLived ? 300_000 : 30_000
        if (current) store.set(key, { value: previous.value, expires: Date.now() + retryIn })
        return previous.value as T
      }
      if (current) store.delete(key)
      throw error
    }
  }

  const pending = (async (): Promise<T> => {
    if (known || !longLived) return refresh(known ? hit : undefined)
    const saved = await readDisk(key)
    if (!saved) return refresh()
    if (store.get(key) === entry) remember(key, saved)
    // An expired copy starts its own background refresh on this second pass.
    return saved.expires > Date.now() ? (saved.value as T) : cached(key, ttlSeconds, load, staleSeconds)
  })()
  // Callers often start a load and await it later. Without this, a failure in between would be an
  // unhandled rejection, which stops the process. They still see the error when they await.
  pending.catch(() => {})
  entry.pending = pending
  return usable ? Promise.resolve(hit.value as T) : pending
}

/**
 * Resolve to undefined if `promise` fails or takes longer than `ms`. The work itself carries on, so
 * a slow source still fills the cache for next time.
 */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), sleep(ms).then(() => undefined)])
}

export function invalidate(prefix: string) {
  for (const key of store.keys()) if (key.startsWith(prefix)) store.delete(key)
}

/** Reload on next use, but keep answering with the old value until that's done. */
export function expire(key: string) {
  const entry = store.get(key)
  if (!entry || !('value' in entry)) return void store.delete(key)
  // A new entry, so that a load already under way can't store its outdated result.
  store.set(key, { value: entry.value, expires: 0, staleSince: Date.now() })
}

const background = new AsyncLocalStorage<boolean>()
/** Requests made by `work` let the ones someone is waiting for go first. */
export const inBackground = <T>(work: () => Promise<T>): Promise<T> => background.run(true, work)

/** Start queued jobs at least `gapMs` apart. */
export function throttle(gapMs: number) {
  const urgent: (() => void)[] = []
  const later: (() => void)[] = []
  let last = -Infinity
  let running = false
  const run = async () => {
    running = true
    while (urgent.length || later.length) {
      const wait = last + gapMs - Date.now()
      if (wait > 0) await sleep(wait)
      last = Date.now()
      ;(urgent.shift() ?? later.shift())!()
    }
    running = false
  }
  return () =>
    new Promise<void>((resolve) => {
      ;(background.getStore() ? later : urgent).push(resolve)
      if (!running) void run()
    })
}
