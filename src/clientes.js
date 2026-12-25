// Ficha del cliente: junta todo lo de una misma persona en una empresa.
// La persona se identifica por los últimos 10 dígitos de su teléfono, así se unen:
//   - las charlas de WhatsApp de los bots de la empresa (Evolution; en charlas @lid se usa el número real),
//   - las charlas del chat web donde dejó su teléfono (web_contactos),
//   - las gestiones que el bot pasó a una persona (bot_gestiones).
// Lo único que se guarda acá (SQLite del panel) es lo que carga el equipo: datos, etapa, etiquetas y notas,
// más el último análisis del copiloto. Nada se escribe en Evolution, n8n ni en la base de los bots.
const evo = require('./evolution');
const T = require('./telefonos');
const G = require('./gestiones');

const ETAPAS = ['consulta', 'presupuesto', 'negociacion', 'ganado', 'perdido'];
const ETAPAS_ABIERTAS = ['consulta', 'presupuesto', 'negociacion'];
// Por qué se perdió un negocio (se elige uno; "otro" pide una línea).
const MOTIVOS_PERDIDA = ['precio', 'no_contesto', 'eligio_otro', 'no_tenemos', 'no_era_cliente', 'otro'];
const MONTO_MAX = 100000000000; // 100 mil millones: más que eso es un error de tipeo
const MAX_ETIQUETAS = 12;
const MAX_WEB_SESIONES = 3;
const ZONA = process.env.TZ_PANEL || 'America/Argentina/Buenos_Aires';

const tel10 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const telValido = (t) => /^[0-9]{10}$/.test(String(t || ''));
// Número completo de una charla de WhatsApp (en charlas @lid, el real viene aparte).
const numeroDeChat = (c) => (c.numeroReal || (String(c.jid).endsWith('@s.whatsapp.net') ? c.numero : '')) || '';
const numeroDeWeb = (c) => T.telefonoWhatsApp(c.telefono);
const msFecha = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const msSqlite = (v) => (v ? msFecha(String(v).replace(' ', 'T') + 'Z') : null);

