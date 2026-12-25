// Seguimientos y alertas (etapa 4 del CRM):
//   - seguimientos: tareas con fecha en la ficha del cliente ("llamarlo el jueves por el presupuesto").
//     Cuando vence, sale un aviso push a quien la tiene asignada (o a toda la empresa si no tiene a nadie).
//   - cliente caliente sin respuesta: el copiloto lo marcó caliente (o está en negociación), escribió por WhatsApp
//     y hace más de X horas que nadie le contesta, o tiene una gestión abierta que nadie tomó. Avisa una vez por espera.
//   - parte diario por WhatsApp: a la hora elegida le manda al administrador general un resumen del día
//     (vencidos, para hoy, calientes esperando, gestiones sin resolver y embudo). Sale por un bot elegido.
// Todo se guarda en el SQLite del panel. Lee Evolution y la base de los bots igual que la ficha; lo único que manda
// para afuera es el parte diario (un mensaje por día al número configurado) y los avisos push.
const C = require('./clientes');
const E = require('./equipo');

const ZONA = process.env.TZ_PANEL || 'America/Argentina/Buenos_Aires';
const HORA_MS = 3600000;
const DIA_MS = 24 * HORA_MS;
const MAX_TEXTO = 300;
const MAX_PENDIENTES_CONTACTO = 30;
const VENTANA_CALIENTE_DIAS = 7;     // una espera más vieja que esto ya no avisa (se ve en la Agenda igual)
const AVISO_VENCIDO_MAX_H = 12;      // un seguimiento que venció hace más de esto no manda push (p. ej. tras un corte)
const numEnv = (v, d) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const ALERTAS_DESDE = numEnv(process.env.ALERTAS_DESDE, 8);   // hora local desde la que salen las alertas de calientes
const ALERTAS_HASTA = numEnv(process.env.ALERTAS_HASTA, 22);  // y hasta la que salen (las de la noche esperan a la mañana)
const PANEL_URL = (process.env.PANEL_URL ?? 'https://panel.pcworkers.com.ar').replace(/\/+$/, '');

