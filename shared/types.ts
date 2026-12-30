export type AlbumStatus = 'available' | 'partial' | 'downloading' | 'wanted' | 'none'

export interface AlbumItem {
  /** MusicBrainz release group ID, which Lidarr uses as foreignAlbumId. */
  mbid: string
  title: string
  artist: string
  artistMbid?: string
  date?: string
  type?: string
  cover: string
  status: AlbumStatus
  /** Left out of Discover, either by itself or along with its artist. */
  ignored?: 'album' | 'artist'
  /** Why it's suggested, on personal rows. Shown on the album's page. */
  reasons?: string[]
}

export interface ArtistItem {
  /** Missing when a source (e.g. Last.fm) has no MusicBrainz ID for the artist. */
  mbid?: string
  name: string
  disambiguation?: string
  image: string
  inLibrary: boolean
  /** Left out of Discover, along with their albums. */
  ignored?: boolean
}

export type Row = { /** Still being worked out; ask again. */ pending?: boolean } & (
  | { kind: 'albums'; title: string; source: string; items: AlbumItem[] }
  | { kind: 'artists'; title: string; source: string; items: ArtistItem[] }
)

export interface SearchResults {
  source: 'Lidarr' | 'MusicBrainz'
  artists: ArtistItem[]
  albums: AlbumItem[]
}

export interface ArtistDetail extends ArtistItem {
  mbid: string
  type?: string
  area?: string
  years?: string
  genres: string[]
  monitored: boolean
  /** What you have by them, newest first. */
  owned: AlbumItem[]
}

export interface AlbumDetail extends AlbumItem {
  genres: string[]
}

export interface ArtistAlbums {
  popular: AlbumItem[]
  /** Newest first. */
  all: AlbumItem[]
  /** False while the full discography is still loading from MusicBrainz. */
  complete: boolean
}

export interface Track {
  position: string
  title: string
  length?: number
  preview?: string
  /** Whether you have the file, for albums Lidarr knows. */
  owned?: boolean
}

export interface TopTrack {
  title: string
  album: string
  preview?: string
}

/** Without a `colour`, the app keeps the original look from styles.css. Without an `accent`, it follows the colour. */
export interface Theme {
  colour?: string
  accent?: string
}

/** `new` means there's no account yet. There's no `theme` until colours are first chosen. */
export type AuthState = { state: 'new' | 'out' } | { state: 'in'; username: string; theme?: Theme }

/** `publicKey` is what a device subscribes with, so that only this server can send to it. */
export interface PushSettings {
  publicKey: string
}

/** One line of technical information about a problem: a label and its value. */
export type Fact = [label: string, value: string]

export interface Download {
  id: string
  title: string
  subtitle: string
  albumMbid?: string
  progress: number
  state: string
  source: 'Lidarr' | 'slskd'
  /** Lidarr won't finish this without someone stepping in. */
  stuck?: boolean
  failed?: boolean
  /** What's wrong, in plain words. `details` has the technical side. */
  error?: string
  details?: Fact[]
}

export interface Activity {
  downloads: Download[]
  wanted: AlbumItem[]
  wantedTotal: number
  imported: AlbumItem[]
  errors: { message: string; details?: Fact[] }[]
  /** Where to deal with stuck downloads. */
  lidarrQueue?: string
}

export interface ServiceStatus {
  name: string
  state: 'ok' | 'error' | 'off'
  detail: string
  /** The technical side of a problem. */
  details?: Fact[]
  /** Env vars that control this service. */
  env: string[]
}

/** Where a shared link leads: a page in this app, or a search when there's no confident match. */
export type OpenedLink = { path: string } | { search: string }

export interface AppConfig {
  rows: string[]
  genres: string[]
}

export type ArtistMonitor = 'all' | 'future'
