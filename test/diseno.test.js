const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const leer = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

test('diseño: claro por defecto y oscuro a elección, guardado en el aparato', () => {
  const js = leer('app.js'), css = leer('app.css');
  assert.match(js, /localStorage\.getItem\('crm-tema'\) === 'oscuro'/);
  assert.match(js, /setAttribute\('data-tema', tema\)/);
  assert.match(js, /function crearBotonTema\(/);
  const nuevo = css.slice(css.indexOf('/* ---------- Diseño nuevo'));
  assert.match(nuevo, /:root\{color-scheme:light;/);
  assert.match(nuevo, /:root\[data-tema="oscuro"\]\{color-scheme:dark;/);
});

test('diseño: el color de marca se ajusta al tema y los botones eligen texto legible', () => {
  const js = leer('app.js');
  assert.match(js, /colorLegible\(m\.color, tema\)/);
  assert.match(js, /setProperty\('--sobre-acento'/);
});

test('diseño: barras rayadas sin estilos en línea (la CSP los bloquea)', () => {
  const js = leer('app.js'), css = leer('app.css');
  assert.match(js, /function rayas\(g\)/);
  assert.doesNotMatch(js, /setAttribute\('style'/);
  // Las reglas de color no pisan el relleno rayado.
  assert.match(css, /\.graf \.sal:not\(\.rayada\)/);
});

test('diseño: la app instalada toma los archivos nuevos', () => {
  assert.match(leer('sw.js'), /var VERSION = 'crm-pwa-4';/);
});
