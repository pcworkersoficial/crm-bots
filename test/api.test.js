const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const evo = require('../src/evolution');

process.env.COOKIE_SECURE = 'false';

function armar() {
  const db = abrir(':memory:');
  const enviados = [];
  const evolution = {
    estado: async () => ({ instance: { state: 'open' } }),
    chats: async () => [
      { remoteJid: '5491111111111@s.whatsapp.net', pushName: 'Ana', lastMessage: { key: { fromMe: false }, message: { conversation: 'hola' }, messageTimestamp: 200 } },
      { remoteJid: '1203630@g.us', pushName: 'Grupo' },
      { remoteJid: '5491122222222@s.whatsapp.net', pushName: 'Beto', lastMessage: { key: { fromMe: true }, message: { extendedTextMessage: { text: 'listo' } }, messageTimestamp: 300 } },
    ],
    mensajes: async () => ({ messages: { pages: 1, records: [
      { key: { id: 'b', fromMe: true }, message: { conversation: 'respuesta' }, messageTimestamp: 20 },
      { key: { id: 'a', fromMe: false }, message: { conversation: 'pregunta' }, messageTimestamp: 10 },
    ] } }),
    mensajesTodos: async () => ({ messages: { pages: 1, records: [] } }),
    enviarTexto: async (inst, numero, texto) => { enviados.push({ inst, numero, texto }); return {}; },
  };
  const app = construir({ db, evolution, logger: false });
  return { db, app, enviados };
}

function crearUsuario(db, { email, rol, empresa = null, cambiar = 0, clave = 'clave-segura-123' }) {
  db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, ?)')
    .run(empresa, email.split('@')[0], email, A.hashClave(clave), rol, cambiar);
}

async function entrar(app, email, clave = 'clave-segura-123') {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email, clave } });
  assert.equal(r.statusCode, 200, r.body);
  const c = r.cookies.find((x) => x.name === A.COOKIE);
  return { cookie: `${A.COOKIE}=${c.value}` };
}
const pedir = (app, s, method, url, payload) =>
  app.inject({ method, url, payload, headers: { cookie: s.cookie, 'x-crm': '1' } });

test('contraseñas: hash y verificación', () => {
  const h = A.hashClave('una-clave-larga');
  assert.ok(A.verificarClave('una-clave-larga', h));
  assert.ok(!A.verificarClave('otra', h));
  assert.ok(!A.verificarClave('x', 'basura'));
});

test('login, sesión y cierre', async () => {
  const { db, app } = armar();
  crearUsuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const mal = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email: 'jp@x.com', clave: 'mal' } });
  assert.equal(mal.statusCode, 401);
  const s = await entrar(app, 'JP@x.com');
  const yo = await pedir(app, s, 'GET', '/api/yo');
  assert.equal(yo.json().rol, 'superadmin');
  await pedir(app, s, 'POST', '/api/logout');
  assert.equal((await pedir(app, s, 'GET', '/api/yo')).statusCode, 401);
});

test('sin el encabezado X-CRM no se puede cambiar nada', async () => {
  const { app } = armar();
  const r = await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'a', clave: 'b' } });
  assert.equal(r.statusCode, 403);
});

test('primero obliga a cambiar la contraseña temporal', async () => {
  const { db, app } = armar();
  crearUsuario(db, { email: 'nuevo@x.com', rol: 'superadmin', cambiar: 1 });
  const s = await entrar(app, 'nuevo@x.com');
  assert.equal((await pedir(app, s, 'GET', '/api/bots')).statusCode, 403);
  const corta = await pedir(app, s, 'POST', '/api/cambiar-clave', { actual: 'clave-segura-123', nueva: 'corta' });
  assert.equal(corta.statusCode, 400);
  const ok = await pedir(app, s, 'POST', '/api/cambiar-clave', { actual: 'clave-segura-123', nueva: 'otra-clave-larga' });
  assert.equal(ok.statusCode, 200);
  assert.equal((await pedir(app, s, 'GET', '/api/bots')).statusCode, 200);
});

