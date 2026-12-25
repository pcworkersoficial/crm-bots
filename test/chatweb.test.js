const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const D = require('../src/datosbots');

process.env.COOKIE_SECURE = 'false';

test('mensajes de la memoria web: saca etiquetas internas y descarta lo que no es charla', () => {
  assert.deepEqual(D.normalizarMensajeWeb({ type: 'human', data: { content: ' Hola ' } }), { deMi: false, texto: 'Hola' });
  assert.deepEqual(
    D.normalizarMensajeWeb(JSON.stringify({ type: 'ai', data: { content: 'Gracias, Ana.\n[[DATOS|nombre=Ana|telefono=11 5555]]' } })),
    { deMi: true, texto: 'Gracias, Ana.' });
  assert.deepEqual(D.normalizarMensajeWeb({ type: 'ai', data: { content: 'Vea [https://x.com](https://x.com)' } }), { deMi: true, texto: 'Vea https://x.com' });
  assert.equal(D.normalizarMensajeWeb({ type: 'system', data: { content: 'x' } }), null);
  assert.equal(D.normalizarMensajeWeb('no es json'), null);
  assert.equal(D.normalizarMensajeWeb({ type: 'ai', data: { content: '[[DATOS|nombre=Ana]]' } }), null);
});

test('clave del chat web: solo minúsculas, números y _', () => {
  assert.ok(D.claveWebValida('lara'));
  assert.ok(!D.claveWebValida('lara; drop table x'));
  assert.ok(!D.claveWebValida(''));
});

test('charlas web: junta web_contactos con las charlas viejas de la memoria y no repite', async () => {
  const vistas = [];
  const consultar = async (sql, params) => {
    vistas.push({ sql, params });
    if (sql.includes('to_regclass($1) IS NOT NULL AS memoria')) return [{ memoria: true, contactos: true }];
    if (sql.includes('FROM web_contactos')) {
      return [{ session_id: 's1', nombre: 'Ana', telefono: '11 5555-1234', email: null, empresa: 'Vet Sur', localidad: 'Lanús',
        primer_mensaje: 'Hola', mensajes: 3, creado: '2026-12-18T18:00:00Z', actualizado: '2026-12-18T18:05:00Z' }];
    }
    if (sql.includes('GROUP BY session_id')) return [{ session_id: 's1', n: 6, ult: 9 }, { session_id: 'viejo', n: 4, ult: 3 }];
    return [];
  };
  const d = D.crear({ consultar });
  const l = await d.webCharlas('lara');
  assert.equal(l.length, 2);
  assert.equal(l[0].nombre, 'Ana');
  assert.equal(l[0].email, '');
  assert.equal(l[1].id, 'viejo');
  assert.equal(l[1].actualizado, null);
  assert.equal(l[1].mensajes, 2);
  assert.ok(vistas.some((v) => v.sql.includes('"lara_web_memory"')));
  assert.deepEqual(vistas.find((v) => v.sql.includes('FROM web_contactos')).params, ['lara']);
});

test('charlas web: sin tablas devuelve vacío', async () => {
  const d = D.crear({ consultar: async () => [{ memoria: false, contactos: false, ok: false }] });
  assert.deepEqual(await d.webCharlas('lara'), []);
  assert.deepEqual(await d.webMensajes('lara', 's1'), []);
});

function armar() {
  const db = abrir(':memory:');
  const evolution = { estado: async () => ({}), chats: async () => [] };
  const pedidas = [];
  const datos = {
    respuestas: async () => ({ total: 0, porDia: {}, telefonos: [] }),
    gestiones: async () => [],
    instanciaDe: async () => null,
    webCharlas: async (clave) => { pedidas.push(clave); return [{ id: 's1', nombre: 'Ana' }]; },
    webMensajes: async (clave, s) => { pedidas.push(clave + '/' + s); return [{ deMi: false, texto: 'Hola' }]; },
    cerrar: async () => {},
  };
  const app = construir({ db, evolution, datos, logger: false });
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Herlam'), (2, 'PC Workers')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia, chat_web) VALUES (1, 1, 'Lara', 'herlam', 'lara'), (2, 2, 'Mateo', 'pcworkers', NULL)").run();
  const usuario = (email, rol, empresa) => db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, 0)')
    .run(empresa, email.split('@')[0], email, A.hashClave('clave-segura-123'), rol);
  usuario('jp@x.com', 'superadmin', null);
  usuario('herlam@x.com', 'agente', 1);
  usuario('pcw@x.com', 'agente', 2);
  return { app, pedidas };
}
async function entrar(app, email) {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email, clave: 'clave-segura-123' } });
  return r.headers['set-cookie'].split(';')[0];
}
const ver = (app, cookie, url) => app.inject({ method: 'GET', url, headers: { cookie, 'x-crm': '1' } });

