const test = require('node:test');
const assert = require('node:assert/strict');
const { construir } = require('../src/server');
const { abrir } = require('../src/db');
const A = require('../src/auth');
const C = require('../src/clientes');
const CP = require('../src/copiloto');

process.env.COOKIE_SECURE = 'false';

// Mateo (PC Workers) con dos clientes por WhatsApp; uno también tiene una gestión y dejó el teléfono en la web.
function armar({ gemini } = {}) {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'PC Workers'), (2, 'Herlam')").run();
  db.prepare("INSERT INTO bots (empresa_id, nombre, instancia, chat_web) VALUES (1, 'Mateo', 'pcworkers', 'mateo'), (2, 'Lara', 'herlam', NULL)").run();
  const pedidosEvo = [];
  const evolution = {
    estado: async () => ({ instance: { state: 'open' } }),
    chats: async (inst) => (inst === 'pcworkers' ? [
      { remoteJid: '5491155551234@s.whatsapp.net', pushName: 'Carla', lastMessage: { key: { fromMe: false }, message: { conversation: '¿Me lo pueden tener para el viernes?' }, messageTimestamp: 1798041600 } },
      { remoteJid: '98765432101234@lid', pushName: 'Diego', lastMessage: { key: { fromMe: true, remoteJidAlt: '5491166667777@s.whatsapp.net' }, message: { conversation: 'Te pasamos el presupuesto' }, messageTimestamp: 1797951600 } },
      { remoteJid: '123@g.us', pushName: 'Grupo' },
    ] : [
      { remoteJid: '5491155551234@s.whatsapp.net', pushName: 'Carla H', lastMessage: { key: { fromMe: false }, message: { conversation: 'consulta de Herlam' }, messageTimestamp: 1797847200 } },
    ]),
    mensajes: async (inst, jid) => {
      pedidosEvo.push({ inst, jid });
      if (jid !== '5491155551234@s.whatsapp.net') return { messages: { pages: 1, records: [] } };
      return { messages: { pages: 1, records: [
        { key: { id: '1', fromMe: false }, message: { conversation: 'Hola, la notebook no prende' }, messageTimestamp: 1798030800 },
        { key: { id: '2', fromMe: true }, message: { conversation: 'Traela y te hacemos el diagnóstico sin cargo' }, messageTimestamp: 1798030860 },
        { key: { id: '3', fromMe: false }, message: { conversation: '¿Me lo pueden tener para el viernes?' }, messageTimestamp: 1798041600 },
      ] } };
    },
    mensajesTodos: async () => ({ messages: { pages: 1, records: [] } }),
  };
  const datos = {
    gestiones: async (inst) => (inst === 'pcworkers'
      ? [{ numero: 'PCW-1007', area: 'tecnico', resumen: 'Notebook que no prende, quiere retirarla el viernes', nombre: 'Carla', telefono: '5491155551234', creado: '2026-12-23T14:00:00.000Z' }]
      : []),
    respuestas: async () => ({ total: 0, porDia: {}, telefonos: [] }),
    webCharlas: async () => [
      { id: 'web-1', nombre: 'Carla Gómez', telefono: '11 5555-1234', email: 'carla@example.com', empresa: '', localidad: 'Ramos Mejía', primerMensaje: 'Precio de formateo', mensajes: 2, creado: '2026-12-20T10:00:00Z', actualizado: '2026-12-20T10:05:00Z' },
      { id: 'web-2', nombre: 'Sin teléfono', telefono: '', email: '', empresa: '', localidad: '', primerMensaje: 'hola', mensajes: 1, creado: null, actualizado: null },
    ],
    webMensajes: async () => [{ deMi: false, texto: '¿Cuánto sale formatear?' }, { deMi: true, texto: 'Desde $55.000' }],
    instanciaDe: async () => 'pcworkers',
    cerrar: async () => {},
  };
  const llamadasGemini = [];
  const fetchFn = async (url, op) => {
    llamadasGemini.push({ url, cuerpo: JSON.parse(op.body), headers: op.headers });
    const r = gemini || { resumen: 'Carla trae una notebook que no prende y la quiere para el viernes.', termometro: 'caliente', motivo: 'Pidió plazo concreto: el viernes.', proximo_paso: 'Confirmale hoy si llega para el viernes.' };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }], usageMetadata: { totalTokenCount: 900 } }) };
  };
  const app = construir({ db, evolution, datos, logger: false, fetchFn });
  return { db, app, pedidosEvo, llamadasGemini };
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

