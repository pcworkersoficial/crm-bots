const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const GI = require('../src/gastoia');
const A = require('../src/auth');
const { construir } = require('../src/server');

process.env.COOKIE_SECURE = 'false';

// Datos inventados. 15/12/2026 12:00 hora de Argentina = mitad de diciembre.
const AHORA = Date.parse('2026-12-15T15:00:00Z');

// Una ejecución como la guarda n8n: nodo de modelo de LangChain (estimado) + nodo HTTP a Gemini (real).
function ejecucion(id, { startedAt = '2026-12-10T13:00:00Z', entrada = 10000, salida = 40, http = false, real = false, status = 'success', stoppedAt = 'x' } = {}) {
  const runData = {
    'Gemini Demo': [{
      inputOverride: { ai_languageModel: [[{ json: { messages: ['…'], options: { model: 'gemini-3.5-flash-lite' } } }]] },
      data: { ai_languageModel: [[{ json: { response: { generations: [[{ text: 'Hola' }]] },
        [real ? 'tokenUsage' : 'tokenUsageEstimate']: { promptTokens: entrada, completionTokens: salida, totalTokens: entrada + salida } } }]] },
    }],
    'Armar respuesta': [{ data: { main: [[{ json: { texto: 'Hola' } }]] } }],
  };
  if (http) runData['Leer con Gemini'] = [{ data: { main: [[{ json: { modelVersion: 'gemini-3.8-flash-preview-11-2026', usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 100, thoughtsTokenCount: 50 } } }]] } }];
  return { id: String(id), status, startedAt, stoppedAt: stoppedAt === 'x' ? startedAt : stoppedAt, data: { resultData: { runData } } };
}

function base() {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo'), (2, 'Otra Demo')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia, workflow_id) VALUES (1, 1, 'Bot Demo', 'demo', 'WFdemo01'), (2, 2, 'Bot Otro', 'otro', 'WFotro01')").run();
  return db;
}

test('lee los tokens de una ejecución: modelo de LangChain (estimado o real) y HTTP a Gemini', () => {
  const u = GI.extraerUso(ejecucion(5, { http: true }).data);
  assert.equal(u.length, 2);
  assert.deepEqual(u[0], { nodo: 'Gemini Demo#0.0', modelo: 'gemini-3.5-flash-lite', entrada: 10000, salida: 40, estimado: true });
  assert.deepEqual(u[1], { nodo: 'Leer con Gemini#0.m0.0', modelo: 'gemini-3.8-flash-preview-11-2026', entrada: 2000, salida: 150, estimado: false });
  assert.equal(GI.extraerUso(ejecucion(6, { real: true }).data)[0].estimado, false);
  assert.deepEqual(GI.extraerUso(null), []);
  assert.deepEqual(GI.extraerUso({ resultData: {} }), []);
  // El modelo también sale del tracing si no viene en options.
  const e = ejecucion(7);
  delete e.data.resultData.runData['Gemini Demo'][0].inputOverride;
  e.data.resultData.runData['Gemini Demo'][0].metadata = { tracing: { 'gen_ai.request.model': 'gemini-3.1-flash-lite' } };
  assert.equal(GI.extraerUso(e.data)[0].modelo, 'gemini-3.1-flash-lite');
});

test('precios: el del día que corresponde, y por el comienzo del nombre del modelo', () => {
  const P = GI.PRECIOS_BASE;
  assert.equal(GI.precioPara(P, 'gemini-3.5-flash-lite', '2026-12-10').salida, 2.5);
  assert.equal(GI.precioPara(P, 'models/gemini-3.8-flash', '2026-12-31').entrada, 0.75);
  assert.equal(GI.precioPara(P, 'gemini-3.8-flash', '2027-01-01').entrada, 1.5, 'desde el 1/1/2027 sube');
  assert.equal(GI.precioPara(P, 'gemini-3.8-flash-preview-11-2026', '2026-12-10').salida, 3.75);
  assert.equal(GI.precioPara(P, 'gemini-3.5-flash-lite-preview', '2026-12-10').modelo, 'gemini-3.5-flash-lite', 'no confunde con gemini-3.5-flash');
  assert.equal(GI.precioPara(P, 'gpt-algo', '2026-12-10'), null);
  assert.equal(GI.precioPara(P, '', '2026-12-10'), null);
  // 1 millón de entrada + 100 mil de salida en 3.5 Flash-Lite = 0,30 + 0,25
  assert.ok(Math.abs(GI.costo(GI.precioPara(P, 'gemini-3.5-flash-lite', '2026-12-10'), 1e6, 1e5) - 0.55) < 1e-9);
});

