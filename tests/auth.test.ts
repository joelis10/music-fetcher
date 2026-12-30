import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import express from 'express'

const dir = mkdtempSync(path.join(tmpdir(), 'auth-'))
process.env.DATA_DIR = dir
const { auth, required } = await import('../server/auth.ts')
const { pushSubscriptions, resetPassword } = await import('../server/account.ts')
const { notifications } = await import('../server/notifications.ts')
const file = path.join(dir, 'account.json')

const app = express()
app.set('trust proxy', 'loopback')
app.use(express.json())
app.use('/api/auth', auth)
app.use('/api', required)
app.use('/api/notifications', notifications)
app.get('/api/secret', (_req, res) => void res.json({ ok: true }))
app.use((error: any, _req: any, res: any, _next: any) => void res.status(error.status ?? 500).json({ error: error.message }))
const server = app.listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
after(() => server.close())
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`

async function call(route: string, options: { body?: object; cookie?: string; headers?: object } = {}) {
  const response = await fetch(base + route, {
    method: options.body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', cookie: options.cookie ?? '', ...options.headers },
    body: options.body && JSON.stringify(options.body),
  })
  const header = response.headers.get('set-cookie') ?? ''
  return { status: response.status, body: await response.json(), header, cookie: header.split(';')[0] }
}
const right = { username: 'Alex', password: 'correct horse' }

test('the first visitor creates the only account', async () => {
  assert.deepEqual((await call('auth')).body, { state: 'new' })
  assert.equal((await call('secret')).status, 401)
  assert.equal((await call('auth/sign-in', { body: right })).status, 409)
  assert.equal((await call('auth/account', { body: { ...right, password: 'short' } })).status, 400)

  // Two at once: only one can win.
  const both = await Promise.all([call('auth/account', { body: right }), call('auth/account', { body: { ...right, username: 'other' } })])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  const { cookie, header } = both.find((r) => r.status === 200)!
  assert.match(header, /HttpOnly/)
  assert.match(header, /SameSite=Lax/)
  assert.equal((await call('secret', { cookie })).status, 200)
  assert.equal((await call('auth/account', { body: right })).status, 409)

  const saved = readFileSync(file, 'utf8')
  assert.equal(saved.includes(right.password) || saved.includes(cookie.split('=')[1]), false)
  assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('signing in and out', async () => {
  const username = JSON.parse(readFileSync(file, 'utf8')).username
  assert.deepEqual((await call('auth')).body, { state: 'out' })
  assert.equal((await call('auth/sign-in', { body: { username, password: 'wrong password' } })).status, 401)
  assert.equal((await call('auth/sign-in', { body: { username: 'nobody', password: right.password } })).status, 401)
  assert.equal((await call('auth/sign-in', { body: { username: { a: 1 }, password: ['x'] } })).status, 401)
  const { cookie } = await call('auth/sign-in', { body: { username: ` ${username.toUpperCase()} `, password: right.password } })
  assert.deepEqual((await call('auth', { cookie })).body, { state: 'in', username })
  await call('auth/sign-out', { cookie, body: {} })
  const refused = await call('secret', { cookie })
  assert.deepEqual([refused.status, refused.body.signIn], [401, true])

  const secure = await call('auth/sign-in', { body: { username, password: right.password }, headers: { 'x-forwarded-proto': 'https' } })
  assert.match(secure.header, /Secure/)
})

test('colours belong to the account', async () => {
  const { username } = JSON.parse(readFileSync(file, 'utf8'))
  const signIn = () => call('auth/sign-in', { body: { username, password: right.password } })
  const { cookie, body } = await signIn()
  assert.equal(body.theme, undefined)
  assert.equal((await call('auth/theme', { body: { colour: '#7cc4f0' } })).status, 401)
  assert.equal((await call('auth/theme', { cookie, body: { colour: 'red;' } })).status, 400)
  assert.equal((await call('auth/theme', { cookie, body: { colour: '#7cc4f0' } })).status, 200)
  assert.deepEqual((await signIn()).body.theme, { colour: '#7cc4f0' })
  assert.equal((await call('auth')).body.theme, undefined)
  // Going back to the original look is a choice too.
  await call('auth/theme', { cookie, body: {} })
  assert.deepEqual((await call('auth', { cookie })).body.theme, {})
})

test('sessions expire, and are extended while in use', async () => {
  const { username } = JSON.parse(readFileSync(file, 'utf8'))
  const { cookie } = await call('auth/sign-in', { body: { username, password: right.password } })
  const expireIn = (ms: number) => {
    const account = JSON.parse(readFileSync(file, 'utf8'))
    account.sessions.at(-1).expires = Date.now() + ms
    writeFileSync(file, JSON.stringify(account))
  }
  expireIn(60_000)
  const renewed = await call('secret', { cookie })
  assert.equal(renewed.cookie, cookie)
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).sessions.at(-1).expires > Date.now() + 80 * 86_400_000)
  expireIn(-1)
  assert.equal((await call('secret', { cookie })).status, 401)
})

test('notifications last as long as the session', async () => {
  const { username } = JSON.parse(readFileSync(file, 'utf8'))
  const signIn = async () => (await call('auth/sign-in', { body: { username, password: right.password } })).cookie
  const device = (name: string) => ({ endpoint: `https://push.example/${name}`, keys: { p256dh: 'key', auth: 'secret' } })
  const endpoints = () => pushSubscriptions().map((s) => s.endpoint.split('/').at(-1))
  const [one, two] = [await signIn(), await signIn()]
  assert.equal((await call('notifications', { body: device('a') })).status, 401)
  assert.equal((await call('notifications', { cookie: one, body: { ...device('a'), endpoint: 'http://push.example/a' } })).status, 400)

  const { publicKey } = (await call('notifications', { cookie: one })).body
  assert.equal((await call('notifications', { cookie: two })).body.publicKey, publicKey)
  await call('notifications', { cookie: one, body: device('a') })
  await call('notifications', { cookie: two, body: device('b') })
  assert.deepEqual(endpoints(), ['a', 'b'])
  // The same device, signed in again.
  await call('notifications', { cookie: two, body: device('a') })
  assert.deepEqual(endpoints(), ['a'])
  await call('auth/sign-out', { cookie: two, body: {} })
  assert.deepEqual(endpoints(), [])
  assert.equal((await call('notifications/test', { cookie: one, body: {} })).status, 409)
})

