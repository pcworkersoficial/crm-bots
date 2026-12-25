const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const M = require('../src/marca');

// PNG de 1x1 inventado.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('marca: valida color y logo (solo PNG, JPG o WEBP de verdad, nunca SVG)', () => {
  const ok = M.validarMarca({ nombre: '  Taller <b>Demo</b> ', color: '#1d7fe3', logo: PNG });
  assert.ok(ok.datos);
  assert.equal(ok.datos.nombre, 'Taller bDemo/b');
  assert.equal(ok.datos.color, '#1D7FE3');
  assert.match(ok.datos.logo, /^data:image\/png;base64,/);
  assert.match(M.validarMarca({ color: 'azul' }).error, /#RRGGBB/);
  assert.match(M.validarMarca({ logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }).error, /PNG, JPG o WEBP/);
  assert.match(M.validarMarca({ logo: 'data:image/png;base64,' + Buffer.from('no soy un png').toString('base64') }).error, /no es una imagen/);
  const grande = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(M.LOGO_MAX_BYTES)]);
  assert.match(M.validarMarca({ logo: 'data:image/png;base64,' + grande.toString('base64') }).error, /150 KB/);
  assert.deepEqual(M.validarMarca({ nombre: '', color: '' }), { datos: { nombre: null, color: null } }, 'sin logo: no lo toca');
  assert.equal(M.validarMarca({ logo: '' }).datos.logo, null, 'vacío: lo saca');
});

test('marca: se guarda, se arma la vista con el logo aparte y el logo se lee como imagen', () => {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo')").run();
  assert.equal(M.vista(db.prepare('SELECT * FROM empresas WHERE id = 1').get()), null, 'sin marca cargada');
  M.guardarMarca(db, 1, M.validarMarca({ color: '#112233', logo: PNG }).datos);
  const e = db.prepare('SELECT * FROM empresas WHERE id = 1').get();
  const v = M.vista(e);
  assert.equal(v.nombre, 'Taller Demo', 'sin nombre comercial usa el de la empresa');
  assert.equal(v.color, '#112233');
  assert.match(v.logo, /^\/api\/empresas\/1\/logo\?v=[0-9a-f]{10}$/);
  const l = M.logo(e);
  assert.equal(l.tipo, 'image/png');
  assert.equal(l.bytes[1], 0x50);
  M.guardarMarca(db, 1, M.validarMarca({ nombre: 'Demo' }).datos);
  assert.ok(db.prepare('SELECT marca_logo FROM empresas WHERE id = 1').get().marca_logo, 'cambiar el nombre no borra el logo');
});

test('plan: topes de bots, usuarios activos y análisis de IA', () => {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo')").run();
  db.prepare("INSERT INTO bots (empresa_id, nombre, instancia) VALUES (1, 'Bot Demo', 'demo')").run();
  db.prepare("INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, activo) VALUES (1, 'Uno', 'uno@example.com', 'x', 'admin', 1), (1, 'Dos', 'dos@example.com', 'x', 'agente', 0)").run();
  assert.match(M.validarPlan({ bots: '1.5' }).error, /bots/);
  assert.match(M.validarPlan({ usuarios: -1 }).error, /usuarios/);
  assert.equal(M.falta(db, 1, 'bots'), null, 'sin plan, sin tope');
  assert.equal(M.topeIa(db, 1, 500), 500, 'sin plan, el tope general');
  M.guardarPlan(db, 1, M.validarPlan({ nombre: 'Bot + CRM', bots: '1', usuarios: '1', ia_mes: '0' }).datos);
  assert.match(M.falta(db, 1, 'bots'), /permite 1 bot\./);
  assert.match(M.falta(db, 1, 'usuarios'), /permite 1 usuario activo/, 'el bloqueado no cuenta, pero el activo llena el cupo');
  assert.equal(M.topeIa(db, 1, 500), 0);
  const u = M.uso(db, 1, { iaUsados: 3, topeIaGeneral: 500 });
  assert.deepEqual(u, { empresaId: 1, plan: 'Bot + CRM', bots: { usados: 1, tope: 1 }, usuarios: { usados: 1, tope: 1 }, ia: { usados: 3, tope: 0, delPlan: true } });
  M.guardarPlan(db, 1, M.validarPlan({ bots: '', usuarios: '', ia_mes: '' }).datos);
  assert.equal(M.falta(db, 1, 'bots'), null);
  assert.equal(M.uso(db, 1, { topeIaGeneral: 500 }).ia.tope, 500);
});
