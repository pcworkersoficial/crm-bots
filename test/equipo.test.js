const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const evo = require('../src/evolution');
const CP = require('../src/copiloto');

process.env.COOKIE_SECURE = 'false';

// Números inventados. PC Workers con Mateo (fábrica no: bot existente) y Herlam con Lara (bot existente).
const NUM_LARA = '5491100000001';
const NUM_MATEO = '5491100000002';
const NUM_DUENO = '5491100000009';
const NUM_EMPLEADO = '5491100000008';
const NUM_CLIENTE = '5491155551234';

function armar({ estados = {}, gemini, sinCodigo = false } = {}) {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'PC Workers'), (2, 'Herlam')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Mateo', 'pcworkers'), (2, 2, 'Lara', 'herlam')").run();
  const llamadas = [];
  const chat = (num, nombre, texto, ts) => ({ remoteJid: num + '@s.whatsapp.net', pushName: nombre,
    lastMessage: { key: { fromMe: false }, message: { conversation: texto }, messageTimestamp: ts } });
  const evolution = {
    estado: async (inst) => { llamadas.push(['estado', inst]); return { instance: { state: estados[inst] || 'open' } }; },
    conectar: async (inst, numero) => {
      llamadas.push(['conectar', inst, numero || null]);
      return numero ? (sinCodigo ? { base64: 'data:image/png;base64,QR' } : { pairingCode: 'WZYEH1YY', code: 'x' }) : { base64: 'data:image/png;base64,QR', count: 1 };
    },
    instancias: async (inst) => {
      llamadas.push(['instancias', inst || null]);
      const todas = [
        { name: 'herlam', connectionStatus: estados.herlam || 'open', ownerJid: NUM_LARA + '@s.whatsapp.net' },
        { name: 'pcworkers', connectionStatus: 'open', ownerJid: NUM_MATEO + '@s.whatsapp.net' },
      ];
      return inst ? todas.filter((x) => x.name === inst) : todas;
    },
    borrarInstancia: async () => { throw new Error('no se debe borrar nunca'); },
    chats: async (inst) => (inst === 'herlam' ? [
      chat(NUM_CLIENTE, 'Ludmila', 'hola', 1798041600),
      chat(NUM_DUENO, 'Juan', 'probando Lara', 1798041000),
      chat(NUM_EMPLEADO, 'Hernán', 'HL-1001', 1798040000),
      chat(NUM_MATEO, 'Mateo', 'Hola, soy Mateo', 1798039000),
    ] : [chat(NUM_EMPLEADO, 'Hernán', 'Necesito arreglar la notebook', 1798030000)]),
    mensajes: async (inst, jid) => ({ messages: { pages: 1, records: [
      { key: { id: '1', fromMe: false }, message: { conversation: jid.startsWith(NUM_CLIENTE) ? 'hola' : 'test' }, messageTimestamp: 1798041600 },
      { key: { id: '2', fromMe: true }, message: { conversation: '¡Hola! Soy Lara, la asistente virtual. Elegí una opción del menú.' }, messageTimestamp: 1798041660 },
    ] } }),
    mensajesTodos: async () => ({ messages: { pages: 1, records: [] } }),
  };
  const llamadasGemini = [];
  const fetchFn = async (url, op) => {
    llamadasGemini.push(JSON.parse(op.body));
    const r = gemini || { resumen: 'Ludmila saludó y el bot le mostró el menú.', termometro: 'frio', motivo: 'Solo saludó.', proximo_paso: 'Preguntale en qué la pueden ayudar.' };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }] }) };
  };
  const app = construir({ db, evolution, datos: null, logger: false, fetchFn });
  return { db, app, llamadas, llamadasGemini };
}

function usuario(db, { email, rol, empresa = null }) {
  db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, 0)')
    .run(empresa, email.split('@')[0], email, A.hashClave('clave-segura-123'), rol);
}
async function entrar(app, email) {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email, clave: 'clave-segura-123' } });
  assert.equal(r.statusCode, 200, r.body);
  return { cookie: `${A.COOKIE}=${r.cookies.find((x) => x.name === A.COOKIE).value}` };
}
const pedir = (app, s, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: s.cookie, 'x-crm': '1' } });

// ---------- Número de cada instancia ----------
test('número de las instancias: formato nuevo y viejo de Evolution', () => {
  const nuevo = evo.numerosDeInstancias([{ name: 'herlam', ownerJid: '5491132035022@s.whatsapp.net' }, { name: 'sin', ownerJid: null }]);
  assert.equal(nuevo.get('herlam'), '5491132035022');
  assert.ok(!nuevo.has('sin'));
  const viejo = evo.numerosDeInstancias([{ instance: { instanceName: 'pcworkers', owner: '5491100000002:12@s.whatsapp.net' } }]);
  assert.equal(viejo.get('pcworkers'), '5491100000002');
  assert.equal(evo.numerosDeInstancias(null).size, 0);
});

