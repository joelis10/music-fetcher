import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
import { removeOldestQuery, type PersistQueryClientOptions } from '@tanstack/react-query-persist-client'
import type { AlbumItem, AlbumStatus, ArtistMonitor, Fact, Row, Theme } from '../shared/types.ts'
import { toast } from './components/Toast.tsx'
import { forgetDevice } from './notifications.ts'

export class ApiError extends Error {
  status?: number
  /** The technical side, starting with the cause. */
  details: Fact[]
  /** Whether the message is about what was asked for, like a bad link, rather than something being down. */
  ownMessage: boolean
  constructor(message: string, status?: number, details?: Fact[]) {
    super(message)
    this.status = status
    this.details = [['What went wrong', message], ...(details ?? [])]
    this.ownMessage = status !== undefined && status < 500 && !details
  }
}

const signedOut = new Set<() => void>()
/** Called when the server no longer recognises this device. */
export function onSignedOut(listener: () => void) {
  signedOut.add(listener)
  return () => void signedOut.delete(listener)
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/${path}`, init)
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError("Can't reach the Music Fetcher server")
  }
  const body = await response.json().catch(() => undefined)
  if (!response.ok) {
    if (body?.signIn) signedOut.forEach((notify) => notify())
    const answer: Fact[] = [['Response', `${response.status} ${response.statusText}`.trim()]]
    throw body?.error
      ? new ApiError(body.error, response.status, body.details)
      : new ApiError("The Music Fetcher server isn't working", response.status, answer)
  }
  return body as T
}

export const send = <T = unknown>(path: string, method: 'POST' | 'DELETE', body: unknown = {}) =>
  api<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const DAY = 86_400_000

export const queryClient = new QueryClient({
  // The server answers from its own cache, so checking again after a minute is cheap and keeps
  // library status current.
  defaultOptions: { queries: { staleTime: 60_000, gcTime: DAY, retry: 1, refetchOnWindowFocus: false } },
})

/** Preview links expire after 15 minutes, so don't hold on to track lists for longer. */
export const PREVIEW_GC = 10 * 60_000

const SAVED = ['config', 'discover', 'genre']

/** Remember browsing pages on the device, so the app opens with content and then updates it. */
export const persistOptions: Omit<PersistQueryClientOptions, 'queryClient'> = {
  persister: createAsyncStoragePersister({ storage: window.localStorage, key: 'music-fetcher', retry: removeOldestQuery }),
  maxAge: DAY,
  buster: '3', // Change when the shape of saved responses changes.
  dehydrateOptions: {
    shouldDehydrateQuery: ({ queryKey, state }) => state.status === 'success' && SAVED.includes(String(queryKey[0])),
  },
}

/** The same album can be on screen in several lists, so update it everywhere it's cached. */
function patchStatus(data: unknown, mbid: string, status: AlbumStatus): unknown {
  if (Array.isArray(data)) return data.map((item) => patchStatus(item, mbid, status))
  if (!data || typeof data !== 'object') return data
  const next = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, patchStatus(v, mbid, status)]))
  if (next.mbid === mbid && 'status' in next) next.status = status
  return next
}

export function useAlbumRequest(album: AlbumItem) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (action: 'request' | 'cancel') =>
      send(`album/${album.mbid}/request`, action === 'request' ? 'POST' : 'DELETE'),
    onSuccess: (_result, action) => {
      // You still have the files of a partial album while Lidarr looks for a better copy.
      const status: AlbumStatus = action === 'cancel' ? 'none' : album.status === 'partial' ? 'partial' : 'wanted'
      client.setQueriesData({}, (data: unknown) => patchStatus(data, album.mbid, status))
      client.invalidateQueries({ queryKey: ['activity'] })
      toast(action === 'request' ? `${status === 'partial' ? 'Searching for' : 'Requested'} ${album.title}` : `Cancelled ${album.title}`)
    },
    onError: (error, action) =>
      toast(`Couldn't ${action === 'request' ? 'request' : 'cancel'} ${album.title}. ${error.message}`, 'error'),
  })
}

