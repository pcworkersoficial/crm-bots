const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const F = require('../src/fabrica');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');

process.env.COOKIE_SECURE = 'false';
const base = { nombre_bot: 'Sofi', negocio: 'Ferretería Don Pepe', rubro: 'Vendemos herramientas y pinturas en Morón.',
  horarios: 'Lun a sáb 8 a 19', productos: 'Látex 20 L: $50.000', numero_avisos: '+54 9 11 1234-5678' };
const cfg = { evoUrl: 'http://evo:8080', evoKey: 'clave', credPostgres: { id: 'pg1', name: 'PG' }, credGemini: { id: 'g1', name: 'G' } };

test('fábrica: validación y prompt', () => {
  assert.match(F.validarDatos({}).error, /nombre del bot/);
  assert.match(F.validarDatos({ ...base, numero_avisos: '123' }).error, /código de país/);
  const { datos } = F.validarDatos(base);
  assert.equal(datos.numero_avisos, '5491112345678');
  assert.equal(datos.tratamiento, 'vos');
  const p = F.generarPrompt(datos);
  assert.match(p, /Sos Sofi, el asistente virtual de Ferretería Don Pepe/);
  assert.match(p, /Látex 20 L/);
  assert.match(p, /\[DERIVAR\|/);
  assert.doesNotMatch(p, /## Medios de pago/); // los vacíos no aparecen
  assert.match(F.generarPrompt({ ...datos, tratamiento: 'usted' }), /de "usted"/);
});

test('fábrica: el workflow está bien conectado', () => {
  const { datos } = F.validarDatos(base);
  const wf = F.workflow({ instancia: 'donpepe', datos, modoPrueba: true, numeroPrueba: '5491100000000' }, cfg);
  const nombres = new Set(wf.nodes.map((n) => n.name));
  assert.equal(nombres.size, wf.nodes.length, 'nombres de nodo repetidos');
  for (const [de, tipos] of Object.entries(wf.connections)) {
    assert.ok(nombres.has(de), de);
    for (const salidas of Object.values(tipos)) for (const s of salidas) for (const x of s) assert.ok(nombres.has(x.node), x.node);
  }
  assert.equal(wf.webhookPath, 'fabrica-donpepe');
  const webhook = wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
  assert.equal(webhook.parameters.path, 'fabrica-donpepe');
  assert.ok(webhook.webhookId);
  const conf = wf.nodes.find((n) => n.name === 'Config').parameters.assignments.assignments;
  assert.equal(conf.find((a) => a.name === 'modo_prueba').value, true);
  assert.equal(wf.nodes.find((n) => n.name === 'Gemini').credentials.googlePalmApi.id, 'g1');
  // Cambiar a producción toca solo Config
  const nuevo = F.actualizarConfig(JSON.parse(JSON.stringify(wf)), { datos, modoPrueba: false, numeroPrueba: '' });
  assert.equal(nuevo.nodes.find((n) => n.name === 'Config').parameters.assignments.assignments.find((a) => a.name === 'modo_prueba').value, false);
});

// Corre el código de los nodos Code como lo haría n8n.
function correr(js, ctx) {
  const fn = new vm.Script(`(function(){ ${js} })()`);
  return fn.runInNewContext(ctx);
}
const evento = (o) => ({ body: { event: 'messages.upsert', instance: 'donpepe', data: { pushName: 'Ana', key: o.key, message: { conversation: o.texto } } } });
function normalizar(ev, conf) {
  const $ = (n) => ({ first: () => ({ json: n === 'Config' ? conf : ev }) });
  return correr(F.NORMALIZAR_JS, { $ })[0].json;
}

test('fábrica: modo prueba y detección de respuestas del equipo', () => {
  const cliente = evento({ key: { remoteJid: '5491122223333@s.whatsapp.net', fromMe: false }, texto: 'hola' });
  const yo = evento({ key: { remoteJid: '5491100000000@s.whatsapp.net', fromMe: false }, texto: 'hola' });
  const prueba = { modo_prueba: true, numero_prueba: '5491100000000' };
  assert.equal(normalizar(cliente, prueba).valid, false);
  assert.equal(normalizar(yo, prueba).valid, true);
  assert.equal(normalizar(cliente, { modo_prueba: false }).valid, true);
  const lid = evento({ key: { remoteJid: '123456@lid', remoteJidAlt: '5491100000000@s.whatsapp.net', fromMe: false }, texto: 'hola' });
  assert.equal(normalizar(lid, prueba).realDigits, '5491100000000');
  const equipo = evento({ key: { remoteJid: '5491122223333@s.whatsapp.net', fromMe: true }, texto: 'te paso precio' });
  const n = normalizar(equipo, { modo_prueba: false });
  assert.equal(n.valid, false); assert.equal(n.manual, true);
});

test('fábrica: limpiar respuesta', () => {
  const out = correr(F.LIMPIAR_JS, { $json: { output: '**Perfecto**, te paso con alguien.\n[DERIVAR|presupuesto|Quiere 50 latas]' } })[0].json;
  assert.equal(out.reply, '*Perfecto*, te paso con alguien.');
  assert.equal(out.derivar, true); assert.equal(out.motivo, 'presupuesto'); assert.equal(out.resumen, 'Quiere 50 latas');
  assert.equal(correr(F.LIMPIAR_JS, { $json: { output: 'Hola!' } })[0].json.derivar, false);
});

test('fábrica: API crea, actualiza, deshace si falla y borra', async () => {
  Object.assign(process.env, { N8N_API_KEY: 'k', EVOLUTION_URL: 'http://evo:8080', EVOLUTION_API_KEY: 'e', N8N_CRED_POSTGRES_ID: 'pg1', N8N_CRED_GEMINI_ID: 'g1' });
  const llamadas = [];
  const flujos = {};
  let falla = false;
  const n8n = {
    crear: async (w) => { const id = 'w' + (Object.keys(flujos).length + 1); flujos[id] = w; llamadas.push('crear'); return { id }; },
    leer: async (id) => JSON.parse(JSON.stringify(flujos[id])),
    actualizar: async (id, w) => { flujos[id] = w; llamadas.push('actualizar'); return {}; },
    activar: async () => { llamadas.push('activar'); return {}; },
    desactivar: async () => ({}),
    borrar: async (id) => { delete flujos[id]; llamadas.push('borrar'); return {}; },
  };
  const evolution = {
    crearInstancia: async (inst, url) => { if (falla) throw new Error('Evolution: nombre en uso'); llamadas.push('instancia ' + url); return {}; },
    borrarInstancia: async () => { llamadas.push('borrar instancia'); return {}; },
    estado: async () => ({ instance: { state: 'connecting' } }),
    conectar: async () => ({ base64: 'data:image/png;base64,AAA', pairingCode: 'ABC' }),
  };
  const db = abrir(':memory:');
  const app = construir({ db, evolution, n8n, logger: false });
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Don Pepe')").run();
  db.prepare('INSERT INTO usuarios (nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, 0)').run('JP', 'jp@x.com', A.hashClave('clave-segura-123'), 'superadmin');
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email: 'jp@x.com', clave: 'clave-segura-123' } });
  const cookie = `${A.COOKIE}=${login.cookies.find((c) => c.name === A.COOKIE).value}`;
  const pedir = (method, url, payload) => app.inject({ method, url, payload, headers: { cookie, 'x-crm': '1' } });

  assert.deepEqual((await pedir('GET', '/api/fabrica/estado')).json().falta, []);
  const prev = await pedir('POST', '/api/fabrica/vista-previa', { datos: base });
  assert.match(prev.json().prompt, /Sofi/);

  const cuerpo = { empresa_id: 1, instancia: 'donpepe', numero_prueba: '5491100000000', datos: base };
  assert.equal((await pedir('POST', '/api/fabrica', { ...cuerpo, numero_prueba: '' })).statusCode, 400);
  const r = await pedir('POST', '/api/fabrica', cuerpo);
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(llamadas.includes('instancia http://bots-n8n-1:5678/webhook/fabrica-donpepe'));
  const bot = db.prepare('SELECT * FROM bots WHERE instancia = ?').get('donpepe');
  assert.equal(bot.fabrica, 1); assert.equal(bot.modo_prueba, 1);

  const qr = (await pedir('GET', `/api/bots/${bot.id}/qr`)).json();
  assert.equal(qr.qr, 'data:image/png;base64,AAA');

  const u = await pedir('PUT', `/api/fabrica/${bot.id}`, { modo_prueba: false });
  assert.equal(u.statusCode, 200, u.body);
  assert.equal(db.prepare('SELECT modo_prueba FROM bots WHERE id = ?').get(bot.id).modo_prueba, 0);
  const conf = flujos[bot.workflow_id].nodes.find((n) => n.name === 'Config').parameters.assignments.assignments;
  assert.equal(conf.find((a) => a.name === 'modo_prueba').value, false);

  // Si Evolution falla, se borra el workflow que se había creado.
  falla = true;
  const mal = await pedir('POST', '/api/fabrica', { ...cuerpo, instancia: 'otro' });
  assert.equal(mal.statusCode, 502);
  assert.ok(!db.prepare('SELECT 1 FROM bots WHERE instancia = ?').get('otro'));
  assert.equal(Object.keys(flujos).length, 1);

  const d = await pedir('DELETE', `/api/fabrica/${bot.id}`);
  assert.equal(d.statusCode, 200);
  assert.ok(llamadas.includes('borrar instancia'));
  assert.equal(Object.keys(flujos).length, 0);
});