// Recorre los bots y arma un mapa "empresaId:tel" → persona, con lo que cada fuente sabe de ella.
// Si una fuente falla (Evolution caído, base de los bots sin configurar) sigue con las demás.
async function recolectar({ db, bots, evolution, datos, log = () => {}, soloTel = null }) {
  const personas = new Map();
  const errores = [];
  function persona(b, tel) {
    const k = b.empresa_id + ':' + tel;
    let p = personas.get(k);
    if (!p) {
      p = { empresaId: b.empresa_id, empresa: b.empresa, tel, numero: '', nombre: '', ultimo: null, ultimoTexto: '',
        ultimoDeMi: false, wa: null, canales: new Set(), bots: new Map(), chats: [], web: [], gestiones: [] };
      personas.set(k, p);
    }
    p.bots.set(b.id, b.nombre);
    return p;
  }
  const mover = (p, ms, texto, deMi) => {
    if (ms != null && (p.ultimo == null || ms > p.ultimo)) {
      p.ultimo = ms;
      if (texto != null) { p.ultimoTexto = texto; p.ultimoDeMi = Boolean(deMi); }
    }
  };

  await Promise.all(bots.map(async (b) => {
    const [chats, gestiones, web] = await Promise.all([
      evolution.chats(b.instancia).then((r) => evo.normalizarChats(r).slice(0, 300))
        .catch((e) => { log(e, 'clientes: chats'); errores.push(b.nombre + ' (WhatsApp)'); return []; }),
      datos ? datos.gestiones(b.instancia, null).then((l) => G.conEstado(db, l))
        .catch((e) => { log(e, 'clientes: gestiones'); errores.push(b.nombre + ' (gestiones)'); return []; }) : [],
      datos && b.chat_web && datos.webCharlas ? datos.webCharlas(b.chat_web)
        .catch((e) => { log(e, 'clientes: web'); errores.push(b.nombre + ' (chat web)'); return []; }) : [],
    ]);
    for (const c of chats) {
      const numero = numeroDeChat(c);
      const tel = tel10(numero);
      if (!tel || (soloTel && tel !== soloTel)) continue;
      const p = persona(b, tel);
      p.canales.add('whatsapp');
      p.chats.push({ botId: b.id, bot: b.nombre, instancia: b.instancia, jid: c.jid, ts: c.ts ? c.ts * 1000 : null });
      if (!p.numero) p.numero = numero;
      if (!p.nombre && c.nombre) p.nombre = c.nombre;
      mover(p, c.ts ? c.ts * 1000 : null, c.ultimoTexto, c.ultimoDeMi);
      // Último mensaje de WhatsApp (el chat web siempre lo contesta el bot, así que no cuenta para "sin respuesta").
      if (c.ts && (!p.wa || c.ts * 1000 > p.wa.ts)) p.wa = { ts: c.ts * 1000, deMi: Boolean(c.ultimoDeMi), botId: b.id, jid: c.jid };
    }
    for (const g of gestiones) {
      const tel = tel10(g.telefono);
      if (!tel || (soloTel && tel !== soloTel)) continue;
      const p = persona(b, tel);
      p.gestiones.push({ ...g, botId: b.id, bot: b.nombre });
      if (!p.numero) p.numero = g.telefono;
      if (!p.nombre && g.nombre) p.nombre = g.nombre;
      mover(p, msFecha(g.creado), null);
    }
    for (const w of web) {
      const numero = numeroDeWeb(w);
      const tel = tel10(numero);
      if (!tel || (soloTel && tel !== soloTel)) continue;
      const p = persona(b, tel);
      p.canales.add('web');
      p.web.push({ ...w, botId: b.id, bot: b.nombre, clave: b.chat_web });
      if (!p.numero) p.numero = numero;
      if (!p.nombre && w.nombre) p.nombre = w.nombre;
      mover(p, msFecha(w.actualizado), w.primerMensaje || null, false);
    }
  }));
  return { personas, errores };
}

// ---------- Lo que carga el equipo (SQLite del panel) ----------
function contacto(db, empresaId, tel) {
  const c = db.prepare('SELECT * FROM contactos WHERE empresa_id = ? AND tel = ?').get(empresaId, tel);
  if (!c) return null;
  let etiquetas = [];
  try { etiquetas = JSON.parse(c.etiquetas || '[]'); } catch { etiquetas = []; }
  return { ...c, etiquetas };
}

function asegurarContacto(db, empresaId, tel) {
  db.prepare('INSERT INTO contactos (empresa_id, tel) VALUES (?, ?) ON CONFLICT (empresa_id, tel) DO NOTHING').run(empresaId, tel);
  return db.prepare('SELECT id FROM contactos WHERE empresa_id = ? AND tel = ?').get(empresaId, tel).id;
}

const texto = (v, max) => { const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return t.slice(0, max); };

// Valida lo que se puede editar. Devuelve { campos } o { error }.
function validarDatos(b = {}) {
  const campos = {};
  for (const [k, max] of [['nombre', 80], ['email', 120], ['organizacion', 120], ['localidad', 80]]) {
    if (b[k] !== undefined) campos[k] = texto(b[k], max) || null;
  }
  if (campos.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(campos.email)) return { error: 'El correo no es válido' };
  if (b.etapa !== undefined) {
    if (b.etapa !== null && b.etapa !== '' && !ETAPAS.includes(b.etapa)) return { error: 'Etapa inválida' };
    campos.etapa = b.etapa || null;
  }
  if (b.monto !== undefined) {
    const m = parsearMonto(b.monto);
    if (m === undefined) return { error: 'El monto no es válido (poné solo el número, por ejemplo 150000)' };
    campos.monto = m;
  }
  if (b.motivo_perdida !== undefined) {
    if (b.motivo_perdida !== null && b.motivo_perdida !== '' && !MOTIVOS_PERDIDA.includes(b.motivo_perdida)) return { error: 'Motivo inválido' };
    campos.motivo_perdida = b.motivo_perdida || null;
  }
  if (b.motivo_nota !== undefined) campos.motivo_nota = texto(b.motivo_nota, 200) || null;
  if (b.etiquetas !== undefined) {
    const lista = Array.isArray(b.etiquetas) ? b.etiquetas : String(b.etiquetas || '').split(',');
    const limpias = [...new Set(lista.map((e) => texto(e, 30).toLowerCase()).filter(Boolean))];
    if (limpias.length > MAX_ETIQUETAS) return { error: `Hasta ${MAX_ETIQUETAS} etiquetas` };
    campos.etiquetas = JSON.stringify(limpias);
  }
  return { campos };
}

