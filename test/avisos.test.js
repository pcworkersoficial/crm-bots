const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const PU = require('../src/push');
const AV = require('../src/avisos');

process.env.COOKIE_SECURE = 'false';

const SUB = (n) => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' + n, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } });

function webpushFalso() {
  const mandados = [];
  let falla = null;
  return {
    mandados, fallar: (codigo) => { falla = codigo; },
    generateVAPIDKeys: () => ({ publicKey: 'PUB' + 'x'.repeat(80), privateKey: 'PRIV' + 'y'.repeat(40) }),
    sendNotification: async (sub, cuerpo) => {
      if (falla) { const e = new Error('gone'); e.statusCode = falla; throw e; }
      mandados.push({ endpoint: sub.endpoint, aviso: JSON.parse(cuerpo) });
    },
  };
}

function base() {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Herlam'), (2, 'PC Workers')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Lara', 'herlam'), (2, 2, 'Mateo', 'pcworkers')").run();
  const usu = db.prepare('INSERT INTO usuarios (id, empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, ?, 0)');
  usu.run(1, null, 'Juan', 'juan@x.com', A.hashClave('clave-segura-123'), 'superadmin');
  usu.run(2, 1, 'Ana', 'ana@herlam.com', A.hashClave('clave-segura-123'), 'agente');
  usu.run(3, 2, 'Beto', 'beto@pcw.com', A.hashClave('clave-segura-123'), 'agente');
  return db;
}

test('las claves VAPID se crean una vez y quedan guardadas', () => {
  const db = base(), wp = webpushFalso();
  const a = PU.claves(db, wp), b = PU.claves(db, { generateVAPIDKeys: () => { throw new Error('no debería'); } });
  assert.deepEqual(a, b);
});

test('validar rechaza suscripciones raras', () => {
  assert.ok(PU.validar(SUB(1)));
  assert.equal(PU.validar({ ...SUB(1), endpoint: 'http://x.com/a' }), null);
  assert.equal(PU.validar({ ...SUB(1), endpoint: 'nada' }), null);
  assert.equal(PU.validar({ endpoint: SUB(1).endpoint, keys: { p256dh: '<script>', auth: 'a'.repeat(22) } }), null);
  assert.equal(PU.validar(null), null);
});

test('API: suscribir avisa con bienvenida, silencioso no, probar y desuscribir', async () => {
  const db = base(), wp = webpushFalso();
  const app = construir({ db, evolution: { chats: async () => [] }, logger: false, datos: null, webpush: wp });
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email: 'ana@herlam.com', clave: 'clave-segura-123' } });
  const c = r.cookies.find((x) => x.name === A.COOKIE);
  const hd = { 'x-crm': '1', cookie: `${A.COOKIE}=${c.value}` };
  const clave = await app.inject({ method: 'GET', url: '/api/push/clave', headers: hd });
  assert.equal(clave.json().clave.slice(0, 3), 'PUB');
  assert.equal(clave.json().activos, 0);
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/suscribir', headers: hd, payload: { suscripcion: { endpoint: 'mal' } } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/suscribir', headers: hd, payload: { suscripcion: SUB(1), aparato: 'Android' } })).statusCode, 200);
  assert.equal(wp.mandados.length, 1);
  assert.equal(wp.mandados[0].aviso.titulo, 'Avisos activados');
  await app.inject({ method: 'POST', url: '/api/push/suscribir', headers: hd, payload: { suscripcion: SUB(1), silencioso: true } });
  assert.equal(wp.mandados.length, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM push_suscripciones').get().n, 1);
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/probar', headers: hd })).json().enviados, 1);
  // sin sesión no se puede
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/probar', headers: { 'x-crm': '1' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/desuscribir', headers: hd, payload: { endpoint: SUB(1).endpoint } })).json().ok, true);
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/probar', headers: hd })).statusCode, 409);
  await app.close();
});

function armarVigia({ chats, gestiones = {}, pausas = {} }) {
  const db = base(), wp = webpushFalso();
  const push = PU.crear({ db, webpush: wp });
  push.suscribir(1, SUB('juan'));
  push.suscribir(2, SUB('ana'));
  push.suscribir(3, SUB('beto'));
  let reloj = 1_800_000_000_000;
  const evolution = { chats: async (inst) => chats[inst] || [] };
  const datos = { gestiones: async (inst) => gestiones[inst] || [] };
  const ps = { deInstancia: async (inst) => new Map((pausas[inst] || []).map((t) => [t, { hasta: null }])) };
  const av = AV.crear({ db, evolution, pausas: ps, datos, push, ahora: () => reloj });
  return { db, wp, av, avanzar: (ms) => { reloj += ms; }, ahoraSeg: () => reloj / 1000 };
}
const chat = (num, ts, deMi = false, nombre = 'Cliente ' + num) => ({ remoteJid: num + '@s.whatsapp.net', pushName: nombre, lastMessage: { key: { fromMe: deMi }, message: { conversation: 'secreto' }, messageTimestamp: ts } });

