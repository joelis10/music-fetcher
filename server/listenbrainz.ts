import { config } from './config.ts'
import { log, tracked } from './log.ts'
import { type BareAlbum, fromListenBrainz } from './items.ts'
import { cached, fetchJson, HttpError, NotJsonError, throttle } from './http.ts'

const API = 'https://api.listenbrainz.org/1'
const HOUR = 3600
const turn = throttle(1000) // ListenBrainz asks for no more than one call per second.
// It also turns networks away after about 80 calls in a row, so background lookups go slower still.
const backgroundTurn = throttle(3000)
// The dataset ListenBrainz's own site uses for "similar artists".
const SIMILAR =
  'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30'

/** MusicBrainz's stand-ins: Various Artists, [unknown], [no artist], [traditional], [anonymous]. */
export const PLACEHOLDER_ARTISTS = new Set([
  '89ad4ac3-39f7-470e-963a-56509c546377',
  '125ec42a-7229-4250-afc5-e057484327fe',
  'eec63d3c-3b81-4ad4-b1e4-7c147d4d2b61',
  '9be7f096-97ec-4615-8957-8d40b5dcbc41',
  'f731ccc4-e22a-43af-a747-64213329e088',
])

/**
 * When ListenBrainz suspects a bot it answers with a browser check instead of data. Knocking again
 * would only prolong that, so leave the host alone for a while.
 */
const BACK_OFF_MS = 30 * 60_000
const blockedUntil = new Map<string, number>()

async function call<T = any>(url: string, body?: unknown): Promise<T> {
  const target = `${body ? 'POST' : 'GET'} ${new URL(url).host}`
  await turn()
  if ((blockedUntil.get(target) ?? 0) > Date.now()) throw blocked()
  const result = await fetchJson<any>('ListenBrainz', url, {
    method: body ? 'POST' : 'GET',
    body,
    headers: config.listenbrainz.token ? { authorization: `Token ${config.listenbrainz.token}` } : {},
  }).catch((error) => {
    if (!(error instanceof NotJsonError)) throw error
    blockedUntil.set(target, Date.now() + BACK_OFF_MS)
    log('ListenBrainz is turning away automated requests. Leaving it alone for 30 minutes.')
    throw blocked()
  })
  // Endpoints that now need a token can report that inside a 200 response.
  if (result?.code >= 400) throw new HttpError(`ListenBrainz: ${result.error ?? result.code}`, 502)
  return result
}
const blocked = () =>
  new HttpError('ListenBrainz is turning away automated requests from this network. Trying again within 30 minutes.', 502)

/** Just under an hour, so the hourly refresh always finds these expired. */
const HOURLY = 55 * 60

const get = (path: string, ttl = HOURLY) => cached(`lb:${path}`, ttl, () => call(API + path))
const me = () => encodeURIComponent(config.listenbrainz.user!)

/** Listener counts by MBID. The endpoint takes up to 1000 IDs at a time. */
async function popularity(kind: 'artist' | 'release-group', mbids: string[]): Promise<Map<string, number>> {
  const field = kind === 'artist' ? 'artist_mbid' : 'release_group_mbid'
  const counts = new Map<string, number>()
  for (let i = 0; i < mbids.length; i += 1000) {
    const rows = await call<any[]>(`${API}/popularity/${kind}`, { [`${field}s`]: mbids.slice(i, i + 1000) })
    for (const row of rows) counts.set(row[field], row.total_user_count ?? 0)
  }
  return counts
}

/** Cached as entries, because a Map doesn't survive being saved as JSON. */
export const albumListeners = async (mbids: string[], key: string): Promise<Map<string, number>> =>
  new Map(
    await cached(`lb:listeners:${key}`, 24 * HOUR, async () => [...(await popularity('release-group', mbids))]),
  )

export const trendingArtists = async (): Promise<any[]> =>
  (await get('/stats/sitewide/artists?count=30&range=this_week')).payload.artists
export const trendingAlbums = async (): Promise<any[]> =>
  (await get('/stats/sitewide/release-groups?count=100&range=this_week')).payload.release_groups

