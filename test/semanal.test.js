const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const S = require('../src/semanal');

process.env.COOKIE_SECURE = 'false';

// Semana del lunes 14/12 al domingo 20/12/2026 (hora de Argentina, UTC-3).
const LUNES = '2026-12-14';
const seg = (iso) => Math.floor(Date.parse(iso) / 1000);

test('semanas: lunes de la semana, última semana cerrada y rango en hora de Argentina', () => {
  assert.equal(S.lunesDe(Date.parse('2026-12-20T23:00:00-03:00')), '2026-12-14'); // domingo a la noche
  assert.equal(S.lunesDe(Date.parse('2026-12-21T00:30:00-03:00')), '2026-12-21'); // lunes 00:30 (en UTC todavía era lunes 03:30)
  assert.equal(S.lunesDe(Date.parse('2026-12-21T02:00:00Z')), '2026-12-14');      // en UTC ya es lunes, en Argentina domingo 23 h
  assert.equal(S.semanaCerrada(Date.parse('2026-12-25T11:00:00-03:00')), '2026-12-14');
  const r = S.rango(LUNES);
  assert.equal(new Date(r.desde).toISOString(), '2026-12-14T03:00:00.000Z');
  assert.equal(new Date(r.hasta).toISOString(), '2026-12-21T03:00:00.000Z');
  assert.equal(r.domingo, '2026-12-20');
  assert.ok(S.semanaValida('2026-12-14'));
  assert.ok(!S.semanaValida('2026-12-15'), 'tiene que ser lunes');
  assert.ok(!S.semanaValida('14/12/2026'));
  assert.ok(S.esHoraDeArmar(Date.parse('2026-12-21T09:05:00-03:00')));
  assert.ok(!S.esHoraDeArmar(Date.parse('2026-12-21T08:59:00-03:00')));
  assert.ok(!S.esHoraDeArmar(Date.parse('2026-12-22T10:00:00-03:00')));
});

function armar({ geminiRespuesta, geminiStatus = 200 } = {}) {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'PC Workers'), (2, 'Herlam')").run();
  db.prepare("INSERT INTO bots (empresa_id, nombre, instancia, chat_web) VALUES (1, 'Mateo', 'pcworkers', NULL), (2, 'Lara', 'herlam', 'lara')").run();
  db.prepare("INSERT INTO numeros_equipo (empresa_id, tel, nombre) VALUES (NULL, '1100009999', 'Dueño')").run();
  db.prepare("INSERT INTO gestion_estados (numero, estado, por) VALUES ('HL-1001', 'resuelta', 'Admin')").run();
  const msg = (jid, iso, texto, fromMe = false, alt) => ({ key: { remoteJid: jid, fromMe, remoteJidAlt: alt }, message: { conversation: texto }, messageTimestamp: seg(iso) });
  const evolution = {
    mensajesTodos: async (inst, pagina) => {
      if (inst !== 'herlam' || pagina > 1) return { messages: { pages: 1, records: [] } };
      return { messages: { pages: 1, records: [
        msg('5491177778888@s.whatsapp.net', '2026-12-22T10:00:00-03:00', 'esta semana no cuenta'),
        msg('5491155551234@s.whatsapp.net', '2026-12-16T10:00:00-03:00', 'Hola'),
        msg('5491155551234@s.whatsapp.net', '2026-12-16T10:01:00-03:00', '¿Calibran vaporizadores marca X?'),
        msg('5491155551234@s.whatsapp.net', '2026-12-16T10:02:00-03:00', 'Le paso el presupuesto', true),
        msg('99887766554433@lid', '2026-12-17T15:00:00-03:00', 'Necesito circuitos para gatos', false, '5491166667777@s.whatsapp.net'),
        msg('5491100009999@s.whatsapp.net', '2026-12-18T09:00:00-03:00', 'prueba del dueño'),
        msg('120363@g.us', '2026-12-18T09:00:00-03:00', 'grupo'),
        msg('5491100000000@s.whatsapp.net', '2026-12-10T09:00:00-03:00', 'semana anterior'),
      ] } };
    },
    instancias: async () => [],
  };
  const datos = {
    gestiones: async (inst) => (inst === 'herlam' ? [
      { numero: 'HL-1002', area: 'tecnico', nombre: 'Clínica Uno', telefono: '5491166667777', creado: '2026-12-17T18:10:00.000Z' },
      { numero: 'HL-1001', area: 'ventas', nombre: 'Vete Dos', telefono: '5491100000001', creado: '2026-12-01T12:00:00.000Z' },
      { numero: 'HL-0999', area: 'ventas', nombre: 'Viejo', telefono: '5491100000002', creado: '2026-11-20T12:00:00.000Z' },
    ] : []),
    webCharlas: async () => [
      { id: 'w1', nombre: 'Ana', telefono: '11 4000-1111', email: '', empresa: '', localidad: 'Quilmes', mensajes: 3, creado: '2026-12-19T12:00:00Z', actualizado: '2026-12-19T12:10:00Z' },
      { id: 'w2', nombre: '', telefono: '', email: '', empresa: '', localidad: '', mensajes: 1, creado: '2026-12-15T12:00:00Z', actualizado: '2026-12-15T12:00:00Z' },
      { id: 'w3', nombre: 'Dueño', telefono: '11 0000-9999', email: '', empresa: '', localidad: '', mensajes: 2, creado: '2026-12-16T12:00:00Z', actualizado: '2026-12-16T12:00:00Z' },
      { id: 'w4', nombre: 'Otra semana', telefono: '1144443333', email: '', empresa: '', localidad: '', mensajes: 2, creado: '2026-12-22T12:00:00Z', actualizado: '2026-12-22T12:00:00Z' },
    ],
    webMensajes: async (clave, s) => (s === 'w1'
      ? [{ deMi: false, texto: 'El vaporizador anda raro' }, { deMi: true, texto: 'Le paso con técnico' }, { deMi: false, texto: 'Ana, 1140001111' }]
      : [{ deMi: false, texto: 'hola' }]),
    cerrar: async () => {},
  };
  const pedidosGemini = [];
  const fetchFn = async (url, op) => {
    pedidosGemini.push({ url, cuerpo: JSON.parse(op.body) });
    const r = geminiRespuesta || { temas: [{ tema: 'Calibración de vaporizadores', personas: 2 }, { tema: 'Circuitos', personas: 1 }], destacado: 'Un vaporizador con el anestésico de color raro, llamar al 1140001111.' };
    return { ok: geminiStatus === 200, status: geminiStatus, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }] }) };
  };
  return { db, evolution, datos, fetchFn, pedidosGemini };
}