// Monto en pesos, sin centavos. Acepta 150000, "150.000", "$ 150.000,50" o "1500,5". Vacío = sin monto.
// Devuelve el número, null (sin monto) o undefined (no se entiende).
function parsearMonto(v) {
  if (v === null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && v <= MONTO_MAX ? Math.round(v) : undefined;
  let t = String(v).replace(/[$\s]/g, '').replace(/^ARS/i, '');
  if (!t) return null;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+$/.test(t)) t = t.replace(/,/g, '');
  else t = t.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return undefined;
  const n = Math.round(Number(t));
  return n <= MONTO_MAX ? n : undefined;
}

// Guarda lo que cargó el equipo. Si cambia la etapa, anota desde cuándo y deja el cambio en contacto_etapas.
// Un negocio perdido necesita motivo; al salir de "perdido" el motivo se borra.
// Devuelve { ok: true } o { error }.
function guardarDatos(db, empresaId, tel, campos, por) {
  return db.transaction(() => {
    const id = asegurarContacto(db, empresaId, tel);
    const antes = db.prepare('SELECT etapa, monto, motivo_perdida, motivo_nota FROM contactos WHERE id = ?').get(id);
    const c = { ...campos };
    const etapa = c.etapa !== undefined ? c.etapa : antes.etapa;
    const cambiaEtapa = c.etapa !== undefined && (c.etapa || null) !== (antes.etapa || null);
    if (etapa === 'perdido') {
      const motivo = c.motivo_perdida !== undefined ? c.motivo_perdida : antes.motivo_perdida;
      if (!motivo) return { error: 'Elegí por qué se perdió' };
      const nota = c.motivo_nota !== undefined ? c.motivo_nota : antes.motivo_nota;
      if (motivo === 'otro' && !nota) return { error: 'Contá en una línea por qué se perdió' };
    } else if (cambiaEtapa || c.motivo_perdida !== undefined) {
      c.motivo_perdida = null; c.motivo_nota = null;
    }
    const claves = Object.keys(c);
    if (!claves.length) return { ok: true };
    db.prepare(`UPDATE contactos SET ${claves.map((k) => k + ' = ?').join(', ')}${cambiaEtapa ? ", etapa_desde = datetime('now')" : ''},
                actualizado_por = ?, actualizado = datetime('now') WHERE id = ?`)
      .run(...claves.map((k) => c[k]), por, id);
    if (cambiaEtapa) {
      const monto = c.monto !== undefined ? c.monto : antes.monto;
      db.prepare('INSERT INTO contacto_etapas (contacto_id, de, a, monto, por) VALUES (?, ?, ?, ?, ?)').run(id, antes.etapa || null, c.etapa || null, monto ?? null, por);
    }
    return { ok: true };
  })();
}

