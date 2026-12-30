import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as listenbrainz from '../server/listenbrainz.ts'

test('a browser check from ListenBrainz stops further calls instead of retrying', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', async () => new Response('<!DOCTYPE html>Verifying your browser'))
  await assert.rejects(listenbrainz.trendingArtists(), /turning away automated requests/)
  await assert.rejects(listenbrainz.trendingAlbums(), /turning away automated requests/)
  assert.equal(fetched.mock.callCount(), 1)
})