test('recolectar: cuenta personas de la semana por WhatsApp y web, sin equipo, grupos ni otras semanas', async () => {
  const { db, evolution, datos } = armar();
  const rg = S.rango(LUNES);
  const bots = db.prepare("SELECT b.*, e.nombre AS empresa FROM bots b JOIN empresas e ON e.id = b.empresa_id WHERE b.empresa_id = 2").all();
  const r = await S.recolectar({ bots, evolution, datos, db, excl: new Set(['1100009999']), desde: rg.desde, hasta: rg.hasta });
  assert.equal(r.whatsapp, 2, 'Carla y el @lid; no el dueño, el grupo ni otras semanas');
  assert.equal(r.web, 2, 'Ana y la charla sin datos; no el dueño ni otra semana');
  assert.equal(r.total, 4);
  assert.deepEqual(r.conDatos.map((c) => c.nombre), ['Ana']);
  assert.deepEqual(r.gestionesNuevas.map((g) => g.numero), ['HL-1002']);
  assert.deepEqual(r.gestionesAbiertas.map((g) => g.numero), ['HL-0999', 'HL-1002'], 'HL-1001 está resuelta en el panel');
  // Para la IA van solo los mensajes del cliente, sin saludos sueltos.
  const todos = r.charlas.flat();
  assert.ok(todos.includes('¿Calibran vaporizadores marca X?'));
  assert.ok(!todos.includes('Hola') && !todos.includes('hola'));
  assert.ok(!todos.includes('Le paso el presupuesto'));
  assert.ok(!todos.includes('prueba del dueño'));
});

test('temas: Gemini agrupa sin datos personales; sin clave o sin consultas no llama', async () => {
  const { fetchFn, pedidosGemini } = armar();
  const cfg = { clave: 'x', modelo: 'gemini-3.5-flash-lite' };
  const r = await S.temas({ charlas: [['¿Calibran?'], ['Circuitos']], negocio: 'Herlam', fetchFn, cfg });
  assert.equal(r.ia, 'ok');
  assert.equal(r.temas[0].tema, 'Calibración de vaporizadores');
  assert.equal(r.temas[0].personas, 2);
  assert.ok(!/1140001111/.test(r.destacado), 'saca un teléfono que se le escapó al modelo');
  assert.match(pedidosGemini[0].cuerpo.systemInstruction.parts[0].text, /no pongas nombres, teléfonos/);
  assert.equal((await S.temas({ charlas: [], negocio: 'Herlam', fetchFn, cfg })).ia, 'sin-consultas');
  assert.equal((await S.temas({ charlas: [['x']], negocio: 'Herlam', fetchFn, cfg: { clave: '', modelo: 'm' } })).ia, 'sin-clave');
  assert.equal(pedidosGemini.length, 1);
});

test('temas: si Gemini falla, el resumen sale igual sin temas', async () => {
  const { fetchFn } = armar({ geminiStatus: 400 });
  const r = await S.temas({ charlas: [['¿Calibran?']], negocio: 'Herlam', fetchFn, cfg: { clave: 'x', modelo: 'm' } });
  assert.deepEqual(r.temas, []);
  assert.equal(r.ia, 'error 400');
});

