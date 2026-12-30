import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import type { OpenedLink } from '../../shared/types.ts'
import { api } from '../api.ts'
import { Problem } from '../components/Cards.tsx'
import { toast } from '../components/Toast.tsx'

/** Where pasted links and the phone's share sheet arrive. Apps differ in which field holds the link. */
export function Open() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const text = ['url', 'text', 'title'].map((name) => params.get(name) ?? '').join(' ').trim()
  const { data, error, refetch } = useQuery({
    queryKey: ['open', text],
    queryFn: ({ signal }) => api<OpenedLink>(`open?link=${encodeURIComponent(text)}`, { signal }),
    retry: false,
  })
  useEffect(() => {
    if (!data) return
    if ('path' in data) return void navigate(data.path, { replace: true })
    toast("Couldn't find an exact match, so here's a search")
    navigate(`/search?q=${encodeURIComponent(data.search)}`, { replace: true })
  }, [data, navigate])
  if (error) return <Problem what="Can't open this link right now" error={error} retry={refetch} />
  return (
    <p className="empty" role="status">
      Finding this in your music sources…
    </p>
  )
}
