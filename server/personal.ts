import { config } from './config.ts'
import { normalize } from './deezer.ts'
import { cached, within } from './http.ts'
import { isIgnored, whyIgnored } from './ignored.ts'
import type { BareAlbum } from './items.ts'
import * as lastfm from './lastfm.ts'
import * as lidarr from './lidarr.ts'
import * as listenbrainz from './listenbrainz.ts'
import { tracked } from './log.ts'
import { plainTitle } from './spotify.ts'

// Suggestions built from what you play and own. Last.fm and ListenBrainz each say who you play and who
// is similar. Albums by artists in your library come from Lidarr. For new artists they come from
// ListenBrainz, because its IDs are the ones Lidarr uses.

export interface Artist {
  mbid: string
  name: string
  /** 0 to 1: how much you play them, or how similar they are. */
  weight: number
  /** Why their albums are suggested. */
  reasons?: string[]
}
export interface AlbumList {
  title: string
  source: string
  albums: BareAlbum[]
}
export type SourceId = 'lastfm' | 'listenbrainz'

const HOURLY = 55 * 60

/** The services to draw on, preferred one first. ListenBrainz works from your library if it has no plays. */
export function sources(): SourceId[] {
  const on: SourceId[] = []
  if (lastfm.enabled() && config.lastfm.user) on.push('lastfm')
  if (lidarr.enabled() || config.listenbrainz.user) on.push('listenbrainz')
  return on.sort((a, b) => Number(b === config.preferredSource) - Number(a === config.preferredSource))
}
const label = { lastfm: 'Last.fm', listenbrainz: 'ListenBrainz' }

/** Pick something that changes daily, so rows are fresh but stable while browsing. */
export function pickOfTheDay<T>(list: T[], slot: number, day = Math.floor(Date.now() / 86_400_000)): T {
  return list[(day * 7919 + slot * 104_729) % list.length]
}

/** Take one from each list in turn, so no artist fills the start of a row. */
export function interleave<T>(lists: T[][]): T[] {
  const longest = Math.max(0, ...lists.map((l) => l.length))
  return Array.from({ length: longest }, (_, i) => lists.flatMap((l) => (i < l.length ? [l[i]] : []))).flat()
}

function scaled(artists: Artist[]): Artist[] {
  const top = Math.max(...artists.map((a) => a.weight), 1e-9)
  return artists.map((a) => ({ ...a, weight: a.weight / top })).sort((a, b) => b.weight - a.weight)
}

/** One failure is fine, but if every lookup fails then the service is down and the row should say so. */
async function each<T, R>(list: T[], load: (item: T) => Promise<R>): Promise<(R | undefined)[]> {
  const results = await Promise.allSettled(list.map(load))
  const failed = results.find((r) => r.status === 'rejected')
  if (failed && results.every((r) => r.status === 'rejected')) throw failed.reason
  return results.map((r) => (r.status === 'fulfilled' ? r.value : undefined))
}

// ---- Who you play and own --------------------------------------------------------------------

const count = (n: number, noun: string) => `${n.toLocaleString('en')} ${noun}${n === 1 ? '' : 's'}`
const playedReason = (plays: number) => [`Because you’ve listened to this artist ${count(plays, 'time')}`]

const libraryArtists = async () => (lidarr.enabled() ? await lidarr.libraryArtists() : [])

/** Artists you have music by, rather than ones only listed in Lidarr. */
export const owned = async (): Promise<Artist[]> =>
  scaled(
    (await libraryArtists())
      .filter((a) => a.files > 0 && !listenbrainz.PLACEHOLDER_ARTISTS.has(a.mbid)) // Compilations aren't a favourite artist.
      .map((a) => ({ mbid: a.mbid, name: a.name, weight: a.files, reasons: [`Because you have ${count(a.files, 'track')} by this artist`] })),
  )

/** Last.fm often leaves out MusicBrainz IDs or has old ones, so trust the library's first. */
async function withIds(artists: (Omit<Artist, 'mbid'> & { mbid?: string })[]): Promise<Artist[]> {
  const known = new Map((await libraryArtists()).map((a) => [normalize(a.name), a.mbid]))
  return artists.flatMap((artist) => {
    const mbid = known.get(normalize(artist.name)) || artist.mbid
    return mbid ? [{ ...artist, mbid }] : []
  })
}