// Contadores del embudo: negocios abiertos por etapa (cantidad y monto) y lo cerrado en los últimos `dias`.
function contadoresEmbudo(filas, { dias = 30, ahora = Date.now() } = {}) {
  const desde = ahora - dias * 86400000;
  const porEtapa = Object.fromEntries(ETAPAS.map((e) => [e, { cantidad: 0, monto: 0, sinMonto: 0 }]));
  const motivos = {};
  let ganados = 0, perdidos = 0, montoGanado = 0;
  for (const f of filas) {
    if (!f.etapa || !porEtapa[f.etapa]) continue;
    const cerrado = f.etapa === 'ganado' || f.etapa === 'perdido';
    if (cerrado) {
      const t = msSqlite(f.etapa_desde);
      if (t == null || t < desde) continue;
      if (f.etapa === 'ganado') { ganados += 1; montoGanado += f.monto || 0; }
      else { perdidos += 1; if (f.motivo_perdida) motivos[f.motivo_perdida] = (motivos[f.motivo_perdida] || 0) + 1; }
    }
    const e = porEtapa[f.etapa];
    e.cantidad += 1;
    if (f.monto != null) e.monto += f.monto; else e.sinMonto += 1;
  }
  const abiertos = ETAPAS_ABIERTAS.reduce((a, k) => ({ cantidad: a.cantidad + porEtapa[k].cantidad, monto: a.monto + porEtapa[k].monto }), { cantidad: 0, monto: 0 });
  return { dias, porEtapa, abiertos, ganados, perdidos, montoGanado, motivos, cerrados: ganados + perdidos };
}

function notas(db, contactoId) {
  if (!contactoId) return [];
  return db.prepare('SELECT id, texto, por, usuario_id, creada FROM contacto_notas WHERE contacto_id = ? ORDER BY id DESC LIMIT 200').all(contactoId);
}

// ---------- Línea de tiempo ----------
// Trae los mensajes de cada canal y los ordena del más viejo al más nuevo.
async function lineaDeTiempo(p, { evolution, datos, db, contactoId, log = () => {} }) {
  const items = [];
  const avisos = [];
  await Promise.all(p.chats.map(async (c) => {
    try {
      const r = evo.normalizarMensajes(await evolution.mensajes(c.instancia, c.jid, 1));
      for (const m of r.mensajes) items.push({ tipo: 'wa', ts: m.ts ? m.ts * 1000 : null, deMi: m.deMi, texto: m.texto, bot: c.bot, botId: c.botId, jid: c.jid });
      if (r.paginas > 1) avisos.push(`De la charla de WhatsApp con ${c.bot} se muestran los últimos mensajes.`);
    } catch (e) { log(e, 'ficha: mensajes'); avisos.push(`No pude leer la charla de WhatsApp con ${c.bot}.`); }
  }));
  const sesiones = [...p.web].sort((a, b) => (msFecha(b.actualizado) || 0) - (msFecha(a.actualizado) || 0)).slice(0, MAX_WEB_SESIONES);
  await Promise.all(sesiones.map(async (w) => {
    try {
      const mensajes = await datos.webMensajes(w.clave, w.id);
      items.push({ tipo: 'web', ts: msFecha(w.actualizado) || msFecha(w.creado), bot: w.bot, botId: w.botId, sesion: w.id, mensajes });
    } catch (e) { log(e, 'ficha: web'); avisos.push(`No pude leer una charla de la web con ${w.bot}.`); }
  }));
  for (const g of p.gestiones) {
    items.push({ tipo: 'gestion', ts: msFecha(g.creado), numero: g.numero, area: g.area, resumen: g.resumen, estado: g.estado, bot: g.bot, botId: g.botId, telefono: g.telefono });
  }
  for (const n of notas(db, contactoId)) items.push({ tipo: 'nota', ts: msSqlite(n.creada), id: n.id, texto: n.texto, por: n.por, usuarioId: n.usuario_id });
  items.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return { items, avisos };
}

// Última vez que el cliente o el bot se movieron (las notas internas no cuentan).
function ultimaActividad(items) {
  let max = null;
  for (const i of items) if (i.tipo !== 'nota' && i.ts != null && (max == null || i.ts > max)) max = i.ts;
  return max;
}