test('teléfonos: últimos 10 dígitos', () => {
  assert.equal(C.tel10('5491155551234'), '1155551234');
  assert.equal(C.tel10('+54 9 11 5555-1234'), '1155551234');
  assert.equal(C.tel10('123'), '');
  assert.ok(C.telValido('1155551234'));
  assert.ok(!C.telValido('11555'));
});

test('lista de clientes: une WhatsApp (también @lid), gestiones y web por teléfono, y separa empresas', async () => {
  const { db, app } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const s = await entrar(app, 'jp@x.com');
  const r = (await pedir(app, s, 'GET', '/api/clientes')).json();
  const carla = r.clientes.find((c) => c.tel === '1155551234' && c.empresaId === 1);
  assert.ok(carla);
  assert.deepEqual(carla.canales.sort(), ['web', 'whatsapp']);
  assert.equal(carla.gestiones, 1);
  assert.equal(carla.gestionesAbiertas, 1);
  assert.equal(carla.nombre, 'Carla');
  assert.ok(r.clientes.find((c) => c.tel === '1166667777' && c.nombre === 'Diego'), 'el chat @lid se une por el número real');
  assert.ok(r.clientes.find((c) => c.tel === '1155551234' && c.empresaId === 2), 'el mismo número en otra empresa es otra ficha');
  assert.ok(!r.clientes.some((c) => c.nombre === 'Sin teléfono'));
});

test('por ahora la pestaña Clientes es solo del administrador general', async () => {
  delete process.env.CLIENTES_PARA_TODOS;
  const { db, app } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  usuario(db, { email: 'hernan@x.com', rol: 'admin', empresa: 2 });
  assert.equal((await pedir(app, await entrar(app, 'jp@x.com'), 'GET', '/api/yo')).json().clientes, true);
  const s = await entrar(app, 'hernan@x.com');
  assert.equal((await pedir(app, s, 'GET', '/api/yo')).json().clientes, false);
  assert.equal((await pedir(app, s, 'GET', '/api/clientes')).statusCode, 403);
  assert.equal((await pedir(app, s, 'GET', '/api/clientes/2/1155551234')).statusCode, 403);
  assert.equal((await pedir(app, s, 'POST', '/api/clientes/2/1155551234/copiloto')).statusCode, 403);
});

test('con CLIENTES_PARA_TODOS, un agente solo ve los clientes de su empresa', async () => {
  process.env.CLIENTES_PARA_TODOS = '1';
  try {
    const { db, app } = armar();
    usuario(db, { email: 'hernan@x.com', rol: 'agente', empresa: 2 });
    const s = await entrar(app, 'hernan@x.com');
    assert.equal((await pedir(app, s, 'GET', '/api/yo')).json().clientes, true);
    const r = (await pedir(app, s, 'GET', '/api/clientes')).json();
    assert.ok(r.clientes.length >= 1);
    assert.ok(r.clientes.every((c) => c.empresaId === 2));
    assert.equal((await pedir(app, s, 'GET', '/api/clientes/1/1155551234')).statusCode, 404);
  } finally { delete process.env.CLIENTES_PARA_TODOS; }
});

test('ficha: línea de tiempo con WhatsApp, web y gestión; datos sugeridos de la web', async () => {
  const { db, app } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const s = await entrar(app, 'jp@x.com');
  const r = await pedir(app, s, 'GET', '/api/clientes/1/1155551234');
  assert.equal(r.statusCode, 200, r.body);
  const f = r.json();
  assert.equal(f.empresa, 'PC Workers');
  assert.deepEqual(f.linea.map((i) => i.tipo), ['web', 'wa', 'wa', 'gestion', 'wa']);
  assert.equal(f.detectado.email, 'carla@example.com');
  assert.equal(f.detectado.localidad, 'Ramos Mejía');
  assert.equal(f.ia, null);
  assert.equal(f.copiloto.activo, false);
  assert.ok(f.ultimaActividad > 0);
  assert.equal((await pedir(app, s, 'GET', '/api/clientes/1/0000000000')).statusCode, 404);
  assert.equal((await pedir(app, s, 'GET', '/api/clientes/1/abc')).statusCode, 400);
});

