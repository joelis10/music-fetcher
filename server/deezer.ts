import type { TopTrack, Track } from '../shared/types.ts'
import { cached, fetchJson, HttpError, throttle } from './http.ts'
import type { ImageSize } from './images.ts'

const DAY = 86_400
const turn = throttle(110) // Deezer allows 50 requests per 5 seconds.

async function call(path: string): Promise<any> {
  await turn()
  const body = await fetchJson('Deezer', `https://api.deezer.com/${path}`)
  if (body?.error) throw new HttpError(`Deezer: ${body.error.message ?? 'error'}`, 502)
  return body
}

export const normalize = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]/gu, '')

/** For matching tracks: Deezer puts guests in the title, others mostly don't. */
export const trackKey = (title: string) =>
  normalize(title.replace(/\s*[([](?:feat|ft|featuring)\b[^)\]]*[)\]]/i, '').replace(/\s+(?:feat|ft)\.\s.*$/i, ''))

/** Exact name match only: a wrong photo is worse than none. */
const findArtist = (name: string): Promise<any | null> =>
  cached(`deezer:artist:${normalize(name)}`, 7 * DAY, async () => {
    const { data } = await call(`search/artist?limit=10&q=${encodeURIComponent(name)}`)
    const matches = data.filter((a: any) => normalize(a.name) === normalize(name))
    return matches.sort((a: any, b: any) => b.nb_fan - a.nb_fan)[0] ?? null
  })

export async function artistImage(name: string, size: ImageSize): Promise<string | undefined> {
  const artist = await findArtist(name)
  const url: string | undefined = size === 500 ? artist?.picture_big : artist?.picture_medium
  // Artists without a photo get a URL with an empty hash.
  return url?.includes('/artist//') ? undefined : url
}

/** Skips the cache, which would hide an outage. */
export const check = () => call('chart/0/artists?limit=1')

// Preview URLs are signed and expire after about 15 minutes, so keep these caches short.
export async function topTracks(name: string, linkedIds: string[]): Promise<TopTrack[]> {
  // MusicBrainz can link several Deezer pages for one artist, so prefer the one that's also the
  // best name match, and use a link alone when the names differ.
  const byName = (await findArtist(name))?.id
  const id = byName && (!linkedIds.length || linkedIds.includes(String(byName))) ? byName : linkedIds[0]
  if (!id) return []
  const { data } = await cached(`deezer:top:${id}`, 300, () => call(`artist/${id}/top?limit=5`))
  return data.map((t: any) => ({
    title: t.title,
    album: t.album?.title ?? '',
    preview: t.preview || undefined,
  }))
}

export async function albumTracks(artist: string, album: string): Promise<Track[]> {
  const found = await cached(`deezer:album:2:${normalize(artist)}:${normalize(album)}`, 7 * DAY, async () => {
    const clean = (s: string) => s.replace(/"/g, '')
    const search = async (query: string) =>
      (await call(`search/album?limit=10&q=${encodeURIComponent(query)}`)).data.filter(
        (a: any) => normalize(a.title) === normalize(album),
      )
    const [exact] = await search(`artist:"${clean(artist)}" album:"${clean(album)}"`)
    if (exact) return exact
    // The exact search misses some well-known albums. A plain one finds them, but also other artists' albums.
    const byArtist = (a: any) => normalize(a.artist?.name ?? '') === normalize(artist)
    return (await search(`${clean(artist)} ${clean(album)}`)).find(byArtist) ?? null
  })
  if (!found) return []
  const { data } = await cached(`deezer:tracks:${found.id}`, 300, () => call(`album/${found.id}/tracks?limit=100`))
  return data.map((t: any, index: number) => ({
    position: String(index + 1),
    title: t.title,
    length: t.duration * 1000,
    preview: t.preview || undefined,
  }))
}
