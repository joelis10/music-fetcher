import type { Download, Fact } from '../shared/types.ts'
import { normalize } from './deezer.ts'

export interface QueueItem extends Download {
  artist: string
  album: string
  /** Where the download client puts the files. */
  outputPath: string
}
export interface Transfer extends Download {
  /** Folder on the remote user's computer. */
  directory: string
}

const folderName = (path: string) => normalize(path.split(/[\\/]/).filter(Boolean).at(-1) ?? '')

function sameDownload(item: QueueItem, transfer: Transfer): boolean {
  const folder = folderName(transfer.directory)
  if (folder && folder === folderName(item.outputPath)) return true
  const path = normalize(transfer.directory)
  const [artist, album] = [normalize(item.artist), normalize(item.album)]
  return Boolean(artist && album) && path.includes(artist) && path.includes(album)
}

/** Both can report the same thing, such as a folder. Lidarr's comes first and is kept. */
function combine(facts: Fact[]): Fact[] | undefined {
  const seen = new Map<string, string>()
  for (const [label, value] of facts) seen.set(label, seen.get(label) ?? value)
  return seen.size ? [...seen] : undefined
}

/**
 * With a Lidarr plugin driving slskd, one download shows up in both. Keep Lidarr's entry, which knows
 * the album, and add slskd's file counts to it. Transfers started in slskd itself stay separate.
 */
export function mergeDownloads(queue: QueueItem[], transfers: Transfer[]): Download[] {
  const left = new Set(transfers)
  const merged = queue.map(({ artist, album, outputPath, ...item }): Download => {
    const matches = [...left].filter((t) => sameDownload({ artist, album, outputPath, ...item }, t))
    matches.forEach((t) => left.delete(t))
    if (!matches.length) return item
    return {
      ...item,
      subtitle: [item.subtitle, ...matches.map((t) => t.subtitle)].filter(Boolean).join(' · '),
      error: item.error ?? matches.find((t) => t.error)?.error,
      details: combine([item, ...matches].flatMap((d) => d.details ?? [])),
    }
  })
  return [...merged, ...[...left].map(({ directory: _, ...item }): Download => item)]
}