// ---------- QR y código para bots existentes ----------
test('bot existente conectado: muestra el estado y no genera QR ni código', async () => {
  const { db, app, llamadas } = armar();
  usuario(db, { email: 'hernan@x.com', rol: 'admin', empresa: 2 });
  const s = await entrar(app, 'hernan@x.com');
  const c = (await pedir(app, s, 'GET', '/api/bots/2/conexion')).json();
  assert.deepEqual(c, { estado: 'open', terminaEn: '0001' });
  assert.deepEqual((await pedir(app, s, 'GET', '/api/bots/2/qr')).json(), { estado: 'open' });
  assert.deepEqual((await pedir(app, s, 'POST', '/api/bots/2/codigo')).json(), { estado: 'open' });
  assert.ok(!llamadas.some((l) => l[0] === 'conectar'), 'con WhatsApp conectado no se pide nada');
});

test('Lara desvinculada: el admin de Herlam ve el QR o pide el código con el número de la instancia', async () => {
  const { db, app, llamadas } = armar({ estados: { herlam: 'close' } });
  usuario(db, { email: 'hernan@x.com', rol: 'admin', empresa: 2 });
  const s = await entrar(app, 'hernan@x.com');
  assert.equal((await pedir(app, s, 'GET', '/api/bots/2/conexion')).json().estado, 'close');
  const qr = (await pedir(app, s, 'GET', '/api/bots/2/qr')).json();
  assert.equal(qr.qr, 'data:image/png;base64,QR');
  const cod = await pedir(app, s, 'POST', '/api/bots/2/codigo');
  assert.equal(cod.statusCode, 200, cod.body);
  assert.deepEqual(cod.json(), { estado: 'close', codigo: 'WZYEH1YY', terminaEn: '0001' });
  assert.deepEqual(llamadas.filter((l) => l[0] === 'conectar'), [['conectar', 'herlam', null], ['conectar', 'herlam', NUM_LARA]]);
  // Uno por minuto, para no molestar a WhatsApp.
  const otra = await pedir(app, s, 'POST', '/api/bots/2/codigo');
  assert.equal(otra.statusCode, 429);
  assert.match(otra.json().error, /Esperá \d+ segundos/);
});

test('conexión: el agente no puede, otra empresa no ve el bot, el general sí', async () => {
  const { db, app } = armar({ estados: { herlam: 'close' } });
  usuario(db, { email: 'agente@x.com', rol: 'agente', empresa: 2 });
  usuario(db, { email: 'otro@x.com', rol: 'admin', empresa: 1 });
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const ag = await entrar(app, 'agente@x.com');
  assert.equal((await pedir(app, ag, 'GET', '/api/bots/2/qr')).statusCode, 403);
  assert.equal((await pedir(app, ag, 'POST', '/api/bots/2/codigo')).statusCode, 403);
  assert.equal((await pedir(app, ag, 'GET', '/api/bots/2/conexion')).statusCode, 403);
  const otro = await entrar(app, 'otro@x.com');
  assert.equal((await pedir(app, otro, 'GET', '/api/bots/2/qr')).statusCode, 404);
  assert.equal((await pedir(app, otro, 'POST', '/api/bots/2/codigo')).statusCode, 404);
  const jp = await entrar(app, 'jp@x.com');
  assert.equal((await pedir(app, jp, 'GET', '/api/bots/2/conexion')).json().estado, 'close');
  // Sin el encabezado X-CRM no se puede pedir el código.
  const sinEnc = await app.inject({ method: 'POST', url: '/api/bots/2/codigo', headers: { cookie: jp.cookie } });
  assert.equal(sinEnc.statusCode, 403);
});

test('código: sin número conocido o sin código de Evolution, avisa y sugiere el QR', async () => {
  const { db, app } = armar({ estados: { herlam: 'connecting', nuevo: 'close' }, sinCodigo: true });
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (3, 2, 'Nuevo', 'nuevo')").run();
  const s = await entrar(app, 'jp@x.com');
  const r = await pedir(app, s, 'POST', '/api/bots/3/codigo');
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /usá el QR/);
  const r2 = await pedir(app, s, 'POST', '/api/bots/2/codigo');
  assert.equal(r2.statusCode, 409);
  assert.match(r2.json().error, /Usá el QR/);
});

