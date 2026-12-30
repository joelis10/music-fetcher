import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import type { AppConfig, Row } from '../../shared/types.ts'
import { api, type ApiError } from '../api.ts'
import { Details } from '../components/Details.tsx'
import { ErrorBoundary } from '../components/ErrorBoundary.tsx'
import { AlbumCard, ArtistCard, Grid, Placeholders, Problem, Shelf } from '../components/Cards.tsx'

const DiscoverRow = ({ name }: { name: string }) => (
  <ErrorBoundary fallback={<p className="row-error">One row couldn’t be shown.</p>}>
    <RowContent name={name} />
  </ErrorBoundary>
)

function RowContent({ name }: { name: string }) {
  const { data, error, isPending } = useQuery({
    queryKey: ['discover', name],
    queryFn: ({ signal }) => api<Row>(`discover/${name}`, { signal }),
    refetchInterval: ({ state }) => (state.data?.pending ? 5000 : false),
  })
  if (isPending || data?.pending) {
    return (
      <Shelf entrance title="Finding music for you…">
        <Placeholders />
      </Shelf>
    )
  }
  // Rows are extras, so a source that's down gets one line instead of a hole in the page.
  if (error) {
    return (
      <div className="row-error note">
        Can't load one of the rows right now
        <Details about="Missing row" facts={(error as ApiError).details} />
      </div>
    )
  }
  if (!data.items.length) return null
  return (
    <Shelf entrance title={data.title} note={data.source}>
      {data.kind === 'albums'
        ? data.items.map((album) => <AlbumCard key={album.mbid} album={album} />)
        : data.items.map((artist) => <ArtistCard key={artist.mbid ?? artist.name} artist={artist} />)}
    </Shelf>
  )
}

export function Discover() {
  const { data, error, refetch } = useQuery({
    queryKey: ['config'],
    queryFn: () => api<AppConfig>('config'),
    refetchInterval: ({ state }) => (state.data?.genres.length === 0 ? 5000 : false),
  })
  if (error) return <Problem what="Can't load Discover right now" error={error} retry={refetch} />
  if (!data) return null
  const [first, ...rest] = data.rows
  return (
    <>
      <h1 className="visually-hidden">Discover</h1>
      {first && <DiscoverRow name={first} />}
      {data.genres.length > 0 && (
        <section>
          <header className="section-head">
            <h2>Browse by genre</h2>
          </header>
          <div className="genre-shelf">
            {/* Dealt out over two rows, so your top genres are in view in both. */}
            {[0, 1].map((row) => (
              <div key={row} className="genres">
                {data.genres.map(
                  (genre, index) =>
                    index % 2 === row && (
                      <Link key={genre} to={`/genre/${encodeURIComponent(genre)}`}>
                        {genre}
                      </Link>
                    ),
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      {rest.map((name) => (
        <DiscoverRow key={name} name={name} />
      ))}
    </>
  )
}

export function Genre() {
  const { tag = '' } = useParams()
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['genre', tag],
    queryFn: ({ signal }) => api<Row>(`genre/${encodeURIComponent(tag)}`, { signal }),
  })
  return (
    <>
      <header className="page-head">
        <h1 className="capital">{tag}</h1>
        <p>Well-known albums, most listened first</p>
      </header>
      {error ? (
        <Problem what="Can't fetch this genre right now" error={error} retry={refetch} />
      ) : (
        <Grid>
          {isPending ? (
            <Placeholders count={18} />
          ) : (
            data.kind === 'albums' && data.items.map((album) => <AlbumCard key={album.mbid} album={album} />)
          )}
        </Grid>
      )}
      {data && !data.items.length && <p className="empty">No albums are tagged “{tag}” on MusicBrainz.</p>}
    </>
  )
}
