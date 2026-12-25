const test = require('node:test');
const assert = require('node:assert/strict');
const FP = require('../src/fabricaPlantilla');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');

process.env.COOKIE_SECURE = 'false';
const PLANTILLA = require('./fixtures/plantilla-bot.json');
const copia = (x) => JSON.parse(JSON.stringify(x));
const base = { nombre_bot: 'Tobi', negocio: 'Ferretería El Tornillo', rubro: 'Ferretería y pinturería en Haedo.',
  horarios: 'Lun a vie 8 a 18', menu_opciones: '1. Productos y precios\n2) Horarios y ubicación\nEstado de mi gestión',
  areas: 'Ventas\npresupuestos: Presupuestos para obra' };
const config = (wf) => Object.fromEntries(wf.nodes.find((n) => n.name === 'Config').parameters.assignments.assignments.map((a) => [a.name, a.value]));
// Evalúa la condición de "¿Mensaje válido?" como lo haría n8n.
function valida(wf, mensaje, conf, modo = 'production') {
  const expr = wf.nodes.find((n) => n.name === '¿Mensaje válido?').parameters.conditions.conditions[0].leftValue;
  const cuerpo = expr.replace(/^=\{\{/, '').replace(/\}\}\s*$/, '');
  const $ = (n) => ({ first: () => ({ json: n === 'Mensaje' ? mensaje : conf }) });
  return new Function('$', '$execution', 'return ' + cuerpo)($, { mode: modo });
}

test('plantilla: menú, áreas y catálogo', () => {
  assert.deepEqual(FP.opcionesMenu(base.menu_opciones), ['Productos y precios', 'Horarios y ubicación', 'Estado de mi gestión']);
  const menu = FP.armarMenu(FP.opcionesMenu(base.menu_opciones));
  assert.match(menu, /1️⃣ \*Productos y precios\*/);
  assert.match(menu, /4️⃣ \*Hablar con una persona\*/); // se agrega sola si falta
  assert.match(menu, /Escribí 0/);
  assert.match(FP.armarMenu(['Turnos', 'Hablar con un asesor'], 'usted'), /Responda con el número[\s\S]*2️⃣ \*Hablar con un asesor\*[\s\S]*Escriba 0/);

  const a = FP.leerAreas(base.areas);
  assert.equal(a.texto, 'ventas: Ventas\npresupuestos: Presupuestos para obra\ngeneral: Atención general');
  assert.equal(a.conGestion, 'ventas, presupuestos');

  const c = FP.leerCatalogo('Producto | Precio\nLátex 20 L | $ 58.900 | 62.000 | sí | pinturas, interior\nMartillo $12.500\nTaladro 13 mm; consultar; ; sin stock\n# comentario');
  assert.deepEqual(c.productos, [
    { n: 'Látex 20 L', p: 58900, o: 62000, c: ['pinturas', 'interior'] },
    { n: 'Martillo', p: 12500 },
    { n: 'Taladro 13 mm', p: 0, s: false },
  ]);
  assert.equal(FP.leerPrecio('1.234,50'), 1234.5);
  assert.equal(FP.leerPrecio('12.5'), 12.5);
});

test('plantilla: validación', () => {
  assert.match(FP.validarDatos({ ...base, menu_opciones: '' }).error, /opción para el menú/);
  assert.match(FP.validarDatos({ ...base, menu_opciones: Array.from({ length: 10 }, (_, i) => 'Op ' + i).join('\n') }).error, /hasta 9/);
  assert.match(FP.validarDatos({ ...base, areas: '[completar: áreas]' }).error, /completar/);
  assert.match(FP.validarDatos({ ...base, catalogo_url: 'ftp://x' }).error, /http/);
  assert.match(FP.validarDatos({ ...base, catalogo_url: 'https://x.com/c.json', catalogo: 'a | 1' }).error, /no los dos/);
  assert.match(FP.validarDatos({ ...base, prefijo_gestion: 'UC' }).error, /ya lo usa/);
  const v = FP.validarDatos({ ...base, catalogo: 'a | 1' });
  assert.equal(v.datos.motor, 'plantilla');
  assert.equal(v.catalogo, 'a | 1');
  assert.equal(v.datos.catalogo, undefined, 'el catálogo no va en los datos (es largo)');
});