// ---------- Horas: lo que escribe el equipo es hora de Argentina; en la base va UTC ----------
const partes = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: ZONA, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
}).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
function desfase(ms) {
  const p = partes(ms);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
// { fecha: 'YYYY-MM-DD', hora: 'HH:MM', dow: 0..6 } en hora local.
function local(ms) {
  const p = partes(ms);
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}`, dow: new Date(`${p.year}-${p.month}-${p.day}T00:00:00Z`).getUTCDay() };
}
// Fecha y hora locales → ms (UTC).
function msDeLocal(fecha, hora) {
  const aprox = Date.parse(`${fecha}T${hora}:00Z`);
  if (!Number.isFinite(aprox)) return null;
  const ms = aprox - desfase(aprox);
  return ms - (desfase(ms) - desfase(aprox)); // por si justo hay cambio de horario
}
const sqlite = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const msSqlite = (v) => (v ? Date.parse(String(v).replace(' ', 'T') + 'Z') : null);
const sumarDias = (fecha, n) => new Date(Date.parse(fecha + 'T00:00:00Z') + n * DIA_MS).toISOString().slice(0, 10);
const fechaValida = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f || '')) && new Date(f + 'T00:00:00Z').toISOString().slice(0, 10) === f;
const horaValida = (h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(h || ''));

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const ddmm = (f) => f.slice(8, 10) + '/' + f.slice(5, 7);
// "hoy 15:00", "mañana 9:00", "ayer 18:00", "jueves 26/12 10:00"
function cuando(ms, ahora = Date.now()) {
  const l = local(ms), hoy = local(ahora).fecha;
  const hm = l.hora.replace(/^0/, '');
  if (l.fecha === hoy) return 'hoy ' + hm;
  if (l.fecha === sumarDias(hoy, 1)) return 'mañana ' + hm;
  if (l.fecha === sumarDias(hoy, -1)) return 'ayer ' + hm;
  return DIAS[l.dow] + ' ' + ddmm(l.fecha) + ' ' + hm;
}

// ---------- Validar lo que carga el equipo ----------
const limpio = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

// Usuarios a los que se les puede asignar un seguimiento de esa empresa: los de la empresa y los administradores generales.
function asignables(db, empresaId) {
  return db.prepare(`SELECT id, nombre FROM usuarios WHERE activo = 1 AND (empresa_id = ? OR rol = 'superadmin') ORDER BY nombre`).all(empresaId);
}

// body: { texto, fecha 'YYYY-MM-DD', hora 'HH:MM', asignado_id }. parcial: solo valida lo que viene (para editar).
// Devuelve { campos } o { error }.
function validar(db, empresaId, b = {}, { parcial = false } = {}) {
  const campos = {};
  if (!parcial || b.texto !== undefined) {
    const t = limpio(b.texto, MAX_TEXTO);
    if (!t) return { error: 'Escribí qué hay que hacer' };
    campos.texto = t;
  }
  if (!parcial || b.fecha !== undefined || b.hora !== undefined) {
    const hora = b.hora === undefined || b.hora === '' ? '09:00' : String(b.hora);
    if (!fechaValida(b.fecha)) return { error: 'Elegí la fecha' };
    if (!horaValida(hora)) return { error: 'La hora no es válida' };
    const ms = msDeLocal(b.fecha, hora);
    if (ms == null) return { error: 'La fecha no es válida' };
    if (ms > Date.now() + 2 * 365 * DIA_MS) return { error: 'Elegí una fecha dentro de los próximos dos años' };
    campos.vence = sqlite(ms);
  }
  if (b.asignado_id !== undefined) {
    if (b.asignado_id === null || b.asignado_id === '' || b.asignado_id === 0) campos.asignado_id = null;
    else {
      const id = Number(b.asignado_id);
      if (!asignables(db, empresaId).some((u) => u.id === id)) return { error: 'Esa persona no puede tener seguimientos de esta empresa' };
      campos.asignado_id = id;
    }
  }
  return { campos };
}

// ---------- Guardar y leer ----------
function crear(db, contactoId, campos, usuario) {
  const pend = db.prepare('SELECT COUNT(*) AS n FROM seguimientos WHERE contacto_id = ? AND hecho IS NULL').get(contactoId).n;
  if (pend >= MAX_PENDIENTES_CONTACTO) return { error: `Este cliente ya tiene ${MAX_PENDIENTES_CONTACTO} seguimientos pendientes` };
  const r = db.prepare('INSERT INTO seguimientos (contacto_id, texto, vence, asignado_id, por, usuario_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(contactoId, campos.texto, campos.vence, campos.asignado_id ?? null, usuario.nombre, usuario.id);
  return { id: r.lastInsertRowid };
}

// El seguimiento con su cliente y empresa (para revisar permisos).
function uno(db, id) {
  return db.prepare(`SELECT s.*, c.empresa_id, c.tel FROM seguimientos s JOIN contactos c ON c.id = s.contacto_id WHERE s.id = ?`).get(Number(id)) || null;
}

// Editar: texto, fecha/hora (posponer: vuelve a avisar), asignado, o marcar hecho / pendiente.
function editar(db, id, campos, { hecho, por } = {}) {
  const sets = [], vals = [];
  for (const k of ['texto', 'vence', 'asignado_id']) if (campos[k] !== undefined) { sets.push(k + ' = ?'); vals.push(campos[k]); }
  if (campos.vence !== undefined) sets.push('avisado = NULL');
  if (hecho === true) { sets.push("hecho = datetime('now')", 'hecho_por = ?'); vals.push(por || null); }
  if (hecho === false) sets.push('hecho = NULL', 'hecho_por = NULL', 'avisado = NULL');
  if (!sets.length) return;
  db.prepare(`UPDATE seguimientos SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

function vista(s, ahora = Date.now()) {
  const vence = msSqlite(s.vence);
  return {
    id: s.id, texto: s.texto, vence, cuando: cuando(vence, ahora), vencido: !s.hecho && vence <= ahora,
    asignadoId: s.asignado_id ?? null, asignado: s.asignado || null, por: s.por || null, usuarioId: s.usuario_id ?? null,
    hecho: msSqlite(s.hecho), hechoPor: s.hecho_por || null, creado: msSqlite(s.creado),
    empresaId: s.empresa_id ?? undefined, tel: s.tel ?? undefined,
  };
}

// Los de una ficha: pendientes (el más próximo primero) y los últimos hechos.
function deContacto(db, contactoId, ahora = Date.now()) {
  if (!contactoId) return [];
  const sql = `SELECT s.*, u.nombre AS asignado FROM seguimientos s LEFT JOIN usuarios u ON u.id = s.asignado_id WHERE s.contacto_id = ?`;
  const pend = db.prepare(sql + ' AND s.hecho IS NULL ORDER BY s.vence').all(contactoId);
  const hechos = db.prepare(sql + ' AND s.hecho IS NOT NULL ORDER BY s.hecho DESC LIMIT 20').all(contactoId);
  return pend.concat(hechos).map((s) => vista(s, ahora));
}

// El próximo pendiente de cada cliente de esas empresas: Map "empresaId:tel" → vista.
function proximos(db, empresaIds, ahora = Date.now()) {
  const m = new Map();
  if (!empresaIds.length) return m;
  const filas = db.prepare(`SELECT s.*, c.empresa_id, c.tel, u.nombre AS asignado FROM seguimientos s JOIN contactos c ON c.id = s.contacto_id
                            LEFT JOIN usuarios u ON u.id = s.asignado_id
                            WHERE s.hecho IS NULL AND c.empresa_id IN (${empresaIds.map(() => '?').join(',')}) ORDER BY s.vence`).all(...empresaIds);
  for (const f of filas) { const k = f.empresa_id + ':' + f.tel; if (!m.has(k)) m.set(k, vista(f, ahora)); }
  return m;
}

// Pendientes de una empresa para la Agenda, separados en vencidos, hoy y próximos 7 días (más allá no se listan).
// soloDe: id de usuario → solo los asignados a esa persona o sin asignar.
function agenda(db, empresaId, { soloDe = null, ahora = Date.now() } = {}) {
  const hoy = local(ahora).fecha;
  const finHoy = msDeLocal(sumarDias(hoy, 1), '00:00');
  const fin7 = msDeLocal(sumarDias(hoy, 8), '00:00');
  const filas = db.prepare(`SELECT s.*, c.empresa_id, c.tel, c.nombre AS contacto, u.nombre AS asignado FROM seguimientos s
                            JOIN contactos c ON c.id = s.contacto_id LEFT JOIN usuarios u ON u.id = s.asignado_id
                            WHERE s.hecho IS NULL AND c.empresa_id = ? AND s.vence < ?
                            ${soloDe ? 'AND (s.asignado_id IS NULL OR s.asignado_id = ?)' : ''} ORDER BY s.vence`)
    .all(...[empresaId, sqlite(fin7)].concat(soloDe ? [soloDe] : []));
  const r = { vencidos: [], hoy: [], proximos: [] };
  for (const f of filas) {
    const v = { ...vista(f, ahora), contacto: f.contacto || '' };
    if (v.vence <= ahora) r.vencidos.push(v); else if (v.vence < finHoy) r.hoy.push(v); else r.proximos.push(v);
  }
  const hechosHoy = db.prepare(`SELECT COUNT(*) AS n FROM seguimientos s JOIN contactos c ON c.id = s.contacto_id
                                WHERE c.empresa_id = ? AND s.hecho >= ?`).get(empresaId, sqlite(msDeLocal(hoy, '00:00'))).n;
  return { ...r, hechosHoy };
}

// Vencidos sin hacer, de las empresas que ve un usuario, que son suyos o de nadie (para el número de la pestaña).
function cuantosVencidos(db, usuario, ahora = Date.now()) {
  const propio = usuario.rol === 'superadmin' ? '' : 'AND c.empresa_id = ?';
  const vals = [sqlite(ahora), usuario.id].concat(usuario.rol === 'superadmin' ? [] : [usuario.empresa_id]);
  return db.prepare(`SELECT COUNT(*) AS n FROM seguimientos s JOIN contactos c ON c.id = s.contacto_id
                     WHERE s.hecho IS NULL AND s.vence <= ? AND (s.asignado_id IS NULL OR s.asignado_id = ?) ${propio}`).get(...vals).n;
}

// ---------- Cliente caliente sin respuesta ----------
// p: persona de C.recolectar; c: contacto (SQLite); ia: último análisis. Devuelve null o
// { desde (ms), por: 'mensaje'|'gestion', razon: 'caliente'|'negociacion', gestion }.
function esperando(p, c, ia, { horas = 2, ahora = Date.now() } = {}) {
  const etapa = c?.etapa || null;
  if (etapa === 'ganado' || etapa === 'perdido') return null;
  const razon = ia?.termometro === 'caliente' ? 'caliente' : etapa === 'negociacion' ? 'negociacion' : null;
  if (!razon) return null;
  const limite = ahora - horas * HORA_MS, viejo = ahora - VENTANA_CALIENTE_DIAS * DIA_MS;
  if (p.wa && !p.wa.deMi && p.wa.ts <= limite && p.wa.ts >= viejo) return { desde: p.wa.ts, por: 'mensaje', razon };
  const abiertas = (p.gestiones || []).filter((g) => g.estado === 'abierta')
    .map((g) => ({ g, t: Date.parse(g.creado || '') })).filter((x) => Number.isFinite(x.t) && x.t <= limite && x.t >= viejo)
    .sort((a, b) => b.t - a.t);
  if (abiertas.length) return { desde: abiertas[0].t, por: 'gestion', razon, gestion: abiertas[0].g.numero };
  return null;
}
const horasDesde = (ms, ahora = Date.now()) => Math.max(1, Math.floor((ahora - ms) / HORA_MS));
function textoEspera(e, nombre, ahora = Date.now()) {
  const h = horasDesde(e.desde, ahora);
  const hace = h >= 48 ? `hace ${Math.floor(h / 24)} días` : `hace ${h} h`;
  return e.por === 'mensaje' ? `${nombre} escribió ${hace} y nadie le contestó.` : `${nombre} tiene la gestión ${e.gestion} abierta ${hace} y nadie la tomó.`;
}

// ---------- Ajustes (los cambia el administrador general) ----------
const CONFIG_BASE = { calientes: { activo: true, horas: 2 }, parte: { activo: false, numero: '', botId: null, hora: '08:30' } };
function config(db) {
  let guardada = {};
  try { guardada = JSON.parse(db.prepare("SELECT valor FROM ajustes WHERE clave = 'seguimientos'").get()?.valor || '{}'); } catch { guardada = {}; }
  return { calientes: { ...CONFIG_BASE.calientes, ...(guardada.calientes || {}) }, parte: { ...CONFIG_BASE.parte, ...(guardada.parte || {}) } };
}
// Valida y guarda. Devuelve { config } o { error }.
function guardarConfig(db, b = {}) {
  const actual = config(db);
  const cal = { ...actual.calientes }, par = { ...actual.parte };
  if (b.calientes) {
    if (b.calientes.activo !== undefined) cal.activo = Boolean(b.calientes.activo);
    if (b.calientes.horas !== undefined) {
      const h = Number(b.calientes.horas);
      if (!Number.isInteger(h) || h < 1 || h > 72) return { error: 'Las horas de espera van de 1 a 72' };
      cal.horas = h;
    }
  }
  if (b.parte) {
    if (b.parte.numero !== undefined) {
      const d = String(b.parte.numero || '').replace(/\D/g, '');
      const num = d.length === 10 ? '549' + d : d.length >= 11 && d.length <= 15 ? d : d ? null : '';
      if (num === null) return { error: 'Poné el número completo, con característica (ej: 11 5384-5275)' };
      par.numero = num;
    }
    if (b.parte.botId !== undefined) {
      const id = b.parte.botId ? Number(b.parte.botId) : null;
      if (id && !db.prepare('SELECT 1 FROM bots WHERE id = ?').get(id)) return { error: 'Ese bot no existe' };
      par.botId = id;
    }
    if (b.parte.hora !== undefined) {
      if (!horaValida(b.parte.hora)) return { error: 'La hora del parte no es válida' };
      par.hora = b.parte.hora;
    }
    if (b.parte.activo !== undefined) par.activo = Boolean(b.parte.activo);
    if (par.activo && (!par.numero || !par.botId)) return { error: 'Para activar el parte, elegí el número y el bot que lo manda' };
  }
  const nueva = { calientes: cal, parte: par };
  db.prepare("INSERT INTO ajustes (clave, valor) VALUES ('seguimientos', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor").run(JSON.stringify(nueva));
  return { config: nueva };
}
const leerAjuste = (db, k) => db.prepare('SELECT valor FROM ajustes WHERE clave = ?').get(k)?.valor || null;
const guardarAjuste = (db, k, v) => db.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(k, v);

// ---------- Texto del parte diario ----------
const plata = (n) => '$ ' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
// empresas: [{ nombre, vencidos, hoy, calientes: [{nombre, texto}], gestionesAbiertas, enCurso: {cantidad, monto}, ganadosAyer, errores }]
function textoParte(empresas, { ahora = Date.now(), url = PANEL_URL } = {}) {
  const l = local(ahora);
  const L = [`☀️ *Parte del ${DIAS[l.dow]} ${ddmm(l.fecha)}*`];
  const lista = (items, max, fn) => { const out = items.slice(0, max).map(fn); if (items.length > max) out.push(`  …y ${items.length - max} más`); return out; };
  let nada = true;
  for (const e of empresas) {
    const bloque = [];
    if (e.vencidos.length) bloque.push(`⏰ Vencidos: ${e.vencidos.length}`, ...lista(e.vencidos, 5, (s) => `  • ${s.contacto || '+' + s.tel}: ${s.texto} (${s.cuando})`));
    if (e.hoy.length) bloque.push(`📅 Para hoy: ${e.hoy.length}`, ...lista(e.hoy, 5, (s) => `  • ${s.contacto || '+' + s.tel}: ${s.texto} (${s.cuando.replace(/^hoy /, '')})`));
    if (e.calientes.length) bloque.push(`🔥 Calientes esperando respuesta: ${e.calientes.length}`, ...lista(e.calientes, 5, (x) => `  • ${x.texto}`));
    if (e.gestionesAbiertas) bloque.push(`📋 Gestiones sin resolver: ${e.gestionesAbiertas}`);
    if (e.enCurso.cantidad) bloque.push(`📈 Embudo: ${e.enCurso.cantidad} en curso${e.enCurso.monto ? ' (' + plata(e.enCurso.monto) + ')' : ''}${e.ganadosAyer ? ` · ayer ${e.ganadosAyer === 1 ? 'se ganó 1' : 'se ganaron ' + e.ganadosAyer}` : ''}`);
    if (e.errores && e.errores.length) bloque.push(`⚠️ No pude leer: ${e.errores.join(', ')}`);
    if (!bloque.length) continue;
    nada = false;
    L.push('', `*${e.nombre}*`, ...bloque);
  }
  if (nada) L.push('', 'Hoy no hay nada pendiente: ni seguimientos, ni clientes esperando, ni gestiones abiertas. 🙌');
  if (url) L.push('', `Agenda: ${url}/?agenda=1`);
  return L.join('\n');
}

// ---------- La vuelta automática ----------
function crearVigia({ db, evolution, datos, push, numerosBots = async () => new Map(), log = () => {}, ahora = () => Date.now() }) {
  let timer = null, vueltas = 0, corriendo = false;
  const botsDe = (empresaId) => db.prepare(`SELECT b.*, e.nombre AS empresa FROM bots b JOIN empresas e ON e.id = b.empresa_id WHERE b.empresa_id = ? ORDER BY b.nombre`).all(empresaId);
  const empresasConBots = () => db.prepare('SELECT DISTINCT e.id, e.nombre FROM empresas e JOIN bots b ON b.empresa_id = e.id WHERE e.activa = 1 ORDER BY e.nombre').all();
  const iaDe = (id) => (id ? db.prepare('SELECT * FROM contacto_ia WHERE contacto_id = ?').get(id) || null : null);

  // 1. Seguimientos que vencieron: un aviso por cada uno, a quien lo tiene (o a la empresa).
  async function avisarVencidos() {
    const t = ahora();
    const filas = db.prepare(`SELECT s.*, c.empresa_id, c.tel, c.nombre AS contacto FROM seguimientos s JOIN contactos c ON c.id = s.contacto_id
                              WHERE s.hecho IS NULL AND s.avisado IS NULL AND s.vence <= ? ORDER BY s.vence LIMIT 50`).all(sqlite(t));
    const enviados = [];
    for (const s of filas) {
      db.prepare("UPDATE seguimientos SET avisado = datetime('now') WHERE id = ?").run(s.id);
      if (!push || t - msSqlite(s.vence) > AVISO_VENCIDO_MAX_H * HORA_MS) continue;
      const aviso = {
        titulo: 'Seguimiento: ' + (s.contacto || '+' + s.tel), cuerpo: s.texto.slice(0, 140),
        url: '/?ficha=' + s.empresa_id + ':' + s.tel, tag: 'seguimiento-' + s.id,
      };
      try {
        const u = s.asignado_id && db.prepare('SELECT id FROM usuarios WHERE id = ? AND activo = 1').get(s.asignado_id);
        if (u) await push.avisarUsuario(u.id, aviso); else await push.avisarEmpresa(s.empresa_id, aviso);
        enviados.push(s.id);
      } catch (e) { log(e, 'seguimientos: push'); }
    }
    return enviados;
  }

  // Calientes que esperan respuesta en una empresa (también lo usa la Agenda y el parte).
  async function calientesDe(empresaId, { horas = config(db).calientes.horas } = {}) {
    const bots = botsDe(empresaId);
    if (!bots.length) return { lista: [], personas: new Map(), errores: [] };
    const { personas, errores } = await C.recolectar({ db, bots, evolution, datos, log });
    const excl = E.excluidos(db, [empresaId], await numerosBots()).get(empresaId) || new Set();
    const lista = [];
    for (const p of personas.values()) {
      if (excl.has(p.tel)) continue;
      const c = C.contacto(db, empresaId, p.tel);
      if (!c) continue; // sin ficha no hay termómetro ni etapa
      const e = esperando(p, c, iaDe(c.id), { horas, ahora: ahora() });
      if (!e) continue;
      const nombre = c.nombre || p.nombre || '+' + (p.numero || p.tel);
      lista.push({ contactoId: c.id, empresaId, tel: p.tel, nombre, ...e, texto: textoEspera(e, nombre, ahora()) });
    }
    lista.sort((a, b) => a.desde - b.desde);
    return { lista, personas, errores };
  }

  // 2. Calientes sin respuesta: avisa una vez por cada espera, en horario de día.
  async function avisarCalientes() {
    const cfg = config(db).calientes;
    if (!cfg.activo || !push || !push.hay()) return [];
    const h = Number(local(ahora()).hora.slice(0, 2));
    if (h < ALERTAS_DESDE || h >= ALERTAS_HASTA) return [];
    const enviados = [];
    for (const emp of empresasConBots()) {
      let r;
      try { r = await calientesDe(emp.id, { horas: cfg.horas }); } catch (e) { log(e, 'calientes ' + emp.id); continue; }
      for (const x of r.lista) {
        const previo = db.prepare('SELECT desde FROM alertas_calientes WHERE contacto_id = ?').get(x.contactoId);
        if (previo && previo.desde === x.desde) continue;
        db.prepare(`INSERT INTO alertas_calientes (contacto_id, desde) VALUES (?, ?)
                    ON CONFLICT (contacto_id) DO UPDATE SET desde = excluded.desde, avisado = datetime('now')`).run(x.contactoId, x.desde);
        await push.avisarEmpresa(emp.id, {
          titulo: 'Cliente caliente sin respuesta (' + emp.nombre + ')', cuerpo: x.texto,
          url: '/?ficha=' + emp.id + ':' + x.tel, tag: 'caliente-' + x.contactoId,
        }).catch((e) => log(e, 'calientes: push'));
        enviados.push(x.contactoId);
      }
    }
    return enviados;
  }

  // 3. Parte diario: arma el texto con todas las empresas activas con bots.
  async function armarParte() {
    const t = ahora();
    const hoy = local(t).fecha;
    const ayerDesde = sqlite(msDeLocal(sumarDias(hoy, -1), '00:00')), ayerHasta = sqlite(msDeLocal(hoy, '00:00'));
    const horas = config(db).calientes.horas;
    const out = [];
    for (const emp of empresasConBots()) {
      const ag = agenda(db, emp.id, { ahora: t });
      let calientes = [], gestionesAbiertas = 0, errores = [];
      try {
        const r = await calientesDe(emp.id, { horas });
        calientes = r.lista; errores = r.errores;
        const excl = E.excluidos(db, [emp.id], await numerosBots()).get(emp.id) || new Set();
        for (const p of r.personas.values()) if (!excl.has(p.tel)) gestionesAbiertas += p.gestiones.filter((g) => g.estado !== 'resuelta').length;
      } catch (e) { log(e, 'parte ' + emp.id); errores.push('los bots de ' + emp.nombre); }
      const filas = db.prepare('SELECT etapa, monto, motivo_perdida, etapa_desde FROM contactos WHERE empresa_id = ?').all(emp.id);
      const enCurso = C.contadoresEmbudo(filas, { ahora: t }).abiertos;
      const ganadosAyer = db.prepare(`SELECT COUNT(*) AS n FROM contacto_etapas ce JOIN contactos c ON c.id = ce.contacto_id
                                      WHERE c.empresa_id = ? AND ce.a = 'ganado' AND ce.cuando >= ? AND ce.cuando < ?`).get(emp.id, ayerDesde, ayerHasta).n;
      out.push({ nombre: emp.nombre, vencidos: ag.vencidos, hoy: ag.hoy, calientes, gestionesAbiertas, enCurso, ganadosAyer, errores });
    }
    return textoParte(out, { ahora: t });
  }

  // Manda el parte por WhatsApp con el bot elegido. Devuelve { ok, texto } o tira error.
  async function mandarParte({ cfg = config(db).parte, texto = null } = {}) {
    if (!cfg.numero || !cfg.botId) throw new Error('Falta elegir el número y el bot que manda el parte');
    const b = db.prepare('SELECT * FROM bots WHERE id = ?').get(cfg.botId);
    if (!b) throw new Error('El bot elegido para el parte ya no existe');
    const t = texto || await armarParte();
    await evolution.enviarTexto(b.instancia, cfg.numero, t);
    return { ok: true, texto: t, bot: b.nombre };
  }

  // ¿Ya pasó la hora del parte y no salió hoy? Si falla, reintenta cada 30 minutos hasta que termine el día.
  async function revisarParte() {
    const cfg = config(db).parte;
    if (!cfg.activo || !cfg.numero || !cfg.botId) return null;
    const t = ahora(), l = local(t);
    if (l.hora < cfg.hora || leerAjuste(db, 'parte_ultimo') === l.fecha) return null;
    const fallo = Number(leerAjuste(db, 'parte_fallo') || 0);
    if (fallo && t - fallo < 30 * 60000) return null;
    try {
      const r = await mandarParte({ cfg });
      guardarAjuste(db, 'parte_ultimo', l.fecha);
      guardarAjuste(db, 'parte_fallo', '0');
      return r;
    } catch (e) { guardarAjuste(db, 'parte_fallo', String(t)); log(e, 'parte diario'); return null; }
  }

  async function vuelta() {
    if (corriendo) return;
    corriendo = true;
    try {
      await avisarVencidos().catch((e) => log(e, 'seguimientos'));
      await revisarParte().catch((e) => log(e, 'parte diario'));
      if (vueltas++ % 10 === 0) await avisarCalientes().catch((e) => log(e, 'calientes'));
    } finally { corriendo = false; }
  }

  return {
    avisarVencidos, avisarCalientes, calientesDe, armarParte, mandarParte, revisarParte, vuelta,
    iniciar() { if (!timer && process.env.SEGUIMIENTOS !== '0') { timer = setInterval(() => vuelta(), 60000); timer.unref?.(); } },
    parar() { if (timer) { clearInterval(timer); timer = null; } },
  };
}

module.exports = {
  validar, crear, uno, editar, deContacto, proximos, agenda, cuantosVencidos, asignables, esperando, textoEspera, textoParte,
  config, guardarConfig, crearVigia, local, msDeLocal, sumarDias, cuando, sqlite, MAX_TEXTO,
};