test('recolecta de n8n solo lo nuevo, desde el 1 del mes, y espera a las ejecuciones que siguen corriendo', async () => {
  const db = base();
  const lista = {
    WFdemo01: [ejecucion(30, { startedAt: '2026-12-14T10:00:00Z', status: 'running', stoppedAt: null }), ejecucion(29, { startedAt: '2026-12-14T09:00:00Z' }),
      ejecucion(28, { startedAt: '2026-12-05T09:00:00Z', http: true }), ejecucion(10, { startedAt: '2026-11-28T09:00:00Z' })],
    WFotro01: [],
  };
  const pedidos = [];
  const n8n = { ejecuciones: async (wf, { cursor, limite }) => {
    pedidos.push({ wf, cursor });
    const todas = lista[wf] || [];
    const desde = cursor ? Number(cursor) : 0;
    return { data: todas.slice(desde, desde + 2), nextCursor: desde + 2 < todas.length ? String(desde + 2) : null };
  } };
  const r1 = await GI.recolectar({ db, n8n, ahora: AHORA, porPagina: 2 });
  assert.equal(r1.ejecuciones, 2, 'la que corre todavía y la de noviembre no cuentan');
  assert.equal(r1.llamadas, 3);
  assert.equal(db.prepare("SELECT ultimo FROM ia_cursor WHERE workflow_id = 'WFdemo01'").get().ultimo, 29, 'el cursor queda antes de la que corre');
  // Termina la 30 y entra la 31: la próxima vuelta lee solo esas dos.
  lista.WFdemo01[0] = ejecucion(30, { startedAt: '2026-12-14T10:00:00Z' });
  lista.WFdemo01.unshift(ejecucion(31, { startedAt: '2026-12-15T10:00:00Z', entrada: 5000 }));
  const r2 = await GI.recolectar({ db, n8n, ahora: AHORA, porPagina: 2 });
  assert.equal(r2.ejecuciones, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ia_uso').get().n, 5);
  // Leer dos veces lo mismo no duplica.
  db.prepare('DELETE FROM ia_cursor').run();
  await GI.recolectar({ db, n8n, ahora: AHORA, porPagina: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ia_uso').get().n, 5);
  // Un error de n8n no corta a los otros workflows.
  const malo = { ejecuciones: async (wf) => { if (wf === 'WFdemo01') throw new Error('n8n: HTTP 500'); return { data: [] }; } };
  const r3 = await GI.recolectar({ db, n8n: malo, ahora: AHORA });
  assert.equal(r3.errores.length, 1);
  assert.equal(r3.flujos, 2);
});

test('workflows extra de un bot (el chat web) y validaciones', async () => {
  const db = base();
  assert.equal(GI.sumarFlujo(db, { workflowId: 'WFdemo01', botId: 2 }).error, 'Ese workflow ya es el de Bot Demo');
  assert.ok(GI.sumarFlujo(db, { workflowId: 'mal id!', botId: 1 }).error);
  assert.ok(GI.sumarFlujo(db, { workflowId: 'WFweb0001', botId: 99 }).error);
  assert.ok(GI.sumarFlujo(db, { workflowId: 'WFweb0001', botId: 1, nombre: 'Bot Demo web' }).ok);
  assert.deepEqual(GI.flujos(db).map((f) => [f.workflowId, f.botId]), [['WFdemo01', 1], ['WFotro01', 2], ['WFweb0001', 1]]);
  const n8n = { ejecuciones: async (wf) => ({ data: wf === 'WFweb0001' ? [ejecucion(50, { startedAt: '2026-12-12T10:00:00Z' })] : [] }) };
  await GI.recolectar({ db, n8n, ahora: AHORA });
  assert.equal(db.prepare("SELECT bot_id FROM ia_uso WHERE origen = 'WFweb0001'").get().bot_id, 1);
  assert.ok(GI.sacarFlujo(db, 'WFweb0001'));
  assert.equal(GI.sacarFlujo(db, 'WFweb0001'), false);
});

test('resumen del mes: gasto, proyección, tope, clave gratis y lo que paga el cliente', () => {
  const db = base();
  // Bot Demo: 100 llamadas de 10.000 + 50 tokens en 3.5 Flash-Lite = 1M de entrada (0,30) + 5.000 de salida (0,0125).
  for (let i = 0; i < 100; i++) GI.anotar(db, { botId: 1, origen: 'WFdemo01', ejecucion: String(i), nodo: 'n', modelo: 'gemini-3.5-flash-lite', entrada: 10000, salida: 50, estimado: true, ms: Date.parse('2026-12-03T15:00:00Z') });
  // Bot Otro: clave gratis.
  GI.anotar(db, { botId: 2, origen: 'WFotro01', ejecucion: '1', nodo: 'n', modelo: 'gemini-3.5-flash-lite', entrada: 1e6, salida: 0, ms: Date.parse('2026-12-04T15:00:00Z') });
  // El panel, y un modelo sin precio.
  GI.anotar(db, { origen: 'panel', modelo: 'gemini-3.5-flash-lite', entrada: 1e6, salida: 0, ms: Date.parse('2026-12-04T15:00:00Z') });
  GI.anotar(db, { botId: 1, origen: 'WFdemo01', ejecucion: 'x', nodo: 'n', modelo: 'modelo-raro', entrada: 10, salida: 1, ms: Date.parse('2026-12-04T15:00:00Z') });
  // Noviembre no entra en diciembre.
  GI.anotar(db, { botId: 1, origen: 'WFdemo01', ejecucion: 'nov', nodo: 'n', modelo: 'gemini-3.5-flash-lite', entrada: 1e7, salida: 0, ms: Date.parse('2026-11-20T15:00:00Z') });
  assert.ok(GI.guardarConfig(db, { bots: { 1: { tope: 0.5, cobro: 30, paga: true }, 2: { tope: 15, paga: false } } }).ok);

  const r = GI.resumen(db, '2026-12', { ahora: AHORA });
  const demo = r.bots.find((b) => b.id === 1), otro = r.bots.find((b) => b.id === 2);
  assert.equal(demo.llamadas, 101);
  assert.equal(demo.gasto, 0.3125);
  assert.equal(demo.estadoPct, undefined);
  assert.equal(demo.estimadoPct, 99);
  // Pasó 14,5 de 31 días: la proyección es el gasto / la fracción del mes.
  assert.ok(demo.proyeccionGasto > 0.6 && demo.proyeccionGasto < 0.7, String(demo.proyeccionGasto));
  assert.equal(demo.estado, 'rumbo', 'va a pasar el tope de 0,50');
  assert.equal(demo.parteDelCobro, Math.round((demo.proyeccionGasto / 30) * 100));
  assert.equal(otro.gasto, 0, 'clave gratis: no paga');
  assert.equal(otro.equivalente, 0.3, 'pero muestra lo que costaría');
  assert.equal(otro.estado, 'ok');
  assert.equal(r.panel.gasto, 0.3);
  assert.deepEqual(r.sinPrecio, ['modelo-raro']);
  assert.equal(r.total.gasto, 0.6125);
  assert.deepEqual(r.meses, ['2026-12', '2026-11']);
  // Un mes cerrado no se proyecta.
  const nov = GI.resumen(db, '2026-11', { ahora: AHORA });
  assert.equal(nov.bots.find((b) => b.id === 1).proyeccion, nov.bots.find((b) => b.id === 1).equivalente);
  // Pasar el tope.
  GI.guardarConfig(db, { bots: { 1: { tope: 0.3, cobro: 30, paga: true } } });
  assert.equal(GI.resumen(db, '2026-12', { ahora: AHORA }).bots.find((b) => b.id === 1).estado, 'pasado');
});

test('ajustes: precios, topes y aviso se validan', () => {
  const db = base();
  assert.match(GI.guardarConfig(db, { precios: [] }).error, /al menos un precio/);
  assert.match(GI.guardarConfig(db, { precios: [{ modelo: 'Gemini 3!', entrada: 1, salida: 1 }] }).error, /no es válido/);
  assert.match(GI.guardarConfig(db, { precios: [{ modelo: 'gemini-x', desde: '2026-13-40', entrada: 1, salida: 1 }] }).error, /fecha/);
  assert.match(GI.guardarConfig(db, { precios: [{ modelo: 'gemini-x', entrada: -1, salida: 1 }] }).error, /precios/);
  assert.match(GI.guardarConfig(db, { precios: [{ modelo: 'gemini-x', entrada: 1, salida: 1 }, { modelo: 'gemini-x', entrada: 2, salida: 2 }] }).error, /repetido/);
  assert.ok(GI.guardarConfig(db, { precios: [{ modelo: 'gemini-x', entrada: '0.1', salida: '0.4' }] }).ok);
  assert.equal(GI.config(db).precios[0].entrada, 0.1);
  assert.match(GI.guardarConfig(db, { bots: { 99: { tope: 1 } } }).error, /ya no existe/);
  assert.match(GI.guardarConfig(db, { bots: { 1: { tope: 'mucho' } } }).error, /tope/);
  assert.ok(GI.guardarConfig(db, { bots: { 1: { tope: '', paga: true } } }).ok);
  assert.equal(GI.ajusteBot(GI.config(db), 1).tope, null, 'vacío = sin tope');
  assert.equal(GI.ajusteBot(GI.config(db), 2).tope, GI.TOPE_BASE, 'sin cargar = tope de base');
  assert.match(GI.guardarConfig(db, { aviso: { numero: '123' } }).error, /número/);
  assert.match(GI.guardarConfig(db, { aviso: { botId: 99 } }).error, /no existe/);
  assert.ok(GI.guardarConfig(db, { aviso: { numero: '+54 9 11 5555-0000', botId: 1 } }).ok);
  assert.equal(GI.config(db).aviso.numero, '5491155550000');
});

test('aviso de tope: una vez por bot y por mes, por push y WhatsApp; si nada sale, reintenta después', async () => {
  const db = base();
  db.prepare("INSERT INTO usuarios (empresa_id, nombre, email, clave, rol) VALUES (NULL, 'Admin', 'super@example.com', 'x', 'superadmin')").run();
  for (let i = 0; i < 100; i++) GI.anotar(db, { botId: 1, origen: 'WFdemo01', ejecucion: String(i), nodo: 'n', modelo: 'gemini-3.5-flash-lite', entrada: 10000, salida: 50, ms: Date.parse('2026-12-03T15:00:00Z') });
  GI.guardarConfig(db, { bots: { 1: { tope: 0.5, cobro: 30 } }, aviso: { numero: '5491155550000', botId: 2 } });
  const enviados = [], pushes = [];
  let whatsappAnda = true;
  const evolution = { enviarTexto: async (inst, num, txt) => { if (!whatsappAnda) throw new Error('caído'); enviados.push({ inst, num, txt }); } };
  const push = { avisarUsuario: async (id, a) => { pushes.push(a); return 1; } };
  let t = AHORA;
  const g = GI.crear({ db, n8n: null, evolution, push, ahora: () => t });
  const r1 = await g.revisarTopes();
  assert.deepEqual(r1.map((x) => [x.bot, x.tipo]), [[1, 'rumbo']]);
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].inst, 'otro');
  assert.match(enviados[0].txt, /Bot Demo/);
  assert.match(enviados[0].txt, /cierra el mes en USD/);
  assert.match(enviados[0].txt, /paga USD 30,00/);
  assert.equal(pushes.length, 1);
  assert.equal((await g.revisarTopes()).length, 0, 'no repite el mismo aviso');
  // Pasa el tope: sale el otro aviso, una vez.
  GI.guardarConfig(db, { bots: { 1: { tope: 0.25, cobro: 30 } } });
  const r2 = await g.revisarTopes();
  assert.deepEqual(r2.map((x) => x.tipo), ['pasado']);
  assert.match(enviados[1].txt, /pasó el tope de USD 0,25/);
  assert.equal((await g.revisarTopes()).length, 0);
  // Mes nuevo, todo caído: no marca nada y reintenta a los 30 minutos.
  t = Date.parse('2027-01-20T15:00:00Z');
  for (let i = 0; i < 100; i++) GI.anotar(db, { botId: 1, origen: 'WFdemo01', ejecucion: 'e' + i, nodo: 'n', modelo: 'gemini-3.5-flash-lite', entrada: 10000, salida: 50, ms: Date.parse('2027-01-03T15:00:00Z') });
  whatsappAnda = false;
  const g2 = GI.crear({ db, n8n: null, evolution, push: null, ahora: () => t });
  assert.equal((await g2.revisarTopes()).length, 0);
  whatsappAnda = true;
  assert.equal((await g2.revisarTopes()).length, 0, 'espera media hora');
  t += 31 * 60000;
  assert.equal((await g2.revisarTopes()).length, 1);
  // Clave gratis o sin tope: nunca avisa.
  GI.guardarConfig(db, { bots: { 1: { tope: 0.01, paga: false } } });
  t = Date.parse('2027-02-20T15:00:00Z');
  GI.anotar(db, { botId: 1, origen: 'WFdemo01', ejecucion: 'feb', nodo: 'n', modelo: 'gemini-3.5-flash-lite', entrada: 1e7, salida: 0, ms: Date.parse('2027-02-03T15:00:00Z') });
  assert.equal((await g2.revisarTopes()).length, 0);
});

test('lo que gasta el panel en Gemini se anota solo', async () => {
  const db = base();
  const respuesta = (d, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => d, clone() { return respuesta(d, ok); } });
  const fetchFn = async (url) => (String(url).includes('generativelanguage')
    ? respuesta({ modelVersion: 'gemini-3.5-flash-lite', usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 80, thoughtsTokenCount: 20 } })
    : respuesta({}));
  const g = GI.crear({ db, n8n: null, evolution: {}, ahora: () => AHORA });
  const f = GI.medirFetch(fetchFn, (u) => g.anotarPanel(u));
  await f('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', {});
  await f('https://otra.cosa/api', {});
  await new Promise((ok) => setTimeout(ok, 10));
  const filas = db.prepare('SELECT * FROM ia_uso').all();
  assert.equal(filas.length, 1);
  assert.equal(filas[0].bot_id, null);
  assert.equal(filas[0].entrada, 1200);
  assert.equal(filas[0].salida, 100);
  assert.equal(filas[0].dia, '2026-12-15');
  // Si la respuesta no se puede clonar (pruebas viejas), no rompe nada.
  const g2 = GI.medirFetch(async () => ({ ok: true, json: async () => ({}) }), () => { throw new Error('no debería'); });
  assert.ok(await g2('https://generativelanguage.googleapis.com/v1beta/models/x:generateContent'));
});

