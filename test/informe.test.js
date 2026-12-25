const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const I = require('../src/informe');

// Mes de noviembre de 2026 (hora de Argentina, UTC-3). Todo inventado.
const MES = '2026-11';
const seg = (iso) => Math.floor(Date.parse(iso) / 1000);

test('meses: último mes cerrado, rango en hora de Argentina y hora de armar', () => {
  assert.equal(I.mesCerrado(Date.parse('2026-12-25T11:00:00-03:00')), '2026-11');
  assert.equal(I.mesCerrado(Date.parse('2027-01-01T00:30:00-03:00')), '2026-12', 'el 1 de enero ya cerró diciembre');
  assert.equal(I.mesCerrado(Date.parse('2027-01-01T02:00:00Z')), '2026-11', 'en UTC ya es enero, en Argentina 31/12 a la noche');
  const r = I.rangoMes(MES);
  assert.equal(new Date(r.desde).toISOString(), '2026-11-01T03:00:00.000Z');
  assert.equal(new Date(r.hasta).toISOString(), '2026-12-01T03:00:00.000Z');
  assert.equal(r.ultimo, '2026-11-30');
  assert.equal(I.mesMas('2026-12', 1), '2027-01');
  assert.equal(I.mesMas('2027-01', -1), '2026-12');
  assert.ok(I.mesValido('2026-11'));
  assert.ok(!I.mesValido('2026-13') && !I.mesValido('11/2026'));
  assert.equal(I.nombreMes('2026-11'), 'noviembre de 2026');
  assert.ok(I.esHoraDeArmar(Date.parse('2026-12-01T09:05:00-03:00')));
  assert.ok(!I.esHoraDeArmar(Date.parse('2026-12-01T08:59:00-03:00')));
  assert.ok(!I.esHoraDeArmar(Date.parse('2026-12-02T10:00:00-03:00')));
});

test('tiempos: mide desde el primer mensaje del cliente hasta la respuesta, y cuenta las que quedaron sin respuesta', () => {
  const t0 = Date.parse('2026-11-10T10:00:00-03:00');
  const min = 60000;
  const hasta = I.rangoMes(MES).hasta;
  const r = I.tiempos([
    // Responde el bot en 10 s; después el cliente manda 2 seguidos y contesta una persona a los 20 min.
    [{ ms: t0, deMi: false }, { ms: t0 + 10000, deMi: true }, { ms: t0 + 60 * min, deMi: false }, { ms: t0 + 61 * min, deMi: false }, { ms: t0 + 80 * min, deMi: true }],
    // Nadie le contestó.
    [{ ms: t0, deMi: false }],
    // El negocio escribió primero (no es una respuesta) y el cliente contestó; el negocio respondió a los 2 min.
    [{ ms: t0, deMi: true }, { ms: t0 + min, deMi: false }, { ms: t0 + 3 * min, deMi: true }],
  ], hasta);
  assert.equal(r.contestadas, 3);
  assert.equal(r.medianaSeg, 120);
  assert.equal(r.rapidasPct, 67);
  assert.equal(r.sinRespuesta, 1);
  // Un mensaje del último minuto del mes todavía no cuenta como "sin respuesta".
  assert.equal(I.tiempos([[{ ms: hasta - 60000, deMi: false }]], hasta).sinRespuesta, 0);
  assert.deepEqual(I.tiempos([], hasta), { contestadas: 0, medianaSeg: null, rapidasPct: null, sinRespuesta: 0 });
});

test('gestiones del mes: resueltas y mediana de horas para resolver', () => {
  const r = I.resumenGestiones([
    { numero: 'X-1', area: 'ventas', estado: 'resuelta', creado: '2026-11-10T12:00:00.000Z', resuelta: '2026-11-10 14:00:00' },
    { numero: 'X-2', area: 'ventas', estado: 'resuelta', creado: '2026-11-11T12:00:00.000Z', resuelta: '2026-11-12 00:00:00' },
    { numero: 'X-3', area: 'tecnico', estado: 'abierta', creado: '2026-11-12T12:00:00.000Z', resuelta: null },
  ]);
  assert.equal(r.nuevas, 3);
  assert.equal(r.resueltas, 2);
  assert.equal(r.medianaHorasResolver, 7);
  assert.deepEqual(r.porArea, { ventas: 2, tecnico: 1 });
});