async function played(source: SourceId): Promise<Artist[]> {
  if (source === 'lastfm') {
    const artists = await lastfm.played()
    return scaled(
      await withIds(artists.map(({ mbid, name, weight, plays }) => ({ mbid, name, weight, reasons: playedReason(plays) }))),
    )
  }
  if (!config.listenbrainz.user) return []
  const artists = await listenbrainz.played()
  return scaled(
    artists.map((a) => ({
      mbid: a.artist_mbid,
      name: a.artist_name,
      weight: a.listen_count,
      reasons: playedReason(a.listen_count),
    })),
  )
}

/** Who to base suggestions on: what you play, or your library until the service knows enough about you. */
async function seedsFor(source: SourceId): Promise<{ seeds: Artist[]; verb: string }> {
  const plays = await played(source)
  return plays.length >= 10 ? { seeds: plays, verb: 'play' } : { seeds: await owned(), verb: 'have' }
}

async function similar(source: SourceId, seed: Artist): Promise<Artist[]> {
  const found =
    source === 'lastfm'
      ? await withIds(
          (await lastfm.similarArtists(seed.name)).map((a) => ({ mbid: a.mbid, name: a.name, weight: Number(a.match) })),
        )
      : (await listenbrainz.similarArtists(seed.mbid)).map((a) => ({ mbid: a.artist_mbid, name: a.name, weight: a.score }))
  return scaled(found.filter((a) => a.mbid !== seed.mbid && !isIgnored('artist', a.mbid))).slice(0, 30)
}

// ---- Albums ----------------------------------------------------------------------------------

/** An artist's albums and EPs, best known first. */
export async function bestKnown(artist: Artist): Promise<BareAlbum[]> {
  if (lidarr.enabled() && lastfm.enabled()) {
    const listed = await lidarr.albumsBy(artist.mbid)
    if (listed.length) {
      const byTitle = new Map(listed.map((a) => [normalize(plainTitle(a.title)), a]))
      const titles = await lastfm.topAlbumTitles(artist.name)
      const found = new Set(titles.flatMap((t) => byTitle.get(normalize(plainTitle(t))) ?? []))
      if (found.size) {
        return [...found].map(({ mbid, title, type, date }) => ({
          mbid,
          title,
          type,
          date,
          artist: artist.name,
          artistMbid: artist.mbid,
        }))
      }
    }
  }
  return listenbrainz.topAlbums(artist.mbid)
}

/** Each artist's best-known albums that you don't have, haven't requested and don't ignore. */
async function missingAlbums(artists: Artist[], perArtist: number): Promise<BareAlbum[]> {
  const statuses = lidarr.enabled() ? (await lidarr.library()).albums : undefined
  const lists = await each(artists, bestKnown)
  return interleave(
    lists.map((albums = [], i) =>
      albums
        .filter((a) => (statuses?.get(a.mbid)?.status ?? 'none') === 'none' && !whyIgnored(a))
        .slice(0, perArtist)
        .map((a) => ({ ...a, reasons: artists[i].reasons })),
    ),
  )
}

const list = (key: string, name: string, load: () => Promise<AlbumList>) =>
  cached(`personal:3:${key}`, HOURLY, () =>
    tracked(name, load, ({ title, albums }) => (albums.length ? `${albums.length} albums for "${title}"` : 'nothing found')),
  )

/** New artists, ranked by how many of your favourites they resemble and how much you play those. */
export function rankSimilar(seeds: Artist[], neighbours: (Artist[] | undefined)[], skip: Set<string>): Artist[] {
  const scores = new Map<string, Artist & { like: { name: string; score: number }[] }>()
  seeds.forEach((seed, i) => {
    for (const { mbid, name, weight } of neighbours[i] ?? []) {
      if (skip.has(mbid)) continue
      const entry = scores.get(mbid) ?? { mbid, name, weight: 0, like: [] }
      // The square root keeps one heavily played artist from deciding the whole row.
      const score = Math.sqrt(seed.weight) * weight
      entry.weight += score
      entry.like.push({ name: seed.name, score })
      scores.set(mbid, entry)
    }
  })
  return [...scores.values()]
    .sort((a, b) => b.weight - a.weight)
    .map(({ like, ...artist }) => {
      const closest = like.sort((a, b) => b.score - a.score).slice(0, 2)
      return { ...artist, reasons: [`Similar to ${closest.map((l) => l.name).join(' and ')}`] }
    })
}

