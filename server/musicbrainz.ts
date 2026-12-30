import type { Track } from '../shared/types.ts'
import { config, userAgent } from './config.ts'
import { cached, fetchJson, HttpError, sleep, throttle } from './http.ts'

const API = 'https://musicbrainz.org/ws/2'
const WEEK = 7 * 86_400
// MusicBrainz allows one request per second per client. When it's busy it also rejects most requests
// from everyone with a 503, so keep trying; callers use `within` to avoid waiting on it.
const turn = throttle(1100)

// MusicBrainz asks for a contact. It goes to them alone, not to the other services.
const { musicbrainzContact } = config
const headers = { 'user-agent': musicbrainzContact ? `MusicFetcher/0.1.0 (${musicbrainzContact})` : userAgent }

async function call(url: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    await turn()
    try {
      return await fetchJson('MusicBrainz', url, { headers })
    } catch (error) {
      const status = (error as HttpError).status
      if (attempt >= 14 || (status !== 503 && status !== 502)) throw error
      await sleep(Math.min(200 * attempt, 1000))
    }
  }
}

function get(path: string, params: Record<string, string>): Promise<any> {
  const url = `${API}/${path}?${new URLSearchParams({ ...params, fmt: 'json' })}`
  return cached(`mb:${url}`, WEEK, () => call(url))
}

/** Skips the cache, which would hide an outage. */
export const check = () => call(`${API}/artist?query=radiohead&limit=1&fmt=json`)

export const creditName = (credit: any[] = []) => credit.map((c) => c.name + (c.joinphrase ?? '')).join('')
export const quote = (value: string) => `"${value.replace(/["\\]/g, '\\$&')}"`

export const artist = (mbid: string) => get(`artist/${mbid}`, { inc: 'genres+url-rels' })
export const releaseGroup = (mbid: string) =>
  get(`release-group/${mbid}`, { inc: 'artist-credits+genres+releases+media' })

/** The entity MusicBrainz links to a streaming page, if any. Skips URLs it doesn't know. */
async function byUrl(resource: string, inc: string): Promise<any[]> {
  try {
    return (await get('url', { resource, inc })).relations ?? []
  } catch (error) {
    if ((error as HttpError).status === 404) return []
    throw error
  }
}
export const artistByUrl = async (url: string): Promise<string | undefined> =>
  (await byUrl(url, 'artist-rels')).find((r) => r.artist)?.artist.id
export async function albumByUrl(url: string): Promise<string | undefined> {
  const release = (await byUrl(url, 'release-rels')).find((r) => r.release)?.release.id
  return release && (await get(`release/${release}`, { inc: 'release-groups' }))['release-group']?.id
}

export async function artistReleaseGroups(mbid: string): Promise<any[]> {
  const groups: any[] = []
  for (let offset = 0; offset < 500; offset += 100) {
    const page = await get('release-group', {
      artist: mbid,
      inc: 'artist-credits',
      limit: '100',
      offset: String(offset),
      // Hides artists' bootleg-only entries, like musicbrainz.org does.
      'release-group-status': 'website-default',
    })
    groups.push(...page['release-groups'])
    if (groups.length >= page['release-group-count']) break
  }
  return groups
}

export const searchArtists = async (query: string): Promise<any[]> =>
  (await get('artist', { query, limit: '12' })).artists
export const searchAlbums = async (query: string, limit = 24): Promise<any[]> =>
  (await get('release-group', { query, limit: String(limit) }))['release-groups']

/** Pick the release whose track list best represents the album: official, then earliest. */
export function pickRelease(releases: any[] = []): any | undefined {
  const usable = releases.filter((r) => r.media?.some((m: any) => m['track-count'] > 0))
  const official = usable.filter((r) => r.status === 'Official')
  return (official.length ? official : usable).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))[0]
}

export async function tracks(mbid: string): Promise<Track[]> {
  const release = pickRelease((await releaseGroup(mbid)).releases)
  if (!release) return []
  const full = await get(`release/${release.id}`, { inc: 'recordings' })
  const media = full.media.filter((m: any) => m.tracks?.length)
  return media.flatMap((m: any) =>
    m.tracks.map((t: any) => ({
      position: media.length > 1 ? `${m.position}.${t.position}` : String(t.position),
      title: t.title,
      length: t.length ?? undefined,
    })),
  )
}
