// เก็บไฟล์แอปไว้ใช้ออฟไลน์ (เปลี่ยนเลขเวอร์ชันทุกครั้งที่แก้ไฟล์)
const CACHE = 'watshop-kline-v10';
const FILES = ['./', 'index.html', 'style.css', 'js/app.js', 'js/ftdi.js', 'js/kline.js', 'js/lib.js', 'js/tune-shim.js', 'tune/index.html', 'tune/tune.js', 'tune/tune2.js', 'tune/tune3.js', 'tune/tune4.js', 'tune/tune5.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// ออนไลน์: เอาไฟล์ใหม่ก่อน / ออฟไลน์: ใช้ไฟล์ในเครื่อง
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request)));
});