test('cada empresa ve solo sus bots y sus charlas', async () => {
  const { db, app, enviados } = armar();
  crearUsuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const su = await entrar(app, 'jp@x.com');
  const e1 = (await pedir(app, su, 'POST', '/api/empresas', { nombre: 'PC Workers' })).json().id;
  const e2 = (await pedir(app, su, 'POST', '/api/empresas', { nombre: 'Herlam' })).json().id;
  const b1 = (await pedir(app, su, 'POST', '/api/bots', { nombre: 'Mateo', instancia: 'pcworkers', empresa_id: e1 })).json().id;
  const b2 = (await pedir(app, su, 'POST', '/api/bots', { nombre: 'Lara', instancia: 'herlam', empresa_id: e2 })).json().id;
  assert.equal((await pedir(app, su, 'POST', '/api/bots', { nombre: 'X', instancia: 'con espacio', empresa_id: e1 })).statusCode, 400);

  const nu = (await pedir(app, su, 'POST', '/api/usuarios', { nombre: 'Andrea', email: 'andrea@herlam.com', rol: 'agente', empresa_id: e2 })).json();
  assert.ok(nu.claveTemporal.length >= 12);
  db.prepare('UPDATE usuarios SET debe_cambiar_clave = 0 WHERE id = ?').run(nu.id);
  const ag = await entrar(app, 'andrea@herlam.com', nu.claveTemporal);

  const bots = (await pedir(app, ag, 'GET', '/api/bots')).json();
  assert.deepEqual(bots.map((b) => b.nombre), ['Lara']);
  assert.equal((await pedir(app, ag, 'GET', `/api/bots/${b1}/chats`)).statusCode, 404);
  assert.equal((await pedir(app, ag, 'GET', '/api/empresas')).statusCode, 403);
  assert.equal((await pedir(app, ag, 'GET', '/api/usuarios')).statusCode, 403);

  const chats = (await pedir(app, ag, 'GET', `/api/bots/${b2}/chats`)).json();
  assert.deepEqual(chats.map((c) => c.nombre), ['Beto', 'Ana']); // sin grupos, más nuevo primero
  const m = (await pedir(app, ag, 'GET', `/api/bots/${b2}/chats/${encodeURIComponent(chats[1].jid)}/mensajes`)).json();
  assert.deepEqual(m.mensajes.map((x) => x.texto), ['pregunta', 'respuesta']);

  const env = await pedir(app, ag, 'POST', `/api/bots/${b2}/chats/${encodeURIComponent(chats[1].jid)}/enviar`, { texto: 'Hola Ana' });
  assert.equal(env.statusCode, 200);
  assert.deepEqual(enviados, [{ inst: 'herlam', numero: '5491111111111', texto: 'Hola Ana' }]);
  assert.equal((await pedir(app, ag, 'POST', `/api/bots/${b2}/chats/x/enviar`, { texto: 'a' })).statusCode, 400);

  const res = (await pedir(app, ag, 'GET', '/api/resumen')).json();
  assert.deepEqual(res.map((b) => b.nombre), ['Lara']);
  assert.equal(res[0].estado, 'open');
  const resSu = (await pedir(app, su, 'GET', '/api/resumen?recargar=1')).json();
  assert.deepEqual(resSu.map((b) => b.nombre).sort(), ['Lara', 'Mateo']);
});