/** Mark an album, or an artist and their albums, everywhere they're cached. */
function patchIgnored(data: unknown, kind: 'album' | 'artist', mbid: string, ignored: boolean): unknown {
  if (Array.isArray(data)) return data.map((item) => patchIgnored(item, kind, mbid, ignored))
  if (!data || typeof data !== 'object') return data
  const next = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, patchIgnored(v, kind, mbid, ignored)]))
  if ('status' in next) {
    if (kind === 'album' && next.mbid === mbid) next.ignored = ignored ? 'album' : undefined
    if (kind === 'artist' && next.artistMbid === mbid && next.ignored !== 'album') next.ignored = ignored ? 'artist' : undefined
  } else if (kind === 'artist' && 'inLibrary' in next && next.mbid === mbid) next.ignored = ignored
  return next
}

export function useIgnore(kind: 'album' | 'artist', mbid: string, name: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (ignored: boolean) => send(`ignored/${kind}/${mbid}`, ignored ? 'POST' : 'DELETE', { name }),
    onSuccess: (_result, ignored) => {
      client.setQueriesData({}, (data: unknown) => patchIgnored(data, kind, mbid, ignored))
      for (const page of ['discover', 'genre']) {
        // Taken out now, so it isn't still there for a moment when you go back.
        client.setQueriesData<Row>({ queryKey: [page] }, (row) =>
          row && ({ ...row, items: (row.items as { ignored?: unknown }[]).filter((i) => !i.ignored) } as Row),
        )
      }
      for (const page of ['discover', 'genre', 'search', 'artist', 'album']) client.invalidateQueries({ queryKey: [page] })
      toast(ignored ? `${name} won’t show up on Discover` : `No longer ignoring ${name}`)
    },
    onError: (error, ignored) => toast(`Couldn’t ${ignored ? 'ignore' : 'stop ignoring'} ${name}. ${error.message}`, 'error'),
  })
}

export function useArtistRequest(mbid: string, name: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (monitor: ArtistMonitor) => send(`artist/${mbid}/request`, 'POST', { monitor }),
    onSuccess: (_result, monitor) => {
      client.invalidateQueries({ queryKey: ['artist', mbid] })
      client.invalidateQueries({ queryKey: ['activity'] })
      toast(monitor === 'all' ? `Requested everything by ${name}` : `Following new releases by ${name}`)
    },
    onError: (error) => toast(`Couldn't request ${name}. ${error.message}`, 'error'),
  })
}

let unsaved: Theme | undefined
let saving: Promise<void> | undefined
let timer: number | undefined

/** Saves colours to the account now if any are waiting, one request at a time so the last choice wins. */
function flushTheme(): Promise<void> {
  clearTimeout(timer)
  saving ??= (async () => {
    while (unsaved) {
      const body = JSON.stringify(unsaved)
      unsaved = undefined
      // keepalive lets it finish if the page is being closed.
      await api('auth/theme', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true })
    }
  })()
    .catch((error: Error) => toast(`Couldn't save your colours to your account. ${error.message}`, 'error'))
    .finally(() => (saving = undefined))
  return saving
}

/** Waits a moment first, because dragging in the colour picker gives a new colour many times a second. */
export function saveTheme(theme: Theme) {
  unsaved = theme
  clearTimeout(timer)
  timer = window.setTimeout(flushTheme, 400)
}
window.addEventListener('pagehide', () => void flushTheme())

/** Signs out, and removes what this device saved. */
export async function signOut() {
  await flushTheme()
  await send('auth/sign-out', 'POST')
  await forgetDevice().catch(() => {}) // The server has already stopped sending.
  await persistOptions.persister.removeClient()
  if ('caches' in window) await caches.delete('images-v1').catch(() => {}) // Filled by public/sw.js.
  location.replace('/')
}
