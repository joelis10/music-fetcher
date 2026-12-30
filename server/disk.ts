import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'

const TOUCH_AFTER_MS = 3_600_000

/** A folder of cached files with a size limit. The least recently used go first when it's full. */
export class DiskPool {
  /** Least recently used first. */
  private files = new Map<string, { size: number; touched: number }>()
  private total = 0
  private dir: string
  private maxBytes: number
  private ready: Promise<void>
  private warned = false

  constructor(dir: string, maxBytes: number) {
    this.dir = dir
    this.maxBytes = maxBytes
    this.ready = this.scan().catch((error) => this.warn(error))
  }

  get bytes() {
    return this.total
  }

  private async scan() {
    await mkdir(this.dir, { recursive: true })
    const found: [string, { size: number; touched: number }][] = []
    for (const name of await readdir(this.dir)) {
      const file = path.join(this.dir, name)
      // Left behind if the server stopped halfway through a write.
      if (name.endsWith('.tmp')) await rm(file, { force: true })
      else {
        const { size, mtimeMs } = await stat(file)
        found.push([name, { size, touched: mtimeMs }])
      }
    }
    for (const [name, entry] of found.sort((a, b) => a[1].touched - b[1].touched)) {
      this.files.set(name, entry)
      this.total += entry.size
    }
    await this.evict()
  }

  /** A read-only or full disk makes the app slower, not broken. */
  private warn(error: unknown) {
    if (!this.warned) console.warn(`Can't use the cache folder ${this.dir}: ${(error as Error).message}`)
    this.warned = true
  }

  private name = (key: string) => createHash('sha256').update(key).digest('hex')

  async get(key: string): Promise<Buffer | undefined> {
    await this.ready
    const name = this.name(key)
    const entry = this.files.get(name)
    if (!entry) return
    const file = path.join(this.dir, name)
    try {
      const data = await readFile(file)
      if (this.files.get(name) === entry) {
        this.files.delete(name)
        this.files.set(name, entry)
      }
      // The file time carries the usage order across restarts. Once an hour is precise enough.
      const now = Date.now()
      if (now - entry.touched > TOUCH_AFTER_MS) {
        entry.touched = now
        await utimes(file, new Date(now), new Date(now)).catch(() => {})
      }
      return data
    } catch {
      this.forget(name)
    }
  }

  async set(key: string, data: Buffer | string): Promise<void> {
    await this.ready
    const name = this.name(key)
    const file = path.join(this.dir, name)
    const temporary = `${file}.${process.hrtime.bigint()}.tmp`
    try {
      await writeFile(temporary, data)
      await rename(temporary, file)
      this.forget(name)
      const size = Buffer.byteLength(data)
      this.files.set(name, { size, touched: Date.now() })
      this.total += size
      await this.evict()
    } catch (error) {
      this.warn(error)
      await rm(temporary, { force: true }).catch(() => {})
    }
  }

  private forget(name: string) {
    this.total -= this.files.get(name)?.size ?? 0
    this.files.delete(name)
  }

  private async evict() {
    while (this.total > this.maxBytes && this.files.size) {
      const oldest = this.files.keys().next().value!
      this.forget(oldest)
      await rm(path.join(this.dir, oldest), { force: true })
    }
  }
}
