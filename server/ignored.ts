import { readFileSync, statSync } from 'node:fs'
import { dataFile, writeData } from './files.ts'
import { HttpError } from './http.ts'

/** MusicBrainz ID to name. Only the ID counts; the name is there for whoever opens the file. */
type Ignored = Record<string, string>
export type Kind = 'album' | 'artist'
const FILES: Record<Kind, string> = { album: 'ignored-albums.json', artist: 'ignored-artists.json' }

const known = new Map<Kind, { stamp: string; ignored: Ignored }>()

/** Reads the file again whenever it has changed, so it can also be edited by hand. */
function read(kind: Kind): Ignored {
  const file = dataFile(FILES[kind])
  try {
    const { ino, mtimeMs, size } = statSync(file)
    const stamp = `${ino}:${mtimeMs}:${size}`
    const last = known.get(kind)
    if (last?.stamp === stamp) return last.ignored
    const ignored = JSON.parse(readFileSync(file, 'utf8'))
    if (!ignored || typeof ignored !== 'object' || Array.isArray(ignored)) throw new Error('it should be a list of IDs and names in { }')
    known.set(kind, { stamp, ignored })
    return ignored
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new HttpError(`Can't read ${FILES[kind]}: ${(error as Error).message}`, 503)
  }
}

let lastProblem = ''
/** Browsing should keep working if a file is damaged. Saving doesn't use this, or it would wipe the file. */
function readSafely(kind: Kind): Ignored {
  try {
    return read(kind)
  } catch (error) {
    const { message } = error as Error
    if (message !== lastProblem) console.error(`${message}. Nothing in it is ignored until that's fixed.`)
    lastProblem = message
    return {}
  }
}

export const isIgnored = (kind: Kind, mbid?: string): boolean => Boolean(mbid) && Object.hasOwn(readSafely(kind), mbid!)

/** Whether an album is ignored, and if that's because of the album itself or its artist. */
export function whyIgnored(album: { mbid: string; artistMbid?: string }): Kind | undefined {
  if (isIgnored('album', album.mbid)) return 'album'
  return isIgnored('artist', album.artistMbid) ? 'artist' : undefined
}

export function ignore(kind: Kind, mbid: string, name: string) {
  writeData(FILES[kind], { ...read(kind), [mbid]: name }, 'this')
}

export function stopIgnoring(kind: Kind, mbid: string) {
  const { [mbid]: _, ...rest } = read(kind)
  writeData(FILES[kind], rest, 'this')
}
