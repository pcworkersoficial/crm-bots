const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');

process.env.COOKIE_SECURE = 'false';

// Datos inventados: una empresa demo con un bot y un cliente por WhatsApp.
function armar() {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo'), (2, 'Otra Demo')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Bot Demo', 'demo'), (2, 2, 'Bot Otro', 'otro')").run();
  const enviados = [];
  const ts = Math.floor(Date.now() / 1000) - 5 * 3600;
  const evolution = {
    estado: async () => ({ instance: { state: 'open' } }),
    chats: async (inst) => (inst === 'demo'
      ? [{ remoteJid: '5491100000001@s.whatsapp.net', pushName: 'Cliente Uno', lastMessage: { key: { fromMe: false }, message: { conversation: '¿Me pasás el precio?' }, messageTimestamp: ts } }]
      : []),
    mensajes: async () => ({ messages: { pages: 1, records: [] } }),
    mensajesTodos: async () => ({ messages: { pages: 1, records: [] } }),
    enviarTexto: async (inst, numero, texto) => { enviados.push({ inst, numero, texto }); return {}; },
  };
  const app = construir({ db, evolution, datos: null, logger: false, fetchFn: async () => { throw new Error('sin red'); } });
  return { db, app, enviados };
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
const manana = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const ayer = () => new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);

test('seguimientos en la ficha: crear, ver, posponer, marcar hecho y borrar', async () => {
  const { db, app } = armar();
  const yo = usuario(db, { email: 'admin@example.com', rol: 'superadmin' });
  const s = await entrar(app, 'admin@example.com');
  const mal = await pedir(app, s, 'POST', '/api/clientes/1/1100000001/seguimientos', { texto: '', fecha: manana() });
  assert.equal(mal.statusCode, 400);
  const r = await pedir(app, s, 'POST', '/api/clientes/1/1100000001/seguimientos', { texto: 'Mandarle el presupuesto', fecha: manana(), hora: '10:00', asignado_id: yo });
  assert.equal(r.statusCode, 200, r.body);
  const id = r.json().id;
  const ficha = (await pedir(app, s, 'GET', '/api/clientes/1/1100000001')).json();
  assert.equal(ficha.seguimientos.length, 1);
  assert.equal(ficha.seguimientos[0].texto, 'Mandarle el presupuesto');
  assert.ok(ficha.asignables.some((u) => u.id === yo));
  const lista = (await pedir(app, s, 'GET', '/api/clientes')).json();
  assert.equal(lista.clientes.find((c) => c.tel === '1100000001').seguimiento.texto, 'Mandarle el presupuesto');

  assert.equal((await pedir(app, s, 'PATCH', '/api/seguimientos/' + id, { fecha: ayer(), hora: '09:00' })).statusCode, 200);
  assert.equal((await pedir(app, s, 'GET', '/api/yo')).json().agendaVencidos, 1);
  const ag = (await pedir(app, s, 'GET', '/api/agenda?empresa=1')).json();
  assert.equal(ag.vencidos.length, 1);
  assert.equal(ag.vencidos[0].contacto, '', 'la ficha no tiene nombre cargado');
  assert.equal((await pedir(app, s, 'PATCH', '/api/seguimientos/' + id, { hecho: 'si' })).statusCode, 400);
  const h = await pedir(app, s, 'PATCH', '/api/seguimientos/' + id, { hecho: true });
  assert.equal(h.statusCode, 200, h.body);
  assert.ok(h.json().seguimiento.hecho);
  assert.equal((await pedir(app, s, 'GET', '/api/yo')).json().agendaVencidos, 0);
  assert.equal((await pedir(app, s, 'DELETE', '/api/seguimientos/' + id)).statusCode, 200);
  assert.equal((await pedir(app, s, 'DELETE', '/api/seguimientos/' + id)).statusCode, 404);
});

test('seguimientos: un agente no toca los de otra empresa y sin la ficha habilitada no entra', async () => {
  const { db, app } = armar();
  const adm = usuario(db, { email: 'admin@example.com', rol: 'superadmin' });
  usuario(db, { email: 'otra@example.com', rol: 'agente', empresa: 2 });
  const s = await entrar(app, 'admin@example.com');
  const id = (await pedir(app, s, 'POST', '/api/clientes/1/1100000001/seguimientos', { texto: 'Llamarlo', fecha: manana(), asignado_id: adm })).json().id;
  const o = await entrar(app, 'otra@example.com');
  assert.equal((await pedir(app, o, 'GET', '/api/agenda')).statusCode, 403, 'sin CLIENTES_PARA_TODOS');
  process.env.CLIENTES_PARA_TODOS = '1';
  try {
    assert.equal((await pedir(app, o, 'PATCH', '/api/seguimientos/' + id, { hecho: true })).statusCode, 404);
    assert.equal((await pedir(app, o, 'DELETE', '/api/seguimientos/' + id)).statusCode, 404);
    assert.equal((await pedir(app, o, 'POST', '/api/clientes/1/1100000001/seguimientos', { texto: 'x', fecha: manana() })).statusCode, 404);
  } finally { delete process.env.CLIENTES_PARA_TODOS; }
});

test('ajustes del parte diario: solo el administrador general, valida y manda la prueba por el bot elegido', async () => {
  const { db, app, enviados } = armar();
  usuario(db, { email: 'admin@example.com', rol: 'superadmin' });
  usuario(db, { email: 'jefe@example.com', rol: 'admin', empresa: 1 });
  const j = await entrar(app, 'jefe@example.com');
  assert.equal((await pedir(app, j, 'GET', '/api/ajustes/seguimientos')).statusCode, 403);
  const s = await entrar(app, 'admin@example.com');
  assert.equal((await pedir(app, s, 'GET', '/api/ajustes/seguimientos')).json().calientes.horas, 2);
  assert.equal((await pedir(app, s, 'PUT', '/api/ajustes/seguimientos', { parte: { activo: true } })).statusCode, 400);
  const ok = await pedir(app, s, 'PUT', '/api/ajustes/seguimientos', { calientes: { horas: 3 }, parte: { numero: '11 0000-0099', botId: 1, hora: '08:30', activo: true } });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().parte.numero, '5491100000099');
  const vp = await pedir(app, s, 'POST', '/api/ajustes/parte/vista-previa');
  assert.equal(vp.statusCode, 200, vp.body);
  assert.match(vp.json().texto, /Parte del/);
  const pr = await pedir(app, s, 'POST', '/api/ajustes/parte/probar');
  assert.equal(pr.statusCode, 200, pr.body);
  assert.deepEqual([enviados[0].inst, enviados[0].numero], ['demo', '5491100000099']);
});