// ---------- API ----------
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

test('API del gasto: solo el administrador general la ve y la cambia', async () => {
  const db = base();
  usuario(db, { email: 'super@example.com', rol: 'superadmin' });
  usuario(db, { email: 'admin@example.com', rol: 'admin', empresa: 1 });
  const enviados = [];
  const evolution = { enviarTexto: async (i, n, t) => { enviados.push({ i, n, t }); return {}; } };
  const n8n = {
    ejecuciones: async (wf) => ({ data: wf === 'WFdemo01' ? [ejecucion(80, { startedAt: new Date(Date.now() - 3600e3).toISOString() })] : [] }),
    workflows: async () => ({ data: [{ id: 'WFweb0001', name: 'Bot Demo web', active: true }, { id: 'WFviejo01', name: 'Viejo', isArchived: true }] }),
    fallas: async () => ({ data: [] }),
  };
  const ant = process.env.N8N_API_KEY;
  process.env.N8N_API_KEY = 'clave-de-prueba';
  try {
    const app = construir({ db, evolution, n8n, datos: null, logger: false, fetchFn: async () => { throw new Error('sin red'); } });
    const sup = await entrar(app, 'super@example.com');
    const adm = await entrar(app, 'admin@example.com');
    assert.equal((await pedir(app, adm, 'GET', '/api/gasto')).statusCode, 403);
    assert.equal((await pedir(app, adm, 'PUT', '/api/gasto/ajustes', { bots: { 1: { tope: 1 } } })).statusCode, 403);

    const act = await pedir(app, sup, 'POST', '/api/gasto/actualizar');
    assert.equal(act.statusCode, 200, act.body);
    assert.equal(act.json().ultima.rec.llamadas, 1);
    const g = (await pedir(app, sup, 'GET', '/api/gasto')).json();
    assert.equal(g.bots.find((b) => b.id === 1).llamadas, 1);
    assert.equal(g.ajustes.bots[1].tope, GI.TOPE_BASE);
    assert.equal(g.fuente.url, 'https://aistudio.google.com/docs/pricing');
    assert.ok(g.precios.length > 3);
    assert.equal(g.flujos.length, 2);

    assert.deepEqual((await pedir(app, sup, 'GET', '/api/gasto/workflows')).json().workflows.map((w) => w.id), ['WFweb0001']);
    assert.equal((await pedir(app, sup, 'POST', '/api/gasto/flujos', { workflowId: 'WFweb0001', botId: 1 })).statusCode, 200);
    assert.equal((await pedir(app, sup, 'POST', '/api/gasto/flujos', { workflowId: 'WFdemo01', botId: 2 })).statusCode, 400);
    assert.equal((await pedir(app, sup, 'GET', '/api/gasto')).json().flujos.length, 3);
    assert.equal((await pedir(app, sup, 'DELETE', '/api/gasto/flujos/WFweb0001')).statusCode, 200);
    assert.equal((await pedir(app, sup, 'DELETE', '/api/gasto/flujos/WFweb0001')).statusCode, 404);

    assert.equal((await pedir(app, sup, 'PUT', '/api/gasto/ajustes', { bots: { 1: { tope: 'x' } } })).statusCode, 400);
    assert.equal((await pedir(app, sup, 'PUT', '/api/gasto/ajustes', { bots: { 1: { tope: 20, cobro: 30, paga: true } }, panel: { paga: false } })).statusCode, 200);
    const g2 = (await pedir(app, sup, 'GET', '/api/gasto')).json();
    assert.equal(g2.ajustes.bots[1].tope, 20);
    assert.equal(g2.ajustes.panel.paga, false);

    // Probar el aviso: sin número ni push no sale; con número sale por WhatsApp desde el bot elegido.
    assert.equal((await pedir(app, sup, 'POST', '/api/gasto/aviso/probar')).statusCode, 409);
    await pedir(app, sup, 'PUT', '/api/gasto/ajustes', { aviso: { numero: '5491155550000', botId: 1, activo: true } });
    const pr = await pedir(app, sup, 'POST', '/api/gasto/aviso/probar');
    assert.equal(pr.statusCode, 200, pr.body);
    assert.deepEqual(enviados.map((e) => [e.i, e.n]), [['demo', '5491155550000']]);
    assert.equal((await pedir(app, sup, 'GET', '/api/gasto?mes=2026-11')).json().mes, '2026-11');
    await app.close();
  } finally {
    if (ant === undefined) delete process.env.N8N_API_KEY; else process.env.N8N_API_KEY = ant;
  }
});
