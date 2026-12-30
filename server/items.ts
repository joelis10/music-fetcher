import type { AlbumItem, ArtistItem } from '../shared/types.ts'
import { isIgnored, whyIgnored } from './ignored.ts'
import * as lidarr from './lidarr.ts'
import { normalize } from './deezer.ts'
import type { ImageSize } from './images.ts'
import { creditName } from './musicbrainz.ts'

export type BareAlbum = Omit<AlbumItem, 'status' | 'cover'> & { cover?: string }
type BareArtist = Omit<ArtistItem, 'inLibrary' | 'image'>

export const cover = (mbid: string, size: ImageSize = 250) => `/api/cover/release-group/${mbid}/${size}`
export const artistImage = (name: string, size: ImageSize = 250) =>
  `/api/artist-image?name=${encodeURIComponent(name)}&size=${size}`

const emptyLibrary: Awaited<ReturnType<typeof lidarr.library>> = { artists: new Map(), albums: new Map() }
/** Browsing should keep working while Lidarr is down, just without statuses. */
const library = () => lidarr.library().catch(() => emptyLibrary)

function uniqueBy<T>(items: T[], key: (item: T) => string | undefined): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const id = key(item)
    if (id === undefined) return true
    return seen.has(id) ? false : seen.add(id)
  })
}

export async function albums(items: BareAlbum[]): Promise<AlbumItem[]> {
  const lib = await library()
  return uniqueBy(items, (i) => i.mbid).map((i) => ({
    ...i,
    cover: i.cover ?? cover(i.mbid),
    status: lib.albums.get(i.mbid)?.status ?? 'none',
    ignored: whyIgnored(i),
  }))
}

export async function artists(items: BareArtist[]): Promise<ArtistItem[]> {
  const lib = await library()
  return uniqueBy(items, (i) => i.mbid ?? `name:${i.name.toLowerCase()}`).map((i) => ({
    ...i,
    image: artistImage(i.name),
    inLibrary: Boolean(i.mbid && lib.artists.has(i.mbid)),
    ignored: isIgnored('artist', i.mbid),
  }))
}

/** Lidarr ranks "Re-Discovery" above "Discovery" for "daft punk discovery"; put exact matches on top. */
export function bestMatchesFirst<T extends { title: string; artist: string }>(albums: T[], term: string): T[] {
  const wanted = normalize(term)
  const exact = ({ title, artist }: T) =>
    [title, `${artist}${title}`, `${title}${artist}`].some((name) => normalize(name) === wanted)
  return [...albums.filter(exact), ...albums.filter((a) => !exact(a))]
}

export const fromMusicBrainz = (g: any): BareAlbum => ({
  mbid: g.id,
  title: g.title,
  artist: creditName(g['artist-credit']),
  artistMbid: g['artist-credit']?.[0]?.artist?.id,
  date: g['first-release-date'] || undefined,
  type: [g['primary-type'], ...(g['secondary-types'] ?? [])].filter(Boolean).join(' + ') || undefined,
})

export const fromLidarr = (a: any): BareAlbum => ({
  mbid: a.foreignAlbumId,
  title: a.title,
  artist: a.artist?.artistName ?? '',
  artistMbid: a.artist?.foreignArtistId,
  date: a.releaseDate?.slice(0, 10),
  type: [a.albumType, ...(a.secondaryTypes ?? []).map((t: any) => t.name ?? t)].filter(Boolean).join(' + ') || undefined,
})

export const fromListenBrainz = (r: any): BareAlbum => ({
  mbid: r.release_group_mbid,
  title: r.release_group_name ?? r.release_name,
  artist: r.artist_name ?? r.artist_credit_name,
  artistMbid: r.artist_mbids?.[0],
  date: r.release_date,
  type: r.release_group_primary_type,
  cover: r.caa_id && r.caa_release_mbid ? `/api/cover/release/${r.caa_release_mbid}/${r.caa_id}` : undefined,
})
