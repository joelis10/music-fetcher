import { config } from './config.ts'
import { cached, fetchJson, HttpError, throttle } from './http.ts'

/**
 * Since 1 December 2026 Last.fm answers everything except scrobbling with error 33 unless the
 * key's owner has Last.fm Pro. The app therefore treats Last.fm as a bonus, never a dependency.
 */
export const PRO_REQUIRED = 33
export const enabled = () => Boolean(config.lastfm.apiKey)

export function explain(body: any): string | undefined {
  if (body?.error === PRO_REQUIRED) return 'This API key’s owner needs Last.fm Pro to read data'
  if (body?.error === 10) return 'LASTFM_API_KEY is not valid'
  if (body?.error) return `Last.fm: ${body.message ?? `error ${body.error}`}`
}

const turn = throttle(220)

async function call(method: string, params: Record<string, string> = {}): Promise<any> {
  const query = new URLSearchParams({ method, ...params, api_key: config.lastfm.apiKey!, format: 'json' })
  await turn()
  let body: any
  try {
    body = await fetchJson('Last.fm', `https://ws.audioscrobbler.com/2.0/?${query}`)
  } catch (error) {
    const reason = explain((error as HttpError).body)
    throw reason ? new HttpError(reason, 502, undefined, (error as HttpError).details) : error
  }
  // Last.fm sometimes reports errors with a 200.
  const reason = explain(body)
  if (reason) throw new HttpError(reason, 502)
  return body
}

/** Your artists, weighing recent listening above old favourites without forgetting them. */
export const played = (): Promise<{ name: string; mbid?: string; weight: number; plays: number }[]> =>
  cached(`lastfm:plays:${config.lastfm.user}`, 6 * 3600, async () => {
    const artists = new Map<string, { name: string; mbid?: string; weight: number; plays: number }>()
    for (const [period, factor] of [['12month', 1], ['3month', 2], ['overall', 0.25]] as const) {
      const { topartists } = await call('user.gettopartists', { user: config.lastfm.user!, period, limit: '300' })
      for (const { name, mbid, playcount } of topartists.artist) {
        if (name.includes(';')) continue // Badly tagged files scrobble as "Artist A; Artist B".
        const entry = artists.get(name.toLowerCase()) ?? { name, mbid: undefined, weight: 0, plays: 0 }
        entry.mbid ||= mbid || undefined
        entry.weight += Number(playcount) * factor
        entry.plays = Math.max(entry.plays, Number(playcount))
        artists.set(name.toLowerCase(), entry)
      }
    }
    return [...artists.values()].sort((a, b) => b.weight - a.weight)
  })

export const similarArtists = (name: string): Promise<any[]> =>
  cached(`lastfm:similar:${name.toLowerCase()}`, 7 * 86_400, async () =>
    (await call('artist.getsimilar', { artist: name, limit: '30', autocorrect: '1' })).similarartists.artist,
  )

/** Titles only: the IDs Last.fm gives are for single pressings, and often missing. */
export const topAlbumTitles = (artist: string): Promise<string[]> =>
  cached(`lastfm:albums:${artist.toLowerCase()}`, 14 * 86_400, async () => {
    const { topalbums } = await call('artist.gettopalbums', { artist, limit: '40', autocorrect: '1' })
    return topalbums.album.map((a: any) => a.name)
  })

export async function check() {
  await call('chart.gettopartists', { limit: '1' })
  return 'Connected'
}
