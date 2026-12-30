import type { OpenedLink } from '../shared/types.ts'
import { spotifyLink } from '../shared/spotify.ts'
import { userAgent } from './config.ts'
import { normalize } from './deezer.ts'
import { cached, HttpError, within } from './http.ts'
import * as items from './items.ts'
import * as lidarr from './lidarr.ts'
import * as musicbrainz from './musicbrainz.ts'

// No Spotify account or key is involved. MusicBrainz knows many Spotify links outright. For the rest,
// this reads the title and artist from the link's preview tags, as a chat app would, one page per
// link someone opens.

const WEEK = 7 * 86_400

export interface Preview {
  title: string
  artist: string
  type?: string
  year?: string
  /** For a song: the album it's on. */
  albumId?: string
}

const decode = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

export function readPreview(html: string): Preview | undefined {
  const tag = (name: string) => {
    const content = html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1]
    return content && decode(content)
  }
  const heading = tag('og:title')
  if (!heading) return
  const about = (tag('og:description') ?? '').split(' · ')
  // "Listen to OK Computer - Album by Radiohead | Spotify"
  const album = heading.match(/^(?:Listen to )?(.+) - (\w+) by (.+) \| Spotify$/)
  return {
    title: album?.[1] ?? heading,
    artist: album?.[3] ?? about[0],
    type: album?.[2] ?? about[1],
    year: about.find((part) => /^\d{4}$/.test(part)),
    albumId: tag('music:album')?.match(/album\/(\w{22})/)?.[1],
  }
}

