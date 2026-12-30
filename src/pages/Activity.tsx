import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import type { Activity as ActivityData, Download } from '../../shared/types.ts'
import { api } from '../api.ts'
import { AlbumCard, Grid, Problem } from '../components/Cards.tsx'
import { Details } from '../components/Details.tsx'
import { Icon } from '../components/Icon.tsx'

function DownloadRow({ item, queue }: { item: Download; queue?: string }) {
  const percent = Math.round(item.progress * 100)
  const bar = item.failed ? 'failed' : !item.stuck && item.state === 'Importing' ? 'importing' : undefined
  return (
    <li>
      <div>
        <strong>{item.albumMbid ? <Link to={`/album/${item.albumMbid}`}>{item.title}</Link> : item.title}</strong>
        <small>
          {item.subtitle} · {item.source}
        </small>
      </div>
      {!item.stuck && (
        <span className="state">
          {item.state} {percent}%
        </span>
      )}
      <progress className={bar} max={100} value={percent} aria-label={`${item.title} progress`} />
      {item.error && (
        <div className="note">
          <Icon name="warning" />
          <span>
            {item.error}{' '}
            {item.stuck && (
              <a href={queue} target="_blank" rel="noreferrer">
                Open in Lidarr
              </a>
            )}
          </span>
          <Details about={item.title} facts={item.details} />
        </div>
      )}
    </li>
  )
}

export function Activity() {
  const { data, error, refetch } = useQuery({
    queryKey: ['activity'],
    queryFn: ({ signal }) => api<ActivityData>('activity', { signal }),
    refetchInterval: 5000,
    staleTime: 0,
  })
  if (error && !data) return <Problem what="Can't load Activity right now" error={error} retry={refetch} />
  return (
    <div className="page">
      <header className="page-head">
        <h1>Activity</h1>
      </header>
      {data?.errors.map(({ message, details }) => (
        <div key={message} className="row-error note">
          <span>
            {message}. <Link to="/settings">Check services</Link>
          </span>
          <Details about={message} facts={details} />
        </div>
      ))}
      {data && (
        <>
          <section>
            <header className="section-head">
              <h2>Downloading</h2>
            </header>
            {data.downloads.length ? (
              <ul className="downloads">
                {data.downloads.map((item) => (
                  <DownloadRow key={item.id} item={item} queue={data.lidarrQueue} />
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing is downloading right now.</p>
            )}
          </section>
          <section>
            <header className="section-head">
              <h2>Waiting to be found</h2>
              {data.wantedTotal > data.wanted.length && (
                <small>
                  Newest {data.wanted.length} of {data.wantedTotal}
                </small>
              )}
            </header>
            {data.wanted.length ? (
              <Grid>
                {data.wanted.map((album) => (
                  <AlbumCard key={album.mbid} album={album} />
                ))}
              </Grid>
            ) : (
              <p className="muted">Albums you request wait here until Lidarr finds them.</p>
            )}
          </section>
          {data.imported.length > 0 && (
            <section>
              <header className="section-head">
                <h2>Recently added</h2>
              </header>
              <Grid>
                {data.imported.map((album) => (
                  <AlbumCard key={album.mbid} album={album} />
                ))}
              </Grid>
            </section>
          )}
        </>
      )}
    </div>
  )
}