test('ficha: si la charla no está en la lista, la busca por el número de la gestión', async () => {
  const { db, app, pedidosEvo } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const s = await entrar(app, 'jp@x.com');
  // Diego (@lid) no tiene gestión: su charla sale de la lista. Carla sí: se pide por su jid.
  await pedir(app, s, 'GET', '/api/clientes/1/1155551234');
  assert.ok(pedidosEvo.some((x) => x.jid === '5491155551234@s.whatsapp.net'));
});

test('datos, etiquetas, etapa y notas del equipo', async () => {
  process.env.CLIENTES_PARA_TODOS = '1';
  const { db, app } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  usuario(db, { email: 'agente@x.com', rol: 'agente', empresa: 1 });
  const s = await entrar(app, 'jp@x.com');
  const mal = await pedir(app, s, 'PATCH', '/api/clientes/1/1155551234', { email: 'no-es-mail' });
  assert.equal(mal.statusCode, 400);
  assert.equal((await pedir(app, s, 'PATCH', '/api/clientes/1/1155551234', { etapa: 'cualquiera' })).statusCode, 400);
  const ok = await pedir(app, s, 'PATCH', '/api/clientes/1/1155551234', { nombre: ' Carla  Gómez ', etapa: 'presupuesto', etiquetas: 'Notebook, urgente, notebook' });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().contacto.nombre, 'Carla Gómez');
  assert.deepEqual(ok.json().contacto.etiquetas, ['notebook', 'urgente']);
  const n = await pedir(app, s, 'POST', '/api/clientes/1/1155551234/notas', { texto: 'Llamó por teléfono, viene el jueves' });
  assert.equal(n.statusCode, 200);
  const f = (await pedir(app, s, 'GET', '/api/clientes/1/1155551234')).json();
  assert.equal(f.contacto.etapa, 'presupuesto');
  assert.ok(f.linea.some((i) => i.tipo === 'nota' && i.texto.includes('jueves')));
  // Un agente no borra la nota de otro.
  const sa = await entrar(app, 'agente@x.com');
  assert.equal((await pedir(app, sa, 'DELETE', `/api/clientes/1/1155551234/notas/${n.json().id}`)).statusCode, 403);
  assert.equal((await pedir(app, s, 'DELETE', `/api/clientes/1/1155551234/notas/${n.json().id}`)).statusCode, 200);
  // La lista muestra la etapa.
  const l = (await pedir(app, s, 'GET', '/api/clientes')).json();
  assert.equal(l.clientes.find((c) => c.tel === '1155551234' && c.empresaId === 1).etapa, 'presupuesto');
  delete process.env.CLIENTES_PARA_TODOS;
});

test('copiloto: apagado sin clave', async () => {
  delete process.env.GEMINI_API_KEY;
  const { db, app, llamadasGemini } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const s = await entrar(app, 'jp@x.com');
  const r = await pedir(app, s, 'POST', '/api/clientes/1/1155551234/copiloto');
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /no está activado/);
  assert.equal(llamadasGemini.length, 0);
});

test('copiloto: analiza, guarda, no repite si nada cambió y respeta el tope del mes', async () => {
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  process.env.COPILOTO_TOPE_MES = '1';
  try {
    const { db, app, llamadasGemini } = armar();
    usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
    const s = await entrar(app, 'jp@x.com');
    const r = await pedir(app, s, 'POST', '/api/clientes/1/1155551234/copiloto');
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().ia.termometro, 'caliente');
    assert.equal(r.json().ia.vigente, true);
    assert.equal(llamadasGemini.length, 1);
    const llamado = llamadasGemini[0];
    assert.equal(llamado.headers['x-goog-api-key'], 'clave-de-prueba');
    assert.match(llamado.url, /models\/gemini-3\.5-flash-lite:generateContent$/);
    const historia = llamado.cuerpo.contents[0].parts[0].text;
    assert.match(historia, /WhatsApp · Cliente: Hola, la notebook no prende/);
    assert.match(historia, /gestión PCW-1007/);
    assert.match(historia, /Charla en la página web/);
    assert.match(llamado.cuerpo.systemInstruction.parts[0].text, /no des porcentajes/i);
    // Sin cambios: devuelve lo guardado sin volver a llamar.
    const otra = await pedir(app, s, 'POST', '/api/clientes/1/1155551234/copiloto');
    assert.equal(otra.json().repetido, true);
    assert.equal(llamadasGemini.length, 1);
    // La ficha lo trae vigente. Una nota nueva lo deja desactualizado.
    assert.equal((await pedir(app, s, 'GET', '/api/clientes/1/1155551234')).json().ia.vigente, true);
    await pedir(app, s, 'POST', '/api/clientes/1/1155551234/notas', { texto: 'Dijo que lo piensa' });
    const f = (await pedir(app, s, 'GET', '/api/clientes/1/1155551234')).json();
    assert.equal(f.ia.vigente, false);
    assert.equal(f.copiloto.usados, 1);
    // Tope del mes: 1 análisis.
    const tope = await pedir(app, s, 'POST', '/api/clientes/1/1155551234/copiloto');
    assert.equal(tope.statusCode, 429);
    assert.equal(llamadasGemini.length, 1);
    // La lista ya muestra el termómetro.
    const l = (await pedir(app, s, 'GET', '/api/clientes')).json();
    assert.equal(l.clientes.find((c) => c.tel === '1155551234' && c.empresaId === 1).termometro, 'caliente');
  } finally {
    delete process.env.GEMINI_API_KEY;
    delete process.env.COPILOTO_TOPE_MES;
  }
});