async function page(url: string): Promise<{ url: string; html: string }> {
  let response: Response
  try {
    response = await fetch(url, {
      headers: { 'user-agent': userAgent, 'accept-language': 'en' },
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new HttpError("Can't reach Spotify", 502)
  }
  const html = await response.text().catch(() => '')
  if (response.status === 404) throw new HttpError("Spotify doesn't have anything at that link", 404)
  if (!response.ok) throw new HttpError('Spotify is having problems right now', 502, undefined, [['Response', String(response.status)]])
  return { url: response.url, html }
}

async function preview(kind: string, id: string): Promise<Preview> {
  const found = readPreview((await page(`https://open.spotify.com/${kind}/${id}`)).html)
  if (!found) throw new HttpError("Couldn't read that Spotify link. Try searching by name.", 502)
  return found
}

const EXTRA = /\b(deluxe|edition|remaster(ed)?|version|expanded|anniversary|bonus|explicit|reissue|mono|stereo)\b/i
/** Spotify puts the edition in the title, where MusicBrainz groups every edition as one album. */
export function plainTitle(title: string): string {
  const plain = title
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (all, inside) => (EXTRA.test(inside) ? '' : all))
    .replace(/\s+[-–]\s+([^-–]*)$/, (all, rest) => (EXTRA.test(rest) ? '' : all))
    .replace(/\s+(-\s+)?(EP|Single)$/i, '')
    .trim()
  return plain || title
}

type Candidate = ReturnType<typeof items.fromMusicBrainz>

export function bestAlbum(wanted: Preview, candidates: Candidate[]): Candidate | undefined {
  const artist = normalize(wanted.artist)
  const names = new Set([artist, ...wanted.artist.split(', ').map(normalize)])
  const title = normalize(plainTitle(wanted.title))
  const score = (a: Candidate) =>
    (normalize(a.title) === normalize(wanted.title) ? 4 : 0) +
    (a.type?.toLowerCase() === wanted.type?.toLowerCase() ? 3 : 0) +
    (wanted.year && a.date?.startsWith(wanted.year) ? 2 : 0) +
    (normalize(a.artist) === artist ? 1 : 0)
  return candidates
    .filter((a) => {
      const credit = normalize(a.artist)
      const sameArtist = names.has(credit) || credit.startsWith(normalize(wanted.artist.split(', ')[0]))
      return title && credit && sameArtist && normalize(plainTitle(a.title)) === title
    })
    .sort((a, b) => score(b) - score(a))[0]
}

/** Resolves with the first source that has a match, or undefined once they've all come up empty. */
async function firstMatch(sources: Promise<string | undefined>[]): Promise<string | undefined> {
  try {
    return await Promise.any(sources.map((s) => s.then((id) => id ?? Promise.reject(new Error('No match')))))
  } catch {}
}

const albumByName = (wanted: Preview) =>
  firstMatch([
    lidarr
      .search(`${wanted.artist} ${plainTitle(wanted.title)}`)
      .then((found) => bestAlbum(wanted, found.filter((r) => r.album).map((r) => items.fromLidarr(r.album)))?.mbid),
    musicbrainz
      .searchAlbums(
        `releasegroup:${musicbrainz.quote(plainTitle(wanted.title))} AND artist:${musicbrainz.quote(wanted.artist)}`,
      )
      .then((found) => bestAlbum(wanted, found.map(items.fromMusicBrainz))?.mbid),
  ])

const artistByName = (name: string) => {
  const same = (other: string) => normalize(other) === normalize(name)
  return firstMatch([
    lidarr.search(name).then((found) => found.find((r) => r.artist && same(r.artist.artistName))?.artist.foreignArtistId),
    musicbrainz.searchArtists(musicbrainz.quote(name)).then((found) => found.find((a) => same(a.name))?.id),
  ])
}

class NoMatch extends Error {}

/** MusicBrainz is asked by link first, which can't pick the wrong album. It's often busy, so not for long. */
async function find(link: Promise<string | undefined>, byName: () => Promise<string | undefined>, search: string) {
  const mbid = (await within(link, 3000)) ?? (await byName()) ?? (await within(link, 5000))
  if (!mbid) throw new NoMatch(search)
  return mbid
}

const resolve = (kind: string, id: string): Promise<string> =>
  cached(`spotify:${kind}:${id}`, WEEK, async () => {
    if (kind === 'artist') {
      const about = preview(kind, id)
      about.catch(() => {}) // Awaited below, but it may fail before then.
      const link = musicbrainz.artistByUrl(`https://open.spotify.com/artist/${id}`)
      const name = (await within(link, 3000)) ? '' : (await about).title
      return `/artist/${await find(link, () => artistByName(name), name)}`
    }
    let albumId = id
    let about: Promise<Preview> = preview(kind, id)
    if (kind === 'track') {
      const song = await about
      if (!song.albumId) throw new NoMatch(`${song.artist} ${song.title}`)
      albumId = song.albumId
      about = preview('album', albumId)
    }
    about.catch(() => {})
    const link = musicbrainz.albumByUrl(`https://open.spotify.com/album/${albumId}`)
    const known = await within(link, 3000)
    if (known) return `/album/${known}`
    const wanted = await about
    return `/album/${await find(link, () => albumByName(wanted), `${wanted.artist} ${plainTitle(wanted.title)}`)}`
  })

export async function open(text: string): Promise<OpenedLink> {
  let link = spotifyLink(text)
  if (link && 'short' in link) {
    const { url, html } = await page(link.short)
    // A dead short link leads to Spotify's home page, whose links are just promotions. Only read a page
    // for its link when it's the short link's own landing page.
    link = spotifyLink(url) ?? (new URL(url).hostname.endsWith('.spotify.com') ? undefined : spotifyLink(html))
    if (!link) throw new HttpError("That short Spotify link doesn't lead anywhere", 404)
  }
  if (!link || 'short' in link) throw new HttpError("That isn't a Spotify link this app can read", 400)
  if (!['album', 'track', 'artist'].includes(link.kind)) {
    throw new HttpError('Only Spotify links to albums, songs and artists can be opened', 400)
  }
  try {
    return { path: await resolve(link.kind, link.id) }
  } catch (error) {
    if (error instanceof NoMatch) return { search: error.message }
    throw error
  }
}