export type Tags = { tag: string; count: number }[]
/** MusicBrainz genres, without the free-form tags. Only real genres have a `genre_mbid`. */
const onlyGenres = (tags: any[] = []): Tags =>
  tags.filter((t) => t.genre_mbid && t.count > 0).map((t) => ({ tag: t.tag, count: t.count }))

export interface PlayedAlbum extends BareAlbum {
  plays: number
  /** Last month's plays. An album that wasn't near the top gets the lowest number that was. */
  before: number
  genres: Tags
  artistGenres: Tags
}

/** The thousand most played albums this week, with their genres, so every genre page can share them. */
export const weeklyAlbums = (): Promise<PlayedAlbum[]> =>
  cached('lb:weekly-albums', 12 * HOUR, async () => {
    // Every genre asks for this, and starting over each time would get the network blocked.
    if (weeklyFailure && weeklyFailure.at > Date.now() - HOUR * 1000) throw weeklyFailure.error
    try {
      return await tracked('This week’s most played albums', loadWeekly, (albums) => `${albums.length} with genres`)
    } catch (error) {
      weeklyFailure = { at: Date.now(), error }
      throw error
    }
  })
let weeklyFailure: { at: number; error: unknown } | undefined

/** Some albums make ListenBrainz fail for everything asked along with them, so go on without that part. */
async function details(ids: string[]): Promise<Record<string, any>> {
  await backgroundTurn()
  try {
    return await call(`${API}/metadata/release_group/?release_group_mbids=${ids.join(',')}&inc=tag%20release`)
  } catch (error) {
    if ((error as HttpError).status !== 502 || error instanceof NotJsonError) throw error
    if (ids.length <= 25) return {}
    const half = Math.ceil(ids.length / 2)
    return { ...(await details(ids.slice(0, half))), ...(await details(ids.slice(half))) }
  }
}

async function loadWeekly(): Promise<PlayedAlbum[]> {
  const list = async (range: string): Promise<any[]> =>
    (await call(`${API}/stats/sitewide/release-groups?count=1000&range=${range}`)).payload.release_groups.filter(
      (r: any) => r.release_group_mbid,
    )
  const week = await list('this_week')
  const month = await list('month')
  const before = new Map(month.map((r) => [r.release_group_mbid, r.listen_count]))
  const lowest = month.at(-1)?.listen_count ?? 1
  const albums: PlayedAlbum[] = []
  // More than a hundred IDs at once makes the address too long for ListenBrainz.
  for (let i = 0; i < week.length; i += 100) {
    const some = week.slice(i, i + 100)
    const found = await details(some.map((r) => r.release_group_mbid))
    for (const r of some) {
      const { tag, release_group: group } = found[r.release_group_mbid] ?? {}
      if (!['Album', 'EP'].includes(group?.type) || PLACEHOLDER_ARTISTS.has(r.artist_mbids?.[0])) continue
      albums.push({
        ...fromListenBrainz({ ...r, release_date: group.date, release_group_primary_type: group.type }),
        plays: r.listen_count,
        before: before.get(r.release_group_mbid) ?? lowest,
        genres: onlyGenres(tag?.release_group),
        artistGenres: onlyGenres(tag?.artist),
      })
    }
  }
  return albums
}

/** The last month's albums and EPs. It's a big download, so it's only fetched a few times a day. */
export const recentReleases = (): Promise<BareAlbum[]> =>
  cached('lb:releases', 6 * HOUR, async () => {
    const { payload } = await tracked(
      'New releases list from ListenBrainz',
      () => call(`${API}/explore/fresh-releases/?days=30&future=false`),
      (r) => `${r.payload.releases.length} releases`,
    )
    return payload.releases
      .filter(
        (r: any) =>
          r.release_group_mbid &&
          r.artist_mbids?.length &&
          !PLACEHOLDER_ARTISTS.has(r.artist_mbids[0]) &&
          ['Album', 'EP'].includes(r.release_group_primary_type) &&
          !r.release_group_secondary_type,
      )
      .map(fromListenBrainz)
  })

