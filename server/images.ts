import type { Response } from 'express'
import { config, userAgent } from './config.ts'
import { DiskPool } from './disk.ts'

const pool = new DiskPool(`${config.cache.dir}/images`, config.cache.imageMegabytes * 1024 * 1024)

const DAY = 86_400
/** Hosts resize for us: 250px for cards, 500px for the one large picture on a page. Never originals. */
export type ImageSize = 250 | 500
/** Far above a normal 500px image, so anything bigger isn't the thumbnail we asked for. */
const MAX_IMAGE_BYTES = 1024 * 1024
/** Covers are often added days after a release, so look again now and then. */
const MISSING_MS = 6 * 3_600_000
const missing = new Map<string, number>()
const loading = new Map<string, Promise<Buffer | undefined>>()

/** Trust the bytes, not the upstream's headers, so an error page never gets cached as a cover. */
export function imageType(data: Buffer): string | undefined {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png'
  if (data.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
}

// The Cover Art Archive is slow, so many downloads can pile up. Keep only a few going at once.
let free = 6
const waiting: (() => void)[] = []
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (free > 0) free--
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    return await work()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else free++
  }
}

async function download(url: string): Promise<Buffer | undefined> {
  const response = await fetch(url, { headers: { 'user-agent': userAgent }, signal: AbortSignal.timeout(20_000) })
  if (response.status === 404) {
    await response.body?.cancel()
    return
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Image host returned ${response.status}`)
  }
  if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
    await response.body?.cancel()
    return
  }
  const data = Buffer.from(await response.arrayBuffer())
  if (!imageType(data)) throw new Error("Image host didn't return an image")
  return data
}

/**
 * Get an image from the pool, or download it once. `key` stays the same when the host's URL changes.
 * Resolves to undefined when there is no such image, and rejects when the host is having trouble.
 */
export function load(key: string, findUrl: () => Promise<string | undefined>): Promise<Buffer | undefined> {
  const current = loading.get(key)
  if (current) return current
  const work = (async () => {
    const stored = await pool.get(key)
    if (stored) return stored
    if ((missing.get(key) ?? 0) > Date.now()) return
    const data = await limited(async () => {
      const url = await findUrl()
      return url ? download(url) : undefined
    })
    if (data) await pool.set(key, data)
    else {
      if (missing.size > 5000) missing.clear()
      missing.set(key, Date.now() + MISSING_MS)
    }
    return data
  })().finally(() => loading.delete(key))
  loading.set(key, work)
  return work
}

export const COVERS = 'https://coverartarchive.org'
export const groupCover = (id: string, size: ImageSize) =>
  load(`cover:${id}:${size}`, async () => `${COVERS}/release-group/${id}/front-${size}`)

export async function send(res: Response, image: Promise<Buffer | undefined>) {
  let data: Buffer | undefined
  try {
    data = await image
  } catch {
    return void res.status(502).set('Cache-Control', 'no-store').end()
  }
  if (!data) return void res.status(404).set('Cache-Control', `private, max-age=${MISSING_MS / 1000}`).end()
  res.set({
    'Cache-Control': `private, max-age=${30 * DAY}`,
    'Content-Type': imageType(data)!,
    'X-Content-Type-Options': 'nosniff',
  })
  res.send(data)
}
