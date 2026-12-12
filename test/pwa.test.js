const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');

process.env.COOKIE_SECURE = 'false';

function armar() {
  const evolution = { estado: async () => ({}), chats: async () => [] };
  return construir({ db: abrir(':memory:'), evolution, logger: false, datos: null });
}

test('el manifiesto se sirve como manifest+json, sin caché, con nombre, colores e íconos que existen', async () => {
  const app = armar();
  const r = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /^application\/manifest\+json/);
  assert.equal(r.headers['cache-control'], 'no-cache');
  const m = JSON.parse(r.body);
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.ok(m.name && m.short_name && m.theme_color && m.background_color);
  const tam = m.icons.map((i) => i.sizes + ':' + (i.purpose || 'any'));
  for (const t of ['192x192:any', '512x512:any', '192x192:maskable', '512x512:maskable']) assert.ok(tam.includes(t), t);
  for (const i of m.icons) {
    const ri = await app.inject({ method: 'GET', url: i.src });
    assert.equal(ri.statusCode, 200, i.src);
    assert.equal(ri.headers['content-type'], 'image/png');
    // Ancho y alto del PNG (bytes 16-23) = lo que dice el manifiesto.
    const [w, h] = i.sizes.split('x').map(Number);
    assert.equal(ri.rawPayload.readUInt32BE(16), w);
    assert.equal(ri.rawPayload.readUInt32BE(20), h);
  }
  await app.close();
});

test('el service worker se sirve como JS sin caché y el CSP permite worker y manifiesto propios', async () => {
  const app = armar();
  const r = await app.inject({ method: 'GET', url: '/sw.js' });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /javascript/);
  assert.equal(r.headers['cache-control'], 'no-cache');
  const csp = r.headers['content-security-policy'];
  assert.match(csp, /worker-src 'self'/);
  assert.match(csp, /manifest-src 'self'/);
  for (const u of ['/offline.html', '/iconos/apple-touch-icon.png', '/iconos/favicon-32.png']) {
    assert.equal((await app.inject({ method: 'GET', url: u })).statusCode, 200, u);
  }
  await app.close();
});

test('la página enlaza manifiesto, ícono de iPhone y color de la barra', async () => {
  const app = armar();
  const r = await app.inject({ method: 'GET', url: '/' });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(r.body, /rel="apple-touch-icon"/);
  assert.match(r.body, /name="theme-color"/);
  await app.close();
});

test('el service worker nunca guarda /api ni páginas', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.match(sw, /indexOf\('\/api\/'\) === 0\) return/);
  // Lo único que se guarda es lo que matchea FIJOS: ninguna ruta de la API ni la página principal.
  const FIJOS = new RegExp(sw.match(/var FIJOS = \/(.+)\/;/)[1]);
  for (const u of ['/api/yo', '/api/bots/1/chats', '/', '/index.html', '/salud']) assert.equal(FIJOS.test(u), false, u);
  for (const u of ['/app.js', '/app.css', '/offline.html', '/iconos/icono-192.png']) assert.equal(FIJOS.test(u), true, u);
});
