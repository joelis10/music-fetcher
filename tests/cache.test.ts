import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { mergeDownloads, type QueueItem, type Transfer } from '../server/activity.ts'
import { DiskPool } from '../server/disk.ts'
import { cached, inBackground, invalidate, persistTo, sleep, throttle } from '../server/http.ts'
import { albumListeners } from '../server/listenbrainz.ts'

const root = await mkdtemp(path.join(tmpdir(), 'music-fetcher-'))
after(() => rm(root, { recursive: true }))

test('the disk pool drops the least recently used files at its limit', async () => {
  const pool = new DiskPool(path.join(root, 'a'), 30)
  await pool.set('one', 'x'.repeat(10))
  await pool.set('two', 'x'.repeat(10))
  await pool.set('three', 'x'.repeat(10))
  await pool.get('one')
  await pool.set('four', 'x'.repeat(10))
  assert.equal(await pool.get('two'), undefined)
  for (const key of ['one', 'three', 'four']) assert.ok(await pool.get(key), key)
  assert.equal(pool.bytes, 30)
  await pool.set('one', 'y')
  assert.equal(pool.bytes, 21)
})

test('the disk pool survives a restart, and a smaller limit is applied', async () => {
  const dir = path.join(root, 'b')
  await new DiskPool(dir, 100).set('old', 'x'.repeat(10))
  const [name] = await readdir(dir)
  await utimes(path.join(dir, name), new Date(0), new Date(0))
  await new DiskPool(dir, 100).set('new', 'y'.repeat(10))
  const reopened = new DiskPool(dir, 10)
  assert.equal((await reopened.get('new'))?.toString(), 'y'.repeat(10))
  assert.equal(await reopened.get('old'), undefined)
})

test('long-lived results outlast a restart; short-lived ones are never written', async () => {
  const dir = path.join(root, 'c')
  persistTo(new DiskPool(dir, 1e6))
  await cached('long', 3600, async () => 'saved')
  await cached('lidarr:library', 60, async () => 'live')
  await sleep(30)
  assert.equal((await readdir(dir)).length, 1)
  invalidate('') // Clears memory, like a restart.
  persistTo(new DiskPool(dir, 1e6))
  assert.equal(await cached('long', 3600, async () => assert.fail('should not load')), 'saved')
  persistTo(undefined)
})

test('an expired long-lived result is served at once while one refresh runs', async (t) => {
  let loads = 0
  const load = async () => (await sleep(10), ++loads)
  assert.equal(await cached('swr', 3600, load), 1)
  const later = Date.now() + 3_700_000
  t.mock.method(Date, 'now', () => later)
  assert.deepEqual(await Promise.all([cached('swr', 3600, load), cached('swr', 3600, load)]), [1, 1])
  await sleep(30)
  assert.equal(await cached('swr', 3600, load), 2)
  assert.equal(loads, 2)
})

test('an expired result from disk is also served at once, and kept if the refresh fails', async (t) => {
  persistTo(new DiskPool(path.join(root, 'd'), 1e6))
  await cached('disk-swr', 3600, async () => 'old')
  await sleep(30)
  invalidate('disk-swr')
  const later = Date.now() + 3_700_000
  t.mock.method(Date, 'now', () => later)
  const fail = async () => { throw new Error('down') }
  assert.equal(await cached('disk-swr', 3600, fail), 'old')
  await sleep(10)
  assert.equal(await cached('disk-swr', 3600, fail), 'old')
  persistTo(undefined)
})

test('an expired short-lived result waits for the new value', async () => {
  let loads = 0
  await cached('live', 0, async () => ++loads)
  await sleep(2)
  assert.equal(await cached('live', 0, async () => ++loads), 2)
})

test('a plugin download listed by both Lidarr and slskd appears once', () => {
  const queue = (album: string, outputPath = ''): QueueItem => ({
    id: album, title: album, subtitle: 'Slowdive', artist: 'Slowdive', album, outputPath,
    progress: 0, state: 'Downloading', source: 'Lidarr',
  })
  const transfer = (directory: string): Transfer => ({
    id: directory, title: directory, subtitle: '2/10 files from peer', directory,
    progress: 0, state: 'Downloading', source: 'slskd',
  })
  const result = mergeDownloads(
    [queue('Souvlaki'), queue('Pygmalion', '/downloads/slowdive_pyg')],
    [transfer('@@a\\Music\\Slowdive\\1993 - Souvlaki [FLAC]'), transfer('@@b\\slowdive_pyg'), transfer('@@c\\Ride\\Nowhere')],
  )
  assert.deepEqual(result.map((d) => d.source), ['Lidarr', 'Lidarr', 'slskd'])
  assert.equal(result[0].subtitle, 'Slowdive · 2/10 files from peer')
  assert.equal('directory' in result[2] || 'outputPath' in result[0], false)
})

test('listener counts can still be looked up after a restart', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ release_group_mbid: 'a', total_user_count: 5 }]))
  const dir = path.join(root, 'e')
  persistTo(new DiskPool(dir, 1e6))
  assert.equal((await albumListeners(['a'], 'test')).get('a'), 5)
  await sleep(30)
  invalidate('')
  persistTo(new DiskPool(dir, 1e6))
  assert.equal((await albumListeners(['a'], 'test')).get('a'), 5)
  persistTo(undefined)
})

test('an expired value is served while it reloads, but not past its stale limit', async () => {
  let calls = 0
  const read = (stale: number) => cached('stale-test', 0.02, async () => ++calls, stale)
  assert.equal(await read(0.2), 1)
  await sleep(40)
  assert.equal(await read(0.2), 1)
  await sleep(5)
  assert.equal(await read(0.2), 2)
  await sleep(300)
  assert.equal(await read(0.2), 3)
})

test('requests someone is waiting for overtake background ones', async () => {
  const turn = throttle(10)
  const order: string[] = []
  const go = (name: string) => turn().then(() => void order.push(name))
  await Promise.all([inBackground(() => Promise.all([go('b1'), go('b2'), go('b3')])), go('user')])
  assert.deepEqual(order, ['b1', 'user', 'b2', 'b3'])
})
