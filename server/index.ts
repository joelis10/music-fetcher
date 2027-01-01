import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type Request } from 'express'
import type {
  Fact,
  Activity,
  AlbumDetail,
  AppConfig,
  ArtistAlbums,
  ArtistDetail,
  Row,
  SearchResults,
  ServiceStatus,
  Track,
} from '../shared/types.ts'
import { readAccount } from './account.ts'
import { mergeDownloads } from './activity.ts'
import { auth, required } from './auth.ts'
import { config } from './config.ts'
import * as deezer from './deezer.ts'
import * as discover from './discover.ts'
import { DiskPool } from './disk.ts'
import { HttpError, inBackground, persistTo, sleep, within } from './http.ts'
import { ignore, isIgnored, stopIgnoring, type Kind } from './ignored.ts'
import * as images from './images.ts'
import * as items from './items.ts'
import * as lastfm from './lastfm.ts'
import * as lidarr from './lidarr.ts'
import { describeError, log, seconds, tracked } from './log.ts'
import * as listenbrainz from './listenbrainz.ts'
import * as musicbrainz from './musicbrainz.ts'
import { notifications, watchDownloads } from './notifications.ts'
import * as slskd from './slskd.ts'
import * as spotify from './spotify.ts'

persistTo(new DiskPool(`${config.cache.dir}/data`, 200 * 1024 * 1024))

