import type { AlbumStatus, ArtistMonitor, Fact, Track } from '../shared/types.ts'
import type { QueueItem } from './activity.ts'
import { config } from './config.ts'
import { cached, expire, fetchJson, HttpError, invalidate } from './http.ts'
import { log, tracked } from './log.ts'

export const enabled = () => Boolean(config.lidarr.url && config.lidarr.apiKey)

async function call<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (!enabled()) throw new HttpError('Lidarr is not set up. Add LIDARR_URL and LIDARR_API_KEY.', 503)
  try {
    return await fetchJson<T>('Lidarr', `${config.lidarr.url}/api/v1/${path}`, {
      method,
      body,
      headers: { 'X-Api-Key': config.lidarr.apiKey! },
      timeout: 60_000, // Lookups and adds wait on Lidarr's own metadata server.
    })
  } catch (error) {
    const { status, body: detail, details } = error as HttpError & { body: any }
    if (status === 401) throw new HttpError('Lidarr rejected LIDARR_API_KEY', 502, undefined, details)
    const reason = Array.isArray(detail) ? detail.map((d) => d.errorMessage).join('. ') : detail?.message
    // Never pass upstream status codes through as if they were this app's own.
    throw new HttpError(reason ? `Lidarr: ${reason}` : (error as Error).message, 502, detail, details)
  }
}

// ---- Library state -------------------------------------------------------------------------

interface Library {
  artists: Map<string, { id: number; monitored: boolean }>
  albums: Map<string, { id?: number; status: AlbumStatus }>
}

export function albumStatus(album: any, artistMonitored: boolean, downloading: Set<number>): AlbumStatus {
  if (downloading.has(album.id)) return 'downloading'
  const have = album.statistics?.trackFileCount ?? 0
  // totalTrackCount rather than trackCount: the latter is 0 for unmonitored albums.
  const total = album.statistics?.totalTrackCount ?? 0
  if (have > 0) return have >= total ? 'available' : 'partial'
  return album.monitored && artistMonitored ? 'wanted' : 'none'
}

let queued = new Set<number>()
const queue = () =>
  cached<any[]>('lidarr:queue', 4, async () => {
    const { records } = await call<{ records: any[] }>(
      'queue?pageSize=200&includeArtist=true&includeAlbum=true&includeUnknownArtistItems=true',
    )
    const now = new Set(records.map((r) => r.id))
    // Something left the queue, so it was probably imported.
    if ([...queued].some((id) => !now.has(id))) reloadLibrary()
    queued = now
    return records
  })

// A big library takes Lidarr several seconds to list (75 MB for 9,000 albums), so don't ask often, and
// don't keep pages waiting for it.
const rawLibrary = () =>
  cached('lidarr:library', 300, async () => {
    const includes = changes
    const [artists, albums] = await tracked(
      'Library from Lidarr',
      () => Promise.all([call<any[]>('artist'), call<any[]>('album')]),
      ([a, b]) => `${a.length} artists, ${b.length} albums`,
    )
    // Lidarr's album list embeds every release, so keep only the fields statuses need.
    return {
      includes,
      artists: artists.map((a) => ({
        id: a.id,
        mbid: a.foreignArtistId,
        name: a.artistName,
        monitored: a.monitored,
        files: a.statistics?.trackFileCount ?? 0,
      })),
      albums: albums.map((a) => ({
        id: a.id,
        mbid: a.foreignAlbumId,
        artistId: a.artistId,
        monitored: a.monitored,
        statistics: a.statistics,
        title: a.title,
        type: a.secondaryTypes?.length ? undefined : a.albumType,
        date: a.releaseDate?.slice(0, 10),
      })),
    }
  }, 7200) // The hourly refresh keeps it from getting that old.

/** Requests and cancellations, numbered so it's clear which ones a library copy already includes. */
const justChanged = new Map<string, { status: AlbumStatus; change: number }>()
let changes = 0
const noteChange = (mbid: string, status: AlbumStatus) => justChanged.set(mbid, { status, change: ++changes })

/** Fetch a new copy now. Pages use the old one until it's here. */
function reloadLibrary() {
  expire('lidarr:library')
  void rawLibrary()
}

