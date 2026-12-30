import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'ignored-'))
process.env.DATA_DIR = dir
delete process.env.LIDARR_URL
const { ignore, isIgnored, stopIgnoring, whyIgnored } = await import('../server/ignored.ts')
const discover = await import('../server/discover.ts')
const items = await import('../server/items.ts')
const albumsFile = path.join(dir, 'ignored-albums.json')

test('albums are ignored by themselves or with their artist', () => {
  assert.equal(whyIgnored({ mbid: 'a1', artistMbid: 'x' }), undefined)
  ignore('album', 'a1', 'One')
  ignore('artist', 'x', 'Someone')
  assert.equal(whyIgnored({ mbid: 'a1', artistMbid: 'x' }), 'album')
  assert.equal(whyIgnored({ mbid: 'a2', artistMbid: 'x' }), 'artist')
  assert.equal(whyIgnored({ mbid: 'a3' }), undefined)
  assert.equal(isIgnored('artist', undefined), false)
  assert.deepEqual(JSON.parse(readFileSync(albumsFile, 'utf8')), { a1: 'One' })
  stopIgnoring('album', 'a1')
  stopIgnoring('artist', 'x')
  assert.equal(whyIgnored({ mbid: 'a1', artistMbid: 'x' }), undefined)
})

test('Discover leaves them out, and other places mark them', async (t) => {
  const release = (id: string, artist: string) => ({ release_group_mbid: id, release_group_name: id, artist_name: artist, artist_mbids: [artist], listen_count: 5 })
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const { pathname } = new URL(input)
    if (pathname.includes('release-groups')) return Response.json({ payload: { release_groups: [release('t1', 'p'), release('t2', 'p'), release('t3', 'q'), release('t4', 'r')] } })
    if (pathname.includes('sitewide/artists')) return Response.json({ payload: { artists: [{ artist_mbid: 'q', artist_name: 'Q' }, { artist_mbid: 'r', artist_name: 'R' }] } })
    return Response.json({})
  })
  const shown = async (row: string) => (await discover.row(row)).items.map((i) => i.mbid)
  assert.deepEqual(await shown('trending-albums'), ['t1', 't3', 't4'])
  ignore('album', 't1', '')
  ignore('artist', 'q', '')
  // The artist's next album takes the place of an ignored one.
  assert.deepEqual(await shown('trending-albums'), ['t2', 't4'])
  assert.deepEqual(await shown('trending-artists'), ['r'])
  const marked = await items.albums([{ mbid: 't1', title: '', artist: '' }, { mbid: 't3', title: '', artist: '', artistMbid: 'q' }, { mbid: 't4', title: '', artist: '' }])
  assert.deepEqual(marked.map((a) => a.ignored), ['album', 'artist', undefined])
})

test('a file edited by hand counts at once, and a damaged one is never overwritten', (t) => {
  t.mock.method(console, 'error', () => {})
  writeFileSync(albumsFile, '{ "by-hand": "" }')
  assert.equal(isIgnored('album', 'by-hand'), true)
  writeFileSync(albumsFile, '{ "by-hand": "", oops')
  assert.equal(isIgnored('album', 'by-hand'), false)
  assert.throws(() => ignore('album', 'new', ''), /ignored-albums\.json/)
  assert.equal(readFileSync(albumsFile, 'utf8'), '{ "by-hand": "", oops')
})
