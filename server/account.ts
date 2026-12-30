import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { generateVAPIDKeys, type PushSubscription } from 'web-push'
import type { Theme } from '../shared/types.ts'
import { config } from './config.ts'
import { HttpError } from './http.ts'
import type { Progress } from './watcher.ts'

/**
 * The one account, in a file of its own. Everything here reads and writes it in one go without
 * waiting in between, so the server and the command line tool can't undo each other's changes.
 */
interface Account {
  /** Part of the cookie's name. Browsers share cookies between ports, so instances on one host need their own. */
  id: string
  username: string
  password: string
  /** Notifications are part of a session, so signing out or resetting the password also ends them. */
  sessions: { token: string; expires: number; push?: PushSubscription }[]
  theme?: Theme
  push?: { publicKey: string; privateKey: string; progress?: Progress }
}

export const SESSION_MS = 90 * 86_400_000
const RENEW_AFTER_MS = 86_400_000
const MAX_SESSIONS = 50
export const MIN_PASSWORD = 8
const file = () => path.join(config.dataDir, 'account.json')

let known: { stamp: string; account: Account } | undefined

/** Undefined only if there's no file. A damaged one is an error, or it would let someone else sign up. */
export function readAccount(): Account | undefined {
  try {
    const { ino, mtimeMs, size } = statSync(file())
    const stamp = `${ino}:${mtimeMs}:${size}`
    if (known?.stamp !== stamp) {
      const account = JSON.parse(readFileSync(file(), 'utf8'))
      if (!account?.id || !account.username || !account.password || !Array.isArray(account.sessions)) throw new Error('incomplete')
      known = { stamp, account }
    }
    return structuredClone(known.account)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    console.error(`Can't read ${file()}: ${(error as Error).message}`)
    throw new HttpError("Can't read the account file. Check the server log.", 503)
  }
}

function writeAccount(account: Account) {
  const temporary = `${file()}.${process.pid}.tmp`
  try {
    mkdirSync(config.dataDir, { recursive: true })
    writeFileSync(temporary, JSON.stringify(account, null, 2), { mode: 0o600 })
    // `docker exec` can run as root, and the server still has to be able to read the file.
    if (process.getuid?.() === 0) {
      const { uid, gid } = statSync(config.dataDir)
      chownSync(temporary, uid, gid)
    }
    renameSync(temporary, file())
  } catch (error) {
    rmSync(temporary, { force: true })
    console.error(`Can't write ${file()}: ${(error as Error).message}`)
    throw new HttpError("Can't save the account. Check that the server can write to its data folder.", 503)
  }
}

// ---- Passwords -----------------------------------------------------------------------------

const COST = { N: 2 ** 16, r: 8, p: 2 }
const derive = (password: string, salt: Buffer, cost: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, { ...cost, maxmem: 256 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  )

// One at a time. Each takes 64 MB and a good part of a second, which is the point, but not all at once.
let last: Promise<unknown> = Promise.resolve()
let queued = 0
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (queued >= 10) throw new HttpError('Too many sign-in attempts. Try again in a moment.', 429)
  queued++
  const turn = last.then(work)
  last = turn.catch(() => {})
  return turn.finally(() => queued--)
}

async function hash(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await inTurn(() => derive(password, salt, COST))
  return [COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join(':')
}

async function matches(password: string, stored: string): Promise<boolean> {
  const [N, r, p, salt, key] = stored.split(':')
  const given = await inTurn(() => derive(password, Buffer.from(salt, 'base64'), { N: +N, r: +r, p: +p }))
  return timingSafeEqual(given, Buffer.from(key, 'base64'))
}

export function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new HttpError(`Use a password of at least ${MIN_PASSWORD} characters`, 400)
  }
  if (password.length > 256) throw new HttpError('That password is too long', 400)
  return password
}

export async function createAccount(name: unknown, password: unknown) {
  const username = typeof name === 'string' ? name.trim() : ''
  if (!username || username.length > 64) throw new HttpError('Choose a username of up to 64 characters', 400)
  const taken = () => {
    if (readAccount()) throw new HttpError('This app already has an account. Sign in instead.', 409)
  }
  checkPassword(password)
  taken()
  const hashed = await hash(password as string)
  taken() // Someone else may have been first in the meantime.
  writeAccount({ id: randomBytes(4).toString('hex'), username, password: hashed, sessions: [] })
}