const fmt = new Intl.DateTimeFormat('es-AR', { timeZone: ZONA, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fecha = (ms) => (ms ? fmt.format(new Date(ms)).replace(',', '') : 'sin fecha');
const corto = (t, max = 600) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max) + '…' : t; };

// Texto que se le pasa al copiloto: la historia de la persona, lo más nuevo al final, recortada por el principio.
function transcripcion(items, maxCaracteres = 14000) {
  const lineas = [];
  for (const i of items) {
    if (i.tipo === 'wa') lineas.push(`[${fecha(i.ts)}] WhatsApp · ${i.deMi ? 'Bot o equipo' : 'Cliente'}: ${corto(i.texto)}`);
    else if (i.tipo === 'web') {
      lineas.push(`[${fecha(i.ts)}] Charla en la página web:`);
      for (const m of i.mensajes.slice(-30)) lineas.push(`   ${m.deMi ? 'Bot' : 'Cliente'}: ${corto(m.texto, 400)}`);
    } else if (i.tipo === 'gestion') lineas.push(`[${fecha(i.ts)}] El bot pasó la consulta a una persona (gestión ${i.numero}, área ${i.area}, estado ${i.estado}): ${corto(i.resumen, 400)}`);
    else if (i.tipo === 'nota') lineas.push(`[${fecha(i.ts)}] Nota interna de ${i.por || 'el equipo'}: ${corto(i.texto, 400)}`);
  }
  let out = lineas.join('\n');
  if (out.length > maxCaracteres) out = '(…historia anterior recortada…)\n' + out.slice(out.length - maxCaracteres).replace(/^[^\n]*\n/, '');
  return out;
}

// Cuántos mensajes escribió la persona (WhatsApp y web). Con pocos mensajes no hay cómo saber si es un bot.
function mensajesDelCliente(items) {
  let n = 0;
  for (const i of items) {
    if (i.tipo === 'wa' && !i.deMi) n += 1;
    else if (i.tipo === 'web') n += (i.mensajes || []).filter((m) => !m.deMi).length;
  }
  return n;
}

// Para la lista de Clientes: lo justo para mostrar y filtrar.
function resumenPersona(p, c, ia) {
  const abiertas = p.gestiones.filter((g) => g.estado !== 'resuelta').length;
  return {
    empresaId: p.empresaId, empresa: p.empresa, tel: p.tel, numero: p.numero,
    nombre: (c && c.nombre) || p.nombre || '',
    ultimo: p.ultimo, ultimoTexto: corto(p.ultimoTexto, 140), ultimoDeMi: p.ultimoDeMi,
    canales: [...p.canales], bots: [...p.bots.values()],
    gestiones: p.gestiones.length, gestionesAbiertas: abiertas,
    etapa: c ? c.etapa : null, etiquetas: c ? c.etiquetas : [],
    termometro: ia ? ia.termometro : null,
    monto: c && c.monto != null ? c.monto : null,
    etapaDesde: c ? msSqlite(c.etapa_desde) : null,
    motivoPerdida: c ? c.motivo_perdida || null : null,
    motivoNota: c ? c.motivo_nota || null : null,
    // La etapa que sugiere el copiloto, si es distinta de la que está cargada.
    sugerida: ia && ia.etapa_sugerida && ia.etapa_sugerida !== (c && c.etapa) ? { etapa: ia.etapa_sugerida, motivo: ia.etapa_motivo || '' } : null,
  };
}

module.exports = {
  ETAPAS, ETAPAS_ABIERTAS, MOTIVOS_PERDIDA, parsearMonto, contadoresEmbudo, tel10, telValido, recolectar, contacto, asegurarContacto, validarDatos, guardarDatos, notas,
  lineaDeTiempo, ultimaActividad, transcripcion, mensajesDelCliente, resumenPersona, msSqlite,
};