test('copiloto: valida la respuesta del modelo y borra porcentajes', () => {
  const r = CP.validar({ resumen: 'Quiere comprar.', termometro: 'Frío', motivo: 'Tiene un 80% de chances', proximo_paso: 'Escribile mañana.' });
  assert.equal(r.termometro, 'frio');
  assert.ok(!/%/.test(r.motivo));
  assert.throws(() => CP.validar({ resumen: 'x', termometro: 'hirviendo', motivo: 'x', proximo_paso: 'x' }), /termómetro/);
  assert.throws(() => CP.validar({ resumen: '', termometro: 'tibio', motivo: 'x', proximo_paso: 'x' }), /incompleta/);
});

test('copiloto: errores de Gemini en criollo', async () => {
  const cfg = { clave: 'k', modelo: 'gemini-3.5-flash-lite', tope: 10 };
  const con = (status, error) => async () => ({ ok: false, status, json: async () => ({ error }) });
  await assert.rejects(CP.analizar({ historia: 'x', negocio: 'X', cfg, fetchFn: con(429, {}) }), /cupo/);
  await assert.rejects(CP.analizar({ historia: 'x', negocio: 'X', cfg, fetchFn: con(400, { message: 'API key not valid' }) }), /clave de Gemini/);
  await assert.rejects(CP.analizar({ historia: 'x', negocio: 'X', cfg: { ...cfg, clave: '' } }), /no está activado/);
});

test('transcripción: recorta lo más viejo y deja lo nuevo al final', () => {
  const items = Array.from({ length: 400 }, (_, i) => ({ tipo: 'wa', ts: 1766000000000 + i * 60000, deMi: i % 2 === 1, texto: 'mensaje número ' + i + ' ' + 'x'.repeat(40) }));
  const t = C.transcripcion(items, 3000);
  assert.ok(t.length <= 3100);
  assert.match(t, /recortada/);
  assert.match(t, /mensaje número 399/);
  assert.ok(!/mensaje número 0 /.test(t));
});

// ---------- Embudo ----------
test('embudo: monto en pesos escrito de varias formas', () => {
  assert.equal(C.parsearMonto('150.000'), 150000);
  assert.equal(C.parsearMonto('$ 1.250.000,50'), 1250001);
  assert.equal(C.parsearMonto(85000), 85000);
  assert.equal(C.parsearMonto(''), null);
  assert.equal(C.parsearMonto('mucho'), undefined);
  assert.equal(C.parsearMonto(-5), undefined);
});

