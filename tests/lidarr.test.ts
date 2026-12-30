import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, beforeEach, test } from 'node:test'

const ALBUM = 'b1392450-e666-3926-a536-22c65f834433'
const ARTIST = 'a74b1b7f-71a5-4011-9441-d0b5e4122711'

let calls: { method: string; path: string; body: any }[] = []
let libraryDelay = Promise.resolve()
let queueReply: any = { records: [] }
let historyReply: any[] = []
let library: { artists: any[]; albums: any[] }

const fake = createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  const { pathname, search } = new URL(req.url!, 'http://x')
  if (pathname.endsWith('/album') && !search && req.method === 'GET') await libraryDelay
  const path = pathname.replace('/api/v1/', '')
  if (req.method !== 'GET') calls.push({ method: req.method!, path, body: text && JSON.parse(text) })
  const replies: Record<string, unknown> = {
    artist: library.artists,
    'artist/7': library.artists[0],
    album: library.albums,
    'album/lookup': [{ title: 'OK Computer', foreignAlbumId: ALBUM, artist: { foreignArtistId: ARTIST } }],
    'artist/lookup': [{ artistName: 'Radiohead', foreignArtistId: ARTIST }],
    queue: queueReply,
    'history/since': historyReply,
    track: [
      { mediumNumber: 1, trackNumber: '2', absoluteTrackNumber: 2, title: 'Two', hasFile: false },
      { mediumNumber: 1, trackNumber: '1', absoluteTrackNumber: 1, title: 'One', duration: 1000, hasFile: true },
    ],
    rootfolder: [{ id: 1, path: '/music', defaultQualityProfileId: 2, defaultMetadataProfileId: 1 }],
    qualityprofile: [{ id: 1, name: 'Any' }, { id: 2, name: 'Lossless' }],
    metadataprofile: [{ id: 1, name: 'Standard' }],
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(replies[path] ?? {}))
})
await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve))
process.env.LIDARR_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/`
process.env.LIDARR_API_KEY = 'key'
const lidarr = await import('../server/lidarr.ts')
const { invalidate } = await import('../server/http.ts')

beforeEach(() => {
  calls = []
  library = { artists: [], albums: [] }
})
after(() => fake.close())

test('a new album is added with the folder defaults and without artist addOptions', async () => {
  await lidarr.requestAlbum(ALBUM)
  assert.equal(calls.length, 1)
  const { path, body } = calls[0]
  assert.equal(path, 'album')
  assert.equal(body.monitored, true)
  assert.deepEqual(body.addOptions, { searchForNewAlbum: true })
  assert.equal(body.artist.rootFolderPath, '/music')
  assert.equal(body.artist.qualityProfileId, 2)
  assert.equal(body.artist.monitored, true)
  assert.equal(body.artist.monitorNewItems, 'none')
  // Lidarr unmonitors the artist and album when this is { monitor: 'none' }.
  assert.equal('addOptions' in body.artist, false)
})

test('an album Lidarr already knows is monitored and searched, along with its artist', async () => {
  library.artists = [{ id: 7, foreignArtistId: ARTIST, monitored: false }]
  library.albums = [
    { id: 3, foreignAlbumId: ALBUM, artistId: 7, monitored: true },
    { id: 4, artistId: 7, monitored: true },
    { id: 5, artistId: 7, monitored: false },
  ]
  await lidarr.requestAlbum(ALBUM)
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.path}`),
    ['PUT album/monitor', 'PUT artist/7', 'PUT album/monitor', 'POST command'],
  )
  // Album 4 was dormant, and must not become wanted because its artist is turned on.
  assert.deepEqual(calls[0].body, { albumIds: [4], monitored: false })
  assert.equal(calls[1].body.monitored, true)
  assert.deepEqual(calls[2].body, { albumIds: [3], monitored: true })
  assert.deepEqual(calls[3].body, { name: 'AlbumSearch', albumIds: [3] })
})

test('following an artist does not monitor or search their back catalogue', async () => {
  await lidarr.requestArtist(ARTIST, 'future')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body.addOptions, { monitor: 'future', searchForMissingAlbums: false })

  calls = []
  library.artists = [{ id: 7, foreignArtistId: ARTIST, monitored: true }]
  await lidarr.requestArtist(ARTIST, 'future')
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['PUT artist/7'])
  assert.equal(calls[0].body.monitorNewItems, 'new')
})