function baseConEmbudo() {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo'), (2, 'Sin Embudo')").run();
  const c = (tel, etapa, monto, motivo) => db.prepare('INSERT INTO contactos (empresa_id, tel, etapa, monto, motivo_perdida, etapa_desde) VALUES (1, ?, ?, ?, ?, ?)')
    .run(tel, etapa, monto, motivo, '2026-11-20 12:00:00').lastInsertRowid;
  const e = (id, de, a, monto, cuando) => db.prepare('INSERT INTO contacto_etapas (contacto_id, de, a, monto, cuando) VALUES (?, ?, ?, ?, ?)').run(id, de, a, monto, cuando);
  const a = c('1100000001', 'ganado', 50000, null);
  e(a, null, 'consulta', null, '2026-11-02 12:00:00'); e(a, 'consulta', 'ganado', 50000, '2026-11-20 12:00:00');
  const b = c('1100000002', 'perdido', null, 'precio');
  e(b, 'presupuesto', 'perdido', null, '2026-11-21 12:00:00');
  const d = c('1100000003', 'presupuesto', 30000, null);
  e(d, null, 'presupuesto', 30000, '2026-11-25 12:00:00');
  const viejo = c('1100000004', 'negociacion', 10000, null);
  e(viejo, null, 'negociacion', 10000, '2026-10-05 12:00:00'); // otro mes
  return db;
}

test('embudo del mes: nuevos, ganados con monto, perdidos con motivo y lo que queda abierto', () => {
  const db = baseConEmbudo();
  const rg = I.rangoMes(MES);
  const e = I.embudoDelMes(db, 1, rg.desde, rg.hasta);
  assert.equal(e.nuevos, 2);
  assert.equal(e.ganados, 1);
  assert.equal(e.montoGanado, 50000);
  assert.equal(e.perdidos, 1);
  assert.deepEqual(e.motivos, { precio: 1 });
  assert.equal(e.conversionPct, 50);
  assert.equal(e.abiertos.cantidad, 2);
  assert.equal(e.abiertos.monto, 40000);
  assert.equal(e.abiertosPorEtapa.presupuesto.cantidad, 1);
  assert.equal(I.embudoDelMes(db, 2, rg.desde, rg.hasta), null, 'una empresa que no usa el embudo no lo muestra');
});

function armar({ geminiStatus = 200 } = {}) {
  const db = baseConEmbudo();
  db.prepare("UPDATE empresas SET marca_nombre = 'Taller Demo SRL' WHERE id = 1").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Bot Demo', 'demo')").run();
  db.prepare("INSERT INTO numeros_equipo (empresa_id, tel, nombre) VALUES (NULL, '1100009999', 'Dueño')").run();
  db.prepare("INSERT INTO gestion_estados (numero, estado, por, actualizado) VALUES ('TD-1001', 'resuelta', 'Admin', '2026-11-10 15:00:00')").run();
  const msg = (jid, iso, texto, fromMe = false) => ({ key: { remoteJid: jid, fromMe }, message: { conversation: texto }, messageTimestamp: seg(iso) });
  const evolution = {
    mensajesTodos: async (inst, pagina) => {
      if (pagina > 1) return { messages: { pages: 1, records: [] } };
      return { messages: { pages: 1, records: [
        msg('5491155550001@s.whatsapp.net', '2026-12-02T10:00:00-03:00', 'diciembre no cuenta'),
        msg('5491155550002@s.whatsapp.net', '2026-11-10T10:00:00-03:00', '¿Cuánto sale cambiar la pantalla?'),
        msg('5491155550002@s.whatsapp.net', '2026-11-10T10:00:30-03:00', 'Hola, sale $50.000', true),
        msg('5491155550003@s.whatsapp.net', '2026-11-15T18:00:00-03:00', '¿Abren el sábado?'),
        msg('5491155550003@s.whatsapp.net', '2026-11-15T18:30:00-03:00', 'Sí, de 10 a 13', true),
        msg('5491155550004@s.whatsapp.net', '2026-11-20T09:00:00-03:00', 'Quiero un presupuesto de formateo'),
        msg('5491100009999@s.whatsapp.net', '2026-11-21T09:00:00-03:00', 'prueba del dueño'),
        msg('5491155550005@s.whatsapp.net', '2026-10-30T09:00:00-03:00', 'octubre no cuenta'),
      ] } };
    },
  };
  const datos = {
    gestiones: async () => [
      { numero: 'TD-1001', area: 'ventas', nombre: 'Cliente Uno', telefono: '5491155550002', creado: '2026-11-10T13:05:00.000Z' },
      { numero: 'TD-1002', area: 'tecnico', nombre: 'Cliente Tres', telefono: '5491155550004', creado: '2026-11-20T12:05:00.000Z' },
    ],
    webCharlas: async () => [],
    webMensajes: async () => [],
    cerrar: async () => {},
  };
  const pedidos = [];
  const fetchFn = async (url, op) => {
    pedidos.push(JSON.parse(op.body));
    const r = { temas: [{ tema: 'Precios de reparaciones', personas: 2 }, { tema: 'Horarios', personas: 1 }], destacado: '' };
    return { ok: geminiStatus === 200, status: geminiStatus, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }] }) };
  };
  return { db, evolution, datos, fetchFn, pedidos };
}