const app = express()
app.disable('x-powered-by')
// Believe a reverse proxy on this machine or network about who is visiting, and whether over HTTPS.
app.set('trust proxy', 'loopback, linklocal, uniquelocal')
app.use((_req, res, next) => {
  res.set({
    'Content-Security-Policy': "frame-ancestors 'self'",
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  next()
})
app.use(express.json())

const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
function mbid(req: Request): string {
  const id = String(req.params.mbid).toLowerCase()
  if (!MBID.test(id)) throw new HttpError('Not a MusicBrainz ID', 400)
  return id
}
const optional = <T>(promise: Promise<T>): Promise<T | undefined> => promise.catch(() => undefined)
const value = <T>(result: PromiseSettledResult<T>) => (result.status === 'fulfilled' ? result.value : undefined)

/**
 * Changes must arrive as JSON. Browsers can't send that cross-site without a CORS preflight, which
 * this server never approves, so other websites can't trigger requests on your behalf.
 */
app.use('/api', (req, _res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && !req.is('application/json')) {
    throw new HttpError('Expected JSON', 415)
  }
  next()
})

app.get('/api/health', (_req, res) => void res.json({ ok: true }))
app.use('/api/auth', auth)
// Every route below this line needs a session.
app.use('/api', required)
app.use('/api/notifications', notifications)

app.get('/api/config', async (_req, res) => {
  const genres = await within(discover.genres(), 3000)
  res.json({ rows: discover.rowNames(), genres: genres ?? [] } satisfies AppConfig)
})

// The first time, some rows take a minute or two of rate-limited lookups. Browsers only allow a few
// requests at once, so tell the page to ask again rather than hold one open.
const orPending = (row: Promise<Row>): Promise<Row> =>
  Promise.race([row, sleep(3000).then((): Row => ({ kind: 'albums', title: '', source: '', items: [], pending: true }))])
app.get('/api/discover/:row', async (req, res) => void res.json(await orPending(discover.row(req.params.row))))
app.get('/api/genre/:tag/:shelf', async (req, res) => {
  res.json(await orPending(discover.genre(req.params.tag, req.params.shelf)))
})

async function searchLidarr(term: string): Promise<SearchResults> {
  const found = await lidarr.search(term)
  return {
    source: 'Lidarr',
    artists: await items.artists(
      found
        .filter((r) => r.artist)
        .map(({ artist: a }) => ({ mbid: a.foreignArtistId, name: a.artistName, disambiguation: a.disambiguation })),
    ),
    albums: items.bestMatchesFirst(
      await items.albums(found.filter((r) => r.album).map((r) => items.fromLidarr(r.album))),
      term,
    ),
  }
}

async function searchMusicBrainz(term: string): Promise<SearchResults> {
  const query = musicbrainz.quote(term)
  const [artists, albums] = await Promise.all([
    musicbrainz.searchArtists(query),
    musicbrainz.searchAlbums(`releasegroup:${query} OR artist:${query}`),
  ])
  return {
    source: 'MusicBrainz',
    artists: await items.artists(artists.map((a) => ({ mbid: a.id, name: a.name, disambiguation: a.disambiguation }))),
    albums: await items.albums(albums.map(items.fromMusicBrainz)),
  }
}

app.get('/api/search', async (req, res) => {
  const term = String(req.query.q ?? '').trim()
  if (!term) throw new HttpError('Type something to search for', 400)
  // Lidarr search depends on its own metadata server, which can be slow or down. MusicBrainz has the
  // same IDs, so bring it in if there's no quick answer and use whichever answers first.
  const primary = searchLidarr(term)
  const results = await within(primary, 1500)
  if (results) return void res.json(results)
  try {
    res.json(await Promise.any([primary, inBackground(() => searchMusicBrainz(term))]))
  } catch (error) {
    throw (error as AggregateError).errors[0]
  }
})

app.get('/api/open', async (req, res) => {
  res.json(await spotify.open(String(req.query.link ?? '').slice(0, 2000)))
})

function imageSize(value: unknown): images.ImageSize {
  const size = Number(value)
  if (size !== 250 && size !== 500) throw new HttpError('Unknown size', 400)
  return size
}
const releaseCover = (id: string, image: string) =>
  images.load(`cover:${id}:${image}`, async () => `${images.COVERS}/release/${id}/${image}-250.jpg`)
const artistPhoto = (name: string, size: images.ImageSize) =>
  images.load(`artist:${deezer.normalize(name) || name}:${size}`, () => deezer.artistImage(name, size))

app.get('/api/cover/release-group/:mbid/:size', (req, res) => {
  return images.send(res, images.groupCover(mbid(req), imageSize(req.params.size)))
})
app.get('/api/cover/release/:mbid/:image', (req, res) => {
  if (!/^\d{1,20}$/.test(req.params.image)) throw new HttpError('Not an image ID', 400)
  return images.send(res, releaseCover(mbid(req), req.params.image))
})
app.get('/api/artist-image', (req, res) => {
  const name = String(req.query.name ?? '').trim().slice(0, 300)
  if (!name) throw new HttpError('Missing name', 400)
  return images.send(res, artistPhoto(name, imageSize(req.query.size ?? 250)))
})

// Lidarr and MusicBrainz hold the same facts. MusicBrainz has a little more, but is often overloaded, so
// once Lidarr has answered it's only used if it's cached. It keeps loading for the next visit.
async function fromEither<A, B>(mb: Promise<A>, li: Promise<B>): Promise<[A | undefined, B | undefined]> {
  mb.catch(() => {}) // May fail while we wait for Lidarr; handled below.
  const fallback = await li.catch(() => undefined)
  return [fallback ? await within(mb, 100) : await mb, fallback]
}

// Rarely needed, so these don't take MusicBrainz's one request a second from track lists, which are.
const extraArtist = (id: string) => inBackground(() => musicbrainz.artist(id))

const artistName = async (id: string): Promise<string> => {
  const [mb, li] = await fromEither(extraArtist(id), lidarr.lookupArtist(id))
  return mb?.name ?? li.artistName
}

const topGenres = (mb: any, li: any): string[] =>
  mb?.genres?.length
    ? [...mb.genres].sort((a: any, b: any) => b.count - a.count).slice(0, 6).map((g: any) => g.name)
    : (li?.genres ?? []).slice(0, 6).map((g: string) => g.toLowerCase())

app.get('/api/artist/:mbid', async (req, res) => {
  const id = mbid(req)
  const [[mb, li], library, have] = await Promise.all([
    fromEither(extraArtist(id), lidarr.lookupArtist(id)),
    optional(lidarr.library()),
    lidarr.enabled() ? optional(lidarr.ownedBy(id)) : undefined,
  ])
  const name = mb?.name ?? li.artistName
  const span = mb?.['life-span']
  const owned = library?.artists.get(id)
  res.json({
    mbid: id,
    name,
    disambiguation: (mb?.disambiguation ?? li?.disambiguation) || undefined,
    image: items.artistImage(name, 500),
    type: mb?.type ?? li?.artistType,
    area: mb?.area?.name,
    years: span?.begin ? `${span.begin.slice(0, 4)}–${span.end?.slice(0, 4) ?? (span.ended ? '?' : '')}` : undefined,
    genres: topGenres(mb, li),
    inLibrary: Boolean(owned),
    ignored: isIgnored('artist', id),
    monitored: owned?.monitored ?? false,
    owned: await items.albums((have ?? []).map((a) => ({ ...a, artistMbid: id }))),
  } satisfies ArtistDetail)
})

app.get('/api/artist/:mbid/albums', async (req, res) => {
  const id = mbid(req)
  const full = musicbrainz.artistReleaseGroups(id)
  full.catch(() => {}) // Awaited below, but it may fail before then.
  // Lidarr's search finds an artist's main albums quickly. With those in hand there's no need to
  // hold the page up while MusicBrainz works through the full list.
  const quick = await optional(
    artistName(id)
      .then(lidarr.search)
      .then((found) => found.map((r) => r.album).filter((a) => a?.artist?.foreignArtistId === id)),
  )
  const groups = quick?.length ? await within(full, 100) : await full
  const all = groups ? groups.map(items.fromMusicBrainz) : quick!.map(items.fromLidarr)

  const candidates = all.filter((a) => a.type === 'Album' || a.type === 'EP')
  const listeners = candidates.length
    ? await optional(
        listenbrainz.albumListeners(candidates.map((a) => a.mbid), `artist:${id}:${Boolean(groups)}`),
      )
    : undefined
  const popular = candidates
    .filter((a) => listeners?.get(a.mbid))
    .sort((a, b) => listeners!.get(b.mbid)! - listeners!.get(a.mbid)!)
  res.json({
    // A short discography doesn't need its highlights pulled out.
    popular: candidates.length > 6 ? await items.albums(popular.slice(0, 6)) : [],
    all: (await items.albums(all)).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
    complete: Boolean(groups),
  } satisfies ArtistAlbums)
})

app.get('/api/artist/:mbid/similar', async (req, res) => {
  const id = mbid(req)
  const [lb, fm] = await Promise.allSettled([
    listenbrainz.similarArtists(id),
    lastfm.enabled() ? artistName(id).then(lastfm.similarArtists) : Promise.resolve([]),
  ])
  if (lb.status === 'rejected' && !value(fm)?.length) throw lb.reason
  const fromLb = (value(lb) ?? []).map((a) => ({ mbid: a.artist_mbid, name: a.name, disambiguation: a.comment }))
  const ids = new Map(fromLb.map((a) => [a.name.toLowerCase(), a]))
  // Last.fm often lacks the ID that ListenBrainz has for the same artist.
  const fromFm = (value(fm) ?? []).map((a) => ids.get(a.name.toLowerCase()) ?? { mbid: a.mbid || undefined, name: a.name })
  const [main, other] = config.preferredSource === 'lastfm' ? [fromFm, fromLb] : [fromLb, fromFm]
  const names = new Set(main.map((a) => a.name.toLowerCase()))
  const extra = other.filter((a) => !names.has(a.name.toLowerCase()))
  res.json(await items.artists([...main.slice(0, 18), ...extra.slice(0, 12)]))
})

app.get('/api/artist/:mbid/top', async (req, res) => {
  const id = mbid(req)
  const [mb, li] = await fromEither(extraArtist(id), lidarr.lookupArtist(id))
  const links: string[] = (mb?.relations ?? []).map((r: any) => r.url?.resource ?? '')
  const deezerIds = links.flatMap((l) => l.match(/deezer\.com\/(?:\w+\/)?artist\/(\d+)/)?.[1] ?? [])
  res.json(await deezer.topTracks(mb?.name ?? li.artistName, deezerIds))
})

async function albumBasics(id: string) {
  const [mb, li] = await fromEither(musicbrainz.releaseGroup(id), lidarr.lookupAlbum(id))
  return { album: mb ? items.fromMusicBrainz(mb) : items.fromLidarr(li), genres: topGenres(mb, li) }
}

app.get('/api/album/:mbid', async (req, res) => {
  const id = mbid(req)
  const { album, genres } = await albumBasics(id)
  const [item] = await items.albums([{ ...album, cover: items.cover(id, 500) }])
  res.json({ ...item, genres } satisfies AlbumDetail)
})

app.get('/api/album/:mbid/tracks', async (req, res) => {
  const id = mbid(req)
  const { album } = await albumBasics(id)
  const [listed, found] = await Promise.all([
    lidarr.enabled() ? optional(lidarr.tracks(id)) : undefined,
    optional(deezer.albumTracks(album.artist, album.title)),
  ])
  const playable = found ?? []
  let tracks: Track[] | undefined = listed
  if (!tracks?.length) {
    // Deezer's list is quick and nearly always the same. MusicBrainz's is used once it's cached.
    const official = musicbrainz.tracks(id)
    tracks = playable.length ? await within(official, 100) : await official
  }
  if (!tracks?.length) return void res.json(playable satisfies Track[])
  const previews = new Map(playable.map((t) => [deezer.trackKey(t.title), t.preview]))
  res.json(tracks.map((t) => ({ ...t, preview: previews.get(deezer.trackKey(t.title)) })) satisfies Track[])
})

app.post('/api/album/:mbid/request', async (req, res) => {
  await lidarr.requestAlbum(mbid(req))
  res.json({ ok: true })
})

app.delete('/api/album/:mbid/request', async (req, res) => {
  await lidarr.cancelAlbum(mbid(req))
  res.json({ ok: true })
})

app.post('/api/artist/:mbid/request', async (req, res) => {
  const monitor = req.body?.monitor
  if (monitor !== 'all' && monitor !== 'future') throw new HttpError('monitor must be "all" or "future"', 400)
  await lidarr.requestArtist(mbid(req), monitor)
  res.json({ ok: true })
})

function ignoredKind(req: Request): Kind {
  const { kind } = req.params
  if (kind !== 'album' && kind !== 'artist') throw new HttpError('Not found', 404)
  return kind
}
app.post('/api/ignored/:kind/:mbid', (req, res) => {
  ignore(ignoredKind(req), mbid(req), String(req.body?.name ?? '').slice(0, 300))
  res.json({ ok: true })
})
app.delete('/api/ignored/:kind/:mbid', (req, res) => {
  stopIgnoring(ignoredKind(req), mbid(req))
  res.json({ ok: true })
})

app.get('/api/activity', async (_req, res) => {
  const [queue, transfers, wanted, imported] = await Promise.allSettled([
    lidarr.downloads(),
    slskd.enabled() ? slskd.downloads() : Promise.resolve([]),
    lidarr.wanted(),
    lidarr.imported(),
  ])
  // One message per cause: when Lidarr is down, three of these fail at once.
  const failed = new Map<string, { parts: string[]; details: Fact[] }>()
  const parts = { 'Lidarr downloads': queue, 'Soulseek transfers': transfers, 'requested albums': wanted, 'recently added albums': imported }
  for (const [part, result] of Object.entries(parts)) {
    if (result.status === 'fulfilled') continue
    const { message, details = [] } = result.reason as HttpError
    const same = failed.get(message)
    if (same) same.parts.push(part)
    else failed.set(message, { parts: [part], details: [['What went wrong', message], ...details] })
  }
  const downloads = mergeDownloads(value(queue) ?? [], value(transfers) ?? [])
  res.json({
    downloads,
    lidarrQueue: downloads.some((d) => d.stuck) ? lidarr.queuePage() : undefined,
    wanted: await items.albums((value(wanted)?.albums ?? []).map(items.fromLidarr)),
    wantedTotal: value(wanted)?.total ?? 0,
    imported: await items.albums((value(imported) ?? []).map(items.fromLidarr)),
    errors: [...failed.values()].map(({ parts, details }) => ({
      message: `Can't fetch ${new Intl.ListFormat('en').format(parts)} right now`,
      details,
    })),
  } satisfies Activity)
})

app.get('/api/status', async (_req, res) => {
  const service = async (
    name: string,
    env: string[],
    enabled: boolean,
    off: string,
    check: () => Promise<string>,
  ): Promise<ServiceStatus> => {
    if (!enabled) return { name, env, state: 'off', detail: off }
    try {
      return { name, env, state: 'ok', detail: await check() }
    } catch (error) {
      return { name, env, state: 'error', detail: (error as Error).message, details: (error as HttpError).details }
    }
  }
  res.json(
    await Promise.all([
      service('Lidarr', ['LIDARR_URL', 'LIDARR_API_KEY'], lidarr.enabled(), 'Required to request music', lidarr.check),
      service('slskd', ['SLSKD_URL', 'SLSKD_API_KEY'], slskd.enabled(), 'Optional. Shows live Soulseek transfers', slskd.check),
      service('ListenBrainz', ['LISTENBRAINZ_USER', 'LISTENBRAINZ_TOKEN'], true, '', listenbrainz.check),
      service('MusicBrainz', [], true, '', async () => {
        if (!(await within(musicbrainz.check(), 8000))) {
          throw new Error('Overloaded or unreachable right now. Pages fall back to other sources.')
        }
        return 'Connected. No key needed.'
      }),
      service('Deezer', [], true, '', async () => {
        await deezer.check()
        return 'Connected. No key needed.'
      }),
      service('Last.fm', ['LASTFM_API_KEY', 'LASTFM_USER'], lastfm.enabled(), 'Optional. Needs a key from an account with Last.fm Pro', lastfm.check),
    ]),
  )
})

app.use('/api', () => {
  throw new HttpError('Not found', 404)
})

const dist = path.resolve(import.meta.dirname, '../dist')
if (existsSync(dist)) {
  // Vite fingerprints everything in /assets, so it can be cached forever. The rest must revalidate.
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }))
  app.use(express.static(dist, { setHeaders: (res) => void res.setHeader('Cache-Control', 'no-cache') }))
  app.get('/{*path}', (_req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: dist })
  })
}

