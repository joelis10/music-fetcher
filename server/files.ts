import { chownSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { config } from './config.ts'
import { HttpError } from './http.ts'

export const dataFile = (name: string) => path.join(config.dataDir, name)

/** All or nothing, so a crash can't leave half a file. `what` is for the error message. */
export function writeData(name: string, value: unknown, what: string) {
  const file = dataFile(name)
  const temporary = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(config.dataDir, { recursive: true })
    writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 })
    // `docker exec` can run as root, and the server still has to be able to read the file.
    if (process.getuid?.() === 0) {
      const { uid, gid } = statSync(config.dataDir)
      chownSync(temporary, uid, gid)
    }
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    console.error(`Can't write ${file}: ${(error as Error).message}`)
    throw new HttpError(`Can't save ${what}. Check that the server can write to its data folder.`, 503)
  }
}
