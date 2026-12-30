import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import type { ArtistAlbums, ArtistItem, SearchResults } from '../../shared/types.ts'
import { api } from '../api.ts'
import { AlbumCard, ArtistCard, Grid, Placeholders, Problem, Shelf } from '../components/Cards.tsx'

const simplify = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** Searching for an artist's name matches album titles, which misses most of their actual albums. */
function ArtistHighlights({ artist }: { artist: ArtistItem }) {
  const { data } = useQuery({
    queryKey: ['artist', artist.mbid, 'albums'],
    queryFn: ({ signal }) => api<ArtistAlbums>(`artist/${artist.mbid}/albums`, { signal }),
  })
  if (data && !data.all.length) return null
  const albums = data?.popular.length ? data.popular : data?.all.filter((a) => a.type === 'Album').slice(0, 12)
  if (albums?.length === 0) return null
  return (
    <Shelf title={`Albums by ${artist.name}`}>
      {albums ? albums.map((album) => <AlbumCard key={album.mbid} album={album} showArtist={false} />) : <Placeholders />}
    </Shelf>
  )
}

export function Search() {
  const [params] = useSearchParams()
  const term = params.get('q')?.trim() ?? ''
  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ['search', term.toLowerCase()],
    queryFn: ({ signal }) => api<SearchResults>(`search?q=${encodeURIComponent(term)}`, { signal }),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
  })
  if (!term) return <p className="empty">Search for an artist or album to get started.</p>
  if (error) return <Problem what="Can't search right now" error={error} retry={refetch} />
  if (isPending) {
    return (
      <>
        <p className="visually-hidden" role="status">
          Searching
        </p>
        <Grid>
          <Placeholders count={12} />
        </Grid>
      </>
    )
  }
  const match = data.artists.find((a) => a.mbid && simplify(a.name) === simplify(term))
  return (
    <div className={isPlaceholderData ? 'stale' : ''}>
      <h1 className="visually-hidden">Results for {term}</h1>
      {!data.artists.length && !data.albums.length && (
        <p className="empty">Nothing found for “{term}”. Check the spelling, or try just the artist’s name.</p>
      )}
      {data.artists.length > 0 && (
        <Shelf title="Artists">
          {data.artists.map((artist) => (
            <ArtistCard key={artist.mbid} artist={artist} />
          ))}
        </Shelf>
      )}
      {match && <ArtistHighlights key={match.mbid} artist={match} />}
      {data.albums.length > 0 && (
        <section>
          <header className="section-head">
            <h2>{match ? 'More matches' : 'Albums'}</h2>
          </header>
          <Grid>
            {data.albums.map((album) => (
              <AlbumCard key={album.mbid} album={album} />
            ))}
          </Grid>
        </section>
      )}
    </div>
  )
}
