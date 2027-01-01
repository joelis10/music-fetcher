import { createHash } from 'node:crypto'
import type { Row } from '../shared/types.ts'
import { config } from './config.ts'
import { normalize } from './deezer.ts'
import { HttpError, within } from './http.ts'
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

// ---- Genre pages -----------------------------------------------------------------------------

const DAY_MS = 86_400_000
const ALBUMS = 'primarytype:album AND status:official NOT secondarytype:*'

/** Most listened first. Without ListenBrainz they stay in the order they came in. */
async function byListeners(groups: any[], key: string): Promise<any[]> {
  const listeners = groups.length
    ? await listenbrainz.albumListeners(groups.map((g) => g.id), key).catch(() => new Map<string, number>())
    : new Map<string, number>()
  return [...groups].sort((a, b) => (listeners.get(b.id) ?? 0) - (listeners.get(a.id) ?? 0))
}

/** Up to a hundred well-known albums. The top shelf shows the first, and the rest take turns. */
async function wellKnown(tag: string): Promise<any[]> {
  // MusicBrainz returns at most 100 matches in no useful order. The number of pressings is a good
  // stand-in for how well known an album is, so start strict and widen for smaller genres.
  // ListenBrainz listeners then give the real order.
  let groups: any[] = []
  for (const pressings of [25, 8, 1]) {
    groups = await musicbrainz.searchAlbums(`tag:${musicbrainz.quote(tag)} AND ${ALBUMS} AND releases:[${pressings} TO 9999]`, 100)
    if (groups.length >= 40) break
  }
  return byListeners(groups, `genre:${tag.toLowerCase()}`)
}
const topOf = async (tag: string) =>
  limitPerArtist(notIgnored((await wellKnown(tag)).map(items.fromMusicBrainz)), 2).slice(0, 24)

/** How much of a genre something is: 1 if that's its main one, 0 if it isn't one of them. */
function share(tags: listenbrainz.Tags, genre: string): number {
  const most = Math.max(0, ...tags.map((t) => t.count))
  return most ? (tags.find((t) => normalize(t.tag) === normalize(genre))?.count ?? 0) / most : 0
}

/** MusicBrainz finds albums that a single person gave a tag, however little it fits. */
const fits = (group: any, genre: string) =>
  share((group.tags ?? []).map((t: any) => ({ tag: t.name, count: t.count })), genre) >= 0.4

/**
 * Albums of a genre that are played more than usual this week, rather than the same classics every week.
 * Anyone can tag an album, so the artist has to be known for the genre too.
 */
export function trendingIn(albums: listenbrainz.PlayedAlbum[], genre: string): listenbrainz.PlayedAlbum[] {
  // How far plays are up on last month, with some weight for how many there are.
  const rise = (a: listenbrainz.PlayedAlbum) => a.plays ** 1.5 / a.before
  return albums
    .filter(({ genres, artistGenres }) => {
      if (!genres.length) return share(artistGenres, genre) >= 0.4
      return share(genres, genre) >= 0.4 && (!artistGenres.length || share(artistGenres, genre) > 0)
    })
    .sort((a, b) => rise(b) - rise(a))
}

/** Recent albums. Small genres look further back, so they have something to show. */
async function newIn(tag: string, now = Date.now()): Promise<items.BareAlbum[]> {
  // From a fixed day each week, so that the search stays cached until the next.
  const week = Math.floor(now / (7 * DAY_MS)) * 7
  const date = (days: number) => new Date(days * DAY_MS).toISOString().slice(0, 10)
  let groups: any[] = []
  for (const [days, pressings] of [[90, 2], [90, 1], [365, 1]]) {
    groups = await musicbrainz.searchAlbums(
      `tag:${musicbrainz.quote(tag)} AND ${ALBUMS} AND firstreleasedate:[${date(week - days)} TO ${date(week + 7)}] AND releases:[${pressings} TO 9999]`,
      100,
    )
    groups = groups.filter((g) => fits(g, tag))
    if (groups.length >= 30) break
  }
  const today = date(Math.floor(now / DAY_MS))
  const out = groups.filter((g) => g['first-release-date'] <= today)
  return (await byListeners(out, `genre-new:${week}:${tag.toLowerCase()}`)).map(items.fromMusicBrainz)
}

/** In an order that's different every day, but stays put during it. */
export function shuffledToday<T extends { mbid: string }>(list: T[], day = Math.floor(Date.now() / DAY_MS)): T[] {
  const place = new Map(list.map((a) => [a, createHash('sha256').update(`${day}:${a.mbid}`).digest('hex')]))
  return [...list].sort((a, b) => place.get(a)!.localeCompare(place.get(b)!))
}

/** A shelf with two or three albums looks broken, so it needs at least this many. */
const MIN_SHELF = 5
const without = (albums: items.BareAlbum[], shown: items.BareAlbum[]) => {
  const ids = new Set(shown.map((a) => a.mbid))
  return albums.filter((a) => !ids.has(a.mbid))
}
async function genreShelf(title: string, source: string, albums: items.BareAlbum[], perArtist: number): Promise<Row> {
  const shelf = await albumRow(title, source, albums, perArtist)
  return shelf.items.length < MIN_SHELF ? { kind: 'albums', title, source, items: [] } : shelf
}
const trending = async (tag: string) =>
  without(
    trendingIn(await listenbrainz.weeklyAlbums(), tag).map(({ plays, before, genres, artistGenres, ...album }) => album),
    await topOf(tag),
  )

/** In page order. */
const GENRE_SHELVES: Record<string, (tag: string) => Promise<Row>> = {
  top: async (tag) => albumRow('Most listened', 'MusicBrainz + ListenBrainz', await topOf(tag), 2),
  trending: async (tag) => genreShelf('Trending this week', 'ListenBrainz', await trending(tag), 1),
  new: async (tag) => genreShelf('New releases', 'MusicBrainz + ListenBrainz', await newIn(tag), 1),
  today: async (tag) => {
    const known = (await wellKnown(tag)).filter((g) => fits(g, tag)).map(items.fromMusicBrainz)
    const rest = without(known, await topOf(tag))
    // Only if it's ready, as this shelf can do without.
    const other = (await within(trending(tag), 500)) ?? []
    return genreShelf('Today’s picks', 'MusicBrainz', shuffledToday(without(rest, other)), 1)
  },
}
export const genreShelves = Object.keys(GENRE_SHELVES)

export function genre(tag: string, shelf: string): Promise<Row> {
  if (!Object.hasOwn(GENRE_SHELVES, shelf)) throw new HttpError('No such shelf', 404)
  return GENRE_SHELVES[shelf](tag)
}
