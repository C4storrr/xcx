/* Service worker: guarda la app en el celular para que abra aunque no haya internet.
 * Las llamadas a Supabase NO pasan por aquí (siempre van a la red).
 * Si cambias algún archivo de la app, sube el número de VERSION. */
var VERSION = 'caja-v5';
var ARCHIVOS = [
  './', 'index.html', 'styles.css', 'app.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png', 'analisis.html', 'analisis.css', 'analisis.js',
  'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    // se agregan uno por uno para que un archivo que falle no impida instalar el resto
    return Promise.all(ARCHIVOS.map(function (url) {
      return c.add(new Request(url, { mode: url.indexOf('http') === 0 ? 'cors' : 'same-origin' }))
        .catch(function () { });
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (nombres) {
    return Promise.all(nombres.filter(function (n) { return n !== VERSION; })
      .map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = req.url;
  var propio = url.indexOf(self.location.origin) === 0;
  var libreria = url.indexOf('https://cdn.jsdelivr.net/npm/html5-qrcode') === 0;
  if (!propio && !libreria) return;           // Supabase y demás: directo a la red

  if (libreria) {
    // la librería no cambia: primero caché
    e.respondWith(caches.match(req).then(function (r) {
      return r || fetch(req).then(function (resp) {
        var copia = resp.clone();
        caches.open(VERSION).then(function (c) { c.put(req, copia); });
        return resp;
      });
    }));
    return;
  }

  // archivos de la app: primero red (para recibir actualizaciones), si falla, caché
  e.respondWith(fetch(req).then(function (resp) {
    if (resp && resp.ok) {
      var copia = resp.clone();
      caches.open(VERSION).then(function (c) { c.put(req, copia); });
    }
    return resp;
  }).catch(function () {
    return caches.match(req).then(function (r) { return r || caches.match('index.html'); });
  }));
});
