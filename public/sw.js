// Service worker del panel. Hace que se pueda instalar como app y muestra un aviso si no hay internet.
// Nunca guarda nada de /api ni páginas con datos: solo los archivos fijos del panel, y siempre
// intenta la red primero para que cada cambio del panel llegue al toque.
'use strict';
var VERSION = 'crm-pwa-1';
var BASICOS = ['/offline.html', '/app.css', '/iconos/icono-192.png'];
var FIJOS = /^\/(app\.css|app\.js|offline\.html|manifest\.webmanifest|iconos\/[\w.-]+\.png)$/;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(BASICOS); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.indexOf('/api/') === 0) return;

  // Páginas: siempre de la red; si no hay internet, la pantalla de "Sin conexión".
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(function () { return caches.match('/offline.html'); }));
    return;
  }
  // Archivos fijos del panel: red primero, copia guardada solo si no hay internet.
  if (FIJOS.test(url.pathname)) {
    e.respondWith(fetch(req).then(function (r) {
      if (r.ok && r.type === 'basic') {
        var copia = r.clone();
        caches.open(VERSION).then(function (c) { c.put(req, copia); });
      }
      return r;
    }).catch(function () {
      return caches.match(req).then(function (r) { return r || Response.error(); });
    }));
  }
});
