import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DownloadEvent, Trouble } from '../server/lidarr.ts'
import { begin, check } from '../server/watcher.ts'

const START = Date.parse('2026-12-30T12:00:00Z')
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString().replace('.000', '')
const event = (id: number, seconds: number, type: DownloadEvent['type'], album = 'a'): DownloadEvent => ({
  id, date: at(seconds), type, album, title: `Album ${album}`, artist: 'Someone', downloadId: `d-${album}`,
})
const trouble = (album: string): Trouble => ({ id: `d-${album}:${album}`, album, title: `Album ${album}`, artist: 'Someone' })
const start = (troubles: Trouble[] = []) => begin({ id: 1, date: at(0) }, troubles)
const titles = (result: { notices: { title: string }[] }) => result.notices.map((n) => n.title)

test('a finished download is reported once, even within the same second as the last event', () => {
  const history = [event(1, 0, 'imported', 'old'), event(2, 0, 'imported')]
  const first = check(start(), history, [], START + 5000)
  assert.deepEqual(first.notices, [{ title: 'Album a is ready', body: 'Someone · Added to your library', tag: 'a', album: 'a' }])
  assert.deepEqual(first.after.ids, [1, 2])
  assert.deepEqual(titles(check(first.after, history, [], START + 35_000)), [])
})

test('several at once share a notification', () => {
  const history = ['a', 'b', 'c', 'd', 'e'].map((album, i) => event(i + 2, i, 'imported', album))
  const [notice, ...rest] = check(start(), history, [], START + 9000).notices
  assert.equal(rest.length, 0)
  assert.deepEqual([notice.title, notice.body], ['5 albums are ready', 'Album a, Album b, Album c, and 2 more'])
  assert.equal(notice.album, undefined)
})

test('a failure is only reported if no other copy is found', () => {
  const failed = [event(2, 0, 'failed')]
  const first = check(start(), failed, [], START)
  assert.deepEqual(titles(first), [])
  assert.deepEqual(titles(check(first.after, failed, [], START + 170_000)), [])
  const later = check(first.after, failed, [], START + 180_000)
  assert.deepEqual(titles(later), ['Couldn’t download Album a'])
  assert.deepEqual(titles(check(later.after, failed, [], START + 400_000)), [])

  const retried = check(first.after, [...failed, event(3, 60, 'grabbed')], [], START + 60_000)
  assert.deepEqual(titles(check(retried.after, [], [], START + 400_000)), [])
})

test('a stuck download is reported once, unless it was there from the start or passes', () => {
  const first = check(start([trouble('old')]), [], [trouble('old'), trouble('a'), trouble('brief')], START)
  assert.deepEqual(titles(first), [])
  const second = check(first.after, [], [trouble('old'), trouble('a')], START)
  assert.deepEqual(titles(second), ['Album a needs your help'])
  const third = check(second.after, [], [trouble('old'), trouble('a')], START)
  assert.deepEqual(titles(third), [])
  // Giving up on it isn't a second piece of news.
  const gone = check(third.after, [event(2, 5, 'failed')], [], START)
  assert.deepEqual(titles(check(gone.after, [], [], START + 400_000)), [])
})

test('old news is skipped after a long time offline', () => {
  const result = check(start(), [event(2, 10, 'imported'), event(3, 100_000, 'imported', 'b')], [], START + 100_000_000)
  assert.deepEqual(titles(result), ['Album b is ready'])
  assert.equal(result.after.date, at(100_000))
})