test('plantilla: clona la Plantilla y carga el Config', () => {
  const { datos } = FP.validarDatos(base);
  const cfg = { evoUrl: 'http://evo:8080', credPostgres: { id: 'pg1', name: 'PG' }, credGemini: { id: '', name: '' }, credEvolution: null };
  const wf = FP.workflow(copia(PLANTILLA), { instancia: 'el-tornillo', datos, numeroPrueba: '5491100000000', clavePrueba: 'secreta', catalogoUrl: 'http://crm-bots:3000/catalogo/t.json' }, cfg);
  assert.equal(wf.name, 'Tobi - Ferretería El Tornillo (fábrica)');
  assert.deepEqual(wf.settings, { executionOrder: 'v1', errorWorkflow: 'alertas123' }); // sin campos que la API rechaza
  const evo = wf.nodes.find((n) => n.name === 'Evolution entrante');
  const prueba = wf.nodes.find((n) => n.name === 'Prueba sin WhatsApp');
  assert.equal(evo.parameters.path, 'fabrica-el-tornillo');
  assert.equal(prueba.parameters.path, 'fabrica-el-tornillo-prueba');
  const viejos = PLANTILLA.nodes.filter((n) => n.webhookId).map((n) => n.webhookId);
  assert.ok(!viejos.includes(evo.webhookId) && !viejos.includes(prueba.webhookId), 'webhookId nuevos');
  assert.ok(!wf.nodes.some((n) => /no publicar/i.test(n.parameters?.content || '')), 'se va la nota de la Plantilla');
  assert.ok(wf.nodes.some((n) => n.name === 'Nota de la fábrica'));
  // Credenciales: las del .env si están, si no las de la Plantilla.
  assert.equal(wf.nodes.find((n) => n.name === 'Pausa y anti-bucle').credentials.postgres.id, 'pg1');
  assert.equal(wf.nodes.find((n) => n.name === 'Gemini').credentials.googlePalmApi.id, 'gemPlantilla');
  assert.equal(wf.nodes.find((n) => n.name === 'Responder por Evolution').credentials.httpHeaderAuth.id, 'evoPlantilla');
  const c = config(wf);
  assert.equal(c.bot_id, 'el_tornillo');
  assert.equal(c.asistente, 'Tobi');
  assert.match(c.menu, /3️⃣ \*Estado de mi gestión\*/);
  assert.match(c.datos_negocio, /Horarios: Lun a vie 8 a 18/);
  assert.equal(c.areas_con_gestion, 'ventas, presupuestos');
  assert.equal(c.prefijo_gestion, 'FT');
  assert.equal(c.catalogo_url, 'http://crm-bots:3000/catalogo/t.json');
  assert.equal(c.evolution_url, 'http://evo:8080');
  assert.equal(c.clave_prueba, 'secreta');
  assert.equal(c.modo_prueba, true);
  assert.equal(c.pausa_horas, 12); // lo que la fábrica no toca queda como en la Plantilla
  // Los conectores siguen iguales.
  assert.deepEqual(wf.connections, PLANTILLA.connections);
  // La Plantilla original no se modifica.
  assert.equal(PLANTILLA.nodes.find((n) => n.name === 'Evolution entrante').parameters.path, 'plantilla-bot-evo');
});

test('plantilla: modo prueba en "¿Mensaje válido?"', () => {
  const { datos } = FP.validarDatos(base);
  const wf = FP.workflow(copia(PLANTILLA), { instancia: 'tornillo', datos, numeroPrueba: '5491100000000', clavePrueba: 'secreta' });
  const c = config(wf);
  const msj = { modo: 'whatsapp', valid: true, realDigits: '5491100000000', rawText: 'hola' };
  assert.equal(valida(wf, msj, c), true);
  assert.equal(valida(wf, { ...msj, realDigits: '5491199999999' }, c), false, 'en prueba no le contesta a otros');
  assert.equal(valida(wf, { ...msj, realDigits: '5491199999999' }, { ...c, modo_prueba: false }), true, 'en producción sí');
  assert.equal(valida(wf, { ...msj, valid: false }, c), false);
  // La prueba del panel sigue pidiendo la clave.
  assert.equal(valida(wf, { modo: 'prueba', valid: true, clave: 'secreta', realDigits: 'prueba1' }, c), true);
  assert.equal(valida(wf, { modo: 'prueba', valid: true, clave: 'otra', realDigits: 'prueba1' }, c), false);
  // Actualizar no lo agrega dos veces.
  const otra = FP.actualizarConfig(copia(wf), { instancia: 'tornillo', datos, modoPrueba: false, numeroPrueba: '', clavePrueba: 'secreta' });
  const expr = otra.nodes.find((n) => n.name === '¿Mensaje válido?').parameters.conditions.conditions[0].leftValue;
  assert.equal(expr.split(FP.MARCA_PRUEBA).length, 2);
  assert.equal(config(otra).modo_prueba, false);
});

