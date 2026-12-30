import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bestAlbum, open, plainTitle, readPreview } from '../server/spotify.ts'
import { spotifyLink } from '../shared/spotify.ts'

const ID = '6dVIqQ8qmQ5GBnJ9shOYGE'

test('Spotify links are found in pasted and shared text', () => {
  const album = { kind: 'album', id: ID }
  assert.deepEqual(spotifyLink(`https://open.spotify.com/album/${ID}?si=abc`), album)
  assert.deepEqual(spotifyLink(`Listen to this: https://open.spotify.com/intl-de/album/${ID}`), album)
  assert.deepEqual(spotifyLink(`spotify:album:${ID}`), album)
  assert.deepEqual(spotifyLink('https://spotify.link/aBc123'), { short: 'https://spotify.link/aBc123' })
  assert.equal(spotifyLink('spotify sessions'), undefined)
  assert.equal(spotifyLink('https://example.com/album/1'), undefined)
})

test('link previews are read', () => {
  const page = (tags: Record<string, string>) =>
    Object.entries(tags).map(([k, v]) => `<meta property="${k}" content="${v}"/>`).join('')
  assert.deepEqual(
    readPreview(
      page({
        'og:title': 'Listen to She&#x27;s So Unusual - Album by Cyndi Lauper | Spotify',
        'og:description': 'Cyndi Lauper · Album · 1983 · 13 songs',
      }),
    ),
    { title: "She's So Unusual", artist: 'Cyndi Lauper', type: 'Album', year: '1983', albumId: undefined },
  )
  assert.equal(
    readPreview(page({ 'og:title': 'Airbag', 'music:album': `https://open.spotify.com/album/${ID}` }))?.albumId,
    ID,
  )
  assert.equal(readPreview('<html></html>'), undefined)
})

test('edition names are dropped, but other brackets are kept', () => {
  assert.equal(plainTitle('Rumours (Super Deluxe)'), 'Rumours')
  assert.equal(plainTitle('Abbey Road - 2019 Remaster'), 'Abbey Road')
  assert.equal(plainTitle('(What’s the Story) Morning Glory? [Remastered]'), '(What’s the Story) Morning Glory?')
  assert.equal(plainTitle('Deluxe'), 'Deluxe')
})

test('the album is matched by artist, title and type', () => {
  const album = (mbid: string, title: string, artist: string, type = 'Album', date = '1997') => ({ mbid, title, artist, type, date })
  const wanted = { title: 'OK Computer (Deluxe Edition)', artist: 'Radiohead', type: 'Album', year: '1997' }
  const right = album('right', 'OK Computer', 'Radiohead')
  assert.equal(bestAlbum(wanted, [album('a', 'OK Computer', 'Someone Else'), album('b', 'OK Computer', 'Radiohead', 'Single'), right]), right)
  assert.equal(bestAlbum(wanted, [album('a', 'Kid A', 'Radiohead')]), undefined)
  assert.ok(bestAlbum({ title: 'Igor', artist: 'Tyler, The Creator' }, [album('t', 'IGOR', 'Tyler, the Creator')]))
  assert.ok(bestAlbum({ title: 'Duo', artist: 'First, Second' }, [album('t', 'Duo', 'First & Second')]))
})

test('a dead short link does not open something promoted on the home page', async (t) => {
  const home = new Response(`<a href="https://open.spotify.com/album/${ID}">`)
  Object.defineProperty(home, 'url', { value: 'https://open.spotify.com/' })
  t.mock.method(globalThis, 'fetch', async () => home)
  await assert.rejects(open('https://spotify.link/gone'), /doesn't lead anywhere/)
})