test('armar: guarda una fila por empresa y semana, con temas y texto', async () => {
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  try {
    const { db, evolution, datos, fetchFn, pedidosGemini } = armar();
    const semanal = S.crear({ db, evolution, datos, fetchFn });
    const r = await semanal.armar(2, LUNES, 'Super');
    assert.equal(r.total, 4);
    assert.equal(r.lunes, LUNES);
    assert.equal(r.por, 'Super');
    assert.equal(r.temas.length, 2);
    assert.equal(r.charlas, undefined, 'los mensajes no se guardan');
    assert.match(r.texto, /Resumen semanal de Herlam\* \(14\/12 al 20\/12\)/);
    assert.match(r.texto, /Le escribieron 4 personas: 2 por WhatsApp y 2 por la web/);
    assert.match(r.texto, /1 dejó sus datos: Ana \(Quilmes\)/);
    assert.match(r.texto, /HL-1002 · tecnico · Clínica Uno/);
    assert.ok(!/1140001111|9999/.test(r.texto), 'sin teléfonos en el texto');
    const fila = db.prepare('SELECT * FROM resumenes_semanales WHERE empresa_id = 2').all();
    assert.equal(fila.length, 1);
    assert.ok(!fila[0].datos.includes('marca X'), 'en la base no quedan los mensajes');
    await semanal.armar(2, LUNES, 'Super'); // rehacer pisa la misma fila
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM resumenes_semanales').get().n, 1);
    assert.equal(pedidosGemini.length, 2);
    assert.deepEqual(semanal.semanas(2), [LUNES]);
  } finally { delete process.env.GEMINI_API_KEY; }
});

test('vuelta del lunes: arma cada empresa una sola vez y avisa por push', async () => {
  const { db, evolution, datos, fetchFn } = armar();
  const avisos = [];
  const push = { avisarEmpresa: async (id, a) => { avisos.push({ id, ...a }); } };
  let ahora = Date.parse('2026-12-21T08:00:00-03:00');
  const semanal = S.crear({ db, evolution, datos, fetchFn, push, ahora: () => ahora });
  assert.deepEqual(await semanal.vuelta(), [], 'antes de las 9 no hace nada');
  ahora = Date.parse('2026-12-21T09:10:00-03:00');
  assert.deepEqual((await semanal.vuelta()).sort(), [1, 2]);
  assert.equal(avisos.length, 2);
  const deHerlam = avisos.find((a) => a.id === 2);
  assert.equal(deHerlam.url, '/?semana=2026-12-14');
  assert.match(deHerlam.cuerpo, /Del 14\/12 al 20\/12/);
  assert.deepEqual(await semanal.vuelta(), [], 'la segunda vuelta no repite');
  assert.equal(avisos.length, 2);
});

// ---------- API (necesita las dependencias del panel instaladas) ----------
function usuario(db, A, { email, rol, empresa = null }) {
  db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES (?, ?, ?, ?, ?, 0)')
    .run(empresa, email.split('@')[0], email, A.hashClave('clave-segura-123'), rol);
}
async function entrar(app, A, email) {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-crm': '1' }, payload: { email, clave: 'clave-segura-123' } });
  assert.equal(r.statusCode, 200, r.body);
  return { cookie: `${A.COOKIE}=${r.cookies.find((x) => x.name === A.COOKIE).value}` };
}
const pedir = (app, s, method, url, payload) => app.inject({ method, url, payload, headers: { cookie: s.cookie, 'x-crm': '1' } });

test('API: cada empresa ve solo su resumen; la semana en curso no se puede pedir; rehacer es del administrador general', async () => {
  const { construir } = require('../src/server');
  const A = require('../src/auth');
  const { db, evolution, datos, fetchFn } = armar();
  const app = construir({ db, evolution: { ...evolution, chats: async () => [], estado: async () => ({}) }, datos, logger: false, fetchFn });
  usuario(db, A, { email: 'super@x.com', rol: 'superadmin' });
  usuario(db, A, { email: 'admin2@x.com', rol: 'admin', empresa: 2 });
  const adm = await entrar(app, A, 'admin2@x.com');
  const r = await pedir(app, adm, 'GET', '/api/semanal?semana=' + LUNES);
  assert.equal(r.statusCode, 200, r.body);
  const d = r.json();
  assert.deepEqual(d.empresas.map((e) => e.nombre), ['Herlam']);
  assert.equal(d.rehacer, false);
  assert.ok(d.semanas.includes(S.semanaCerrada()));
  // Pedir otra empresa no la muestra.
  assert.equal((await pedir(app, adm, 'GET', '/api/semanal?empresa=1')).statusCode, 404);
  assert.equal((await pedir(app, adm, 'POST', '/api/semanal/rehacer', { empresa: 2, semana: LUNES })).statusCode, 403);
  const jp = await entrar(app, A, 'super@x.com');
  const re = await pedir(app, jp, 'POST', '/api/semanal/rehacer', { empresa: 2, semana: LUNES });
  assert.equal(re.statusCode, 200, re.body);
  assert.equal(re.json().resumen.total, 4);
  assert.equal((await pedir(app, jp, 'POST', '/api/semanal/rehacer', { empresa: 2, semana: S.lunesDe(Date.now()) })).statusCode, 400);
  // Ya guardado: el admin de la empresa lo ve.
  const otra = (await pedir(app, adm, 'GET', '/api/semanal?semana=' + LUNES)).json();
  assert.equal(otra.resumen.total, 4);
  await app.close();
});
