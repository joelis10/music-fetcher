import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { spotifyLink } from '../../shared/spotify.ts'
import { Icon } from './Icon.tsx'

export function SearchBar() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const onSearchPage = pathname === '/search'
  const query = onSearchPage ? (new URLSearchParams(search).get('q') ?? '') : ''
  const [value, setValue] = useState(query)
  const input = useRef<HTMLInputElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pushed = useRef(query)

  // Follow links and the back button, but not our own updates, which would undo fast typing.
  useEffect(() => {
    if (query !== pushed.current) {
      clearTimeout(timer.current)
      pushed.current = query
      setValue(query)
    }
  }, [query])

  const go = (text: string) => {
    clearTimeout(timer.current)
    const term = text.trim()
    if (spotifyLink(term)) {
      setValue('')
      navigate(`/open?url=${encodeURIComponent(term)}`)
      return
    }
    if (!term || term === query) return
    pushed.current = term
    navigate(`/search?q=${encodeURIComponent(term)}`, { replace: onSearchPage })
  }

  return (
    <form
      className="search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        go(value)
        input.current?.blur() // Puts the phone keyboard away.
      }}
    >
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder="Search or paste a Spotify link"
        aria-label="Search artists and albums, or paste a Spotify link"
        value={value}
        onChange={(event) => {
          const text = event.target.value
          setValue(text)
          clearTimeout(timer.current)
          if (spotifyLink(text)) go(text)
          else if (text.trim().length > 1) timer.current = setTimeout(() => go(text), 350)
        }}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            clearTimeout(timer.current)
            setValue('')
            input.current?.focus()
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </form>
  )
}
