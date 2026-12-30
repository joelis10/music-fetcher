import { Router, type Request, type RequestHandler, type Response } from 'express'
import type { AuthState } from '../shared/types.ts'
import { createAccount, endSession, readAccount, saveTheme, SESSION_MS, signIn, useSession } from './account.ts'
import { HttpError } from './http.ts'
import { log } from './log.ts'

const cookieName = () => `music-fetcher-${readAccount()?.id}`

export function tokenOf(req: Request): string | undefined {
  const name = `${cookieName()}=`
  return req.headers.cookie
    ?.split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(name))
    ?.slice(name.length)
}

const setCookie = (req: Request, res: Response, token: string) =>
  // Not `secure` over plain HTTP, where the browser would drop it and nobody on a LAN could sign in.
  res.cookie(cookieName(), token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_MS, path: '/' })

function signedIn(req: Request, res: Response): boolean {
  const token = tokenOf(req)
  const { valid, renewed } = useSession(token)
  if (renewed) setCookie(req, res, token!)
  return valid
}

/** Lets nothing past without a session. */
export const required: RequestHandler = (req, res, next) => {
  if (signedIn(req, res)) return next()
  // `signIn` tells this apart from another service rejecting its key.
  res.status(401).json({ error: 'Sign in first', signIn: true })
}

const WINDOW_MS = 15 * 60_000
const MAX_FAILURES = 10
let failures = new Map<string, { count: number; until: number }>()
let failuresFor: string | undefined

/** Counts an attempt up front, so that many at once can't slip through. Returns a function that forgives it. */
function countAttempt(req: Request): () => void {
  // After a password reset, whoever had been guessing the old one starts afresh.
  const password = readAccount()?.password
  if (password !== failuresFor) failures = new Map()
  failuresFor = password
  const ip = (req.ip ?? '').replace(/^::ffff:/, '')
  // One IPv6 connection usually has a whole block of addresses.
  const from = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip
  const now = Date.now()
  if (failures.size > 10_000) for (const [key, { until }] of failures) if (until <= now) failures.delete(key)
  let entry = failures.get(from)
  if (!entry || entry.until <= now) failures.set(from, (entry = { count: 0, until: now + WINDOW_MS }))
  if (entry.count >= MAX_FAILURES) {
    throw new HttpError(`Too many attempts. Try again in ${Math.ceil((entry.until - now) / 60_000)} minutes.`, 429)
  }
  entry.count++
  return () => void failures.delete(from)
}

export const auth = Router()

auth.get('/', (req, res) => {
  const account = readAccount()
  const state: AuthState = !account
    ? { state: 'new' }
    : signedIn(req, res)
      ? { state: 'in', username: account.username, theme: account.theme }
      : { state: 'out' }
  res.set('Cache-Control', 'no-store').json(state)
})

async function start(req: Request, res: Response) {
  const forgive = countAttempt(req)
  const token = await signIn(req.body?.username, req.body?.password)
  if (!token) {
    log(`Failed sign-in from ${req.ip}`)
    throw new HttpError('Wrong username or password', 401)
  }
  forgive()
  setCookie(req, res, token)
  const { username, theme } = readAccount()!
  res.json({ state: 'in', username, theme } satisfies AuthState)
}

auth.post('/sign-in', start)

auth.post('/account', async (req, res) => {
  await createAccount(req.body?.username, req.body?.password)
  log('Account created. Nobody else can sign up now.')
  await start(req, res)
})

auth.post('/theme', required, (req, res) => {
  saveTheme(req.body)
  res.json({ ok: true })
})

auth.post('/sign-out', (req, res) => {
  const token = tokenOf(req)
  if (token) endSession(token)
  res.clearCookie(cookieName(), { path: '/' }).json({ state: 'out' } satisfies AuthState)
})