test('guessing is stopped per address, and a reset signs everyone out', async () => {
  const { username } = JSON.parse(readFileSync(file, 'utf8'))
  const from = (ip: string) => ({ 'x-forwarded-for': ip })
  const { cookie } = await call('auth/sign-in', { body: { username, password: right.password } })
  const guess = () => call('auth/sign-in', { body: { username, password: 'wrong password' }, headers: from('203.0.113.9') })
  for (let i = 0; i < 10; i++) assert.equal((await guess()).status, 401)
  const good = { username, password: right.password }
  assert.equal((await call('auth/sign-in', { body: good, headers: from('203.0.113.9') })).status, 429)
  assert.equal((await call('auth/sign-in', { body: good, headers: from('203.0.113.10') })).status, 200)

  await resetPassword('a brand new password')
  assert.equal((await call('secret', { cookie })).status, 401)
  assert.equal((await call('auth/sign-in', { body: good })).status, 401)
  const fresh = await call('auth/sign-in', { body: { username, password: 'a brand new password' }, headers: from('203.0.113.9') })
  assert.equal(fresh.status, 200)
})

test('a damaged account file locks the app instead of reopening sign-up', async (t) => {
  t.mock.method(console, 'error', () => {})
  for (const content of ['', '{}', 'null', '{"id":']) {
    writeFileSync(file, content)
    assert.equal((await call('auth')).status, 503)
    assert.equal((await call('auth/account', { body: right })).status, 503)
    assert.notEqual((await call('secret')).status, 200)
  }
})