test('cancelling unmonitors the album and deletes nothing', async () => {
  library.albums = [{ id: 3, foreignAlbumId: ALBUM, artistId: 7 }]
  await lidarr.cancelAlbum(ALBUM)
  assert.deepEqual(calls, [{ method: 'PUT', path: 'album/monitor', body: { albumIds: [3], monitored: false } }])
})

test('album status', () => {
  const status = (album: any, artistMonitored = true, queued: number[] = []) =>
    lidarr.albumStatus({ id: 1, ...album }, artistMonitored, new Set(queued))
  assert.equal(status({ monitored: true, statistics: { trackFileCount: 12, totalTrackCount: 12 } }), 'available')
  assert.equal(status({ monitored: false, statistics: { trackFileCount: 12, totalTrackCount: 12 } }), 'available')
  assert.equal(status({ monitored: true, statistics: { trackFileCount: 5, totalTrackCount: 12 } }), 'partial')
  assert.equal(status({ monitored: true }), 'wanted')
  assert.equal(status({ monitored: true }, false), 'none')
  assert.equal(status({ monitored: false }), 'none')
  assert.equal(status({ monitored: true }, true, [1]), 'downloading')
})

test('profiles can be chosen by name or ID, and a wrong name lists the options', () => {
  const profiles = [{ id: 1, name: 'Any' }, { id: 2, name: 'Lossless' }]
  assert.equal(lidarr.choose('quality profile', 'V', profiles, 'lossless').id, 2)
  assert.equal(lidarr.choose('quality profile', 'V', profiles, '2').id, 2)
  assert.equal(lidarr.choose('quality profile', 'V', profiles).id, 1)
  assert.throws(() => lidarr.choose('quality profile', 'V', profiles, 'FLAC'), /V is "FLAC".*Any, Lossless/)
  assert.throws(() => lidarr.choose('root folder', 'V', []), /no root folder/)
})

test('recent albums come from artists you have music by, newest first', async () => {
  const artist = (id: number, files: number) => ({ id, foreignArtistId: `a${id}`, artistName: `A${id}`, statistics: { trackFileCount: files } })
  const album = (id: string, artistId: number, releaseDate?: string, more = {}) => ({ foreignAlbumId: id, title: id, artistId, releaseDate, albumType: 'Album', ...more })
  library.artists = [artist(1, 5), artist(2, 0)]
  library.albums = [
    album('older', 1, '2026-03-01T00:00:00Z'), album('newer', 1, '2026-11-01T00:00:00Z'), album('future', 1, '2027-02-01T00:00:00Z'),
    album('ancient', 1, '2001-01-01T00:00:00Z'), album('undated', 1), album('not-mine', 2, '2026-11-01T00:00:00Z'),
    album('live', 1, '2026-11-01T00:00:00Z', { secondaryTypes: [{ name: 'Live' }] }), album('single', 1, '2026-11-01T00:00:00Z', { albumType: 'Single' }),
  ]
  invalidate('lidarr:')
  const recent = await lidarr.recentAlbums(new Date('2026-12-28'))
  assert.deepEqual(recent.map((a) => a.mbid), ['newer', 'older'])
})

test('requests show up at once, without waiting for the library to reload', async () => {
  invalidate('lidarr:')
  const status = async (mbid: string) => (await lidarr.library()).albums.get(mbid)?.status
  library.artists = [{ id: 7, foreignArtistId: ARTIST, monitored: true }]
  library.albums = [{ id: 3, foreignAlbumId: ALBUM, artistId: 7, monitored: false }]
  assert.equal(await status(ALBUM), 'none')

  let release = () => {}
  libraryDelay = new Promise<void>((resolve) => (release = resolve))
  await lidarr.requestAlbum(ALBUM)
  await lidarr.cancelAlbum('other') // Starts a second reload while the first is under way.
  assert.equal(await status(ALBUM), 'wanted')
  library.albums[0].monitored = true
  release()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(await status(ALBUM), 'wanted')

  // Once reloaded, Lidarr's own answer counts.
  library.albums[0].monitored = false
  invalidate('lidarr:library')
  assert.equal(await status(ALBUM), 'none')
})