interface LibraryAlbum {
  mbid: string
  title: string
  type: string
  date?: string
}

/** Albums and EPs Lidarr lists for an artist in your library, whether or not you have them. */
export async function albumsBy(artistMbid: string): Promise<LibraryAlbum[]> {
  const { artists, albums } = await rawLibrary()
  const artist = artists.find((a) => a.mbid === artistMbid)
  return artist ? albums.filter((a) => a.artistId === artist.id && ['Album', 'EP'].includes(a.type)) : []
}

/** Everything you have files for by an artist, newest first. */
export async function ownedBy(artistMbid: string): Promise<(LibraryAlbum & { artist: string })[]> {
  const { artists, albums } = await rawLibrary()
  const artist = artists.find((a) => a.mbid === artistMbid)
  if (!artist) return []
  return albums
    .filter((a) => a.artistId === artist.id && a.statistics?.trackFileCount > 0)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    .map(({ mbid, title, type, date }) => ({ mbid, title, type, date, artist: artist.name }))
}

/** Albums and EPs from the last year by artists you have music by, newest first. */
export async function recentAlbums(now = new Date()): Promise<(LibraryAlbum & { artist: string; artistMbid: string })[]> {
  const { artists, albums } = await rawLibrary()
  const owned = new Map(artists.filter((a) => a.files > 0).map((a) => [a.id, a]))
  const today = now.toISOString().slice(0, 10)
  const lastYear = new Date(now.getTime() - 365 * 86_400_000).toISOString().slice(0, 10)
  return albums
    .filter((a) => ['Album', 'EP'].includes(a.type) && owned.has(a.artistId) && a.date > lastYear && a.date <= today)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(({ mbid, title, type, date, artistId }) => {
      const artist = owned.get(artistId)!
      return { mbid, title, type, date, artist: artist.name, artistMbid: artist.mbid }
    })
}

export const libraryArtists = async (): Promise<{ mbid: string; name: string; files: number }[]> => (await rawLibrary()).artists

export async function library(): Promise<Library> {
  const [{ artists, albums, includes }, queued] = await Promise.all([rawLibrary(), queue().catch(() => [])])
  const downloading = new Set<number>(queued.map((q) => q.albumId).filter(Boolean))
  const monitored = new Map(artists.map((a) => [a.id, a.monitored]))
  const statuses: Library['albums'] = new Map(
    albums.map((a) => [a.mbid, { id: a.id, status: albumStatus(a, monitored.get(a.artistId) ?? false, downloading) }]),
  )
  for (const [mbid, { status, change }] of justChanged) {
    if (change <= includes) {
      justChanged.delete(mbid)
      continue
    }
    const known = statuses.get(mbid)
    // Files and downloads say more than a request does.
    if (!known || known.status === 'none' || known.status === 'wanted') statuses.set(mbid, { id: known?.id, status })
  }
  return { artists: new Map(artists.map((a) => [a.mbid, { id: a.id, monitored: a.monitored }])), albums: statuses }
}

/** Track list of an album Lidarr knows, with which ones you have. Undefined if it isn't in Lidarr. */
export async function tracks(albumMbid: string): Promise<Track[] | undefined> {
  const id = (await library()).albums.get(albumMbid)?.id
  if (!id) return
  const list = await cached(`lidarr:tracks:${id}`, 30, () => call<any[]>(`track?albumId=${id}`))
  const discs = new Set(list.map((t) => t.mediumNumber)).size
  return [...list]
    .sort((a, b) => a.mediumNumber - b.mediumNumber || a.absoluteTrackNumber - b.absoluteTrackNumber)
    .map((t) => ({
      position: discs > 1 ? `${t.mediumNumber}.${t.trackNumber}` : String(t.trackNumber),
      title: t.title,
      length: t.duration || undefined,
      owned: Boolean(t.hasFile),
    }))
}

/** Lidarr's own page for downloads that need a decision. */
export function queuePage(): string {
  const page = new URL(`${config.lidarr.url}/activity/queue`)
  page.username = page.password = ''
  return page.href
}

// ---- Metadata ------------------------------------------------------------------------------