/** Also signs out every device. */
export async function resetPassword(password: string) {
  const hashed = await hash(checkPassword(password))
  const account = readAccount()
  if (!account) throw new Error('There is no account yet')
  writeAccount({ ...account, password: hashed, sessions: [] })
}

export function saveTheme(given: { colour?: unknown; accent?: unknown } | undefined) {
  const colour = (value: unknown) => {
    if (value === undefined) return undefined
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new HttpError('Not a colour', 400)
    return value
  }
  const theme: Theme = { colour: colour(given?.colour), accent: colour(given?.accent) }
  const account = readAccount()
  if (account) writeAccount({ ...account, theme })
}

// ---- Sessions ------------------------------------------------------------------------------

/** Only a hash is kept, so the file alone can't be used to get in. */
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex')

/** A new session's token, or undefined if the name or password is wrong. */
export async function signIn(username: unknown, password: unknown): Promise<string | undefined> {
  const before = readAccount()
  if (!before) throw new HttpError('Create an account first', 409)
  if (typeof username !== 'string' || typeof password !== 'string' || password.length > 256) return
  // Always checked, so the time it takes doesn't reveal whether the name was right.
  const right = await matches(password, before.password)
  if (!right || username.trim().toLowerCase() !== before.username.toLowerCase()) return
  const account = readAccount()
  if (account?.password !== before.password) return // Reset while this was being checked.
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  const sessions = account.sessions.filter((s) => s.expires > now).slice(-(MAX_SESSIONS - 1))
  writeAccount({ ...account, sessions: [...sessions, { token: fingerprint(token), expires: now + SESSION_MS }] })
  return token
}

/** Whether a token is valid, and whether it was just extended. */
export function useSession(token: string | undefined): { valid: boolean; renewed?: boolean } {
  const account = token && readAccount()
  if (!account) return { valid: false }
  const session = account.sessions.find((s) => s.token === fingerprint(token))
  const left = (session?.expires ?? 0) - Date.now()
  if (!session || left <= 0) return { valid: false }
  if (left > SESSION_MS - RENEW_AFTER_MS) return { valid: true }
  session.expires = Date.now() + SESSION_MS
  writeAccount(account)
  return { valid: true, renewed: true }
}

export function endSession(token: string) {
  const account = readAccount()
  if (account) writeAccount({ ...account, sessions: account.sessions.filter((s) => s.token !== fingerprint(token)) })
}

// ---- Notifications -------------------------------------------------------------------------

/** Made once. Devices only accept notifications signed with the key they subscribed with. */
export function pushKeys(): { publicKey: string; privateKey: string } {
  const account = readAccount()
  if (!account) throw new HttpError('Create an account first', 409)
  if (account.push) return account.push
  const push = generateVAPIDKeys()
  writeAccount({ ...account, push })
  return push
}

/** Subscriptions of devices that are signed in, or only the one belonging to `token`. */
export function pushSubscriptions(token?: string): PushSubscription[] {
  const sessions = readAccount()?.sessions ?? []
  return sessions
    .filter((s) => s.push && s.expires > Date.now() && (!token || s.token === fingerprint(token)))
    .map((s) => s.push!)
}

export function savePush(token: string, push: PushSubscription | undefined) {
  const account = readAccount()
  if (!account) return
  const same = pushSubscriptions(token)[0]
  if (same?.endpoint === push?.endpoint && same?.keys.auth === push?.keys.auth) return // Sent again each time the app opens.
  const sessions = account.sessions.map((s) => {
    if (s.token === fingerprint(token)) return { ...s, push }
    // The same device may have signed in before without signing out. It shouldn't be told twice.
    return push && s.push?.endpoint === push.endpoint ? { ...s, push: undefined } : s
  })
  writeAccount({ ...account, sessions })
}

export function dropPush(endpoint: string) {
  const account = readAccount()
  if (!account) return
  writeAccount({ ...account, sessions: account.sessions.map((s) => (s.push?.endpoint === endpoint ? { ...s, push: undefined } : s)) })
}

export function saveProgress(progress: Progress | undefined) {
  const account = readAccount()
  if (account?.push) writeAccount({ ...account, push: { ...account.push, progress } })
}