test('following an artist is visible on the next read', async () => {
  invalidate('lidarr:')
  library.artists = [{ id: 7, foreignArtistId: ARTIST, monitored: false }]
  assert.equal((await lidarr.library()).artists.get(ARTIST)?.monitored, false)
  const request = lidarr.requestArtist(ARTIST, 'future')
  library.artists = [{ id: 7, foreignArtistId: ARTIST, monitored: true }]
  await request
  assert.equal((await lidarr.library()).artists.get(ARTIST)?.monitored, true)
})

test('tracks say which ones you have', async () => {
  invalidate('lidarr:')
  library.albums = [{ id: 3, foreignAlbumId: ALBUM, artistId: 7 }]
  assert.deepEqual(await lidarr.tracks(ALBUM), [
    { position: '1', title: 'One', length: 1000, owned: true },
    { position: '2', title: 'Two', length: undefined, owned: false },
  ])
  assert.equal(await lidarr.tracks('unknown'), undefined)
})

test('downloads that need a decision are marked', async () => {
  invalidate('lidarr:')
  const item = { size: 10, sizeleft: 0, status: 'completed' }
  queueReply = {
    records: [
      { id: 1, ...item, trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning', statusMessages: [{ messages: ['Has missing tracks'] }] },
      { id: 2, ...item, trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok' },
    ],
  }
  const [stuck, fine] = await lidarr.downloads()
  assert.deepEqual([stuck.stuck, stuck.failed, stuck.error], [true, undefined, 'This download requires manual intervention.'])
  assert.deepEqual([fine.stuck, fine.state], [false, 'Importing'])
  assert.deepEqual(stuck.details?.slice(0, 3), [
    ['Lidarr says', 'Has missing tracks'],
    ['Download status', 'Completed'],
    ['Import status', 'Import blocked, warning'],
  ])
  assert.equal(fine.details, undefined)
  assert.match(lidarr.queuePage(), /^http:\/\/127\.0\.0\.1:\d+\/activity\/queue$/)
  queueReply = { records: [] }
})

test('history events, leaving out what you did yourself', async () => {
  const album = { foreignAlbumId: ALBUM, title: 'OK Computer' }
  const record = (id: number, eventType: string, data = {}) => ({ id, eventType, data, date: '2026-12-30T12:00:00Z', album, artist: { artistName: 'Radiohead' } })
  historyReply = [
    record(1, 'grabbed'), record(2, 'trackFileImported'), record(3, 'downloadImported'),
    record(4, 'downloadFailed', { message: 'All files failed' }), record(5, 'downloadFailed', { message: 'Manually marked as failed' }),
  ]
  const events = await lidarr.eventsSince('2026-12-30T12:00:00Z')
  assert.deepEqual(events.map((e) => [e.id, e.type]), [[1, 'grabbed'], [3, 'imported'], [4, 'failed']])
  assert.deepEqual([events[0].album, events[0].title, events[0].artist], [ALBUM, 'OK Computer', 'Radiohead'])
})

test('failed downloads and an unreachable download client are explained', async () => {
  const problem = async (q: object) => {
    invalidate('lidarr:')
    queueReply = { records: [{ id: 1, size: 10, sizeleft: 5, status: 'downloading', trackedDownloadStatus: 'ok', ...q }] }
    const [{ state, error, failed }] = await lidarr.downloads()
    return [state, error, failed]
  }
  const failed = 'This download failed.'
  assert.deepEqual(await problem({ status: 'failed' }), ['Failed', failed, true])
  assert.deepEqual(await problem({ trackedDownloadState: 'downloadFailedPending' }), ['Downloading', failed, true])
  assert.deepEqual(await problem({ trackedDownloadStatus: 'error' }), ['Downloading', failed, true])
  assert.equal((await problem({ status: 'downloadClientUnavailable' }))[1], 'Lidarr can’t reach its download client.')
  assert.deepEqual(await problem({ status: 'paused' }), ['Paused', undefined, undefined])
  queueReply = { records: [] }
})
