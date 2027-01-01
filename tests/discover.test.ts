import assert from 'node:assert/strict'
import { test } from 'node:test'

Object.assign(process.env, {
  LIDARR_URL: 'http://lidarr.test', LIDARR_API_KEY: 'key',
  LASTFM_API_KEY: 'key', LASTFM_USER: 'me', PREFERRED_SOURCE: 'lastfm',
})
const discover = await import('../server/discover.ts')
const { bestKnown, interleave, owned, rankGenres, rankSimilar, tellingGenres } = await import('../server/personal.ts')

test('the preferred service leads and gets more rows', () => {
  const names = discover.rowNames()
  assert.match(names[0], /^lastfm/)
  const count = (prefix: string) => names.filter((n) => n.startsWith(prefix)).length
  assert.ok(count('lastfm') > count('listenbrainz') && count('listenbrainz') > 0)
  assert.ok(names.indexOf('listenbrainz-picks') > names.indexOf('lastfm-because-2'))
})

test('lists are interleaved', () => {
  assert.deepEqual(interleave([[1, 2, 3], [], [4]]), [1, 4, 2, 3])
})

test('artists similar to several favourites rank first, and known ones are skipped', () => {
  const a = (mbid: string, weight: number) => ({ mbid, name: mbid, weight })
  const ranked = rankSimilar([a('x', 1), a('y', 1)], [[a('one', 0.9), a('both', 0.6)], [a('both', 0.6), a('mine', 1)]], new Set(['mine']))
  assert.deepEqual(ranked.map((r) => r.mbid), ['both', 'one'])
  assert.deepEqual(ranked.map((r) => r.reasons), [['Similar to x and y'], ['Similar to x']])
})

test('a specific genre is named before a broad one', () => {
  assert.deepEqual(tellingGenres([{ tag: 'electronic', count: 9 }, { tag: 'neurofunk', count: 1 }, { tag: 'drum and bass', count: 4 }]), ['drum and bass', 'neurofunk', 'electronic'])
  assert.deepEqual(tellingGenres(), [])
})

test('genres are weighed by how much their artists are played', () => {
  const a = (mbid: string, weight: number) => ({ mbid, name: mbid, weight })
  const scores = rankGenres([a('x', 1), a('y', 0.01)], new Map([['x', [{ tag: 'dnb', count: 3 }]], ['y', [{ tag: 'folk', count: 50 }]]]))
  assert.ok(scores.get('dnb')! > scores.get('folk')!)
})

test('rows suggest missing albums only, and skip favourites with nobody similar', async (t) => {
  const artists = Array.from({ length: 12 }, (_, i) => ({ name: `Fav ${i}`, mbid: `f${i}`, playcount: String(100 - i) }))
  artists.push({ name: 'No ID', mbid: '', playcount: '50' })
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input)
    const method = url.searchParams.get('method')
    if (method === 'user.gettopartists') return Response.json({ topartists: { artist: artists } })
    if (method === 'artist.gettopalbums') {
      return Response.json({ topalbums: { album: [{ name: 'Third' }, { name: 'Second (Deluxe Edition)' }, { name: 'First' }] } })
    }
    if (method === 'artist.getsimilar') {
      const known = Number(url.searchParams.get('artist')!.slice(4)) % 2 === 0
      const artist = known ? [{ name: 'No ID', mbid: 'x', match: '1' }, ...Array.from({ length: 10 }, (_, i) => ({ name: `New ${i}`, mbid: `n${i}`, match: '0.5' }))] : []
      return Response.json({ similarartists: { artist } })
    }
    if (url.pathname.endsWith('/artist')) {
      return Response.json([
        { id: 1, foreignArtistId: 'f0', artistName: 'Fav 0', monitored: false, statistics: { trackFileCount: 9 } },
        { id: 2, foreignArtistId: '89ad4ac3-39f7-470e-963a-56509c546377', artistName: 'Various Artists', statistics: { trackFileCount: 900 } },
      ])
    }
    if (url.pathname.endsWith('/album')) {
      return Response.json([
        { id: 1, foreignAlbumId: 'f0-a', title: 'First', albumType: 'Album', artistId: 1, statistics: { trackFileCount: 9, totalTrackCount: 9 } },
        { id: 2, foreignAlbumId: 'f0-b', title: 'Second', albumType: 'EP', artistId: 1 },
        { id: 3, foreignAlbumId: 'f0-single', title: 'Third', albumType: 'Single', artistId: 1 },
      ])
    }
    if (url.pathname.endsWith('/queue')) return Response.json({ records: [] })
    if (url.pathname.endsWith('/metadata/artist/')) {
      const tag = { artist: [{ tag: 'drum and bass', count: 2, genre_mbid: 'g' }] }
      return Response.json(url.searchParams.get('artist_mbids')!.split(',').map((artist_mbid) => ({ artist_mbid, tag })))
    }
    const id = url.pathname.split('/').at(-1)!
    const group = (n: string, type: string) => ({
      release_group_mbid: `${id}-${n}`, release_group: { name: n, type }, artist: { name: id, artists: [{ artist_mbid: id }] },
    })
    return Response.json([group('single', 'Single'), group('a', 'Album'), group('b', 'EP')])
  })
  // Skip the real rate limits.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pump = setInterval(() => t.mock.timers.tick(2000), 1)
  t.after(() => clearInterval(pump))

  // The library lists this artist's albums, so ListenBrainz isn't needed for them.
  const own = await bestKnown({ mbid: 'f0', name: 'Fav 0', weight: 1 })
  assert.deepEqual(own.map((a) => a.mbid), ['f0-b', 'f0-a'])

  assert.deepEqual((await owned()).map((a) => [a.name, a.reasons]), [['Fav 0', ['Because you have 9 tracks by this artist']]])

  const gaps = await discover.row('lastfm-gaps')
  const ids = gaps.items.map((i) => i.mbid)
  assert.ok(!ids.includes('f0-a') && ids.includes('f0-b') && ids.includes('f1-a'), String(ids))
  assert.ok(!ids.some((id) => id!.endsWith('single')))
  const reason = (r: any) => r.items[0].reasons.join('; ')
  assert.match(reason(gaps), /^Because you’ve listened to this artist \d+ times$/)

  const [first, second] = [await discover.row('lastfm-because'), await discover.row('lastfm-because-2')]
  assert.notEqual(first.title, second.title)
  for (const r of [first, second]) {
    assert.ok(r.items.length >= 8)
    assert.match(reason(r), /^Similar to Fav \d+; Because you like drum and bass$/)
    assert.equal(Number(r.title.match(/play Fav (\d+)/)![1]) % 2, 0)
  }
  const picks = await discover.row('lastfm-picks')
  assert.ok(picks.items.length >= 8 && picks.items.every((i) => i.mbid!.startsWith('n')))
  assert.match(reason(picks), /^Similar to Fav \d+ and Fav \d+; Because you like drum and bass$/)
})