test('embudo: cambiar de etapa anota desde cuándo y el historial; perdido pide motivo', async () => {
  const { db, app } = armar();
  usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
  const s = await entrar(app, 'jp@x.com');
  const ruta = '/api/clientes/1/1155551234';
  assert.equal((await pedir(app, s, 'PATCH', ruta, { etapa: 'presupuesto', monto: '85.000' })).statusCode, 200);
  assert.equal((await pedir(app, s, 'PATCH', ruta, { monto: 'muchísimo' })).statusCode, 400);
  // Perdido sin motivo no; con "otro" hace falta una línea.
  const sinMotivo = await pedir(app, s, 'PATCH', ruta, { etapa: 'perdido' });
  assert.equal(sinMotivo.statusCode, 400);
  assert.match(sinMotivo.json().error, /por qué se perdió/);
  assert.equal((await pedir(app, s, 'PATCH', ruta, { etapa: 'perdido', motivo_perdida: 'otro' })).statusCode, 400);
  assert.equal((await pedir(app, s, 'PATCH', ruta, { etapa: 'perdido', motivo_perdida: 'inventado' })).statusCode, 400);
  const ok = await pedir(app, s, 'PATCH', ruta, { etapa: 'perdido', motivo_perdida: 'precio' });
  assert.equal(ok.statusCode, 200, ok.body);
  let f = (await pedir(app, s, 'GET', ruta)).json();
  assert.equal(f.contacto.monto, 85000);
  assert.equal(f.contacto.motivoPerdida, 'precio');
  assert.ok(f.contacto.etapaDesde > 0);
  assert.deepEqual(f.motivos, C.MOTIVOS_PERDIDA);
  // Vuelve a negociación: el motivo se borra. Guardar sin cambiar la etapa no suma historial.
  await pedir(app, s, 'PATCH', ruta, { etapa: 'negociacion' });
  await pedir(app, s, 'PATCH', ruta, { etapa: 'negociacion', nombre: 'Carla' });
  f = (await pedir(app, s, 'GET', ruta)).json();
  assert.equal(f.contacto.motivoPerdida, null);
  const hist = db.prepare('SELECT de, a, monto, por FROM contacto_etapas ORDER BY id').all();
  assert.deepEqual(hist.map((x) => [x.de, x.a]), [[null, 'presupuesto'], ['presupuesto', 'perdido'], ['perdido', 'negociacion']]);
  assert.equal(hist[1].monto, 85000);
  assert.equal(hist[0].por, 'jp');
});

test('embudo: tarjetas por etapa, clientes para clasificar y contadores de 30 días', async () => {
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-25T12:00:00Z');
  try {
    const { db, app } = armar();
    usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
    usuario(db, { email: 'hernan@x.com', rol: 'admin', empresa: 2 });
    const s = await entrar(app, 'jp@x.com');
    await pedir(app, s, 'PATCH', '/api/clientes/1/1155551234', { etapa: 'presupuesto', monto: 85000 });
    await pedir(app, s, 'PATCH', '/api/clientes/1/1199998888', { nombre: 'Viejo', etapa: 'ganado', monto: 40000 });
    // Un ganado de hace dos meses no cuenta en los 30 días.
    await pedir(app, s, 'PATCH', '/api/clientes/1/1188887777', { nombre: 'Más viejo', etapa: 'ganado', monto: 99000 });
    db.prepare("UPDATE contactos SET etapa_desde = '2026-10-01 10:00:00' WHERE tel = '1188887777'").run();
    const r = await pedir(app, s, 'GET', '/api/embudo?empresa=1');
    assert.equal(r.statusCode, 200, r.body);
    const e = r.json();
    assert.equal(e.empresaId, 1);
    assert.deepEqual(e.empresas.map((x) => x.nombre), ['Herlam', 'PC Workers']);
    assert.deepEqual(e.tarjetas.map((t) => t.tel).sort(), ['1155551234', '1188887777', '1199998888']);
    assert.equal(e.tarjetas.find((t) => t.tel === '1155551234').monto, 85000);
    // Diego charló el 22/12 y no tiene etapa: queda para clasificar.
    assert.deepEqual(e.clasificar.map((c) => c.tel), ['1166667777']);
    assert.equal(e.contadores.abiertos.cantidad, 1);
    assert.equal(e.contadores.abiertos.monto, 85000);
    assert.equal(e.contadores.ganados, 1);
    assert.equal(e.contadores.montoGanado, 40000);
    // Sin empresa elegida, la primera por nombre. Hernán solo ve Herlam.
    assert.equal((await pedir(app, s, 'GET', '/api/embudo')).json().empresaId, 2);
    process.env.CLIENTES_PARA_TODOS = '1';
    const sh = await entrar(app, 'hernan@x.com');
    assert.equal((await pedir(app, sh, 'GET', '/api/embudo?empresa=1')).statusCode, 404);
    assert.deepEqual((await pedir(app, sh, 'GET', '/api/embudo')).json().empresas.map((x) => x.id), [2]);
    delete process.env.CLIENTES_PARA_TODOS;
    assert.equal((await pedir(app, sh, 'GET', '/api/embudo')).statusCode, 403);
  } finally { Date.now = realNow; delete process.env.CLIENTES_PARA_TODOS; }
});

