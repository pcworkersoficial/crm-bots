const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const leer = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

test('celular: la página usa el ancho del teléfono y respeta el borde de abajo', () => {
  assert.match(leer('index.html'), /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/);
});

test('celular: menú abajo con "Más" y pestañas de arriba ocultas en pantallas chicas', () => {
  const js = leer('app.js'), css = leer('app.css');
  assert.match(js, /function barraAbajo\(\)/);
  assert.match(js, /app\.appendChild\(barraAbajo\(\)\)/);
  const celu = css.slice(css.indexOf('/* ---------- Celular'));
  assert.match(celu, /@media \(max-width:760px\)/);
  assert.match(celu, /\.top nav\.pestanas,\.top \.yo\{display:none\}/);
  assert.match(celu, /nav\.abajo\{display:flex;position:fixed/);
  assert.match(celu, /table\.apilada/);
  // En escritorio la barra de abajo y la hoja no se ven.
  assert.match(css, /\.top \.seccion,nav\.abajo,\.hoja-fondo\{display:none\}/);
});

test('celular: ninguna grilla pide columnas más anchas que la pantalla', () => {
  const css = leer('app.css');
  const fijas = css.match(/minmax\((2[2-9]\d|[3-9]\d\d)px,1fr\)/g) || [];
  assert.deepEqual(fijas, [], 'usar minmax(min(Npx,100%),1fr)');
});

test('celular: el contador de la agenda se actualiza también en la barra de abajo', () => {
  assert.match(leer('app.js'), /nav\.abajo button\[data-tab-celu="agenda"\]/);
});