export const search = (term: string) =>
  cached<any[]>(`lidarr-meta:search:${term.toLowerCase()}`, 86_400, () => call(`search?term=${encodeURIComponent(term)}`))

const lookup = (kind: 'artist' | 'album', mbid: string) =>
  cached<any>(`lidarr-meta:${kind}:${mbid}`, 86_400, async () => {
    const [found] = await call<any[]>(`${kind}/lookup?term=${encodeURIComponent(`lidarr:${mbid}`)}`)
    if (!found) throw new HttpError(`Lidarr's metadata doesn't have this ${kind} yet`, 404)
    return found
  })
export const lookupArtist = (mbid: string) => lookup('artist', mbid)
export const lookupAlbum = (mbid: string) => lookup('album', mbid)

// ---- Requests ------------------------------------------------------------------------------

export function choose(kind: string, variable: string, items: any[], wanted?: string, fallbackId?: number): any {
  if (wanted) {
    const match = items.find(
      (i) => String(i.id) === wanted || [i.name, i.path].some((v) => v?.toLowerCase() === wanted.toLowerCase()),
    )
    if (match) return match
    const options = items.map((i) => i.path ?? i.name).join(', ')
    throw new HttpError(`${variable} is "${wanted}", but Lidarr only has: ${options}`, 502)
  }
  const item = items.find((i) => i.id === fallbackId) ?? items[0]
  if (!item) throw new HttpError(`Lidarr has no ${kind}. Add one in its settings first.`, 502)
  return item
}

export async function defaults() {
  const [roots, quality, metadata] = await Promise.all([
    call<any[]>('rootfolder'),
    call<any[]>('qualityprofile'),
    call<any[]>('metadataprofile'),
  ])
  const { rootFolder, qualityProfile, metadataProfile } = config.lidarr
  const root = choose('root folder', 'LIDARR_ROOT_FOLDER', roots, rootFolder)
  return {
    root,
    quality: choose('quality profile', 'LIDARR_QUALITY_PROFILE', quality, qualityProfile, root.defaultQualityProfileId),
    metadata: choose('metadata profile', 'LIDARR_METADATA_PROFILE', metadata, metadataProfile, root.defaultMetadataProfileId),
  }
}

async function newArtistFields() {
  const { root, quality, metadata } = await defaults()
  return { rootFolderPath: root.path, qualityProfileId: quality.id, metadataProfileId: metadata.id, monitored: true }
}

const findArtist = async (mbid: string) => (await call<any[]>('artist')).find((a) => a.foreignArtistId === mbid)
const findAlbum = async (mbid: string) => (await call<any[]>(`album?foreignAlbumId=${mbid}`))[0]
function changed() {
  invalidate('lidarr:queue')
  invalidate('lidarr:tracks:')
  reloadLibrary()
}

/**
 * Lidarr ignores monitored albums whose artist is unmonitored. So before turning an artist on, turn off
 * their other albums: otherwise asking for one would make every dormant one wanted as well.
 */
async function silenceAlbums(artistId: number, except?: number) {
  const others = (await call<any[]>(`album?artistId=${artistId}`)).filter((a) => a.monitored && a.id !== except)
  if (!others.length) return
  await call('album/monitor', 'PUT', { albumIds: others.map((a) => a.id), monitored: false })
  log(`Unmonitored ${others.length} other albums, so turning on their artist doesn't request them too`)
}

async function ensureArtistMonitored(mbid: string, albumId?: number) {
  const artist = await findArtist(mbid)
  if (!artist || artist.monitored) return
  await silenceAlbums(artist.id, albumId)
  await call(`artist/${artist.id}`, 'PUT', { ...artist, monitored: true })
}