// ---------- Números del equipo ----------
test('números del equipo: cada admin carga los de su empresa; los generales solo el administrador general', async () => {
  const { db, app } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  usuario(db, { email: 'hernan@x.com', rol: 'admin', empresa: 2 });
  usuario(db, { email: 'agente@x.com', rol: 'agente', empresa: 2 });
  const jp = await entrar(app, 'jp@x.com');
  const he = await entrar(app, 'hernan@x.com');
  assert.equal((await pedir(app, jp, 'POST', '/api/equipo', { numero: NUM_DUENO, nombre: 'Juan' })).statusCode, 200);
  const alta = await pedir(app, he, 'POST', '/api/equipo', { numero: '+54 9 11 0000-0008', nombre: 'Hernán', empresa_id: 1 });
  assert.equal(alta.statusCode, 200, alta.body);
  const fila = db.prepare('SELECT * FROM numeros_equipo WHERE tel = ?').get('1100000008');
  assert.equal(fila.empresa_id, 2, 'un admin de empresa no puede cargar en otra');
  assert.equal((await pedir(app, he, 'POST', '/api/equipo', { numero: NUM_EMPLEADO, nombre: 'Otra vez' })).statusCode, 400);
  assert.equal((await pedir(app, he, 'POST', '/api/equipo', { numero: '123', nombre: 'X' })).statusCode, 400);
  assert.equal((await pedir(app, he, 'POST', '/api/equipo', { numero: NUM_CLIENTE })).statusCode, 400, 'falta el nombre');
  const lista = (await pedir(app, he, 'GET', '/api/equipo')).json();
  assert.deepEqual(lista.numeros.map((n) => [n.nombre, n.global, n.editable]), [['Juan', true, false], ['Hernán', false, true]]);
  assert.deepEqual(lista.bots, [{ tel: '1100000001', instancia: 'herlam' }], 've solo el número de su bot');
  const global = lista.numeros.find((n) => n.global);
  assert.equal((await pedir(app, he, 'DELETE', '/api/equipo/' + global.id)).statusCode, 404);
  const ag = await entrar(app, 'agente@x.com');
  assert.equal((await pedir(app, ag, 'GET', '/api/equipo')).statusCode, 403);
  assert.equal((await pedir(app, he, 'DELETE', '/api/equipo/' + fila.id)).statusCode, 200);
});

test('Clientes: no muestra al equipo ni a los bots, y el copiloto no los analiza', async () => {
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  try {
    const { db, app, llamadasGemini } = armar();
    usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
    const s = await entrar(app, 'jp@x.com');
    await pedir(app, s, 'POST', '/api/equipo', { numero: NUM_DUENO, nombre: 'Juan' });
    await pedir(app, s, 'POST', '/api/equipo', { numero: NUM_EMPLEADO, nombre: 'Hernán', empresa_id: 2 });
    const r = (await pedir(app, s, 'GET', '/api/clientes')).json();
    const herlam = r.clientes.filter((c) => c.empresaId === 2).map((c) => c.nombre);
    assert.deepEqual(herlam, ['Ludmila'], 'Juan, Hernán y el número de Mateo no son clientes de Herlam');
    assert.ok(r.clientes.some((c) => c.empresaId === 1 && c.nombre === 'Hernán'), 'en PC Workers Hernán sí es cliente');
    assert.equal(r.ocultosEquipo, 3);
    const f = (await pedir(app, s, 'GET', '/api/clientes/2/1100000008')).json();
    assert.deepEqual(f.equipo, { nombre: 'Hernán', tipo: 'equipo' });
    const bot = (await pedir(app, s, 'GET', '/api/clientes/2/1100000002')).json();
    assert.equal(bot.equipo.tipo, 'bot');
    const no = await pedir(app, s, 'POST', '/api/clientes/2/1100000008/copiloto');
    assert.equal(no.statusCode, 400);
    assert.match(no.json().error, /no analiza/);
    assert.equal(llamadasGemini.length, 0);
    // El cliente de verdad sí se analiza, y Gemini sabe cuántos mensajes escribió.
    const si = await pedir(app, s, 'POST', '/api/clientes/2/1155551234/copiloto');
    assert.equal(si.statusCode, 200, si.body);
    assert.equal(llamadasGemini.length, 1);
    assert.match(llamadasGemini[0].contents[0].parts[0].text, /El cliente escribió 1 mensaje en total/);
    assert.match(llamadasGemini[0].systemInstruction.parts[0].text, /Si dudás, es una persona/);
  } finally { delete process.env.GEMINI_API_KEY; }
});

test('copiloto: con un solo mensaje no deja decir que el cliente es un bot', async () => {
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  try {
    const { db, app } = armar({ gemini: {
      resumen: 'Ludmila parece ser un bot de respuestas automáticas. Mandó un saludo y el bot le mostró el menú.',
      termometro: 'frio', motivo: 'Es probablemente un sistema automático.', proximo_paso: 'Ignorar el contacto.',
    } });
    usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
    const s = await entrar(app, 'jp@x.com');
    const ia = (await pedir(app, s, 'POST', '/api/clientes/2/1155551234/copiloto')).json().ia;
    assert.equal(ia.resumen, 'Mandó un saludo y el bot le mostró el menú.');
    assert.equal(ia.motivo, 'Hay muy pocos mensajes del cliente para sacar conclusiones.');
    assert.equal(ia.proximoPaso, 'Ignorar el contacto.');
  } finally { delete process.env.GEMINI_API_KEY; }
});

test('copiloto: con varios mensajes repetidos sí puede decir que es automático; el bot del negocio no cuenta', () => {
  const dice = { resumen: 'Es una respuesta automática: mandó tres veces el mismo texto.', termometro: 'frio', motivo: 'Mensaje armado repetido.', proximo_paso: 'No contestar.' };
  assert.equal(CP.validar(dice, { mensajesCliente: 5 }).resumen, dice.resumen);
  assert.equal(CP.validar(dice, { mensajesCliente: 1 }).resumen, 'Escribió muy poco todavía: no alcanza para saber qué busca.');
  assert.equal(CP.sinBotDudoso('Consultó por precios y el bot le pasó la lista.'), 'Consultó por precios y el bot le pasó la lista.');
});
