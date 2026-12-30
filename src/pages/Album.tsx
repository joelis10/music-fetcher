import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import type { AlbumDetail, AlbumItem, Track } from '../../shared/types.ts'
import { api, PREVIEW_GC, useAlbumRequest } from '../api.ts'
import { Artwork, IgnoreButton, IgnoredBadge, Problem, StatusBadge } from '../components/Cards.tsx'
import { Confirm } from '../components/Confirm.tsx'
import { Icon } from '../components/Icon.tsx'
import { PreviewButton } from '../components/Preview.tsx'
import { Genres } from './Artist.tsx'

const duration = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`

function Actions({ album }: { album: AlbumItem }) {
  const request = useAlbumRequest(album)
  const [confirming, setConfirming] = useState(false)
  const pending = request.isPending
  return (
    <div className="actions">
      <StatusBadge status={album.status} />
      {album.status === 'none' && (
        <button className="button" disabled={pending} onClick={() => request.mutate('request')}>
          {pending ? 'Requesting…' : 'Request album'}
        </button>
      )}
      {album.ignored === 'artist' ? (
        <p className="ignored-artist">
          Ignored because you’re ignoring <Link to={`/artist/${album.artistMbid}`}>{album.artist}</Link>.
        </p>
      ) : (
        (album.ignored || album.status === 'none') && (
          <IgnoreButton kind="album" mbid={album.mbid} name={album.title} ignored={Boolean(album.ignored)} />
        )
      )}
      {(album.status === 'wanted' || album.status === 'partial') && (
        <button className="button quiet" disabled={pending} onClick={() => (album.status === 'partial' ? setConfirming(true) : request.mutate('request'))}>
          {pending && request.variables === 'request' ? 'Searching…' : 'Search again'}
        </button>
      )}
      {album.status === 'wanted' && (
        <button className="button quiet" disabled={pending} onClick={() => request.mutate('cancel')}>
          Cancel request
        </button>
      )}
      {confirming && (
        <Confirm
          title="Replace the files you have?"
          action="Search and replace"
          onConfirm={() => request.mutate('request')}
          onClose={() => setConfirming(false)}
        >
          <p>
            Lidarr can only download whole albums, not single tracks. If it finds this one, the new files will replace
            your current ones.
          </p>
          <p>You may need to tidy up the album in your media server afterwards, for example if the old copy still shows.</p>
        </Confirm>
      )}
    </div>
  )
}

function Tracks({ mbid }: { mbid: string }) {
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['album', mbid, 'tracks'],
    queryFn: ({ signal }) => api<Track[]>(`album/${mbid}/tracks`, { signal }),
    gcTime: PREVIEW_GC,
  })
  if (error) return <Problem what="Can't fetch track list right now" error={error} retry={refetch} />
  // Marking every track would only be noise.
  const partial = data?.some((t) => t.owned) && data.some((t) => !t.owned)
  if (data?.length === 0) return <p className="empty">No track list yet.</p>
  return (
    <section>
      <header className="section-head">
        <h2>Tracks</h2>
        {data?.some((t) => t.preview) && <small>30-second previews from Deezer</small>}
      </header>
      {isPending ? (
        <p className="muted">Loading tracks…</p>
      ) : (
        <ol className="tracks">
          {data.map((track) => (
            <li key={track.position} className={partial && track.owned ? 'owned' : undefined}>
              <PreviewButton url={track.preview} title={track.title} />
              <span className="track-number">{track.position}</span>
              <span className="track-title">{track.title}</span>
              {partial && track.owned && (
                <span className="in-library" role="img" aria-label="In your library" title="In your library">
                  <Icon name="library" />
                </span>
              )}
              {track.length && <small>{duration(track.length)}</small>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export function Album() {
  const { mbid = '' } = useParams()
  const card: AlbumItem | undefined = useLocation().state?.album // What it was opened from, shown until the rest loads.
  const reasons = card?.reasons ?? []
  const { data, error, refetch } = useQuery({
    queryKey: ['album', mbid],
    queryFn: ({ signal }) => api<AlbumDetail>(`album/${mbid}`, { signal }),
    refetchInterval: (query) =>
      ['wanted', 'downloading'].includes(query.state.data?.status ?? '') ? 15_000 : false,
  })
  if (error) return <Problem what="Can't fetch this album right now" missing="Couldn't find this album" error={error} retry={refetch} />
  const album = data ?? card
  return (
    <div className="page">
      <header className="hero">
        {album ? <Artwork src={album.cover} name={album.title} eager /> : <span className="artwork" />}
        {album?.ignored && album.status === 'none' && <IgnoredBadge />}
        <div className="about">
          <h1 title={album?.title}>{album?.title ?? 'Loading…'}</h1>
          {album && (
            <p>
              {album.artistMbid ? <Link to={`/artist/${album.artistMbid}`}>{album.artist}</Link> : album.artist}
              {[album.type, album.date?.slice(0, 4)].filter(Boolean).map((part) => ` · ${part}`)}
            </p>
          )}
        </div>
        {album && (
          <div className="more">
            {data && <Genres genres={data.genres} />}
            <Actions album={album} />
            {reasons.length > 0 && (
              <ul className="reasons" aria-label="Why this is suggested">
                {reasons.map((reason) => (
                  <li key={reason}>
                    <Icon name="sparkles" />
                    {reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </header>
      <Tracks mbid={mbid} />
    </div>
  )
}
