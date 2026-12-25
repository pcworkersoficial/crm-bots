const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const SG = require('../src/seguimientos');

process.env.COOKIE_SECURE = 'false';

// Todo con datos inventados. Jueves 24/12/2026 a las 10:00 de Argentina (13:00 UTC).
const AHORA = Date.parse('2026-12-24T10:00:00-03:00');
const H = 3600000;

function base() {
  const db = abrir(':memory:');
  db.prepare("INSERT INTO empresas (id, nombre) VALUES (1, 'Taller Demo'), (2, 'Otra Demo')").run();
  db.prepare("INSERT INTO bots (id, empresa_id, nombre, instancia) VALUES (1, 1, 'Bot Demo', 'demo'), (2, 2, 'Bot Otro', 'otro')").run();
  db.prepare(`INSERT INTO usuarios (id, empresa_id, nombre, email, clave, rol, debe_cambiar_clave) VALUES
    (1, NULL, 'Admin', 'admin@example.com', 'x', 'superadmin', 0),
    (2, 1, 'Vendedora', 'vende@example.com', 'x', 'agente', 0),
    (3, 2, 'De otra', 'otra@example.com', 'x', 'agente', 0)`).run();
  db.prepare("INSERT INTO contactos (id, empresa_id, tel, nombre, etapa) VALUES (10, 1, '1100000001', 'Cliente Uno', 'negociacion'), (11, 1, '1100000002', 'Cliente Dos', NULL)").run();
  return db;
}

test('horas: lo que se escribe es hora de Argentina y en la base queda UTC', () => {
  assert.equal(new Date(SG.msDeLocal('2026-12-24', '09:30')).toISOString(), '2026-12-24T12:30:00.000Z');
  assert.equal(SG.local(Date.parse('2026-12-25T02:00:00Z')).fecha, '2026-12-24'); // en UTC ya es 25, acá todavía 24
  assert.equal(SG.cuando(Date.parse('2026-12-24T15:00:00-03:00'), AHORA), 'hoy 15:00');
  assert.equal(SG.cuando(Date.parse('2026-12-25T09:00:00-03:00'), AHORA), 'mañana 9:00');
  assert.equal(SG.cuando(Date.parse('2026-12-23T18:00:00-03:00'), AHORA), 'ayer 18:00');
  assert.equal(SG.cuando(Date.parse('2026-12-28T10:00:00-03:00'), AHORA), 'lunes 28/12 10:00');
});

test('validar: texto, fecha, hora por defecto 9:00 y a quién se puede asignar', () => {
  const db = base();
  assert.match(SG.validar(db, 1, { texto: '  ', fecha: '2026-12-26' }).error, /qué hay que hacer/);
  assert.match(SG.validar(db, 1, { texto: 'Llamar', fecha: '26/12/2026' }).error, /fecha/);
  assert.match(SG.validar(db, 1, { texto: 'Llamar', fecha: '2026-02-30' }).error, /fecha/);
  assert.match(SG.validar(db, 1, { texto: 'Llamar', fecha: '2026-12-26', hora: '25:00' }).error, /hora/);
  const ok = SG.validar(db, 1, { texto: 'Llamar   por el presupuesto', fecha: '2026-12-26', asignado_id: 2 });
  assert.deepEqual(ok.campos, { texto: 'Llamar por el presupuesto', vence: '2026-12-26 12:00:00', asignado_id: 2 });
  assert.equal(SG.validar(db, 1, { texto: 'x', fecha: '2026-12-26', asignado_id: 1 }).campos.asignado_id, 1, 'el admin general puede');
  assert.match(SG.validar(db, 1, { texto: 'x', fecha: '2026-12-26', asignado_id: 3 }).error, /no puede/, 'uno de otra empresa no');
  assert.deepEqual(SG.validar(db, 1, { hora: '15:30', fecha: '2026-12-26' }, { parcial: true }).campos, { vence: '2026-12-26 18:30:00' });
});