test('armar: junta el mes, lo guarda sin mensajes y lo compara con el mes anterior', async () => {
  process.env.GEMINI_API_KEY = 'clave-de-prueba';
  try {
    const { db, evolution, datos, fetchFn, pedidos } = armar();
    db.prepare("INSERT INTO informes_mensuales (empresa_id, mes, datos) VALUES (1, '2026-10', ?)").run(JSON.stringify({ total: 6, tiempos: { medianaSeg: 60 }, gestiones: { nuevas: 1 }, embudo: { ganados: 0, montoGanado: 0 } }));
    const inf = I.crear({ db, evolution, datos, fetchFn });
    const r = await inf.armar(1, MES, 'Super');
    assert.equal(r.total, 3, 'tres clientes en noviembre, sin el dueño ni otros meses');
    assert.equal(r.whatsapp, 3);
    assert.equal(r.tiempos.contestadas, 2);
    assert.equal(r.tiempos.medianaSeg, 915, 'mediana entre 30 s y 30 min');
    assert.equal(r.tiempos.sinRespuesta, 1);
    assert.equal(r.gestiones.nuevas, 2);
    assert.equal(r.gestiones.resueltas, 1);
    assert.equal(r.embudo.ganados, 1);
    assert.equal(r.temas[0].tema, 'Precios de reparaciones');
    assert.deepEqual(r.anterior, { total: 6, medianaSeg: 60, gestiones: 1, ganados: 0, montoGanado: 0 });
    assert.equal(r.por, 'Super');
    assert.match(r.texto, /Informe de noviembre de 2026 · Taller Demo SRL/);
    assert.match(r.texto, /Le escribieron 3 personas: 3 por WhatsApp y 0 por la web/);
    assert.match(r.texto, /1 ganado \(\$50\.000\)/);
    assert.match(pedidos[0].systemInstruction.parts[0].text, /este mes al asistente virtual de Taller Demo SRL/);
    const fila = db.prepare("SELECT datos FROM informes_mensuales WHERE empresa_id = 1 AND mes = ?").get(MES);
    assert.ok(!fila.datos.includes('pantalla') && !fila.datos.includes('eventos'), 'no se guardan los mensajes');
    await inf.armar(1, MES, 'Super');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM informes_mensuales').get().n, 2, 'rehacer pisa la misma fila');
    assert.deepEqual(inf.meses(1), [MES, '2026-10']);
  } finally { delete process.env.GEMINI_API_KEY; }
});

test('vuelta: el día 1 después de las 9 arma el mes que cerró una sola vez y avisa a la empresa', async () => {
  const { db, evolution, datos, fetchFn } = armar();
  const avisos = [];
  const push = { avisarEmpresa: async (id, a) => { avisos.push({ id, ...a }); return 1; } };
  let ahora = Date.parse('2026-12-01T08:00:00-03:00');
  const inf = I.crear({ db, evolution, datos, fetchFn, push, ahora: () => ahora });
  assert.deepEqual(await inf.vuelta(), [], 'antes de las 9 no arma');
  ahora = Date.parse('2026-12-01T09:10:00-03:00');
  assert.deepEqual(await inf.vuelta(), [1]);
  assert.equal(avisos.length, 1);
  assert.equal(avisos[0].titulo, 'Informe de noviembre de 2026');
  assert.equal(avisos[0].url, '/?informe=2026-11');
  assert.deepEqual(await inf.vuelta(), [], 'no lo arma dos veces');
  process.env.INFORME_MENSUAL = '0';
  try { db.prepare('DELETE FROM informes_mensuales').run(); assert.deepEqual(await inf.vuelta(), []); }
  finally { delete process.env.INFORME_MENSUAL; }
});