test('vigía: la primera vuelta no avisa; una charla nueva avisa a la empresa y a los superadmin, sin el texto', async () => {
  const chats = { herlam: [], pcworkers: [] };
  const v = armarVigia({ chats });
  const t0 = v.ahoraSeg();
  chats.herlam = [chat('5491100000001', t0 - 10)];
  assert.equal((await v.av.revisar()).length, 0);
  chats.herlam = [chat('5491100000001', t0 - 10), chat('5491100000002', t0 + 5, true, 'Marta')];
  const avisos = await v.av.revisar();
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].titulo, 'Nueva charla en Lara');
  assert.match(avisos[0].cuerpo, /Marta/);
  assert.doesNotMatch(JSON.stringify(avisos[0]), /secreto/);
  assert.equal(avisos[0].url, '/?charla=1:' + encodeURIComponent('5491100000002@s.whatsapp.net'));
  const a = v.wp.mandados.map((m) => m.endpoint).sort();
  assert.deepEqual(a, [SUB('ana').endpoint, SUB('juan').endpoint].sort()); // Beto es de otra empresa
});

test('vigía: una charla que sigue activa no vuelve a avisar; una que estuvo quieta más de 2 h sí', async () => {
  const chats = { herlam: [] };
  const v = armarVigia({ chats });
  const t0 = v.ahoraSeg();
  chats.herlam = [chat('5491100000001', t0 - 60)];
  await v.av.revisar();
  chats.herlam = [chat('5491100000001', t0 + 30, true)];
  assert.equal((await v.av.revisar()).length, 0); // venía hablando hace 1 minuto
  v.avanzar((AV.QUIETO_MIN + 5) * 60000);
  chats.herlam = [chat('5491100000001', v.ahoraSeg(), true)];
  assert.equal((await v.av.revisar()).length, 1);
});

test('vigía: con el bot en pausa avisa cada mensaje del cliente, y no lo que se mandó desde el panel', async () => {
  const chats = { herlam: [] };
  const v = armarVigia({ chats, pausas: { herlam: ['5491100000001'] } });
  const t0 = v.ahoraSeg();
  chats.herlam = [chat('5491100000001', t0 - 60)];
  await v.av.revisar();
  chats.herlam = [chat('5491100000001', t0 + 1)];
  const a = await v.av.revisar();
  assert.equal(a.length, 1);
  assert.match(a[0].cuerpo, /pausa/);
  v.av.notarEnvioPanel('herlam', '5491100000001@s.whatsapp.net');
  chats.herlam = [chat('5491100000001', t0 + 2, true)];
  assert.equal((await v.av.revisar()).length, 0);
});

test('vigía: una gestión nueva avisa una sola vez y abre Gestiones', async () => {
  const gestiones = { pcworkers: [{ numero: 'PCW-1001', area: 'general', nombre: 'Viejo' }] };
  const v = armarVigia({ chats: {}, gestiones });
  await v.av.revisar();
  gestiones.pcworkers = [{ numero: 'PCW-1002', area: 'ventas', nombre: 'Rosa' }, ...gestiones.pcworkers];
  const a = await v.av.revisar();
  assert.equal(a.length, 1);
  assert.equal(a[0].titulo, 'Gestión PCW-1002 · ventas (Mateo)');
  assert.equal(a[0].url, '/?gestion=PCW-1002');
  assert.deepEqual(v.wp.mandados.map((m) => m.endpoint).sort(), [SUB('beto').endpoint, SUB('juan').endpoint].sort());
  assert.equal((await v.av.revisar()).length, 0);
});

test('vigía: sin nadie suscripto no consulta nada; un aparato que ya no existe (410) se borra', async () => {
  const db = base(), wp = webpushFalso();
  const push = PU.crear({ db, webpush: wp });
  let consultas = 0;
  const av = AV.crear({ db, evolution: { chats: async () => { consultas++; return []; } }, pausas: { deInstancia: async () => new Map() }, datos: null, push });
  await av.revisar();
  assert.equal(consultas, 0);
  push.suscribir(2, SUB('ana'));
  wp.fallar(410);
  await push.avisarEmpresa(1, { titulo: 'x' });
  assert.equal(db.prepare('SELECT count(*) n FROM push_suscripciones').get().n, 0);
});