test('embudo: el copiloto sugiere la etapa, se muestra si es otra y se puede descartar', async () => {
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  try {
    const { db, app, llamadasGemini } = armar({ gemini: { resumen: 'Pidió precio y se le pasó.', termometro: 'tibio', motivo: 'Pidió precio.',
      proximo_paso: 'Escribile mañana.', etapa_sugerida: 'presupuesto', etapa_motivo: 'Ya se le pasó el precio del diagnóstico.' } });
    usuario(db, { email: 'jp@x.com', rol: 'superadmin' });
    const s = await entrar(app, 'jp@x.com');
    const ruta = '/api/clientes/1/1155551234';
    const r = (await pedir(app, s, 'POST', ruta + '/copiloto')).json();
    assert.equal(r.ia.etapaSugerida, 'presupuesto');
    assert.match(llamadasGemini[0].cuerpo.systemInstruction.parts[0].text, /etapa_sugerida/);
    assert.ok(llamadasGemini[0].cuerpo.generationConfig.responseSchema.properties.etapa_sugerida.enum.includes('ninguna'));
    let l = (await pedir(app, s, 'GET', '/api/clientes')).json();
    assert.deepEqual(l.clientes.find((c) => c.tel === '1155551234' && c.empresaId === 1).sugerida, { etapa: 'presupuesto', motivo: 'Ya se le pasó el precio del diagnóstico.' });
    // Si el equipo ya la puso en esa etapa, no se sugiere más.
    await pedir(app, s, 'PATCH', ruta, { etapa: 'presupuesto' });
    assert.equal((await pedir(app, s, 'GET', ruta)).json().ia.etapaSugerida, null);
    // Otra etapa: se muestra; "no, gracias" la saca.
    await pedir(app, s, 'PATCH', ruta, { etapa: 'consulta' });
    assert.equal((await pedir(app, s, 'GET', ruta)).json().ia.etapaSugerida, 'presupuesto');
    assert.equal((await pedir(app, s, 'POST', ruta + '/sugerencia/descartar')).statusCode, 200);
    assert.equal((await pedir(app, s, 'GET', ruta)).json().ia.etapaSugerida, null);
    l = (await pedir(app, s, 'GET', '/api/clientes')).json();
    assert.equal(l.clientes.find((c) => c.tel === '1155551234' && c.empresaId === 1).sugerida, null);
  } finally { delete process.env.GEMINI_API_KEY; }
});

test('embudo: la etapa sugerida es opcional y se normaliza', () => {
  const base = { resumen: 'x.', termometro: 'tibio', motivo: 'x.', proximo_paso: 'x.' };
  assert.equal(CP.validar({ ...base, etapa_sugerida: 'Negociación', etapa_motivo: 'Pide descuento.' }).etapa_sugerida, 'negociacion');
  assert.equal(CP.validar({ ...base, etapa_sugerida: 'ninguna', etapa_motivo: 'Es un reclamo.' }).etapa_sugerida, null);
  assert.equal(CP.validar(base).etapa_sugerida, null);
});

test('embudo: contadores', () => {
  const ahora = Date.parse('2026-12-25T12:00:00Z');
  const c = C.contadoresEmbudo([
    { etapa: 'consulta', monto: null, etapa_desde: '2026-12-20 10:00:00' },
    { etapa: 'negociacion', monto: 200000, etapa_desde: '2026-12-20 10:00:00' },
    { etapa: 'ganado', monto: 50000, etapa_desde: '2026-12-10 10:00:00' },
    { etapa: 'perdido', monto: 30000, motivo_perdida: 'precio', etapa_desde: '2026-12-11 10:00:00' },
    { etapa: 'perdido', monto: null, motivo_perdida: 'precio', etapa_desde: '2026-09-11 10:00:00' },
    { etapa: null },
  ], { ahora });
  assert.deepEqual(c.abiertos, { cantidad: 2, monto: 200000 });
  assert.equal(c.porEtapa.consulta.sinMonto, 1);
  assert.equal(c.ganados, 1);
  assert.equal(c.perdidos, 1);
  assert.deepEqual(c.motivos, { precio: 1 });
  assert.equal(c.cerrados, 2);
});