/** Hundreds of albums come out each fortnight, so keep the ones by the best-known artists. */
export const freshReleases = (): Promise<BareAlbum[]> =>
  cached('lb:fresh-albums', HOURLY, async () => {
    const since = new Date(Date.now() - 14 * 24 * HOUR * 1000).toISOString().slice(0, 10)
    const albums = (await recentReleases()).filter((a) => (a.date ?? '') >= since)
    const known = await popularity('artist', [...new Set(albums.map((a) => a.artistMbid!))])
    const score = (a: BareAlbum) => known.get(a.artistMbid!) ?? 0
    return albums.sort((a, b) => score(b) - score(a)).slice(0, 60)
  })

/** Recommendations come as recordings; turn them into the albums they're on. Empty for new accounts. */
export const recommendedAlbums = (): Promise<BareAlbum[]> =>
  cached(`lb:recommended-albums:${me()}`, HOURLY, async () => {
    const result = await call(`${API}/cf/recommendation/user/${me()}/recording?count=100`)
    const ids: string[] = (result?.payload.mbids ?? []).map((m: any) => m.recording_mbid)
    if (!ids.length) return []
    const meta = await call(`${API}/metadata/recording/`, { recording_mbids: ids, inc: 'artist release' })
    return ids
      .map((id) => meta[id])
      .filter((m) => m?.release?.release_group_mbid)
      .map((m) => ({
        mbid: m.release.release_group_mbid,
        title: m.release.name,
        artist: m.release.album_artist_name ?? m.artist.name,
        artistMbid: m.artist.artists?.[0]?.artist_mbid,
        date: m.release.year ? String(m.release.year) : undefined,
      }))
  })

/** The artists you play, over the last year if there's enough of it. Empty until ListenBrainz has worked out your stats. */
export const played = (): Promise<any[]> =>
  cached(`lb:played:${me()}`, 6 * HOUR, async () => {
    for (const range of ['year', 'all_time']) {
      const result = await call(`${API}/stats/user/${me()}/artists?range=${range}&count=300`)
      const artists = (result?.payload.artists ?? []).filter((a: any) => a.artist_mbid)
      if (artists.length >= 10) return artists
    }
    return []
  })

/** An artist's own albums and EPs, most played first. */
export const topAlbums = (mbid: string): Promise<BareAlbum[]> =>
  cached(`lb:albums:${mbid}`, 14 * 24 * HOUR, async () => {
    await backgroundTurn()
    const groups = await call<any[]>(`${API}/popularity/top-release-groups-for-artist/${mbid}`)
    return groups
      .filter(
        (g) => ['Album', 'EP'].includes(g.release_group?.type) && g.artist?.artists?.[0]?.artist_mbid === mbid,
      )
      .slice(0, 25)
      .map(({ release_group: r, release_group_mbid, artist }) =>
        fromListenBrainz({
          release_group_mbid,
          release_group_name: r.name,
          artist_name: artist.name,
          artist_mbids: [mbid],
          release_date: r.date,
          release_group_primary_type: r.type,
          caa_id: r.caa_id,
          caa_release_mbid: r.caa_release_mbid,
        }),
      )
  })

/** MusicBrainz genres by artist. */
export const artistGenres = async (
  mbids: string[],
  key: string,
): Promise<Map<string, Tags>> =>
  new Map(
    mbids.length
      ? await cached(`lb:genres:${key}`, 24 * HOUR, async () => {
          const artists = await call<any[]>(`${API}/metadata/artist/?artist_mbids=${mbids.join(',')}&inc=tag`)
          return artists.map((a): [string, Tags] => [
            a.artist_mbid,
            onlyGenres(a.tag?.artist),
          ])
        })
      : [],
  )

export const similarArtists = (mbid: string): Promise<any[]> =>
  cached(`lb:similar:${mbid}`, 7 * 24 * HOUR, () =>
    call(`https://labs.api.listenbrainz.org/similar-artists/json?artist_mbids=${mbid}&algorithm=${SIMILAR}`),
  )

export async function check() {
  const { user, token } = config.listenbrainz
  if (token) {
    const result = await call(`${API}/validate-token`)
    if (!result.valid) throw new Error('LISTENBRAINZ_TOKEN is not valid')
  }
  if (!user) {
    await call(`${API}/stats/sitewide/artists?count=1&range=this_week`)
    return 'Connected. Set LISTENBRAINZ_USER for personal picks.'
  }
  await call(`${API}/user/${me()}/listen-count`)
  return `Connected as ${user}`
}
