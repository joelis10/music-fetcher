const env = (name: string) => process.env[name]?.trim() || undefined
const url = (name: string) => env(name)?.replace(/\/+$/, '')

export const config = {
  port: Number(env('PORT') ?? 5056),
  lidarr: {
    url: url('LIDARR_URL'),
    apiKey: env('LIDARR_API_KEY'),
    rootFolder: env('LIDARR_ROOT_FOLDER'),
    qualityProfile: env('LIDARR_QUALITY_PROFILE'),
    metadataProfile: env('LIDARR_METADATA_PROFILE'),
  },
  slskd: { url: url('SLSKD_URL'), apiKey: env('SLSKD_API_KEY') },
  listenbrainz: { user: env('LISTENBRAINZ_USER'), token: env('LISTENBRAINZ_TOKEN') },
  lastfm: { apiKey: env('LASTFM_API_KEY'), user: env('LASTFM_USER') },
  /** Holds the account, so unlike the cache it has to be kept. */
  dataDir: env('DATA_DIR') ?? '.data',
  cache: {
    dir: env('CACHE_DIR') ?? '.cache',
    imageMegabytes: Number(env('IMAGE_CACHE_MB') ?? 1024),
  },
  musicbrainzContact: env('MUSICBRAINZ_CONTACT'),
  /** Leads Discover and gets more rows there. */
  preferredSource: env('PREFERRED_SOURCE')?.toLowerCase() ?? 'listenbrainz',
  /** Unset means they're chosen from what you listen to. */
  genres: env('GENRES')
    ?.split(',')
    .map((g) => g.trim())
    .filter(Boolean),
}

if (!['lastfm', 'listenbrainz'].includes(config.preferredSource)) {
  throw new Error('PREFERRED_SOURCE must be "lastfm" or "listenbrainz"')
}

if (!(config.cache.imageMegabytes >= 0)) throw new Error('IMAGE_CACHE_MB must be a number')

export const userAgent = 'MusicFetcher/0.1.0 (self-hosted)'