test('plantilla: avisa si la Plantilla cambió', () => {
  const rota = copia(PLANTILLA);
  rota.nodes = rota.nodes.filter((n) => n.name !== 'Prueba sin WhatsApp');
  rota.nodes.find((n) => n.name === 'Config').parameters.assignments.assignments = [];
  const p = FP.revisarPlantilla(rota);
  assert.ok(p.includes('falta el nodo "Prueba sin WhatsApp"'));
  assert.ok(p.includes('al Config le falta "menu"'));
  const { datos } = FP.validarDatos(base);
  assert.throws(() => FP.workflow(rota, { instancia: 'x1', datos }), /no sirve para la fábrica/);
});

async function armar({ fetchFn } = {}) {
  Object.assign(process.env, { N8N_API_KEY: 'k', EVOLUTION_URL: 'http://evo:8080', EVOLUTION_API_KEY: 'e', N8N_CRED_POSTGRES_ID: 'pg1', N8N_CRED_GEMINI_ID: 'g1' });
  const flujos = {}; const llamadas = [];
  const n8n = {
    crear: async (w) => { const id = 'w' + (Object.keys(flujos).length + 1); flujos[id] = copia(w); llamadas.push('crear'); return { id }; },
    leer: async (id) => { llamadas.push('leer ' + id); return copia(id === 'WMCoFnrKYEmRBUgG' ? PLANTILLA : flujos[id]); },
    actualizar: async (id, w) => { flujos[id] = copia(w); return {}; },
    activar: async () => ({}), desactivar: async () => ({}), borrar: async (id) => { delete flujos[id]; return {}; },
  };
  const evolution = { crearInstancia: async (inst, url) => { llamadas.push('instancia ' + url); return {}; }, borrarInstancia: async () => ({}) };
  const db = abrir(':memory:');
  const app = construir({ db, evolution, n8n, fetchFn, logger: false });
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'El Tornillo')").run();
  db.prepare('INSERT INTO usuarios (nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, 0)').run('JP', 'jp@x.com', A.hashClave('clave-segura-123'), 'superadmin');
  const l = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email: 'jp@x.com', clave: 'clave-segura-123' } });
  const cookie = `${A.COOKIE}=${l.cookies.find((c) => c.name === A.COOKIE).value}`;
  const pedir = (method, url, payload) => app.inject({ method, url, payload, headers: { cookie, 'x-crm': '1' } });
  return { app, db, flujos, llamadas, pedir };
}