type Tags = Awaited<ReturnType<typeof listenbrainz.artistGenres>>
const artistTags = (mbids: string[]): Promise<Tags> => {
  const ids = [...new Set(mbids)].sort()
  // Only decoration, so suggestions carry on without it.
  return listenbrainz.artistGenres(ids, ids.join()).catch(() => new Map())
}

const BROAD = new Set(['electronic', 'rock', 'pop', 'dance', 'edm', 'hip hop', 'metal', 'jazz', 'folk', 'classical'])
/** Most used first, but "electronic" says little when "drum and bass" is there too. */
export const tellingGenres = (tags: { tag: string; count: number }[] = []): string[] =>
  [...tags]
    .sort((a, b) => Number(BROAD.has(a.tag)) - Number(BROAD.has(b.tag)) || b.count - a.count)
    .map((t) => t.tag)

const likes = (genre?: string) => (genre ? [`Because you like ${genre}`] : [])

export const picks = (source: SourceId): Promise<AlbumList> =>
  list(`picks:${source}`, `${label[source]} suggestions`, async () => {
    const main = sources()[0] === source
    const title = main ? 'Albums you might like' : 'More albums to try'
    // Don't repeat what the preferred service already suggests.
    const shown = new Set(main ? [] : (await picks(sources()[0])).albums.map((a) => a.artistMbid))
    if (source === 'listenbrainz' && config.listenbrainz.user) {
      const statuses = lidarr.enabled() ? (await lidarr.library()).albums : undefined
      const recommended = (await listenbrainz.recommendedAlbums()).filter(
        (a) => !shown.has(a.artistMbid) && (statuses?.get(a.mbid)?.status ?? 'none') === 'none',
      )
      if (new Set(recommended.map((a) => a.artistMbid)).size >= 8) {
        return { title, source: label[source], albums: recommended.map((a) => ({ ...a, reasons: ['Based on your ListenBrainz history'] })) }
      }
    }
    const { seeds } = await seedsFor(source)
    const favourites = seeds.slice(0, main ? 30 : 8)
    const neighbours = await each(favourites, (seed) => similar(source, seed))
    const skip = new Set([...(await owned()), ...seeds.slice(0, 150)].map((a) => a.mbid))
    for (const id of shown) if (id) skip.add(id)
    // Artists you play can lack an ID on Last.fm, so check names too.
    const plays = source === 'lastfm' ? (await lastfm.played()).slice(0, 150) : []
    const names = new Set(plays.map((a) => normalize(a.name)))
    const ranked = rankSimilar(favourites, neighbours, skip).filter((a) => !names.has(normalize(a.name)))
    // The strongest matches stay, and the rest of the row changes daily.
    const always = ranked.slice(0, main ? 14 : 8)
    const others = ranked.slice(always.length, 60)
    const queue = [...always, ...others.map((_, i) => pickOfTheDay(others, i))]
    // Plenty of artists only release singles, so keep going until the row is full enough.
    const albums: BareAlbum[] = []
    for (let i = 0; i < Math.min(queue.length, 48) && albums.length < (main ? 20 : 10); i += 8) {
      albums.push(...(await missingAlbums(queue.slice(i, i + 8), 1)))
    }
    const tags = await artistTags(albums.map((a) => a.artistMbid!))
    const liked = new Set(await genres().catch(() => []))
    return {
      title,
      source: label[source],
      albums: albums.map((a) => ({
        ...a,
        reasons: [...(a.reasons ?? []), ...likes(tellingGenres(tags.get(a.artistMbid!)).find((g) => liked.has(g)))],
      })),
    }
  })

export const gaps = (source: SourceId): Promise<AlbumList> =>
  list(`gaps:${source}`, `${label[source]} missing albums`, async () => {
    const { seeds, verb } = await seedsFor(source)
    return {
      title: `Missing from artists you ${verb}`,
      source: label[source],
      albums: await missingAlbums(seeds.slice(0, 30), 2),
    }
  })

