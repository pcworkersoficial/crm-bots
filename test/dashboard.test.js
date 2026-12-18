const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const D = require('../src/datosbots');
const G = require('../src/gestiones');
const alertas = require('../src/alertas');

process.env.COOKIE_SECURE = 'false';

const AHORA = Date.parse('2026-12-12T15:00:00Z');
const haceHoras = (h) => new Date(AHORA - h * 3600e3).toISOString();

test('columna de fecha de bot_gestiones: usa la preferida o la primera de tipo fecha', () => {
  assert.equal(D.columnaFecha([{ column_name: 'numero', data_type: 'text' }, { column_name: 'creado', data_type: 'timestamp with time zone' }]), 'creado');
  assert.equal(D.columnaFecha([{ column_name: 'cuando', data_type: 'timestamp without time zone' }]), 'cuando');
  assert.equal(D.columnaFecha([{ column_name: 'numero', data_type: 'text' }]), null);
});

test('resumen de atención: período, áreas, pendientes, demoradas y cuánto resolvió solo', () => {
  const gestiones = [
    { numero: 'HL-1003', area: 'ventas', telefono: '5491100000003', creado: haceHoras(2), estado: 'abierta' },
    { numero: 'HL-1002', area: 'tecnico', telefono: '5491100000002', creado: haceHoras(30), estado: 'en_curso' },
    { numero: 'HL-1001', area: 'ventas', telefono: '5491100000001', creado: haceHoras(24 * 10), estado: 'resuelta' },
  ];
  const respuestas = { total: 40, porDia: {}, telefonos: ['5491100000002', '5491100000003', '5491100000004', '5491100000005'] };
  const r = G.resumir({ gestiones, respuestas, dias: 7, ahora: AHORA });
  assert.equal(r.gestionesPeriodo, 2); // la de hace 10 días queda afuera de los 7
  assert.deepEqual(r.porArea, { ventas: 1, tecnico: 1 });
  assert.equal(r.pendientes, 2);
  assert.equal(r.demoradas, 1); // HL-1002 lleva más de 24 h sin resolver
  assert.equal(r.charlasBot, 4);
  assert.equal(r.resolvioSolo, 50); // 2 de 4 charlas terminaron en gestión
  assert.equal(r.respuestasBot, 40);
  const r30 = G.resumir({ gestiones, respuestas: null, dias: 30, ahora: AHORA });
  assert.equal(r30.gestionesPeriodo, 3);
  assert.equal(r30.resolvioSolo, null);
});

test('datosbots arma consultas sin suponer columnas y respeta el período', async () => {
  const vistas = [];
  const consultar = async (sql, params) => {
    vistas.push({ sql, params });
    if (sql.includes('information_schema')) {
      return [{ column_name: 'numero', data_type: 'text' }, { column_name: 'instancia', data_type: 'text' },
        { column_name: 'area', data_type: 'text' }, { column_name: 'telefono', data_type: 'text' },
        { column_name: 'creado', data_type: 'timestamp with time zone' }];
    }
    if (sql.includes('FROM bot_gestiones')) return [{ numero: 'HL-1001', area: 'iso', telefono: '+54 9 11', creado: new Date(AHORA) }];
    if (sql.includes('GROUP BY')) return [{ fecha: '2026-12-11', n: 3 }, { fecha: '2026-12-12', n: '2' }];
    if (sql.includes('DISTINCT telefono')) return [{ telefono: '549111' }];
    return [];
  };
  const d = D.crear({ consultar });
  const g = await d.gestiones('herlam', 30);
  assert.equal(g[0].telefono, '54911');
  assert.equal(g[0].resumen, '');
  const q = vistas.find((v) => v.sql.includes('FROM bot_gestiones'));
  assert.ok(!q.sql.includes('"nombre"'), 'no pide columnas que no existen');
  assert.deepEqual(q.params, ['herlam', 30]);
  const r = await d.respuestas('herlam', 7);
  assert.equal(r.total, 5);
  assert.deepEqual(r.porDia, { '2026-12-11': 3, '2026-12-12': 2 });
});

// ---------- API ----------
function armar({ n8n } = {}) {
  const db = abrir(':memory:');
  const evolution = {
    estado: async () => ({ instance: { state: 'open' } }),
    chats: async () => [],
    mensajesTodos: async () => ({ messages: { pages: 1, records: [] } }),
  };
  const filas = {
    herlam: [{ numero: 'HL-1001', area: 'ventas', resumen: 'Pide precio', nombre: 'Ana', telefono: '5491100000001', creado: new Date().toISOString() }],
    pcworkers: [{ numero: 'PCW-1001', area: 'general', resumen: 'Notebook', nombre: 'Beto', telefono: '5491100000002', creado: new Date().toISOString() }],
  };
  const datos = {
    respuestas: async () => ({ total: 7, porDia: {}, telefonos: ['5491100000001', '5491100000009'] }),
    gestiones: async (inst) => filas[inst] || [],
    instanciaDe: async (n) => Object.keys(filas).find((k) => filas[k].some((g) => g.numero === n)) || null,
    cerrar: async () => {},
  };
  const app = construir({ db, evolution, datos, n8n, logger: false });
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Herlam'), (2, 'PC Workers')").run();
  db.prepare("INSERT INTO bots (empresa_id, nombre, instancia) VALUES (1, 'Lara', 'herlam'), (2, 'Mateo', 'pcworkers')").run();
  const usuario = (email, rol, empresa) => db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, 0)')
    .run(empresa, email.split('@')[0], email, A.hashClave('clave-segura-123'), rol);
  usuario('jp@x.com', 'superadmin', null);
  usuario('herlam@x.com', 'agente', 1);
  return { db, app };
}
async function entrar(app, email) {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email, clave: 'clave-segura-123' } });
  assert.equal(r.statusCode, 200, r.body);
  return `${A.COOKIE}=${r.cookies.find((x) => x.name === A.COOKIE).value}`;
}
const pedir = (app, cookie, method, url, payload) => app.inject({ method, url, payload, headers: { cookie, 'x-crm': '1' } });

