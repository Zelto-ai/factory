const cachePrefix = 'factory-offline-'
// Change this version when offline.html changes so existing installs refresh it.
const cacheName = `${cachePrefix}v1`
const offlinePage = '/offline.html'

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.add(new Request(offlinePage, { cache: 'no-store', credentials: 'omit' }))),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      const oldCaches = keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName)
      await Promise.all(oldCaches.map((key) => caches.delete(key)))
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.mode !== 'navigate' || request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname !== '/') return

  event.respondWith(
    fetch(request).catch(async () => (await caches.match(offlinePage, { cacheName })) ?? Response.error()),
  )
})