test('plantilla: API crea el bot, sirve el catálogo y edita', async () => {
  const { app, db, flujos, llamadas, pedir } = await armar();
  const catalogo = 'Látex 20 L | 58.900\nMartillo | 12.500';
  const prev = (await pedir('POST', '/api/fabrica/vista-previa', { datos: base, catalogo })).json();
  assert.match(prev.prompt, /MENÚ/);
  assert.equal(prev.catalogo.productos, 2);

  const r = await pedir('POST', '/api/fabrica', { empresa_id: 1, instancia: 'tornillo', numero_prueba: '5491100000000', datos: base, catalogo });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(llamadas.includes('leer WMCoFnrKYEmRBUgG'));
  assert.ok(llamadas.includes('instancia http://bots-n8n-1:5678/webhook/fabrica-tornillo'));
  const bot = db.prepare('SELECT * FROM bots WHERE id = ?').get(r.json().id);
  assert.ok(bot.catalogo_token.length >= 30);
  const c = config(flujos[bot.workflow_id]);
  assert.equal(c.catalogo_url, `http://crm-bots:3000/catalogo/${bot.catalogo_token}.json`);
  assert.equal(c.clave_prueba, bot.clave_prueba);

  // n8n lee el catálogo sin sesión, con la llave.
  const cat = await app.inject({ method: 'GET', url: `/catalogo/${bot.catalogo_token}.json` });
  assert.equal(cat.statusCode, 200);
  assert.deepEqual(cat.json().productos, [{ n: 'Látex 20 L', p: 58900 }, { n: 'Martillo', p: 12500 }]);
  assert.equal((await app.inject({ method: 'GET', url: '/catalogo/noexiste-noexiste-noexiste.json' })).statusCode, 404);
  // La llave y el catálogo no salen en la lista de bots.
  const lista = JSON.stringify((await pedir('GET', '/api/bots')).json());
  assert.ok(!lista.includes(bot.catalogo_token) && !lista.includes('Martillo'));
  assert.ok(lista.includes('"tiene_catalogo":true'));
  const datosEdicion = (await pedir('GET', `/api/fabrica/${bot.id}`)).json();
  assert.equal(datosEdicion.catalogo, catalogo);
  assert.equal(datosEdicion.motor, 'plantilla');

  // Editar: cambia el menú, pasa a link externo y el Config se actualiza.
  const u = await pedir('PUT', `/api/fabrica/${bot.id}`, { datos: { ...base, menu_opciones: 'Turnos', catalogo_url: 'https://tienda.example.com/catalogo.json' }, catalogo: '' });
  assert.equal(u.statusCode, 200, u.body);
  const c2 = config(flujos[bot.workflow_id]);
  assert.match(c2.menu, /1️⃣ \*Turnos\*/);
  assert.equal(c2.catalogo_url, 'https://tienda.example.com/catalogo.json');
  assert.equal(db.prepare('SELECT catalogo FROM bots WHERE id = ?').get(bot.id).catalogo, null);
  // Pasar a producción solo cambia el modo.
  assert.equal((await pedir('PUT', `/api/fabrica/${bot.id}`, { modo_prueba: false })).statusCode, 200);
  assert.equal(config(flujos[bot.workflow_id]).modo_prueba, false);
  assert.match(config(flujos[bot.workflow_id]).menu, /Turnos/);
});

test('plantilla: probar desde el panel y bots viejos siguen andando', async () => {
  const pedidos = [];
  const fetchFn = async (url, op) => {
    pedidos.push({ url, op });
    const viejo = op.headers['x-prueba'];
    return { ok: true, status: 200, json: async () => (viejo ? { reply: 'Hola (viejo)', derivar: false }
      : { respuesta: ['Te paso con Ventas', 'Tu número de gestión es *FET-PRUEBA-123*.'], derivado_a: 'ventas', numero_gestion: 'FET-PRUEBA-123' }) };
  };
  const { db, pedir } = await armar({ fetchFn });
  const r = await pedir('POST', '/api/fabrica', { empresa_id: 1, instancia: 'tornillo', numero_prueba: '5491100000000', datos: base });
  const p = (await pedir('POST', `/api/fabrica/${r.json().id}/probar`, { texto: 'quiero un presupuesto', sesion: 's1' })).json();
  assert.equal(p.reply, 'Te paso con Ventas');
  assert.equal(p.mensajes.length, 2);
  assert.equal(p.derivar, true);
  assert.equal(p.motivo, 'ventas');
  assert.equal(p.numero_gestion, 'FET-PRUEBA-123');
  assert.equal(pedidos[0].url, 'http://bots-n8n-1:5678/webhook/fabrica-tornillo-prueba');
  const t1 = JSON.parse(pedidos[0].op.body).telefono;
  await pedir('POST', `/api/fabrica/${r.json().id}/probar`, { texto: 'hola', sesion: 's1' });
  assert.equal(JSON.parse(pedidos[1].op.body).telefono, t1, 'misma charla, mismo teléfono (misma memoria)');

  // Un bot hecho con la fábrica de antes (sin motor) sigue usando su forma de prueba.
  db.prepare(`INSERT INTO bots (empresa_id, nombre, instancia, workflow_id, fabrica, datos, modo_prueba, numero_prueba, clave_prueba)
              VALUES (1, 'Viejo', 'viejo', 'wv', 1, ?, 1, '5491100000000', 'clave-vieja-clave-vieja')`).run(JSON.stringify({ nombre_bot: 'Viejo' }));
  const idViejo = db.prepare("SELECT id FROM bots WHERE instancia = 'viejo'").get().id;
  const pv = (await pedir('POST', `/api/fabrica/${idViejo}/probar`, { texto: 'hola' })).json();
  assert.equal(pv.reply, 'Hola (viejo)');
  assert.equal(pedidos[2].op.headers['x-prueba'], 'clave-vieja-clave-vieja');
});
