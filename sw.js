// Keeps a copy of the app so it opens without internet; fetches the newest one when online.
const NAME = 'coin-editor';
const FILES = ['./', 'index.html', 'edit.js', 'app.webmanifest', 'icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then(res => {
    const copy = res.clone();
    if (res.ok) caches.open(NAME).then(c => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request)));
});