test('seguimientos: crear, próximo por cliente, agenda (vencidos, hoy, próximos), hecho y posponer', () => {
  const db = base();
  const u = { id: 2, nombre: 'Vendedora' };
  const mk = (contacto, texto, iso, asignado = null) => SG.crear(db, contacto, { texto, vence: SG.sqlite(Date.parse(iso)), asignado_id: asignado }, u).id;
  const a = mk(10, 'Mandarle el presupuesto', '2026-12-23T18:00:00-03:00', 2);  // venció ayer
  const b = mk(10, 'Confirmar la entrega', '2026-12-24T15:00:00-03:00');        // hoy
  mk(11, 'Volver a escribirle', '2026-12-28T10:00:00-03:00', 1);                 // próximo, de otro
  mk(11, 'Dentro de un mes', '2027-01-24T10:00:00-03:00');                       // fuera de los 7 días

  const prox = SG.proximos(db, [1], AHORA);
  assert.equal(prox.get('1:1100000001').texto, 'Mandarle el presupuesto');
  assert.equal(prox.get('1:1100000001').vencido, true);
  assert.equal(prox.get('1:1100000002').texto, 'Volver a escribirle');

  const ag = SG.agenda(db, 1, { ahora: AHORA });
  assert.deepEqual(ag.vencidos.map((x) => x.texto), ['Mandarle el presupuesto']);
  assert.equal(ag.vencidos[0].contacto, 'Cliente Uno');
  assert.equal(ag.vencidos[0].asignado, 'Vendedora');
  assert.deepEqual(ag.hoy.map((x) => x.texto), ['Confirmar la entrega']);
  assert.deepEqual(ag.proximos.map((x) => x.texto), ['Volver a escribirle']);
  assert.deepEqual(SG.agenda(db, 1, { soloDe: 2, ahora: AHORA }).proximos, [], 'solo los míos o de nadie');
  assert.equal(SG.agenda(db, 2, { ahora: AHORA }).vencidos.length, 0, 'otra empresa no ve nada');

  assert.equal(SG.cuantosVencidos(db, { id: 2, rol: 'agente', empresa_id: 1 }, AHORA), 1);
  assert.equal(SG.cuantosVencidos(db, { id: 3, rol: 'agente', empresa_id: 2 }, AHORA), 0);

  SG.editar(db, a, {}, { hecho: true, por: 'Vendedora' });
  const lista = SG.deContacto(db, 10, AHORA);
  assert.deepEqual(lista.map((x) => [x.texto, Boolean(x.hecho)]), [['Confirmar la entrega', false], ['Mandarle el presupuesto', true]]);
  assert.equal(lista[1].hechoPor, 'Vendedora');
  assert.equal(SG.cuantosVencidos(db, { id: 2, rol: 'agente', empresa_id: 1 }, AHORA), 0);

  db.prepare("UPDATE seguimientos SET avisado = datetime('now') WHERE id = ?").run(b);
  SG.editar(db, b, SG.validar(db, 1, { fecha: '2026-12-25', hora: '10:00' }, { parcial: true }).campos);
  const pos = db.prepare('SELECT vence, avisado FROM seguimientos WHERE id = ?').get(b);
  assert.equal(pos.vence, '2026-12-25 13:00:00');
  assert.equal(pos.avisado, null, 'al posponer vuelve a avisar');
});

test('cliente caliente sin respuesta: WhatsApp del cliente sin contestar o gestión abierta sin tomar', () => {
  const ia = { termometro: 'caliente' };
  const p = (wa, gestiones = []) => ({ wa, gestiones });
  const msg = (horas, deMi = false) => ({ ts: AHORA - horas * H, deMi });
  const o = { horas: 2, ahora: AHORA };
  assert.equal(SG.esperando(p(msg(3)), { etapa: null }, ia, o).por, 'mensaje');
  assert.equal(SG.esperando(p(msg(3)), { etapa: null }, ia, o).razon, 'caliente');
  assert.equal(SG.esperando(p(msg(1)), { etapa: null }, ia, o), null, 'todavía no pasaron las 2 horas');
  assert.equal(SG.esperando(p(msg(3, true)), { etapa: null }, ia, o), null, 'ya le contestaron');
  assert.equal(SG.esperando(p(msg(3)), { etapa: null }, { termometro: 'tibio' }, o), null, 'tibio no avisa');
  assert.equal(SG.esperando(p(msg(3)), { etapa: 'negociacion' }, null, o).razon, 'negociacion');
  assert.equal(SG.esperando(p(msg(3)), { etapa: 'ganado' }, ia, o), null, 'cerrado no avisa');
  assert.equal(SG.esperando(p(msg(24 * 8)), { etapa: null }, ia, o), null, 'más de 7 días ya no avisa');
  const g = [{ numero: 'DEMO-1', estado: 'abierta', creado: new Date(AHORA - 5 * H).toISOString() }, { numero: 'DEMO-2', estado: 'en_curso', creado: new Date(AHORA - 9 * H).toISOString() }];
  const e = SG.esperando(p(msg(4, true), g), { etapa: null }, ia, o);
  assert.equal(e.por, 'gestion');
  assert.equal(e.gestion, 'DEMO-1', 'la que está en curso ya la tomó alguien');
  assert.equal(SG.textoEspera(e, 'Cliente Uno', AHORA), 'Cliente Uno tiene la gestión DEMO-1 abierta hace 5 h y nadie la tomó.');
  assert.equal(SG.textoEspera({ desde: AHORA - 50 * H, por: 'mensaje' }, 'Cliente Dos', AHORA), 'Cliente Dos escribió hace 2 días y nadie le contestó.');
});