test('un admin de empresa no toca usuarios de otra', async () => {
  const { db, app } = armar();
  db.prepare("INSERT INTO empresas (nombre) VALUES ('A'), ('B')").run();
  crearUsuario(db, { email: 'adm@a.com', rol: 'admin', empresa: 1 });
  crearUsuario(db, { email: 'otro@b.com', rol: 'agente', empresa: 2 });
  const s = await entrar(app, 'adm@a.com');
  const lista = (await pedir(app, s, 'GET', '/api/usuarios')).json();
  assert.deepEqual(lista.map((u) => u.email), ['adm@a.com']);
  const otro = db.prepare("SELECT id FROM usuarios WHERE email = 'otro@b.com'").get().id;
  assert.equal((await pedir(app, s, 'PATCH', `/api/usuarios/${otro}`, { activo: false })).statusCode, 404);
  const creado = (await pedir(app, s, 'POST', '/api/usuarios', { nombre: 'C', email: 'c@a.com', empresa_id: 2 })).json();
  assert.equal(db.prepare('SELECT empresa_id FROM usuarios WHERE id = ?').get(creado.id).empresa_id, 1);
});

test('normaliza mensajes de varias formas', () => {
  assert.equal(evo.textoDeMensaje({ message: { audioMessage: {} } }), '🎤 Audio');
  assert.deepEqual(evo.normalizarMensajes([]).mensajes, []);
});

test('pausa del bot por charla: manual, automática al responder y consulta de n8n', async () => {
  process.env.INTERNO_TOKEN = 'token-interno-de-prueba-123';
  const { db, app, enviados } = armar();
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'PCW'), (2, 'Otra')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Mateo', 'pcworkers'), (2, 2, 'Lara', 'herlam')").run();
  crearUsuario(db, { email: 'ag@x.com', rol: 'agente', empresa: 1 });
  const s = await entrar(app, 'ag@x.com');
  const jid = encodeURIComponent('5491111111111@s.whatsapp.net');
  const consultar = (headers = {}) => app.inject({ method: 'GET',
    url: '/interno/pausa?instancia=pcworkers&jid=5491111111111@s.whatsapp.net',
    headers: { 'x-token': 'token-interno-de-prueba-123', ...headers } });

  assert.equal((await consultar()).json().pausado, false);
  assert.equal((await consultar({ 'x-token': 'otro' })).statusCode, 403);
  assert.equal((await consultar({ 'x-forwarded-for': '1.2.3.4' })).statusCode, 403);

  assert.equal((await pedir(app, s, 'POST', `/api/bots/1/chats/${jid}/pausa`, { minutos: 7 })).statusCode, 400);
  assert.equal((await pedir(app, s, 'POST', `/api/bots/2/chats/${jid}/pausa`, { minutos: 30 })).statusCode, 404);
  const p = await pedir(app, s, 'POST', `/api/bots/1/chats/${jid}/pausa`, { minutos: 0 });
  assert.equal(p.json().pausa.hasta, null);
  const q = (await consultar()).json();
  assert.equal(q.pausado, true);
  // El mismo número con @lid también queda pausado.
  const lid = await app.inject({ method: 'GET', url: '/interno/pausa?instancia=pcworkers&jid=5491111111111@lid',
    headers: { 'x-token': 'token-interno-de-prueba-123' } });
  assert.equal(lid.json().pausado, true);

  const chats = (await pedir(app, s, 'GET', '/api/bots/1/chats')).json();
  assert.ok(chats.find((c) => c.numero === '5491111111111').pausa);
  assert.equal(chats.find((c) => c.numero === '5491122222222').pausa, null);

  // Responder desde el panel no acorta una pausa indefinida.
  const r = await pedir(app, s, 'POST', `/api/bots/1/chats/${jid}/enviar`, { texto: 'hola, te atiendo yo' });
  assert.equal(r.json().pausa.hasta, null);
  assert.equal(enviados.length, 1);

  await pedir(app, s, 'DELETE', `/api/bots/1/chats/${jid}/pausa`);
  assert.equal((await consultar()).json().pausado, false);

  // Responder sin pausa previa pausa el bot un rato.
  const r2 = await pedir(app, s, 'POST', `/api/bots/1/chats/${jid}/enviar`, { texto: 'otra' });
  assert.ok(r2.json().pausa.hasta);
  assert.equal((await consultar()).json().pausado, true);
});
