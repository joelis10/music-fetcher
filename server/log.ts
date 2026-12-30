/** `LOG_LEVEL=debug` adds a line for every request to another service. */
const verbose = process.env.LOG_LEVEL?.trim().toLowerCase() === 'debug'
const quiet = Boolean(process.env.NODE_TEST_CONTEXT)

export function log(message: string) {
  if (!quiet) console.log(`${new Date().toTimeString().slice(0, 8)} ${message}`)
}
export const debug = (message: string) => verbose && log(message)

export const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`

/** Work in progress, and how many answers each service has given since the last progress line. */
const active = new Map<symbol, string>()
let answers = new Map<string, number>()
let timer: NodeJS.Timeout | undefined
const PROGRESS_MS = 15_000

export const countAnswer = (service: string) => void answers.set(service, (answers.get(service) ?? 0) + 1)

function progress() {
  const names = [...new Set(active.values())].join(', ')
  const counts = [...answers].map(([service, n]) => `${service} ${n}`).join(', ')
  log(`Still working on: ${names}. Answers in the last 15s: ${counts || 'none, so a service may be slow or down'}`)
  answers = new Map()
}

/** Log when slow work finishes or fails, with a progress line every 15 seconds until then. */
export async function tracked<T>(name: string, work: () => Promise<T>, describe: (result: T) => string): Promise<T> {
  const id = Symbol()
  const start = Date.now()
  if (!active.size) answers = new Map()
  active.set(id, name)
  timer ??= setInterval(progress, PROGRESS_MS).unref()
  try {
    const result = await work()
    log(`${name}: ${describe(result)} (${seconds(start)})`)
    return result
  } catch (error) {
    log(`${name}: failed after ${seconds(start)}. ${describeError(error)}`)
    throw error
  } finally {
    active.delete(id)
    if (!active.size) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

/** An error for the log, with the upstream's exact answer when there is one. */
export function describeError(error: unknown): string {
  const { message, details } = error as Error & { details?: [string, string][] }
  const response = details?.find(([label]) => label === 'Response')?.[1]
  return response ? `${message} (${response})` : message
}