test('ajustes: horas de espera y parte diario validados', () => {
  const db = base();
  assert.deepEqual(SG.config(db).calientes, { activo: true, horas: 2 });
  assert.equal(SG.config(db).parte.activo, false);
  assert.match(SG.guardarConfig(db, { calientes: { horas: 0 } }).error, /1 a 72/);
  assert.match(SG.guardarConfig(db, { parte: { activo: true } }).error, /número y el bot/);
  assert.match(SG.guardarConfig(db, { parte: { numero: '123' } }).error, /número completo/);
  assert.match(SG.guardarConfig(db, { parte: { botId: 99 } }).error, /no existe/);
  const r = SG.guardarConfig(db, { calientes: { horas: 4 }, parte: { numero: '11 0000-0099', botId: 1, hora: '08:00', activo: true } });
  assert.deepEqual(r.config.parte, { activo: true, numero: '5491100000099', botId: 1, hora: '08:00' });
  assert.equal(SG.config(db).calientes.horas, 4);
});

// Vigía con Evolution, base de los bots y push de mentira.
function vigia(db, { chats = [], gestiones = [], enviar = async () => ({}) } = {}) {
  const pushes = [], whatsapp = [];
  let ahora = AHORA;
  const evolution = {
    chats: async (inst) => (inst === 'demo' ? chats : []),
    enviarTexto: async (inst, numero, texto) => { await enviar(); whatsapp.push({ inst, numero, texto }); return {}; },
  };
  const datos = { gestiones: async (inst) => (inst === 'demo' ? gestiones : []) };
  const push = {
    hay: () => true,
    avisarUsuario: async (id, a) => { pushes.push({ usuario: id, ...a }); return 1; },
    avisarEmpresa: async (id, a) => { pushes.push({ empresa: id, ...a }); return 1; },
  };
  const v = SG.crearVigia({ db, evolution, datos, push, ahora: () => ahora });
  return { v, pushes, whatsapp, mover: (ms) => { ahora = ms; } };
}
const chat = (num, horas, deMi = false, texto = 'mensaje de prueba') => ({
  remoteJid: num + '@s.whatsapp.net', pushName: 'X', lastMessage: { key: { fromMe: deMi }, message: { conversation: texto }, messageTimestamp: Math.floor((AHORA - horas * H) / 1000) },
});

test('vigía: avisa cada seguimiento vencido una vez, a quien lo tiene o a la empresa', async () => {
  const db = base();
  const u = { id: 2, nombre: 'Vendedora' };
  SG.crear(db, 10, { texto: 'Llamarlo', vence: SG.sqlite(AHORA - 10 * 60000), asignado_id: 2 }, u);
  SG.crear(db, 11, { texto: 'Escribirle', vence: SG.sqlite(AHORA - 60000), asignado_id: null }, u);
  SG.crear(db, 11, { texto: 'Muy viejo', vence: SG.sqlite(AHORA - 30 * H), asignado_id: null }, u);
  SG.crear(db, 11, { texto: 'Todavía no', vence: SG.sqlite(AHORA + H), asignado_id: null }, u);
  const { v, pushes } = vigia(db);
  await v.avisarVencidos();
  assert.deepEqual(pushes.map((p) => [p.usuario || null, p.empresa || null, p.titulo, p.cuerpo]), [
    [2, null, 'Seguimiento: Cliente Uno', 'Llamarlo'],
    [null, 1, 'Seguimiento: Cliente Dos', 'Escribirle'],
  ]);
  assert.equal(pushes[0].url, '/?ficha=1:1100000001');
  await v.avisarVencidos();
  assert.equal(pushes.length, 2, 'no repite');
});