test('a genre’s trending albums are ones that are played more than usual', () => {
  const tags = (...names: string[]) => names.map((tag, i) => ({ tag, count: 10 - i * 7 }))
  const album = (mbid: string, plays: number, before: number, genres = tags('shoegaze'), artistGenres = tags('shoegaze')) => ({ mbid, title: mbid, artist: mbid, plays, before, genres, artistGenres })
  const found = discover.trendingIn([
    album('classic', 1000, 5000), album('rising', 800, 1000), album('small', 300, 300),
    album('hardly', 900, 900, tags('rock', 'shoegaze')), album('mistagged', 900, 900, tags('shoegaze'), tags('pop')),
    album('untagged', 100, 1000, [], tags('Shoegaze')), album('unknown', 900, 900, [], []),
  ], 'shoegaze')
  assert.deepEqual(found.map((a) => a.mbid), ['rising', 'small', 'classic', 'untagged'])
})

test('today’s order stays the same all day and changes the next', () => {
  const list = Array.from({ length: 20 }, (_, i) => ({ mbid: `m${i}` }))
  const order = (day: number) => discover.shuffledToday(list, day).map((a) => a.mbid).join()
  assert.equal(order(1), order(1))
  assert.notEqual(order(1), order(2))
})

test('a genre’s popular artists are in order of popularity', () => {
  assert.deepEqual(discover.popularIn(['small', 'Big', 'Unpopular'], ['Visitor', 'Big', 'Small']), ['Big', 'small'])
})

test('Last.fm albums are found on MusicBrainz by pressing or by name, without singles', async (t) => {
  const group = (id: string, title: string, type: string, release: string) => ({
    id, title, 'primary-type': type, releases: [{ id: release }], 'artist-credit': [{ name: 'Band' }],
  })
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const query = new URL(input).searchParams.get('query')!
    return Response.json({
      'release-groups': query.startsWith('reid')
        ? [group('g2', 'Two', 'Single', 'r2'), group('g1', 'One', 'Album', 'r1')]
        : [group('g4', 'Other', 'Album', 'r4'), group('g3', 'Three', 'Album', 'r3')],
    })
  })
  const found = await discover.identify([
    { artist: 'Band', title: 'Three (Remastered)' }, { artist: 'Band', title: 'One', releaseMbid: 'r1' },
    { artist: 'Band', title: 'Two', releaseMbid: 'r2' }, { artist: 'Band', title: 'Missing' },
  ])
  assert.deepEqual(found.map((a) => a.mbid), ['g3', 'g1'])
})