export async function requestAlbum(mbid: string) {
  try {
    let album = await findAlbum(mbid)
    if (!album) {
      const found = await lookupAlbum(mbid)
      await ensureArtistMonitored(found.artist.foreignArtistId)
      try {
        await call('album', 'POST', {
          ...found,
          monitored: true,
          addOptions: { searchForNewAlbum: true },
          // No artist addOptions here: `monitor: "none"` looks right, but it makes Lidarr unmonitor
          // the artist and this album too, so nothing would ever download.
          artist: { ...found.artist, ...(await newArtistFields()), monitorNewItems: 'none' },
        })
        noteChange(mbid, 'wanted')
        log(`Added and requested "${found.title}" by ${found.artist.artistName}`)
        return
      } catch (error) {
        // Two people (or two taps) can race to add the same album.
        album = await findAlbum(mbid)
        if (!album) throw error
      }
    }
    await ensureArtistMonitored((await call(`artist/${album.artistId}`)).foreignArtistId, album.id)
    await call('album/monitor', 'PUT', { albumIds: [album.id], monitored: true })
    await call('command', 'POST', { name: 'AlbumSearch', albumIds: [album.id] })
    log(`Requested "${album.title}"`)
    noteChange(mbid, 'wanted')
  } finally {
    changed()
  }
}

export async function cancelAlbum(mbid: string) {
  const album = await findAlbum(mbid)
  if (album) await call('album/monitor', 'PUT', { albumIds: [album.id], monitored: false })
  if (album) log(`Cancelled "${album.title}"`)
  noteChange(mbid, 'none')
  changed()
}

export async function requestArtist(mbid: string, monitor: ArtistMonitor) {
  const monitorNewItems = monitor === 'all' ? 'all' : 'new'
  try {
    const artist = await findArtist(mbid)
    if (!artist) {
      const found = await lookupArtist(mbid)
      await call('artist', 'POST', {
        ...found,
        ...(await newArtistFields()),
        monitorNewItems,
        addOptions: { monitor, searchForMissingAlbums: monitor === 'all' },
      })
      return
    }
    if (monitor === 'future' && !artist.monitored) await silenceAlbums(artist.id)
    await call(`artist/${artist.id}`, 'PUT', { ...artist, monitored: true, monitorNewItems })
    if (monitor === 'all') {
      const albumIds = (await call<any[]>(`album?artistId=${artist.id}`)).map((a) => a.id)
      if (albumIds.length) await call('album/monitor', 'PUT', { albumIds, monitored: true })
      await call('command', 'POST', { name: 'ArtistSearch', artistId: artist.id })
    }
  } finally {
    invalidate('lidarr:library') // This can change many albums, so the old copy won't do.
    changed()
  }
}

// ---- Activity ------------------------------------------------------------------------------

