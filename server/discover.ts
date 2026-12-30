import type { Row } from '../shared/types.ts'
import { config } from './config.ts'
import { HttpError } from './http.ts'
import { isIgnored, whyIgnored } from './ignored.ts'
import * as items from './items.ts'
import * as lidarr from './lidarr.ts'
import * as listenbrainz from './listenbrainz.ts'
import * as musicbrainz from './musicbrainz.ts'
import * as personal from './personal.ts'

/** Stop one fanbase from filling the whole row. */
export function limitPerArtist<T extends { artistMbid?: string; artist: string }>(albums: T[], max: number): T[] {
  const counts = new Map<string, number>()
  return albums.filter((a) => {
    const key = a.artistMbid ?? a.artist
    counts.set(key, (counts.get(key) ?? 0) + 1)
    return counts.get(key)! <= max
  })
}

const notIgnored = (albums: items.BareAlbum[]) => albums.filter((a) => !whyIgnored(a))

const albumRow = async (title: string, source: string, raw: items.BareAlbum[], perArtist = 1): Promise<Row> => ({
  kind: 'albums',
  title,
  source,
  items: (await items.albums(limitPerArtist(notIgnored(raw), perArtist))).slice(0, 24),
})

/** In page order. The preferred service leads and gets more rows; the other one still gets a say. */
function rows(): Record<string, () => Promise<Row>> {
  const personalRow = (load: () => Promise<personal.AlbumList>, perArtist?: number) => async () => {
    const { title, source, albums } = await load()
    return albumRow(title, source, albums, perArtist)
  }
  const [main, other] = personal.sources()
  return {
    ...(main && {
      [`${main}-picks`]: personalRow(() => personal.picks(main)),
      [`${main}-gaps`]: personalRow(() => personal.gaps(main), 2),
      ...(lidarr.enabled() && { 'library-releases': personalRow(personal.libraryReleases, 3) }),
      [`${main}-because`]: personalRow(() => personal.because(main, 0), 2),
      [`${main}-because-2`]: personalRow(() => personal.because(main, 1), 2),
      new: personalRow(personal.newReleases, 2),
    }),
    ...(other && {
      [`${other}-picks`]: personalRow(() => personal.picks(other)),
      [`${other}-because`]: personalRow(() => personal.because(other, 0), 2),
    }),
    'trending-albums': async () =>
      albumRow(
        'Trending albums this week',
        'ListenBrainz',
        (await listenbrainz.trendingAlbums()).filter((r) => r.release_group_mbid).map(items.fromListenBrainz),
      ),
    fresh: async () => albumRow('Just released', 'ListenBrainz', await listenbrainz.freshReleases()),
    'trending-artists': async () => ({
      kind: 'artists',
      title: 'Trending artists',
      source: 'ListenBrainz',
      items: await items.artists(
        (await listenbrainz.trendingArtists())
          .filter((a) => a.artist_mbid && !isIgnored('artist', a.artist_mbid))
          .slice(0, 20)
          .map((a) => ({ mbid: a.artist_mbid, name: a.artist_name })),
      ),
    }),
  }
}

export const rowNames = () => Object.keys(rows())

export function row(name: string): Promise<Row> {
  const available = rows()
  if (!Object.hasOwn(available, name)) throw new HttpError('No such row', 404)
  return available[name]()
}

const DEFAULT_GENRES = 'indie rock,electronic,hip hop,jazz,shoegaze,ambient,metal,folk,soul,house,punk,classical'.split(',')

export async function genres(): Promise<string[]> {
  if (config.genres) return config.genres
  const mine = await personal.genres().catch(() => [])
  return mine.length >= 4 ? mine : DEFAULT_GENRES
}

export async function genre(tag: string): Promise<Row> {
  // MusicBrainz returns at most 100 matches in no useful order. The number of pressings is a good
  // stand-in for how well known an album is, so start strict and widen for smaller genres.
  // ListenBrainz listeners then give the real order.
  const matches = `tag:${musicbrainz.quote(tag)} AND primarytype:album AND status:official NOT secondarytype:*`
  let groups: any[] = []
  for (const pressings of [25, 8, 1]) {
    groups = await musicbrainz.searchAlbums(`${matches} AND releases:[${pressings} TO 9999]`, 100)
    if (groups.length >= 40) break
  }
  const listeners = groups.length
    ? await listenbrainz
        .albumListeners(groups.map((g) => g.id), `genre:${tag.toLowerCase()}`)
        .catch(() => new Map<string, number>())
    : new Map<string, number>()
  groups = [...groups].sort((a, b) => (listeners.get(b.id) ?? 0) - (listeners.get(a.id) ?? 0))
  return {
    kind: 'albums',
    title: tag,
    source: 'MusicBrainz + ListenBrainz',
    items: await items.albums(limitPerArtist(notIgnored(groups.map(items.fromMusicBrainz)), 2).slice(0, 60)),
  }
}
