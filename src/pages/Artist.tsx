import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import type { AlbumItem, ArtistAlbums, ArtistDetail, ArtistItem, TopTrack } from '../../shared/types.ts'
import { api, PREVIEW_GC, useArtistRequest } from '../api.ts'
import { AlbumCard, ArtistCard, Artwork, Grid, IgnoreButton, IgnoredBadge, Placeholders, Problem, Shelf } from '../components/Cards.tsx'
import { Icon } from '../components/Icon.tsx'
import { PreviewButton } from '../components/Preview.tsx'

const groups: { label: string; match: (type: string) => boolean }[] = [
  { label: 'Albums', match: (t) => t === 'Album' },
  { label: 'EPs', match: (t) => t === 'EP' },
  { label: 'Singles', match: (t) => t === 'Single' },
  { label: 'Live, compilations and more', match: () => true },
]

function groupByType(albums: AlbumItem[]) {
  return groups
    .map(({ label }, index) => ({
      label,
      albums: albums.filter((a) => groups.findIndex((g) => g.match(a.type ?? '')) === index),
    }))
    .filter((group) => group.albums.length)
}

function Discography({ mbid }: { mbid: string }) {
  const [tab, setTab] = useState<string>()
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['artist', mbid, 'albums'],
    queryFn: ({ signal }) => api<ArtistAlbums>(`artist/${mbid}/albums`, { signal }),
    // The server answers with what it has and keeps loading the rest.
    refetchInterval: (query) => (query.state.data?.complete === false && query.state.dataUpdateCount < 12 ? 3000 : false),
  })
  if (error) return <Problem what="Can't fetch albums right now" error={error} retry={refetch} />
  if (isPending) {
    return (
      <Grid>
        <Placeholders count={12} />
      </Grid>
    )
  }
  const grouped = groupByType(data.all)
  const active = grouped.find((g) => g.label === tab) ?? grouped[0]
  return (
    <>
      {data.popular.length > 0 && (
        <Shelf title="Most listened">
          {data.popular.map((album) => (
            <AlbumCard key={album.mbid} album={album} showArtist={false} />
          ))}
        </Shelf>
      )}
      <section>
        <header className="section-head">
          <h2>Discography</h2>
          {!data.complete && <small>Main releases for now. Loading the rest…</small>}
        </header>
        {active ? (
          <>
            <div className="tabs" role="group" aria-label="Release type">
              {grouped.map((group) => (
                <button key={group.label} aria-pressed={group === active} onClick={() => setTab(group.label)}>
                  {group.label} <span>{group.albums.length}</span>
                </button>
              ))}
            </div>
            <Grid>
              {active.albums.map((album) => (
                <AlbumCard key={album.mbid} album={album} showArtist={false} />
              ))}
            </Grid>
          </>
        ) : (
          <p className="empty">MusicBrainz lists no releases for this artist.</p>
        )}
      </section>
    </>
  )
}