test('API chat web: la empresa ve sus charlas, otra empresa no, y un bot sin chat web da 404', async () => {
  const { app, pedidas } = armar();
  const herlam = await entrar(app, 'herlam@x.com');
  let r = await ver(app, herlam, '/api/bots/1/web');
  assert.equal(r.statusCode, 200);
  assert.equal(r.json()[0].nombre, 'Ana');
  r = await ver(app, herlam, '/api/bots/1/web/s1');
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().mensajes[0].texto, 'Hola');
  assert.deepEqual(pedidas, ['lara', 'lara/s1']);
  r = await ver(app, herlam, '/api/bots/1/web/' + encodeURIComponent('x y;'));
  assert.equal(r.statusCode, 400);

  const pcw = await entrar(app, 'pcw@x.com');
  assert.equal((await ver(app, pcw, '/api/bots/1/web')).statusCode, 404);
  assert.equal((await ver(app, pcw, '/api/bots/2/web')).statusCode, 404);

  const jp = await entrar(app, 'jp@x.com');
  const bots = (await ver(app, jp, '/api/bots')).json();
  assert.equal(bots.find((b) => b.id === 1).chat_web, 'lara');
  await app.close();
});

test('migración: los bots que se llaman Lara quedan con chat web', () => {
  const Database = require('better-sqlite3');
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const archivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-')), 'crm.db');
  // Base "vieja": todas las migraciones menos la última, con Lara ya cargada.
  const db1 = abrir(archivo);
  // La de chat_web es la número 6; después vienen web_contactados (7), la ficha del cliente (8), los números del equipo (9), el catálogo de la fábrica (10), el embudo (11), el resumen semanal (12), los seguimientos (13) la marca, el plan y el informe mensual (14) y el gasto de IA (15).
  db1.prepare('DELETE FROM migraciones WHERE n >= 6').run();
  db1.exec('DROP TABLE seguimientos; DROP TABLE alertas_calientes; DROP TABLE web_contactados; DROP TABLE contacto_etapas; DROP TABLE contacto_notas; DROP TABLE contacto_ia; DROP TABLE contactos; DROP TABLE copiloto_uso; DROP TABLE numeros_equipo; DROP TABLE resumenes_semanales; DROP TABLE informes_mensuales; DROP TABLE ia_uso; DROP TABLE ia_flujos; DROP TABLE ia_cursor');
  db1.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Herlam')").run();
  db1.prepare("INSERT INTO bots (empresa_id, nombre, instancia) VALUES (1, 'Lara', 'herlam'), (1, 'Otro', 'otro')").run();
  db1.exec(['marca_nombre', 'marca_color', 'marca_logo', 'plan_nombre', 'plan_bots', 'plan_usuarios', 'plan_ia_mes'].map((c) => 'ALTER TABLE empresas DROP COLUMN ' + c + ';').join(' '));
  db1.exec('ALTER TABLE bots DROP COLUMN chat_web; ALTER TABLE bots DROP COLUMN catalogo; ALTER TABLE bots DROP COLUMN catalogo_token; ALTER TABLE bots DROP COLUMN catalogo_actualizado');
  db1.close();
  const db2 = abrir(archivo);
  assert.deepEqual(db2.prepare('SELECT instancia, chat_web FROM bots ORDER BY instancia').all(),
    [{ instancia: 'herlam', chat_web: 'lara' }, { instancia: 'otro', chat_web: null }]);
  db2.close();
  void Database;
});

// ---------- Escribirle por WhatsApp o por correo a alguien del chat web ----------
const T = require('../src/telefonos');

test('teléfonos escritos a mano → número de WhatsApp', () => {
  const casos = {
    '11 5555-1234': '5491155551234', '011 15 5555-1234': '5491155551234', '+54 9 11 5555 1234': '5491155551234',
    '+54 11 5555 1234': '5491155551234', '0221 15 444-5555': '5492214445555', '0351 155 123456': '5493515123456',
    '+1 415 555 1234': '14155551234', '15 5555 1234': '', 'abc': '', '': '',
  };
  for (const [entrada, esperado] of Object.entries(casos)) assert.equal(T.telefonoWhatsApp(entrada), esperado, entrada);
});