// Lidarr's names for these are written for code, like "downloadClientUnavailable".
const STATES: Record<string, string> = {
  downloading: 'Downloading',
  paused: 'Paused',
  queued: 'Queued',
  delay: 'Waiting to start',
  completed: 'Downloaded',
}
const words = (name = '') => {
  const spaced = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
export const megabytes = (bytes: number) => `${(bytes / 1e6).toLocaleString('en', { maximumFractionDigits: 1 })} MB`

function queueDetails(q: any): Fact[] {
  const messages = (q.statusMessages ?? []).map(({ title, messages = [] }: any) =>
    // Messages are listed per file, or under the name of the download itself.
    [title && title !== q.title ? `${title}:` : '', ...messages].filter(Boolean).join('\n'),
  )
  const facts: [string, string | undefined][] = [
    ['Lidarr says', [...new Set([q.errorMessage, ...messages])].filter(Boolean).join('\n\n')],
    ['Download status', words(q.status)],
    ['Import status', [words(q.trackedDownloadState), q.trackedDownloadStatus].filter(Boolean).join(', ')],
    ['Release', q.title],
    ['Quality', q.quality?.quality?.name],
    ['Downloaded', q.size ? `${megabytes(q.size - q.sizeleft)} of ${megabytes(q.size)}` : undefined],
    ['Download client', [q.downloadClient, q.protocol?.replace('DownloadProtocol', '')].filter(Boolean).join(', ')],
    ['Indexer', q.indexer],
    ['Folder', q.outputPath],
    ['Added', q.added && new Date(q.added).toISOString()],
    ['Download ID', q.downloadId],
  ]
  return facts.filter((fact): fact is Fact => Boolean(fact[1]))
}

function queueProblem(q: any): { error?: string; failed?: boolean } {
  const { status, trackedDownloadStatus: health, trackedDownloadState: state = '' } = q
  if (status === 'failed' || health === 'error' || /^(downloadFailed|failed)/.test(state)) {
    return { error: 'This download failed.', failed: true }
  }
  if (status === 'downloadClientUnavailable') return { error: 'Lidarr can’t reach its download client.' }
  if (status === 'warning' || health === 'warning' || ['importBlocked', 'importFailed'].includes(state)) {
    return { error: 'This download requires manual intervention.' }
  }
  return {}
}

export async function downloads(): Promise<QueueItem[]> {
  return (await queue()).map((q) => {
    const importing = ['importPending', 'importing'].includes(q.trackedDownloadState)
    const problem = queueProblem(q)
    return {
      artist: q.artist?.artistName ?? '',
      album: q.album?.title ?? '',
      outputPath: q.outputPath ?? '',
      id: `lidarr:${q.id}`,
      title: q.album?.title ?? q.title,
      subtitle: q.artist?.artistName ?? q.downloadClient ?? '',
      albumMbid: q.album?.foreignAlbumId,
      progress: q.size ? 1 - q.sizeleft / q.size : 0,
      state: importing ? 'Importing' : (STATES[q.status] ?? words(q.status)),
      source: 'Lidarr',
      stuck: Boolean(problem.error),
      ...problem,
      details: problem.error ? queueDetails(q) : undefined,
    }
  })
}

export interface DownloadEvent {
  id: number
  date: string
  type: 'grabbed' | 'imported' | 'failed'
  /** Its MusicBrainz ID. */
  album: string
  title: string
  artist: string
  downloadId?: string
}
/** A download in the queue that won't finish without help. */
export interface Trouble {
  id: string
  album: string
  title: string
  artist: string
}

const EVENTS: Record<string, DownloadEvent['type']> = { grabbed: 'grabbed', downloadImported: 'imported', downloadFailed: 'failed' }
function toEvent({ id, date, eventType, album, artist, downloadId, data }: any): DownloadEvent[] {
  const type = EVENTS[eventType]
  // Whoever rejected a download in Lidarr already knows.
  if (!type || !album || data?.message === 'Manually marked as failed') return []
  return [{ id, date, type, album: album.foreignAlbumId, title: album.title, artist: artist?.artistName ?? '', downloadId }]
}

/** Includes events at exactly `date`. */
export async function eventsSince(date: string): Promise<DownloadEvent[]> {
  const records = await call<any[]>(`history/since?date=${encodeURIComponent(date)}&includeArtist=true&includeAlbum=true`)
  return records.flatMap(toEvent)
}

/** The last thing in Lidarr's history, whatever it is. */
export async function latestEvent(): Promise<{ id: number; date: string } | undefined> {
  return (await call<{ records: any[] }>('history?pageSize=1&sortKey=date&sortDirection=descending')).records[0]
}

export async function troubles(): Promise<Trouble[]> {
  return (await queue())
    // When the download client is unreachable, that's no fault of the download, and it tends to pass.
    .filter((q) => queueProblem(q).error && q.status !== 'downloadClientUnavailable')
    .map((q) => {
      const album = q.album?.foreignAlbumId ?? ''
      return { id: `${q.downloadId ?? q.id}:${album}`, album: album || String(q.id), title: q.album?.title ?? q.title, artist: q.artist?.artistName ?? '' }
    })
}

export async function wanted(): Promise<{ total: number; albums: any[] }> {
  const page = await call('wanted/missing?pageSize=60&includeArtist=true&monitored=true&sortKey=albums.releaseDate&sortDirection=descending')
  return { total: page.totalRecords, albums: page.records }
}

const TRACK_FILE_IMPORTED = 3

export async function imported(): Promise<any[]> {
  const page = await call(
    `history?pageSize=300&sortKey=date&sortDirection=descending&eventType=${TRACK_FILE_IMPORTED}&includeAlbum=true&includeArtist=true`,
  )
  const albums = new Map<number, any>()
  for (const { album, artist } of page.records) if (album && !albums.has(album.id)) albums.set(album.id, { ...album, artist })
  return [...albums.values()].slice(0, 24)
}

export async function check() {
  const status = await call('system/status')
  const { root, quality, metadata } = await defaults()
  return `Connected, v${status.version}. Adds to ${root.path} with ${quality.name} quality and ${metadata.name} metadata.`
}
