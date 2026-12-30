import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { AlbumItem, AlbumStatus, ArtistItem } from '../../shared/types.ts'
import { useAlbumRequest, useIgnore, type ApiError } from '../api.ts'
import { isFamiliar, isOpening, remember, useSeen } from '../seen.ts'
import { Details } from './Details.tsx'
import { Icon, type IconName } from './Icon.tsx'

export const statusText: Record<AlbumStatus, string> = {
  available: 'In library',
  partial: 'Partly in library',
  downloading: 'Downloading',
  wanted: 'Requested',
  none: '',
}
const statusIcon: Record<Exclude<AlbumStatus, 'none'>, IconName> = {
  available: 'check',
  partial: 'check',
  downloading: 'activity',
  wanted: 'clock',
}

/** Artwork with a lettered tile for the many releases and artists that have none. */
export function Artwork({ src, name, round, eager }: { src: string; name: string; round?: boolean; eager?: boolean }) {
  const [ref, seen] = useSeen<HTMLSpanElement>()
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // Only pictures that are new to you fade in. The rest are just there.
  const [familiar] = useState(() => isFamiliar(src))
  const ready = loaded && seen
  useEffect(() => setFailed(false), [src])
  useEffect(() => {
    if (ready) remember(src)
  }, [ready, src])
  const tone = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4
  return (
    <span ref={ref} className={`artwork tone-${tone} ${round ? 'round' : ''}`}>
      <span aria-hidden="true">{name.replace(/^the /i, '').slice(0, 1).toUpperCase()}</span>
      {!failed && (
        <img
          src={src}
          alt=""
          className={familiar ? undefined : ready ? 'new' : 'new waiting'}
          decoding={familiar ? 'sync' : 'async'}
          loading={eager ? 'eager' : 'lazy'}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}

export function StatusBadge({ status }: { status: AlbumStatus }) {
  if (status === 'none') return null
  return (
    <span className={`badge ${status}`}>
      <Icon name={statusIcon[status]} />
      {statusText[status]}
    </span>
  )
}

export const IgnoredBadge = () => (
  <span className="badge ignored">
    <Icon name="ignored" />
    Ignored
  </span>
)

/** Next to the request buttons. `name` is also kept in the server's list. */
export function IgnoreButton(props: { kind: 'album' | 'artist'; mbid: string; name: string; ignored: boolean }) {
  const { kind, mbid, name, ignored } = props
  const change = useIgnore(kind, mbid, name)
  return (
    <button className={`button ${ignored ? 'quiet' : 'danger'}`} disabled={change.isPending} onClick={() => change.mutate(!ignored)}>
      {ignored ? 'Stop ignoring' : `Ignore ${kind}`}
    </button>
  )
}

export function AlbumCard({ album, showArtist = true }: { album: AlbumItem; showArtist?: boolean }) {
  const request = useAlbumRequest(album)
  const detail = [album.date?.slice(0, 4), album.type !== 'Album' && album.type].filter(Boolean).join(' · ')
  const ignored = album.ignored && album.status === 'none'
  return (
    <article className={`card ${ignored ? 'is-ignored' : ''}`}>
      <Link to={`/album/${album.mbid}`} state={{ album }} className="card-link">
        <Artwork src={album.cover} name={album.title} />
        <strong>{album.title}</strong>
        {showArtist && <span>{album.artist}</span>}
        {detail && <small>{detail}</small>}
      </Link>
      {ignored ? (
        <IgnoredBadge />
      ) : album.status === 'none' ? (
        <button
          className={`quick ${request.isPending ? 'busy' : ''}`}
          disabled={request.isPending}
          aria-label={`Request ${album.title}`}
          onClick={() => request.mutate('request')}
        >
          <Icon name="plus" />
        </button>
      ) : (
        <StatusBadge status={album.status} />
      )}
    </article>
  )
}

export function ArtistCard({ artist }: { artist: ArtistItem }) {
  const to = artist.mbid ? `/artist/${artist.mbid}` : `/search?q=${encodeURIComponent(artist.name)}`
  return (
    <article className={`card artist-card ${artist.ignored ? 'is-ignored' : ''}`}>
      <Link to={to} state={{ artist }} className="card-link">
        <Artwork src={artist.image} name={artist.name} round />
        <strong>{artist.name}</strong>
        {artist.ignored ? <small>Ignored</small> : artist.inLibrary ? <small className="owned">In library</small> : <small>{artist.disambiguation}</small>}
      </Link>
    </article>
  )
}

/** With `entrance`, its cards slide in if it's on screen when the app opens. */
export function Shelf(props: { title: string; note?: string; entrance?: boolean; children: ReactNode }) {
  const { title, note, entrance, children } = props
  const ref = useRef<HTMLDivElement>(null)
  const [onScreen, setOnScreen] = useState(false)
  useLayoutEffect(() => setOnScreen(ref.current!.getBoundingClientRect().top < innerHeight), [])
  return (
    <section>
      <header className="section-head">
        <h2>{title}</h2>
        {note && <small>{note}</small>}
      </header>
      <div ref={ref} className={`shelf ${entrance && onScreen && isOpening() ? 'entering' : ''}`}>
        {children}
      </div>
    </section>
  )
}

export const Grid = ({ children }: { children: ReactNode }) => <div className="grid">{children}</div>

export const Placeholders = ({ count = 8, round }: { count?: number; round?: boolean }) =>
  Array.from({ length: count }, (_, i) => (
    <div className="card placeholder" key={i} aria-hidden="true">
      <span className={`artwork ${round ? 'round' : ''}`} />
      <span className="line" />
      <span className="line short" />
    </div>
  ))

/** Says `what` isn't working. The cause is in the details. */
export function Problem(props: { what: string; missing?: string; error: Error; retry?: () => void }) {
  const error = props.error as ApiError
  const message = (error.status === 404 && props.missing) || (error.ownMessage ? error.message : props.what)
  return (
    <div className="problem">
      <div className="note">
        {message}
        {!error.ownMessage && <Details about={message} facts={error.details} />}
      </div>
      {props.retry && (
        <button className="button quiet" onClick={props.retry}>
          Try again
        </button>
      )}
    </div>
  )
}