function TopTracks({ mbid }: { mbid: string }) {
  const { data } = useQuery({
    queryKey: ['artist', mbid, 'top'],
    queryFn: ({ signal }) => api<TopTrack[]>(`artist/${mbid}/top`, { signal }),
    gcTime: PREVIEW_GC,
  })
  if (!data?.length) return null
  return (
    <section>
      <header className="section-head">
        <h2>Sample top songs</h2>
        <small>30-second previews from Deezer</small>
      </header>
      <ol className="tracks">
        {data.map((track) => (
          <li key={track.title + track.album}>
            <PreviewButton url={track.preview} title={track.title} />
            <span className="track-title">
              {track.title}
              <small>{track.album}</small>
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

const useSimilar = (mbid: string) =>
  useQuery({
    queryKey: ['artist', mbid, 'similar'],
    queryFn: ({ signal }) => api<ArtistItem[]>(`artist/${mbid}/similar`, { signal }),
  })

/** What you have by them or, failing that, who you have that's like them. */
function InLibrary({ artist }: { artist: ArtistDetail }) {
  const { data: similar } = useSimilar(artist.mbid)
  if (artist.owned?.length) {
    return (
      <Shelf title="In your library" note={`${artist.owned.length} ${artist.owned.length === 1 ? 'release' : 'releases'}`}>
        {artist.owned.map((album) => (
          <AlbumCard key={album.mbid} album={album} showArtist={false} />
        ))}
      </Shelf>
    )
  }
  const related = similar?.filter((a) => a.inLibrary && a.mbid) ?? []
  if (!related.length) return null
  return (
    <Shelf title="Similar artists you have" note="You don’t have anything by this artist yet">
      {related.map((a) => (
        <ArtistCard key={a.mbid} artist={a} />
      ))}
    </Shelf>
  )
}

function Similar({ mbid }: { mbid: string }) {
  const { data } = useSimilar(mbid)
  if (!data?.length) return null
  return (
    <Shelf title="Similar artists">
      {data.map((artist) => (
        <ArtistCard key={artist.mbid ?? artist.name} artist={artist} />
      ))}
    </Shelf>
  )
}

function Actions({ artist }: { artist: ArtistDetail }) {
  const request = useArtistRequest(artist.mbid, artist.name)
  const [confirming, setConfirming] = useState(false)
  if (confirming) {
    return (
      <div className="actions">
        <p>This monitors every release your metadata profile allows and starts searching now.</p>
        <button
          className="button"
          disabled={request.isPending}
          onClick={() => request.mutate('all', { onSettled: () => setConfirming(false) })}
        >
          {request.isPending ? 'Requesting…' : 'Request everything'}
        </button>
        <button className="button quiet" disabled={request.isPending} onClick={() => setConfirming(false)}>
          Go back
        </button>
      </div>
    )
  }
  return (
    <div className="actions">
      <button className="button" onClick={() => setConfirming(true)}>
        Request everything
      </button>
      <IgnoreButton kind="artist" mbid={artist.mbid} name={artist.name} ignored={Boolean(artist.ignored)} />
      <button className="button quiet" disabled={request.isPending} onClick={() => request.mutate('future')}>
        {request.isPending ? 'Following…' : 'Follow new releases'}
      </button>
    </div>
  )
}

export function Artist() {
  const { mbid = '' } = useParams()
  const card: ArtistItem | undefined = useLocation().state?.artist // Shown until the rest loads.
  const { data, error, refetch } = useQuery({
    queryKey: ['artist', mbid],
    queryFn: ({ signal }) => api<ArtistDetail>(`artist/${mbid}`, { signal }),
  })
  if (error) return <Problem what="Can't fetch this artist right now" missing="Couldn't find this artist" error={error} retry={refetch} />
  const artist = data ?? card
  const facts = [data?.area, data?.years].filter(Boolean).join(' · ')
  return (
    <div className="page">
      <header className="hero">
        {artist ? <Artwork src={artist.image} name={artist.name} round eager /> : <span className="artwork round" />}
        {artist?.ignored && <IgnoredBadge />}
        <div className="about">
          <h1 title={artist?.name}>{artist?.name ?? 'Loading…'}</h1>
          {artist?.disambiguation && <p>{artist.disambiguation}</p>}
          {(artist?.inLibrary || facts) && (
            <p className="facts-line">
              {artist?.inLibrary && (
                <span className="in-library" role="img" aria-label="In your library" title="In your library">
                  <Icon name="library" />
                </span>
              )}
              {facts}
            </p>
          )}
        </div>
        {data && (
          <div className="more">
            <Genres genres={data.genres} />
            <Actions key={mbid} artist={data} />
          </div>
        )}
      </header>
      {data && <InLibrary artist={data} />}
      <TopTracks mbid={mbid} />
      <Discography key={mbid} mbid={mbid} />
      <Similar mbid={mbid} />
    </div>
  )
}

export function Genres({ genres }: { genres: string[] }) {
  if (!genres.length) return null
  return (
    <div className="genres small">
      {genres.map((genre) => (
        <Link key={genre} to={`/genre/${encodeURIComponent(genre)}`}>
          {genre}
        </Link>
      ))}
    </div>
  )
}
