import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalize, trackKey } from '../server/deezer.ts'
import { limitPerArtist } from '../server/discover.ts'
import { pickOfTheDay } from '../server/personal.ts'
import { cached, invalidate, sleep, within } from '../server/http.ts'
import { bestMatchesFirst } from '../server/items.ts'
import { explain } from '../server/lastfm.ts'
import { pickRelease } from '../server/musicbrainz.ts'
import { summarize } from '../server/slskd.ts'

test('slskd transfers are grouped by folder, and finished folders are left out', () => {
  const file = (state: string, size: number, bytesTransferred: number) => ({ state, size, bytesTransferred })
  const [item, ...others] = summarize([
    {
      username: 'peer',
      directories: [
        {
          directory: '@@abc\\Music\\Slowdive\\Souvlaki',
          files: [
            file('Completed, Succeeded', 100, 100),
            file('InProgress', 100, 50),
            file('Queued, Remotely', 100, 0),
            { ...file('Completed, TimedOut', 100, 50), filename: 'Music\\04 Dagger.flac', exception: 'No response' },
          ],
        },
        { directory: 'Done', files: [file('Completed, Succeeded', 100, 100)] },
      ],
    },
  ])
  assert.equal(others.length, 0)
  assert.equal(item.title, 'Souvlaki')
  assert.equal(item.state, 'Downloading')
  assert.equal(item.progress, 0.5)
  assert.equal(item.subtitle, '2/4 files from peer')
  assert.equal(item.error, '1 file failed')
  assert.deepEqual(item.details?.[0], ['Files that failed', '04 Dagger.flac: timed out\nNo response'])
})

test('Last.fm errors are explained', () => {
  assert.match(explain({ error: 33, message: 'Pro Required' })!, /Last\.fm Pro/)
  assert.match(explain({ error: 10 })!, /not valid/)
  assert.equal(explain({ artists: {} }), undefined)
})

test('the track list comes from the earliest official release that has tracks', () => {
  const release = (id: string, status: string, date: string, tracks = 10) => ({
    id, status, date, media: [{ 'track-count': tracks }],
  })
  const releases = [
    release('bootleg', 'Bootleg', '1990'),
    release('reissue', 'Official', '2010'),
    release('undated', 'Official', ''),
    release('original', 'Official', '1997'),
    release('empty', 'Official', '1996', 0),
  ]
  assert.equal(pickRelease(releases).id, 'original')
  assert.equal(pickRelease([releases[0]]).id, 'bootleg')
  assert.equal(pickRelease([]), undefined)
})

test('names match across accents, punctuation and case', () => {
  assert.equal(normalize('Sigur Rós'), normalize('sigur ros'))
  assert.equal(normalize('Simon & Garfunkel'), normalize('Simon and Garfunkel'))
  assert.notEqual(normalize('宇多田ヒカル'), '')
})

test('one artist cannot fill a row', () => {
  const albums = ['a', 'a', 'a', 'b'].map((artistMbid) => ({ artistMbid, artist: '' }))
  assert.equal(limitPerArtist(albums, 2).length, 3)
})

test('the daily pick is stable within a day and always in range', () => {
  const list = ['a', 'b', 'c']
  assert.equal(pickOfTheDay(list, 0, 20_000), pickOfTheDay(list, 0, 20_000))
  for (let day = 0; day < 50; day++) assert.ok(list.includes(pickOfTheDay(list, 1, day)))
})

test('cached shares in-flight loads and falls back to the last good value', async () => {
  let loads = 0
  const load = async () => ++loads
  assert.deepEqual(await Promise.all([cached('t:a', 0, load), cached('t:a', 0, load)]), [1, 1])
  await sleep(2)
  assert.equal(await cached('t:a', 0, async () => { throw new Error('down') }), 1)
  await assert.rejects(cached('t:b', 60, async () => { throw new Error('down') }), /down/)
  assert.equal(await cached('t:b', 60, async () => 'recovered'), 'recovered')
})

test('invalidating during a load does not bring the old value back', async () => {
  const old = cached('t:c', 60, async () => (await sleep(10), 'old'))
  invalidate('t:c')
  await old
  assert.equal(await cached('t:c', 60, async () => 'new'), 'new')
})

test('within gives up on slow and failed work', async () => {
  assert.equal(await within(sleep(50).then(() => 'late'), 5), undefined)
  assert.equal(await within(Promise.reject(new Error('no')), 50), undefined)
  assert.equal(await within(Promise.resolve('ok'), 50), 'ok')
})

test('exact album matches come first, with the rest in their original order', () => {
  const albums = [
    { title: 'Re-Discovery', artist: 'Daft Punk' },
    { title: 'Homework / Discovery', artist: 'Daft Punk' },
    { title: 'Discovery', artist: 'Daft Punk' },
  ]
  for (const term of ['daft punk discovery', 'Discovery Daft Punk', 'discovery']) {
    assert.deepEqual(bestMatchesFirst(albums, term), [albums[2], albums[0], albums[1]])
  }
})

test('tracks match whether or not the title names the guests', () => {
  assert.equal(trackKey('Get Lucky (feat. Pharrell Williams and Nile Rodgers)'), 'getlucky')
  assert.equal(trackKey('Get Lucky ft. Pharrell'), 'getlucky')
  assert.equal(trackKey('Touch [feat. Paul Williams] (Live)'), 'touchlive')
  assert.equal(trackKey('Defeat'), 'defeat')
  assert.notEqual(trackKey('Get Lucky (Club Mix)'), trackKey('Get Lucky'))
})
