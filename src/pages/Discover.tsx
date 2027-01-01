import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import type { AppConfig, Row } from '../../shared/types.ts'
import { api, type ApiError } from '../api.ts'
import { Details } from '../components/Details.tsx'
import { ErrorBoundary } from '../components/ErrorBoundary.tsx'
import { AlbumCard, ArtistCard, Placeholders, Problem, Shelf } from '../components/Cards.tsx'

interface RowProps {
  /** Where it comes from, which also names it in the cache. */
  from: [page: 'discover', row: string] | [page: 'genre', tag: string, shelf: string]
  entrance?: boolean
}

const PageRow = (props: RowProps) => (
  <ErrorBoundary fallback={<p className="row-error">One row couldn’t be shown.</p>}>
    <RowContent {...props} />
  </ErrorBoundary>
)

const useRow = (from: RowProps['from']) =>
  useQuery({
    queryKey: from,
    queryFn: ({ signal }) => api<Row>(from.map(encodeURIComponent).join('/'), { signal }),
    refetchInterval: ({ state }) => (state.data?.pending ? 5000 : false),
  })

function RowContent({ from, entrance }: RowProps) {
  const { data, error, isPending } = useRow(from)
  if (isPending || data?.pending) {
    return (
      <Shelf entrance={entrance} title="Finding music for you…">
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
    <Shelf entrance={entrance} title={data.title} note={data.source}>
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
      {first && <PageRow from={['discover', first]} entrance />}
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
        <PageRow key={name} from={['discover', name]} entrance />
      ))}
    </>
  )
}

export function Genre() {
  const { tag = '' } = useParams()
  const top = useRow(['genre', tag, 'top'])
  const empty = top.data && !top.data.pending && !top.data.items.length
  return (
    <>
      <header className="page-head">
        <h1 className="capital">{tag}</h1>
      </header>
      {top.error ? (
        <Problem what="Can't fetch this genre right now" error={top.error} retry={top.refetch} />
      ) : empty ? (
        <p className="empty">No albums are tagged “{tag}” on MusicBrainz.</p>
      ) : (
        ['top', 'trending', 'new', 'today'].map((shelf) => <PageRow key={tag + shelf} from={['genre', tag, shelf]} />)
      )}
    </>
  )
}
