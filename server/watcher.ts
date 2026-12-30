import type { DownloadEvent, Trouble } from './lidarr.ts'

export interface Notice {
  title: string
  body: string
  /** A newer notice with the same tag replaces an older one. */
  tag: string
  /** The album it's about, if it's a single one. */
  album?: string
}

/** Where the last check left off. Kept with the account, so nothing is missed or repeated after a restart. */
export interface Progress {
  /** Lidarr's dates are only precise to a second, so remember which events of the last second were handled. */
  date: string
  ids: number[]
  /** Failures that may still be followed by another copy. */
  failures: { album: string; title: string; artist: string; downloadId?: string; at: number }[]
  /** Downloads in Lidarr's queue with a problem, and whether that's been reported. */
  troubles: { id: string; told: boolean }[]
}

/** Lidarr looks for another copy after a failure. Only report it if there's still none after this long. */
const RETRY_MS = 3 * 60_000
/** After a long time offline, older news isn't news. */
const MAX_AGE_MS = 86_400_000

export function begin(latest: { id: number; date: string } | undefined, troubles: Trouble[]): Progress {
  return {
    date: latest?.date ?? '2000-01-01T00:00:00Z',
    ids: latest ? [latest.id] : [],
    failures: [],
    troubles: troubles.map(({ id }) => ({ id, told: true })), // Already there when notifications were turned on.
  }
}

const names = (items: { title: string }[]) => {
  const titles = items.slice(0, 3).map((i) => i.title)
  if (items.length > 3) titles.push(`${items.length - 3} more`)
  return new Intl.ListFormat('en').format(titles)
}

/** One notice for one album, or a single one for several, so requesting everything by an artist isn't a flood. */
function notice(
  kind: string,
  items: { album: string; title: string; artist: string }[],
  one: (title: string) => string,
  many: (count: number) => string,
  detail: string,
): Notice[] {
  if (!items.length) return []
  const [{ album, title, artist }] = items
  if (items.length > 1) return [{ title: many(items.length), body: names(items), tag: `${kind}-several` }]
  return [{ title: one(title), body: [artist, detail].filter(Boolean).join(' · '), tag: album, album }]
}

/** What to tell people about, given everything in Lidarr's history since `before.date`. */
export function check(before: Progress, history: DownloadEvent[], troubles: Trouble[], now = Date.now()) {
  const events = history
    .filter((e) => e.date >= before.date && !(e.date === before.date && before.ids.includes(e.id)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
  const recent = (e: DownloadEvent) => now - Date.parse(e.date) < MAX_AGE_MS
  const told = new Set(before.troubles.filter((t) => t.told).map((t) => t.id))
  const done = new Map<string, DownloadEvent>()
  const failures = new Map(before.failures.map((f) => [f.album, f]))
  for (const event of events) {
    const { type, album, title, artist, downloadId } = event
    if (type !== 'failed') failures.delete(album) // Another copy was found, or it worked out.
    if (type === 'imported' && recent(event)) done.set(album, event)
    if (type === 'failed') {
      done.delete(album)
      if (recent(event) && !told.has(`${downloadId}:${album}`)) failures.set(album, { album, title, artist, downloadId, at: now })
    }
  }
  const failed = [...failures.values()].filter((f) => now - f.at >= RETRY_MS)
  for (const { album } of failed) failures.delete(album)

  // Lidarr can show a warning for a moment and then carry on, so it has to be there twice in a row.
  const seen = new Set(before.troubles.map((t) => t.id))
  const stuck = troubles.filter((t) => seen.has(t.id) && !told.has(t.id))

  const last = events.at(-1)?.date ?? before.date
  const after: Progress = {
    date: last,
    ids: [...(last === before.date ? before.ids : []), ...events.filter((e) => e.date === last).map((e) => e.id)],
    failures: [...failures.values()],
    troubles: troubles.map(({ id }) => ({ id, told: seen.has(id) })),
  }
  const notices = [
    ...notice('done', [...done.values()], (t) => `${t} is ready`, (n) => `${n} albums are ready`, 'Added to your library'),
    ...notice('failed', failed, (t) => `Couldn’t download ${t}`, (n) => `${n} downloads failed`, 'The download failed'),
    ...notice('stuck', stuck, (t) => `${t} needs your help`, (n) => `${n} downloads need your help`, 'Lidarr can’t finish this download by itself'),
  ]
  return { notices, after }
}
