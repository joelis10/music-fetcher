// Keeps the app shell available so the installed app opens instantly and survives a dropped
// connection, plus a limited number of covers and photos. Other API responses are never cached here:
// library status must be live.
const CACHE = 'shell-v1'
const MAX_ASSETS = 40
const IMAGES = 'images-v1'
const MAX_IMAGES = 500 // Roughly 15 MB.

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add('/')).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE && n !== IMAGES).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin) return
  if (url.pathname.startsWith('/api/cover/') || url.pathname === '/api/artist-image') {
    event.respondWith(imageFirst(event))
    return
  }
  if (url.pathname.startsWith('/api')) return

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Every route serves the same page. Skip errors and login redirects from a reverse proxy.
          if (response.ok && !response.redirected) {
            const copy = response.clone()
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put('/', copy)))
          }
          return response
        })
        .catch(() => caches.match('/')),
    )
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request))
  }
})

self.addEventListener('push', (event) => {
  // Something has to be shown for every push, or browsers take the permission away.
  let notice = {}
  try {
    notice = event.data.json()
  } catch {}
  event.waitUntil(
    coverIcon(notice.cover).then((icon) =>
      self.registration.showNotification(notice.title ?? 'Music Fetcher', {
        body: notice.body,
        tag: notice.tag,
        renotify: Boolean(notice.tag), // Make a sound for a replacement too: it's news.
        icon: icon ?? '/icon-192.png',
        badge: '/badge-96.png',
        data: { url: notice.url ?? '/activity' },
      }),
    ),
  )
})

/** The cover itself rather than its address, so a missing or slow one can be swapped for the app's icon. */
async function coverIcon(path) {
  if (!path) return
  try {
    const response = await fetch(path, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) return
    const bytes = new Uint8Array(await response.arrayBuffer())
    let text = ''
    for (const byte of bytes) text += String.fromCharCode(byte)
    return `data:${response.headers.get('content-type')};base64,${btoa(text)}`
  } catch {} // Offline or too slow.
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { url } = event.notification.data
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (!open) return self.clients.openWindow(url)
      // The page goes there itself, which is quicker than loading the app again.
      open.postMessage({ goTo: url })
      await open.focus()
    })(),
  )
})

// Browsers may replace a subscription at any time.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription?.options
      const subscription = event.newSubscription ?? (options && (await self.registration.pushManager.subscribe(options)))
      if (!subscription) return
      await fetch('/api/notifications', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(subscription),
      })
    })(),
  )
})

async function cacheFirst(request) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(request)
  if (hit) return hit
  const response = await fetch(request)
  if (response.ok) {
    await cache.put(request, response.clone())
    const assets = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/'))
    await Promise.all(assets.slice(0, -MAX_ASSETS).map((old) => cache.delete(old)))
  }
  return response
}

async function imageFirst(event) {
  const cache = await caches.open(IMAGES)
  const hit = await cache.match(event.request)
  if (hit) return hit
  // no-store keeps the browser's own cache from holding a second copy.
  const response = await fetch(event.request, { cache: 'no-store' })
  if (response.ok) {
    const copy = response.clone()
    event.waitUntil(
      cache
        .put(event.request, copy)
        .then(() => cache.keys())
        .then((keys) => Promise.all(keys.slice(0, -MAX_IMAGES).map((old) => cache.delete(old))))
        .catch(() => {}), // Out of space: the image still shows, it just isn't kept.
    )
  }
  return response
}
