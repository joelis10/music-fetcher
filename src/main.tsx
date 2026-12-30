import '@fontsource-variable/bricolage-grotesque'
import './styles.css'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router'
import { resumeNotifications } from './notifications.ts'
import { endOpening } from './seen.ts'
import { applyTheme, savedTheme } from './theme.ts'
import { persistOptions, queryClient } from './api.ts'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { Icon, type IconName } from './components/Icon.tsx'
import { Gate } from './components/Gate.tsx'
import { Logo } from './components/Logo.tsx'
import { stopPreview } from './components/Preview.tsx'
import { SearchBar } from './components/SearchBar.tsx'
import { Toaster } from './components/Toast.tsx'
import { Activity } from './pages/Activity.tsx'
import { Album } from './pages/Album.tsx'
import { Artist } from './pages/Artist.tsx'
import { Discover, Genre } from './pages/Discover.tsx'
import { Open } from './pages/Open.tsx'
import { Search } from './pages/Search.tsx'
import { Settings } from './pages/Settings.tsx'

const nav: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Discover', icon: 'discover' },
  { to: '/activity', label: 'Activity', icon: 'activity' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
]

const Crashed = () => (
  <div className="problem">
    <p>This page couldn’t be shown.</p>
    <button
      className="button quiet"
      onClick={() => {
        // The copy saved on this device may be what's broken.
        void persistOptions.persister.removeClient()
        location.reload()
      }}
    >
      Reload
    </button>
  </div>
)

function App({ username }: { username: string }) {
  const { pathname } = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
    stopPreview()
    return endOpening
  }, [pathname])
  const navigate = useNavigate()
  useEffect(() => {
    void resumeNotifications().catch(() => {}) // Settings shows whether they're on.
    // From public/sw.js, when a notification is tapped.
    const go = ({ data }: MessageEvent) => data?.goTo && navigate(data.goTo)
    navigator.serviceWorker?.addEventListener('message', go)
    return () => navigator.serviceWorker?.removeEventListener('message', go)
  }, [])
  return (
    <>
      <header className="top">
        <Link to="/" className="brand" aria-label="Music Fetcher, home">
          <Logo />
          <span>Music Fetcher</span>
        </Link>
        <SearchBar />
        <nav>
          {nav.map(({ to, label, icon }) => (
            <NavLink key={to} to={to} end>
              <Icon name={icon} />
              {label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main>
        <ErrorBoundary key={pathname} fallback={<Crashed />}>
          <Routes>
            <Route index element={<Discover />} />
            <Route path="search" element={<Search />} />
            <Route path="genre/:tag" element={<Genre />} />
            <Route path="artist/:mbid" element={<Artist />} />
            <Route path="album/:mbid" element={<Album />} />
            <Route path="activity" element={<Activity />} />
            <Route path="settings" element={<Settings username={username} />} />
            <Route path="open" element={<Open />} />
            <Route
              path="*"
              element={
                <div className="empty">
                  <h1>Page not found</h1>
                  <Link to="/">Go to Discover</Link>
                </div>
              }
            />
          </Routes>
        </ErrorBoundary>
      </main>
      <Toaster />
    </>
  )
}

applyTheme(savedTheme())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gate>
      {(username) => (
        // Inside the gate, because this brings back pages saved on the device.
        <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
          <BrowserRouter>
            <App username={username} />
          </BrowserRouter>
        </PersistQueryClientProvider>
      )}
    </Gate>
  </StrictMode>,
)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {}) // Needs HTTPS; the app works without it.
}
