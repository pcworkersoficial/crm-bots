const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const I = require('../src/informe');

process.env.COOKIE_SECURE = 'false';

// PNG de 1x1 inventado.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Datos inventados: dos empresas demo con un bot cada una; mensajes en el último mes cerrado.
function armar() {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo'), (2, 'Otra Demo')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Bot Demo', 'demo'), (2, 2, 'Bot Otro', 'otro')").run();
  const rg = I.rangoMes(I.mesCerrado());
  const s = (ms) => Math.floor(ms / 1000);
  const msg = (jid, ms, texto, fromMe = false) => ({ key: { remoteJid: jid, fromMe }, message: { conversation: texto }, messageTimestamp: s(ms) });
  const evolution = {
    estado: async () => ({ instance: { state: 'open' } }),
    chats: async () => [],
    mensajes: async () => ({ messages: { pages: 1, records: [] } }),
    mensajesTodos: async (inst, pagina) => ({ messages: { pages: 1, records: inst === 'demo' && pagina === 1 ? [
      msg('5491155550002@s.whatsapp.net', rg.desde + 86400000, '¿Cuánto sale?'),
      msg('5491155550002@s.whatsapp.net', rg.desde + 86400000 + 20000, 'Sale $10.000', true),
      msg('5491155550003@s.whatsapp.net', rg.desde + 2 * 86400000, '¿Abren el sábado?'),
    ] : [] } }),
    enviarTexto: async () => ({}),
  };
  const app = construir({ db, evolution, datos: null, logger: false, fetchFn: async () => { throw new Error('sin red'); } });
  return { db, app };
}
function usuario(db, { email, rol, empresa = null }) {
  db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, 0)')
    .run(empresa, email.split('@')[0], email, A.hashClave('clave-segura-123'), rol);
  return db.prepare('SELECT id FROM usuarios WHERE email = ?').get(email).id;
}
async function entrar(app, email) {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email, clave: 'clave-segura-123' } });
  assert.equal(r.statusCode, 200, r.body);
  return { cookie: `${A.COOKIE}=${r.cookies.find((x) => x.name === A.COOKIE).value}` };
}
const pedir = (app, s, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: s.cookie, 'x-crm': '1' } });

test('marca blanca: la carga el administrador general, la ve la gente de esa empresa y el logo sale como imagen', async () => {
  const { db, app } = armar();
  usuario(db, { email: 'super@example.com', rol: 'superadmin' });
  usuario(db, { email: 'agente@example.com', rol: 'agente', empresa: 1 });
  usuario(db, { email: 'otra@example.com', rol: 'admin', empresa: 2 });
  const sup = await entrar(app, 'super@example.com');
  const ag = await entrar(app, 'agente@example.com');
  const otra = await entrar(app, 'otra@example.com');

  assert.equal((await pedir(app, ag, 'GET', '/api/yo')).json().marca, null, 'sin marca cargada se ve como PC Workers');
  assert.equal((await pedir(app, otra, 'PUT', '/api/empresas/1/marca', { color: '#112233' })).statusCode, 403);
  assert.equal((await pedir(app, sup, 'PUT', '/api/empresas/1/marca', { color: 'rojo' })).statusCode, 400);
  assert.equal((await pedir(app, sup, 'PUT', '/api/empresas/1/marca', { logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).statusCode, 400);
  const r = await pedir(app, sup, 'PUT', '/api/empresas/1/marca', { nombre: 'Taller Demo SRL', color: '#112233', logo: PNG });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().marca.nombre, 'Taller Demo SRL');

  const yo = (await pedir(app, ag, 'GET', '/api/yo')).json();
  assert.equal(yo.marca.nombre, 'Taller Demo SRL');
  assert.equal(yo.marca.color, '#112233');
  assert.match(yo.marca.logo, /^\/api\/empresas\/1\/logo\?v=/);
  assert.equal((await pedir(app, sup, 'GET', '/api/yo')).json().marca, null, 'el administrador general ve el panel de PC Workers');
  assert.equal((await pedir(app, otra, 'GET', '/api/yo')).json().marca, null, 'otra empresa no ve esa marca');

  const logo = await pedir(app, ag, 'GET', yo.marca.logo);
  assert.equal(logo.statusCode, 200);
  assert.equal(logo.headers['content-type'], 'image/png');
  assert.equal(logo.rawPayload[1], 0x50);
  assert.equal((await pedir(app, otra, 'GET', '/api/empresas/1/logo')).statusCode, 404, 'una empresa no ve el logo de otra');
  assert.equal((await app.inject({ method: 'GET', url: '/api/empresas/1/logo' })).statusCode, 401, 'sin sesión no hay logo');

  const lista = (await pedir(app, sup, 'GET', '/api/empresas')).json();
  const e1 = lista.find((e) => e.id === 1);
  assert.equal(e1.marca_logo, undefined, 'la lista no trae el logo entero');
  assert.equal(e1.marca.nombre, 'Taller Demo SRL');

  assert.equal((await pedir(app, sup, 'PUT', '/api/empresas/1/marca', { nombre: '', color: '', logo: '' })).statusCode, 200);
  assert.equal((await pedir(app, ag, 'GET', '/api/yo')).json().marca, null, 'vacía vuelve a PC Workers');
  await app.close();
});

test('plan: topes de bots y usuarios activos; el administrador de la empresa ve lo que usa', async () => {
  const { db, app } = armar();
  usuario(db, { email: 'super@example.com', rol: 'superadmin' });
  usuario(db, { email: 'admin@example.com', rol: 'admin', empresa: 1 });
  const sup = await entrar(app, 'super@example.com');
  const adm = await entrar(app, 'admin@example.com');

  assert.equal((await pedir(app, adm, 'PUT', '/api/empresas/1/plan', { bots: 5 })).statusCode, 403);
  assert.equal((await pedir(app, sup, 'PUT', '/api/empresas/1/plan', { bots: 'muchos' })).statusCode, 400);
  const r = await pedir(app, sup, 'PUT', '/api/empresas/1/plan', { nombre: 'Bot + CRM', bots: 1, usuarios: 2, ia_mes: 50 });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().uso.bots, { usados: 1, tope: 1 });

  const bot = await pedir(app, sup, 'POST', '/api/bots', { nombre: 'Segundo', instancia: 'segundo', empresa_id: 1 });
  assert.equal(bot.statusCode, 409);
  assert.match(bot.json().error, /permite 1 bot/);
  assert.equal((await pedir(app, sup, 'POST', '/api/bots', { nombre: 'Otro más', instancia: 'otromas', empresa_id: 2 })).statusCode, 200, 'la otra empresa no tiene tope');

  const u1 = await pedir(app, adm, 'POST', '/api/usuarios', { nombre: 'Agente Uno', email: 'uno@example.com', rol: 'agente' });
  assert.equal(u1.statusCode, 200, u1.body);
  const u2 = await pedir(app, adm, 'POST', '/api/usuarios', { nombre: 'Agente Dos', email: 'dos@example.com', rol: 'agente' });
  assert.equal(u2.statusCode, 409, 'ya hay 2 activos: el admin y el agente uno');
  assert.match(u2.json().error, /permite 2 usuarios activos/);
  // Bloquear a uno libera el lugar; volver a activarlo con el cupo lleno no se puede.
  assert.equal((await pedir(app, adm, 'PATCH', '/api/usuarios/' + u1.json().id, { activo: false })).statusCode, 200);
  assert.equal((await pedir(app, adm, 'POST', '/api/usuarios', { nombre: 'Agente Dos', email: 'dos@example.com', rol: 'agente' })).statusCode, 200);
  assert.equal((await pedir(app, adm, 'PATCH', '/api/usuarios/' + u1.json().id, { activo: true })).statusCode, 409);

  const uso = (await pedir(app, adm, 'GET', '/api/plan')).json();
  assert.equal(uso.plan, 'Bot + CRM');
  assert.deepEqual(uso.usuarios, { usados: 2, tope: 2 });
  assert.deepEqual(uso.ia, { usados: 0, tope: 50, delPlan: true });
  assert.equal((await pedir(app, sup, 'GET', '/api/plan?empresa=2')).json().bots.tope, null);
  await app.close();
});