function armarEnvios({ falla } = {}) {
  const db = abrir(':memory:');
  const enviados = [];
  const evolution = {
    estado: async () => ({}), chats: async () => [],
    enviarTexto: async (inst, numero, texto) => { if (falla) throw new Error(falla); enviados.push({ inst, numero, texto }); return {}; },
  };
  const datos = {
    respuestas: async () => ({ total: 0, porDia: {}, telefonos: [] }), gestiones: async () => [], instanciaDe: async () => null,
    webCharlas: async () => [{ id: 's1', nombre: 'Ana', telefono: '011 15 5555-1234', email: 'ana@x.com' }],
    webMensajes: async () => [], cerrar: async () => {},
  };
  const app = construir({ db, evolution, datos, logger: false });
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Herlam'), (2, 'PC Workers')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia, chat_web) VALUES (1, 1, 'Lara', 'herlam', 'lara')").run();
  const usuario = (email, rol, empresa) => db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, 0)')
    .run(empresa, email.split('@')[0], email, A.hashClave('clave-segura-123'), rol);
  usuario('herlam@x.com', 'agente', 1);
  usuario('pcw@x.com', 'agente', 2);
  return { app, db, enviados };
}
const mandar = (app, cookie, url, payload) => app.inject({ method: 'POST', url, payload, headers: { cookie, 'x-crm': '1' } });

test('API: escribirle por WhatsApp a una charla web manda, pausa al bot y queda anotado', async () => {
  const { app, db, enviados } = armarEnvios();
  const herlam = await entrar(app, 'herlam@x.com');
  let l = (await ver(app, herlam, '/api/bots/1/web')).json();
  assert.equal(l[0].whatsapp, '5491155551234');
  assert.equal(l[0].contactado, null);

  let r = await mandar(app, herlam, '/api/bots/1/web/s1/whatsapp', { numero: '549 11 5555-1234', texto: 'Hola Ana' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().jid, '5491155551234@s.whatsapp.net');
  assert.deepEqual(enviados, [{ inst: 'herlam', numero: '5491155551234', texto: 'Hola Ana' }]);
  assert.ok(db.prepare("SELECT 1 FROM bot_pausas WHERE instancia = 'herlam' AND numero = '5491155551234'").get(), 'el bot queda en pausa');
  l = (await ver(app, herlam, '/api/bots/1/web')).json();
  assert.equal(l[0].contactado.whatsapp.destino, '5491155551234');
  assert.equal(l[0].contactado.whatsapp.por, 'herlam');

  assert.equal((await mandar(app, herlam, '/api/bots/1/web/s1/whatsapp', { numero: '1234', texto: 'x' })).statusCode, 400);
  assert.equal((await mandar(app, herlam, '/api/bots/1/web/s1/whatsapp', { numero: '5491155551234', texto: '  ' })).statusCode, 400);
  const pcw = await entrar(app, 'pcw@x.com');
  assert.equal((await mandar(app, pcw, '/api/bots/1/web/s1/whatsapp', { numero: '5491155551234', texto: 'x' })).statusCode, 404);

  r = await mandar(app, herlam, '/api/bots/1/web/s1/correo', { email: 'ana@x.com' });
  assert.equal(r.statusCode, 200);
  l = (await ver(app, herlam, '/api/bots/1/web')).json();
  assert.equal(l[0].contactado.correo.destino, 'ana@x.com');
  assert.equal(enviados.length, 1);
  await app.close();
});

test('API: si el número no tiene WhatsApp lo dice claro y no anota nada', async () => {
  const { app, db } = armarEnvios({ falla: 'Evolution: el número no tiene WhatsApp' });
  const herlam = await entrar(app, 'herlam@x.com');
  const r = await mandar(app, herlam, '/api/bots/1/web/s1/whatsapp', { numero: '5491155551234', texto: 'Hola' });
  assert.equal(r.statusCode, 502);
  assert.match(r.json().error || r.json().mensaje || JSON.stringify(r.json()), /no tiene WhatsApp/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM web_contactados').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bot_pausas').get().n, 0);
  await app.close();
});