test('vigía: cliente caliente sin respuesta avisa una vez por espera y solo de día', async () => {
  const db = base();
  db.prepare("INSERT INTO contacto_ia (contacto_id, huella, resumen, termometro, motivo, proximo_paso) VALUES (11, 'h', 'r', 'caliente', 'm', 'p')").run();
  const chats = [chat('5491100000001', 3), chat('5491100000002', 5), chat('5491100000003', 6)];
  const { v, pushes, mover } = vigia(db, { chats });
  const r = await v.calientesDe(1);
  assert.deepEqual(r.lista.map((x) => [x.nombre, x.razon]), [['Cliente Dos', 'caliente'], ['Cliente Uno', 'negociacion']], 'el 3 no tiene ficha');
  await v.avisarCalientes();
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].titulo, 'Cliente caliente sin respuesta (Taller Demo)');
  await v.avisarCalientes();
  assert.equal(pushes.length, 2, 'la misma espera no avisa dos veces');
  mover(Date.parse('2026-12-24T23:30:00-03:00'));
  db.prepare('DELETE FROM alertas_calientes').run();
  await v.avisarCalientes();
  assert.equal(pushes.length, 2, 'de noche no avisa');
});

test('parte diario: arma el texto, sale una vez por día a la hora elegida y reintenta si falla', async () => {
  const db = base();
  const u = { id: 2, nombre: 'Vendedora' };
  SG.crear(db, 10, { texto: 'Mandarle el presupuesto', vence: SG.sqlite(Date.parse('2026-12-23T18:00:00-03:00')) }, u);
  SG.crear(db, 11, { texto: 'Confirmar la entrega', vence: SG.sqlite(Date.parse('2026-12-24T15:00:00-03:00')) }, u);
  db.prepare("UPDATE contactos SET monto = 250000 WHERE id = 10").run();
  const gestiones = [{ numero: 'DEMO-7', area: 'ventas', telefono: '5491100000002', estado: 'abierta', creado: new Date(AHORA - 3 * H).toISOString() }];
  let falla = true;
  const { v, whatsapp, mover } = vigia(db, { chats: [chat('5491100000001', 3)], gestiones, enviar: async () => { if (falla) throw new Error('Evolution caído'); } });

  const texto = await v.armarParte();
  assert.match(texto, /Parte del jueves 24\/12/);
  assert.match(texto, /\*Taller Demo\*/);
  assert.match(texto, /Vencidos: 1\n  • Cliente Uno: Mandarle el presupuesto \(ayer 18:00\)/);
  assert.match(texto, /Para hoy: 1\n  • Cliente Dos: Confirmar la entrega \(15:00\)/);
  assert.match(texto, /Calientes esperando respuesta: 1\n  • Cliente Uno escribió hace 3 h/);
  assert.match(texto, /Gestiones sin resolver: 1/);
  assert.match(texto, /Embudo: 1 en curso \(\$ 250\.000\)/);
  assert.doesNotMatch(texto, /Otra Demo/, 'una empresa sin nada no aparece');

  SG.guardarConfig(db, { parte: { numero: '1100000099', botId: 1, hora: '08:30', activo: true } });
  mover(Date.parse('2026-12-24T08:00:00-03:00'));
  assert.equal(await v.revisarParte(), null, 'todavía no es la hora');
  mover(Date.parse('2026-12-24T08:31:00-03:00'));
  assert.equal(await v.revisarParte(), null, 'falló');
  mover(Date.parse('2026-12-24T08:45:00-03:00'));
  falla = false;
  assert.equal(await v.revisarParte(), null, 'espera 30 minutos antes de reintentar');
  mover(Date.parse('2026-12-24T09:02:00-03:00'));
  const r = await v.revisarParte();
  assert.equal(r.ok, true);
  assert.deepEqual([whatsapp[0].inst, whatsapp[0].numero], ['demo', '5491100000099']);
  mover(Date.parse('2026-12-24T18:00:00-03:00'));
  assert.equal(await v.revisarParte(), null, 'una vez por día');
  assert.equal(whatsapp.length, 1);
});

test('parte diario: sin nada pendiente lo dice', () => {
  const t = SG.textoParte([{ nombre: 'Demo', vencidos: [], hoy: [], calientes: [], gestionesAbiertas: 0, enCurso: { cantidad: 0, monto: 0 }, ganadosAyer: 0 }], { ahora: AHORA, url: '' });
  assert.match(t, /no hay nada pendiente/);
});