app.use((error: any, req: Request, res: express.Response, _next: express.NextFunction) => {
  const status = error.status >= 400 && error.status < 600 ? error.status : 500
  if (status >= 500) {
    log(`${req.method} ${req.path} failed: ${describeError(error)}`)
    if (!(error instanceof HttpError)) console.error(error)
  }
  res.status(status).json({ error: status === 500 ? 'Something went wrong. Check the server log.' : error.message, details: error.details })
})

const HOUR_MS = 3_600_000

/** Fetch the picture behind one of our own image paths, so the first visitor doesn't wait for it. */
function warmImage(path: string) {
  const url = new URL(path, 'http://localhost')
  const [, , , kind, id, detail] = url.pathname.split('/')
  if (url.pathname === '/api/artist-image') return artistPhoto(url.searchParams.get('name')!, imageSize(url.searchParams.get('size')))
  return kind === 'release' ? releaseCover(id, detail) : images.groupCover(id, imageSize(detail))
}

/**
 * Keep Discover ready, so visits are answered from the cache and never add to upstream traffic.
 * Library status isn't part of this: it's added from Lidarr each time a row is served.
 */
async function refreshDiscover() {
  const start = Date.now()
  log('Refreshing Discover')
  const pictures: string[] = []
  // The shared rows need few lookups, so they go before the personal ones.
  const names = discover.rowNames()
  const personal = (name: string) => Number(/^(lastfm|listenbrainz)-/.test(name))
  for (const name of names.sort((a, b) => personal(a) - personal(b))) {
    const row = await optional(discover.row(name))
    for (const item of row?.items ?? []) pictures.push('cover' in item ? item.cover : item.image)
  }
  // Genre pages change slowly and depend on MusicBrainz search, so they go one at a time.
  const tags = await discover.genres()
  await tracked(
    'Genre pages',
    async () => {
      for (const shelf of discover.genreShelves) for (const tag of tags) await optional(discover.genre(tag, shelf))
    },
    () => `${tags.length} ready`,
  )
  // Last, because there can be a couple of hundred the first time. Four at once leaves room for
  // pictures someone is waiting for.
  const next = pictures.values()
  await tracked(
    'Covers and photos',
    () =>
      Promise.all(
        Array.from({ length: 4 }, async () => {
          for (const picture of next) await optional(warmImage(picture))
        }),
      ),
    () => `${pictures.length} ready`,
  )
  log(`Discover is ready, after ${seconds(start)}. Next refresh in an hour.`)
}

const server = app.listen(config.port, () => {
  log(`Music Fetcher is running on http://localhost:${config.port}`)
  try {
    if (!readAccount()) log('There is no account yet. Open the app to create it, before anyone else can.')
  } catch {} // Already logged.
  if (!lidarr.enabled()) console.warn('LIDARR_URL and LIDARR_API_KEY are not set, so requests are disabled.')
  const refresh = () => void inBackground(refreshDiscover)
  refresh()
  setInterval(refresh, HOUR_MS).unref()
  watchDownloads()
})
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => server.close(() => process.exit(0)))
