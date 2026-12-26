// Service worker del panel. Hace que se pueda instalar como app y muestra un aviso si no hay internet.
// Nunca guarda nada de /api ni páginas con datos: solo los archivos fijos del panel, y siempre
// intenta la red primero para que cada cambio del panel llegue al toque.
'use strict';
var VERSION = 'crm-pwa-3';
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

// Avisos push: charla nueva, mensaje en una charla en pausa o gestión derivada.
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { titulo: 'CRM PC Workers', cuerpo: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titulo || 'CRM PC Workers', {
    body: d.cuerpo || '',
    icon: '/iconos/icono-192.png',
    badge: '/iconos/insignia-96.png',
    tag: d.tag || undefined,
    renotify: Boolean(d.tag),
    data: { url: typeof d.url === 'string' && d.url.charAt(0) === '/' ? d.url : '/' },
  }));
});

// Al tocar el aviso: si el panel ya está abierto lo trae al frente en esa charla; si no, lo abre.
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var destino = new URL(e.notification.data && e.notification.data.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
    for (var i = 0; i < lista.length; i++) {
      var c = lista[i];
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        return c.focus().then(function (v) { return v.navigate ? v.navigate(destino) : v; });
      }
    }
    return self.clients.openWindow(destino);
  }));
});
