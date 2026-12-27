/* Service worker: guarda la app en el celular para que abra al instante, con o sin internet.
 *
 * Estrategia ("primero lo guardado"):
 *  - Los archivos de la app se sirven SIEMPRE desde la copia guardada en el celular. Así abre al
 *    instante aunque no haya señal o la señal sea tan mala que nada carga.
 *  - Cada vez que se abre la app con internet, en segundo plano se revisa si en el servidor hay
 *    archivos distintos. Si los hay, se descargan TODOS y solo entonces se reemplaza la copia:
 *    nunca se mezclan archivos de dos versiones. La versión nueva se ve la siguiente vez que se abre.
 *  - Las llamadas a Supabase NO pasan por aquí: siempre van directo a la red.
 *
 * VERSION solo da nombre a la copia guardada. No hace falta cambiarla al modificar archivos;
 * cambiarla obliga a todos los celulares a descargar todo desde cero.
 * Si agregas un archivo a la app, súmalo a LOCALES. */
var VERSION = 'caja-v6.1';
var LOCALES = [
  './', 'index.html', 'styles.css', 'app.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'analisis.html', 'analisis.css', 'analisis.js'
];
var LIBRERIA = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';
var REVISAR_CADA_MS = 5 * 60 * 1000;     // como máximo una revisión de versión nueva cada 5 minutos
var ultimaRevision = 0;

// modo 'reload': ignora la caché HTTP del navegador · 'no-cache': pregunta al servidor si cambió (barato: 304)
function descargar(url, modo) {
  return fetch(new Request(url, { cache: modo })).then(function (r) {
    if (!r.ok) throw new Error(url + ': ' + r.status);
    return r;
  });
}

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    var propios = LOCALES.map(function (u) {
      return descargar(u, 'reload').then(function (r) { return c.put(u, r); });
    });
    // la librería del escáner viene de otro sitio: si falla ahora, se guarda la primera vez que se use
    var libreria = fetch(new Request(LIBRERIA, { mode: 'cors' }))
      .then(function (r) { if (r.ok) return c.put(LIBRERIA, r); })
      .catch(function () { });
    return Promise.all(propios.concat([libreria]));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (nombres) {
    return Promise.all(nombres.filter(function (n) { return n !== VERSION; })
      .map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

// Revisa si el servidor tiene archivos distintos; si sí, reemplaza la copia guardada completa.
function revisarActualizacion(forzar) {
  if (!forzar && Date.now() - ultimaRevision < REVISAR_CADA_MS) return Promise.resolve(false);
  ultimaRevision = Date.now();
  return Promise.all(LOCALES.map(function (u) { return descargar(u, 'no-cache'); }))
    .then(function (nuevas) {
      return caches.open(VERSION).then(function (c) {
        return Promise.all(LOCALES.map(function (u, i) {
          return Promise.all([
            nuevas[i].clone().text(),
            c.match(u).then(function (m) { return m ? m.text() : null; })
          ]);
        })).then(function (pares) {
          var cambio = pares.some(function (p) { return p[0] !== p[1]; });
          if (!cambio) return false;
          return Promise.all(LOCALES.map(function (u, i) { return c.put(u, nuevas[i]); }))
            .then(function () { return true; });
        });
      });
    })
    .catch(function () { return false; });   // sin red o señal mala: se intenta la próxima vez
}

// La página puede pedir una revisión inmediata (por ejemplo, desde las pruebas automáticas)
self.addEventListener('message', function (e) {
  if (e.data !== 'revisar-actualizacion') return;
  var p = revisarActualizacion(true).then(function (cambio) {
    if (e.source) e.source.postMessage({ tipo: 'revision', cambio: cambio });
  });
  if (e.waitUntil) e.waitUntil(p);
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  if (req.url === LIBRERIA) {
    e.respondWith(caches.match(req).then(function (r) {
      return r || fetch(req).then(function (resp) {
        var copia = resp.clone();
        caches.open(VERSION).then(function (c) { c.put(req, copia); });
        return resp;
      });
    }));
    return;
  }

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // Supabase y demás: directo a la red
  if (/^\/(__|rest\/)/.test(url.pathname)) return;           // API y rutas del servidor de prueba

  // al abrir la app, revisar en segundo plano si hay una versión nueva
  if (req.mode === 'navigate') {
    try { e.waitUntil(revisarActualizacion(false)); } catch (err) { revisarActualizacion(false); }
  }

  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (r) {
    if (r) return r;
    return fetch(req).then(function (resp) {
      if (resp && resp.ok) {
        var copia = resp.clone();
        caches.open(VERSION).then(function (c) { c.put(req, copia); });
      }
      return resp;
    }).catch(function () {
      return req.mode === 'navigate'
        ? caches.match('index.html').then(function (i) { return i || Response.error(); })
        : Response.error();
    });
  }));
});