test('informe del mes: cada empresa ve el suyo con su marca; el mes en curso no se pide; rehacer es del administrador general', async () => {
  const { db, app } = armar();
  db.prepare("UPDATE empresas SET marca_nombre = 'Taller Demo SRL', marca_color = '#112233' WHERE id = 1").run();
  usuario(db, { email: 'super@example.com', rol: 'superadmin' });
  usuario(db, { email: 'agente@example.com', rol: 'agente', empresa: 1 });
  usuario(db, { email: 'otra@example.com', rol: 'agente', empresa: 2 });
  const ag = await entrar(app, 'agente@example.com');
  const otra = await entrar(app, 'otra@example.com');
  const sup = await entrar(app, 'super@example.com');
  const cerrado = I.mesCerrado();

  const r = await pedir(app, ag, 'GET', '/api/informe');
  assert.equal(r.statusCode, 200, r.body);
  const d = r.json();
  assert.deepEqual(d.empresas, [{ id: 1, nombre: 'Taller Demo' }]);
  assert.equal(d.mes, cerrado);
  assert.equal(d.informe.total, 2);
  assert.equal(d.informe.tiempos.contestadas, 1);
  assert.equal(d.informe.tiempos.medianaSeg, 20);
  assert.equal(d.informe.ia, 'sin-clave');
  assert.equal(d.marca.nombre, 'Taller Demo SRL');
  assert.equal(d.rehacer, false);

  assert.equal((await pedir(app, ag, 'GET', '/api/informe?empresa=2')).statusCode, 404, 'no ve el de otra empresa');
  assert.equal((await pedir(app, otra, 'GET', '/api/informe')).json().marca.nombre, 'Otra Demo', 'sin marca, el nombre de la empresa');
  assert.equal((await pedir(app, ag, 'GET', '/api/informe?mes=2999-01')).json().mes, cerrado, 'el mes en curso o futuro vuelve al último cerrado');
  const viejo = (await pedir(app, ag, 'GET', '/api/informe?mes=2020-01')).json();
  assert.equal(viejo.informe, null, 'un mes viejo sin informe guardado no se arma solo');

  assert.equal((await pedir(app, ag, 'POST', '/api/informe/rehacer', { empresa: 1, mes: cerrado })).statusCode, 403);
  assert.equal((await pedir(app, sup, 'POST', '/api/informe/rehacer', { empresa: 1, mes: I.mesMas(cerrado, 1) })).statusCode, 400);
  const re = await pedir(app, sup, 'POST', '/api/informe/rehacer', { empresa: 1, mes: cerrado });
  assert.equal(re.statusCode, 200, re.body);
  assert.equal(re.json().informe.por, 'super');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM informes_mensuales').get().n, 2, 'uno por empresa y mes');
  await app.close();
});