const MIN_ALBUMS = 8
export const because = (source: SourceId, slot: number): Promise<AlbumList> =>
  list(`because:${source}:${slot}`, `${label[source]} similar albums ${slot + 1}`, async () => {
    const main = sources()[0]
    let { seeds, verb } = await seedsFor(source)
    seeds = seeds.slice(0, 40)
    if (source !== main) {
      const others = (await seedsFor(main)).seeds.slice(0, 40)
      const taken = new Set([0, 1, 2, 3].map((i) => others.length && pickOfTheDay(others, i).mbid))
      seeds = seeds.filter((s) => !taken.has(s.mbid))
    }
    let skip = slot // Row 2 takes the second usable artist, so the rows never repeat each other.
    // Obscure artists have few known neighbours, so keep going until one can fill the row.
    for (let i = 0; i < Math.min(seeds.length, 8); i++) {
      const seed = pickOfTheDay(seeds, i)
      const neighbours = await similar(source, seed)
      if (neighbours.length < MIN_ALBUMS || skip-- > 0) continue
      const albums = await missingAlbums(neighbours.slice(0, 10), 2)
      if (albums.length < MIN_ALBUMS) {
        skip++
        continue
      }
      const tags = await artistTags([seed.mbid, ...albums.map((a) => a.artistMbid!)])
      const mine = new Set(tellingGenres(tags.get(seed.mbid)))
      const reasons = (artist: string) => [
        `Similar to ${seed.name}`,
        ...likes(tellingGenres(tags.get(artist)).find((g) => mine.has(g))),
      ]
      return {
        title: `Because you ${verb} ${seed.name}`,
        source: label[source],
        albums: albums.map((a) => ({ ...a, reasons: reasons(a.artistMbid!) })),
      }
    }
    return { title: '', source: '', albums: [] }
  })

/**
 * Lidarr knows its artists' releases, so this needs no lookups. ListenBrainz adds very recent ones that
 * Lidarr hasn't picked up yet, if its list is ready.
 */
export async function libraryReleases(): Promise<AlbumList> {
  const [listed, artists, recent] = await Promise.all([
    lidarr.recentAlbums(),
    owned(),
    within(listenbrainz.recentReleases(), 1500),
  ])
  const ids = new Set(artists.map((a) => a.mbid))
  const known = new Set(listed.map((a) => a.mbid))
  const extra = (recent ?? []).filter((a) => ids.has(a.artistMbid!) && !known.has(a.mbid))
  return {
    title: 'New releases from artists in your library',
    source: extra.length ? 'Lidarr + ListenBrainz' : 'Lidarr',
    albums: newestFirst([...listed, ...extra]),
  }
}

/** The last month's releases by artists you play but don't have. */
export const newReleases = (): Promise<AlbumList> =>
  list('new-played', 'New releases by artists you play', async () => {
    const mine = await each(sources(), played)
    const inLibrary = new Set((await owned()).map((a) => a.mbid))
    // Reversed so the preferred service's play count wins.
    const reasons = new Map(mine.reverse().flatMap((artists) => artists ?? []).map((a) => [a.mbid, a.reasons]))
    const albums = (await listenbrainz.recentReleases())
      .filter((a) => reasons.has(a.artistMbid!) && !inLibrary.has(a.artistMbid!))
      .map((a) => ({ ...a, reasons: reasons.get(a.artistMbid!) }))
    return { title: 'New from other artists you play', source: 'ListenBrainz', albums: newestFirst(albums) }
  })

const newestFirst = (albums: BareAlbum[]) => albums.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))

// ---- Genres ----------------------------------------------------------------------------------

export function rankGenres(artists: Artist[], tags: Map<string, { tag: string; count: number }[]>): Map<string, number> {
  const scores = new Map<string, number>()
  for (const { mbid, weight } of artists) {
    const genres = tags.get(mbid) ?? []
    const total = genres.reduce((sum, g) => sum + g.count, 0)
    for (const { tag, count } of genres) {
      scores.set(tag, (scores.get(tag) ?? 0) + (Math.sqrt(weight) * count) / total)
    }
  }
  return scores
}

/** The genres of the artists you play most, with the preferred service counting for more. */
export const genres = (): Promise<string[]> =>
  cached('personal:genres', HOURLY, () => tracked('Your genres', findGenres, (found) => found.join(', ') || 'none found'))

async function findGenres(): Promise<string[]> {
  const totals = new Map<string, number>()
  for (const [i, source] of sources().entries()) {
    const top = (await seedsFor(source)).seeds.slice(0, 60)
    const scores = rankGenres(top, await listenbrainz.artistGenres(top.map((a) => a.mbid), source))
    const sum = [...scores.values()].reduce((a, b) => a + b, 0)
    for (const [tag, score] of scores) totals.set(tag, (totals.get(tag) ?? 0) + (score / sum) * (i ? 0.3 : 1))
  }
  return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([tag]) => tag)
}