test('dashboard: cada cliente ve solo sus bots, con gestiones y respuestas', async () => {
  const { app } = armar();
  const c = await entrar(app, 'herlam@x.com');
  const r = (await pedir(app, c, 'GET', '/api/resumen?dias=30')).json();
  assert.equal(r.length, 1);
  assert.equal(r[0].nombre, 'Lara');
  assert.equal(r[0].periodo, 30);
  assert.equal(r[0].dias.length, 30);
  assert.equal(r[0].atencion.respuestasBot, 7);
  assert.equal(r[0].atencion.resolvioSolo, 50);
  assert.equal(r[0].atencion.pendientes, 1);
  const g = (await pedir(app, c, 'GET', '/api/gestiones')).json();
  assert.deepEqual(g.gestiones.map((x) => x.numero), ['HL-1001']);
  const s = await entrar(app, 'jp@x.com');
  const todas = (await pedir(app, s, 'GET', '/api/gestiones')).json();
  assert.equal(todas.gestiones.length, 2);
});

test('gestiones: cambiar el estado, con permisos por empresa', async () => {
  const { app } = armar();
  const c = await entrar(app, 'herlam@x.com');
  assert.equal((await pedir(app, c, 'PATCH', '/api/gestiones/PCW-1001', { estado: 'resuelta' })).statusCode, 404);
  assert.equal((await pedir(app, c, 'PATCH', '/api/gestiones/HL-1001', { estado: 'cualquiera' })).statusCode, 400);
  assert.equal((await pedir(app, c, 'PATCH', '/api/gestiones/HL-1001', { estado: 'resuelta' })).statusCode, 200);
  const g = (await pedir(app, c, 'GET', '/api/gestiones')).json().gestiones[0];
  assert.equal(g.estado, 'resuelta');
  assert.equal(g.estadoPor, 'herlam');
  const solo = (await pedir(app, c, 'GET', '/api/gestiones?estado=abierta')).json();
  assert.equal(solo.gestiones.length, 0);
  const r = (await pedir(app, c, 'GET', '/api/resumen')).json();
  assert.equal(r[0].atencion.pendientes, 0);
});

test('alertas de n8n: solo el administrador general, agrupadas por workflow', async () => {
  alertas.limpiarCache();
  const ahora = new Date().toISOString();
  const n8n = {
    fallas: async () => ({ data: [
      { id: '1', workflowId: 'w1', startedAt: ahora }, { id: '2', workflowId: 'w1', startedAt: ahora },
      { id: '3', workflowId: 'w2', startedAt: '2020-01-01T00:00:00Z' },
      { id: '4', workflowId: 'w3', startedAt: ahora }, { id: '5', workflowId: 'w4', startedAt: ahora },
      { id: '6', workflowId: 'w5', startedAt: ahora }, { id: '7', workflowId: 'borrado', startedAt: ahora },
    ] }),
    workflows: async () => ({ data: [
      { id: 'w1', name: 'Lara directa' }, { id: 'w2', name: 'Mateo' },
      { id: 'w3', name: 'TEMP prueba credencial Evolution' },
      { id: 'w4', name: 'Lara - prueba de prompt recortado (no publicar)' },
      { id: 'w5', name: 'Mateo viejo', isArchived: true },
    ] }),
  };
  const { app } = armar({ n8n });
  const c = await entrar(app, 'herlam@x.com');
  assert.equal((await pedir(app, c, 'GET', '/api/alertas')).statusCode, 403);
  const s = await entrar(app, 'jp@x.com');
  const antes = process.env.N8N_API_KEY;
  process.env.N8N_API_KEY = 'x';
  try {
    const r = (await pedir(app, s, 'GET', '/api/alertas')).json();
    assert.equal(r.n8n.total, 2);
    assert.deepEqual(r.n8n.workflows.map((w) => [w.nombre, w.cantidad]), [['Lara directa', 2]]);
  } finally {
    if (antes === undefined) delete process.env.N8N_API_KEY; else process.env.N8N_API_KEY = antes;
  }
});

test('alertas de n8n: reconoce los workflows de prueba por el nombre', () => {
  for (const n of ['TEMP prueba credencial Evolution', 'Lara (no publicar)', 'test webhook', 'fabrica-ferre-prueba']) assert.ok(alertas.esDePrueba(n), n);
  for (const n of ['Lara directa (Evolution) - Herlam', 'Mateo directo v3 (router) - pcworkers', 'Contador bots (para la web)', 'Temporada']) assert.ok(!alertas.esDePrueba(n), n);
});
