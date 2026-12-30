import type { Fact } from '../shared/types.ts'
import type { Transfer } from './activity.ts'
import { config } from './config.ts'
import { fetchJson } from './http.ts'

export const enabled = () => Boolean(config.slskd.url && config.slskd.apiKey)
const get = <T = any>(path: string) =>
  fetchJson<T>('slskd', `${config.slskd.url}/api/v0/${path}`, {
    headers: { 'X-API-Key': config.slskd.apiKey! },
    timeout: 8000,
  })

const fileName = (path = '') => path.split(/[\\/]/).at(-1)!
/** "Completed, TimedOut" is how slskd says that a file timed out. */
const failure = (f: any) =>
  [`${fileName(f.filename)}: ${f.state.replace('Completed, ', '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}`, f.exception]
    .filter(Boolean)
    .join('\n')

/** slskd lists transfers per file and user; show one entry per remote folder that's still in progress. */
export function summarize(users: any[]): Transfer[] {
  return users.flatMap(({ username, directories }) =>
    directories.flatMap((dir: any): Transfer[] => {
      const files: any[] = dir.files
      const active = files.filter((f) => !f.state.startsWith('Completed'))
      if (!active.length) return []
      const size = files.reduce((sum, f) => sum + f.size, 0)
      const done = files.reduce((sum, f) => sum + (f.state === 'Completed, Succeeded' ? f.size : f.bytesTransferred), 0)
      const parts = dir.directory.split(/[\\/]/).filter(Boolean)
      const running = active.some((f) => f.state.startsWith('InProgress'))
      const failed = files.filter((f) => f.state.startsWith('Completed') && f.state !== 'Completed, Succeeded')
      const details: Fact[] = [
        ['Files that failed', failed.map(failure).join('\n\n')],
        ['Soulseek user', username],
        ['Folder', dir.directory],
      ]
      return [
        {
          directory: dir.directory,
          id: `slskd:${username}:${dir.directory}`,
          title: parts.at(-1) ?? dir.directory,
          subtitle: `${files.length - active.length}/${files.length} files from ${username}`,
          progress: size ? done / size : 0,
          state: running ? 'Downloading' : 'Queued',
          source: 'slskd',
          error: failed.length ? `${failed.length} file${failed.length > 1 ? 's' : ''} failed` : undefined,
          details: failed.length ? details : undefined,
        },
      ]
    }),
  )
}

export const downloads = async () => summarize(await get<any[]>('transfers/downloads'))

export async function check() {
  const app = await get('application')
  const online = app.server?.isLoggedIn
  if (!online) throw new Error(`Reachable (v${app.version?.current}), but not logged in to Soulseek`)
  return `Connected, v${app.version?.current}`
}
