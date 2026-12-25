// Gasto de IA (Gemini) de cada bot, por mes.
//
// De dónde salen los números:
//   - Bots: el panel lee las ejecuciones de los workflows de n8n de cada bot (API de n8n, N8N_API_KEY) y suma los
//     tokens que n8n anota en cada llamada al modelo. Gemini no le informa el uso real a n8n, así que n8n guarda una
//     estimación (tokenUsageEstimate, contando caracteres); cuando el uso viene real (tokenUsage, o el usageMetadata
//     de un nodo HTTP que llama a Gemini directo, como "Leer con Gemini") se usa ese. No toca los workflows.
//   - Panel: el copiloto, el resumen semanal y el informe del mes llaman a Gemini desde acá; se anota el
//     usageMetadata real de cada respuesta.
// Los precios (dólares por millón de tokens) se cargan en el panel; vienen precargados con los de la página oficial.
// La plata se calcula al mostrar, así un cambio de precio corrige todo el mes.
const SG = require('./seguimientos');

const MES_RE = /^\d{4}-\d{2}$/;
const MODELO_RE = /^[a-z0-9][a-z0-9.\-]{2,59}$/;
const PANEL_URL = (process.env.PANEL_URL ?? 'https://panel.pcworkers.com.ar').replace(/\/+$/, '');

// Precios de la API de Gemini (nivel pago, estándar), dólares por 1 millón de tokens.
// Fuente: https://aistudio.google.com/docs/pricing (página oficial de Google), leída el 25/12/2026.
// "desde": a partir de qué día vale ese precio (vacío = desde siempre). Los tokens de "pensamiento" se cobran como salida.
const FUENTE_PRECIOS = { url: 'https://aistudio.google.com/docs/pricing', leido: '2026-12-25' };
const PRECIOS_BASE = [
  { modelo: 'gemini-3.5-flash-lite', desde: '', entrada: 0.30, salida: 2.50 },
  { modelo: 'gemini-3.1-flash-lite', desde: '', entrada: 0.25, salida: 1.50 },
  { modelo: 'gemini-3.8-flash', desde: '', entrada: 0.75, salida: 3.75 },
  { modelo: 'gemini-3.8-flash', desde: '2027-01-01', entrada: 1.50, salida: 7.50 },
  { modelo: 'gemini-3-flash-preview', desde: '', entrada: 0.50, salida: 3.00 },
  // La página no dice a qué modelo apunta este alias; se toma como el Flash más nuevo (3.8 Flash).
  { modelo: 'gemini-flash-latest', desde: '', entrada: 0.75, salida: 3.75 },
  { modelo: 'gemini-flash-latest', desde: '2027-01-01', entrada: 1.50, salida: 7.50 },
];
const TOPE_BASE = 15;

// ---------- Fechas (hora de Argentina) ----------
const diaDe = (ms) => SG.local(ms).fecha;
const mesDe = (ms) => diaDe(ms).slice(0, 7);
function mesMas(mes, n) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
const inicioMes = (mes) => SG.msDeLocal(mes + '-01', '00:00');
const diasDelMes = (mes) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };

// ---------- Ajustes ----------
const leer = (db, k) => { try { return JSON.parse(db.prepare('SELECT valor FROM ajustes WHERE clave = ?').get(k)?.valor || 'null'); } catch { return null; } };
const guardar = (db, k, v) => db.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').run(k, JSON.stringify(v));

// { precios: [...], bots: { [id]: { tope, paga, cobro } }, panel: { paga }, aviso: { activo, numero, botId } }
function config(db) {
  const g = leer(db, 'ia_config') || {};
  return {
    precios: Array.isArray(g.precios) && g.precios.length ? g.precios : PRECIOS_BASE.map((p) => ({ ...p })),
    bots: g.bots && typeof g.bots === 'object' ? g.bots : {},
    panel: { paga: true, ...(g.panel || {}) },
    aviso: { activo: true, numero: '', botId: null, ...(g.aviso || {}) },
  };
}
function ajusteBot(cfg, botId) {
  const b = cfg.bots[String(botId)] || {};
  return { tope: b.tope === undefined ? TOPE_BASE : b.tope, paga: b.paga === undefined ? true : Boolean(b.paga), cobro: b.cobro ?? null };
}

const fechaOk = (f) => { const d = new Date(f + 'T00:00:00Z'); return /^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f; };
const plata = (v) => v === null || v === '' || v === undefined ? null : Number(v);
const platOk = (v, max) => v === null || (Number.isFinite(v) && v >= 0 && v <= max);

function guardarConfig(db, b = {}) {
  const cfg = config(db);
  if (b.precios !== undefined) {
    if (!Array.isArray(b.precios) || b.precios.length > 60) return { error: 'La lista de precios no es válida' };
    const lista = [];
    for (const p of b.precios) {
      const modelo = String(p?.modelo || '').trim().toLowerCase();
      const desde = String(p?.desde || '').trim();
      const entrada = Number(p?.entrada), salida = Number(p?.salida);
      if (!MODELO_RE.test(modelo)) return { error: `El modelo "${modelo || '(vacío)'}" no es válido` };
      if (desde && !fechaOk(desde)) return { error: `La fecha de ${modelo} no es válida` };
      if (!platOk(entrada, 1000) || !platOk(salida, 1000)) return { error: `Los precios de ${modelo} no son válidos` };
      if (lista.some((x) => x.modelo === modelo && x.desde === desde)) return { error: `${modelo} está repetido con la misma fecha` };
      lista.push({ modelo, desde, entrada, salida });
    }
    if (!lista.length) return { error: 'Tiene que quedar al menos un precio' };
    cfg.precios = lista;
  }
  if (b.bots !== undefined) {
    if (!b.bots || typeof b.bots !== 'object') return { error: 'Los ajustes de los bots no son válidos' };
    for (const [id, a] of Object.entries(b.bots)) {
      if (!db.prepare('SELECT 1 FROM bots WHERE id = ?').get(Number(id))) return { error: 'Uno de los bots ya no existe' };
      const tope = plata(a?.tope), cobro = plata(a?.cobro);
      if (!platOk(tope, 100000)) return { error: 'El tope tiene que ser un monto en dólares (o vacío para no tener tope)' };
      if (!platOk(cobro, 100000)) return { error: 'Lo que paga el cliente tiene que ser un monto en dólares (o vacío)' };
      cfg.bots[String(Number(id))] = { tope, cobro, paga: a?.paga === undefined ? true : Boolean(a.paga) };
    }
  }
  if (b.panel !== undefined) cfg.panel = { paga: Boolean(b.panel?.paga) };
  if (b.aviso !== undefined) {
    const av = { ...cfg.aviso };
    if (b.aviso.numero !== undefined) {
      const d = String(b.aviso.numero || '').replace(/\D/g, '');
      if (d && (d.length < 8 || d.length > 15)) return { error: 'El número del aviso no es válido (con código de país, ej. 54911…)' };
      av.numero = d;
    }
    if (b.aviso.botId !== undefined) {
      const id = b.aviso.botId ? Number(b.aviso.botId) : null;
      if (id && !db.prepare('SELECT 1 FROM bots WHERE id = ?').get(id)) return { error: 'El bot elegido para mandar el aviso no existe' };
      av.botId = id;
    }
    if (b.aviso.activo !== undefined) av.activo = Boolean(b.aviso.activo);
    cfg.aviso = av;
  }
  guardar(db, 'ia_config', cfg);
  return { ok: true, config: cfg };
}

// ---------- Precios ----------
// Normaliza lo que manda Gemini ("models/gemini-3.5-flash-lite", "gemini-3.8-flash-preview-11-2026"...).
const normalizar = (m) => String(m || '').toLowerCase().replace(/^models\//, '').trim();
// El precio que vale para ese modelo ese día: primero el nombre exacto, si no el nombre más largo que sea el comienzo.
function precioPara(precios, modelo, dia) {
  const m = normalizar(modelo);
  if (!m) return null;
  const nombres = [...new Set(precios.map((p) => p.modelo))];
  const nombre = nombres.includes(m) ? m
    : nombres.filter((n) => m.startsWith(n + '-')).sort((a, b) => b.length - a.length)[0];
  if (!nombre) return null;
  const vigentes = precios.filter((p) => p.modelo === nombre && (!p.desde || p.desde <= dia)).sort((a, b) => (a.desde || '').localeCompare(b.desde || ''));
  return vigentes.length ? vigentes[vigentes.length - 1] : null;
}
const costo = (precio, entrada, salida) => (precio ? (entrada * precio.entrada + salida * precio.salida) / 1e6 : null);

// ---------- Lectura de las ejecuciones de n8n ----------
function modeloDeCorrida(c, item) {
  const j = c?.inputOverride?.ai_languageModel?.[0]?.[0]?.json || {};
  return j.options?.model || j.options?.modelName || j.options?.model_name
    || c?.metadata?.tracing?.['gen_ai.request.model']
    || item?.json?.response?.generations?.[0]?.[0]?.generationInfo?.model_name || null;
}
const entero = (v) => Math.max(0, Math.round(Number(v) || 0));

// Devuelve [{ nodo, modelo, entrada, salida, estimado }] con cada llamada a un modelo dentro de una ejecución.
function extraerUso(datos) {
  const runData = datos?.resultData?.runData;
  if (!runData || typeof runData !== 'object') return [];
  const out = [];
  for (const [nodo, corridas] of Object.entries(runData)) {
    if (!Array.isArray(corridas)) continue;
    corridas.forEach((c, i) => {
      // Nodo de modelo de LangChain (Gemini Lara, Gemini respaldo...).
      (c?.data?.ai_languageModel?.[0] || []).forEach((item, j) => {
        const real = item?.json?.tokenUsage, est = item?.json?.tokenUsageEstimate;
        const u = real && (real.promptTokens || real.completionTokens) ? real : est;
        if (!u) return;
        out.push({ nodo: `${nodo}#${i}.${j}`, modelo: normalizar(modeloDeCorrida(c, item)) || null,
          entrada: entero(u.promptTokens), salida: entero(u.completionTokens), estimado: u !== real });
      });
      // Nodo HTTP que llama a Gemini directo: la respuesta trae usageMetadata (uso real) y modelVersion.
      (c?.data?.main || []).forEach((salida, k) => (Array.isArray(salida) ? salida : []).forEach((item, j) => {
        const um = item?.json?.usageMetadata;
        if (!um || typeof um !== 'object' || um.promptTokenCount === undefined) return;
        out.push({ nodo: `${nodo}#${i}.m${k}.${j}`, modelo: normalizar(item.json.modelVersion) || null,
          entrada: entero(um.promptTokenCount), salida: entero(um.candidatesTokenCount) + entero(um.thoughtsTokenCount), estimado: false });
      }));
    });
  }
  return out;
}

function anotar(db, { botId = null, origen, ejecucion = null, nodo = null, modelo, entrada, salida, estimado = false, ms }) {
  return db.prepare(`INSERT OR IGNORE INTO ia_uso (bot_id, origen, ejecucion, nodo, modelo, entrada, salida, estimado, cuando, dia)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(botId, origen, ejecucion, nodo, modelo || null, entero(entrada), entero(salida), estimado ? 1 : 0, SG.sqlite(ms), diaDe(ms)).changes;
}

// Envuelve fetch: cada respuesta de Gemini (generateContent) que pasa por el panel queda anotada como uso del panel.
function medirFetch(fetchFn, alUsar) {
  return async (url, opciones) => {
    const r = await fetchFn(url, opciones);
    const u = String(url || '');
    if (/generativelanguage\.googleapis\.com\/.*:generateContent/.test(u) && r && r.ok && typeof r.clone === 'function') {
      r.clone().json().then((d) => {
        const um = d?.usageMetadata;
        if (!um) return;
        const deUrl = decodeURIComponent((u.match(/models\/([^:/?]+):generateContent/) || [])[1] || '');
        alUsar({ modelo: normalizar(d.modelVersion || deUrl), entrada: entero(um.promptTokenCount), salida: entero(um.candidatesTokenCount) + entero(um.thoughtsTokenCount) });
      }).catch(() => {});
    }
    return r;
  };
}

// Los workflows de n8n de cada bot: el suyo (bots.workflow_id) más los que se le sumen en ia_flujos (ej. el de la web).
function flujos(db) {
  const propios = db.prepare("SELECT workflow_id, id AS bot_id, nombre FROM bots WHERE workflow_id IS NOT NULL AND workflow_id <> ''").all()
    .map((f) => ({ workflowId: f.workflow_id, botId: f.bot_id, nombre: null, propio: true }));
  const extra = db.prepare('SELECT workflow_id, bot_id, nombre FROM ia_flujos').all()
    .map((f) => ({ workflowId: f.workflow_id, botId: f.bot_id, nombre: f.nombre, propio: false }));
  const vistos = new Set();
  return [...propios, ...extra].filter((f) => (vistos.has(f.workflowId) ? false : vistos.add(f.workflowId)));
}
function sumarFlujo(db, { workflowId, botId, nombre = null }) {
  const wf = String(workflowId || '').trim();
  if (!/^[A-Za-z0-9]{6,40}$/.test(wf)) return { error: 'El id del workflow no es válido' };
  if (!db.prepare('SELECT 1 FROM bots WHERE id = ?').get(Number(botId))) return { error: 'Elegí un bot' };
  const propio = db.prepare('SELECT nombre FROM bots WHERE workflow_id = ?').get(wf);
  if (propio) return { error: `Ese workflow ya es el de ${propio.nombre}` };
  db.prepare(`INSERT INTO ia_flujos (workflow_id, bot_id, nombre) VALUES (?, ?, ?)
              ON CONFLICT (workflow_id) DO UPDATE SET bot_id = excluded.bot_id, nombre = excluded.nombre`).run(wf, Number(botId), nombre ? String(nombre).slice(0, 120) : null);
  return { ok: true };
}
const sacarFlujo = (db, workflowId) => db.prepare('DELETE FROM ia_flujos WHERE workflow_id = ?').run(String(workflowId)).changes > 0;

const TERMINADA = (e) => Boolean(e.stoppedAt) || ['success', 'error', 'crashed', 'canceled'].includes(e.status);

// Lee de n8n las ejecuciones nuevas de cada workflow y anota los tokens. La primera vez arranca desde el 1 del mes.
async function recolectar({ db, n8n, ahora = Date.now(), porPagina = 25, maxPaginas = 40, log = () => {} }) {
  const res = { flujos: 0, ejecuciones: 0, llamadas: 0, errores: [] };
  for (const f of flujos(db)) {
    res.flujos++;
    const cur = db.prepare('SELECT ultimo FROM ia_cursor WHERE workflow_id = ?').get(f.workflowId);
    const desde = cur ? null : inicioMes(mesDe(ahora));
    let pagina = null, maxVisto = cur ? cur.ultimo : 0, pendiente = null, paginas = 0;
    try {
      for (;;) {
        const r = await n8n.ejecuciones(f.workflowId, { cursor: pagina, limite: porPagina });
        let corte = false;
        for (const e of r?.data || []) {
          const id = Number(e.id);
          if (!Number.isFinite(id)) continue;
          if (cur && id <= cur.ultimo) { corte = true; break; }
          const t = Date.parse(e.startedAt || e.createdAt || '');
          if (desde && Number.isFinite(t) && t < desde) { corte = true; break; }
          if (!TERMINADA(e)) { pendiente = pendiente === null ? id : Math.min(pendiente, id); continue; }
          res.ejecuciones++;
          const ms = Number.isFinite(t) ? t : ahora;
          for (const u of extraerUso(e.data)) {
            res.llamadas += anotar(db, { botId: f.botId, origen: f.workflowId, ejecucion: String(id), nodo: u.nodo, modelo: u.modelo, entrada: u.entrada, salida: u.salida, estimado: u.estimado, ms });
          }
          maxVisto = Math.max(maxVisto, id);
        }
        paginas++;
        if (corte || !r?.nextCursor || paginas >= maxPaginas) break;
        pagina = r.nextCursor;
      }
      const nuevo = pendiente !== null ? Math.max(cur ? cur.ultimo : 0, pendiente - 1) : maxVisto;
      db.prepare(`INSERT INTO ia_cursor (workflow_id, ultimo, leido) VALUES (?, ?, datetime('now'))
                  ON CONFLICT (workflow_id) DO UPDATE SET ultimo = excluded.ultimo, leido = excluded.leido`).run(f.workflowId, nuevo);
    } catch (e) {
      log(e, 'gasto IA: n8n ' + f.workflowId);
      res.errores.push({ workflowId: f.workflowId, error: e.message });
    }
  }
  return res;
}

// ---------- El resumen del mes ----------
function resumen(db, mes, { ahora = Date.now(), cfg = config(db) } = {}) {
  const filas = db.prepare(`SELECT bot_id, dia, modelo, SUM(entrada) AS entrada, SUM(salida) AS salida, COUNT(*) AS llamadas, SUM(estimado) AS estimadas
                            FROM ia_uso WHERE dia >= ? AND dia <= ? GROUP BY bot_id, dia, modelo`).all(mes + '-01', mes + '-31');
  const bots = db.prepare('SELECT b.id, b.nombre, b.instancia, b.empresa_id, e.nombre AS empresa FROM bots b JOIN empresas e ON e.id = b.empresa_id ORDER BY e.nombre, b.nombre').all();
  const actual = mesDe(ahora);
  const fraccion = mes === actual ? Math.min(1, Math.max(0, (ahora - inicioMes(mes)) / (inicioMes(mesMas(mes, 1)) - inicioMes(mes)))) : (mes < actual ? 1 : 0);
  const diasPasados = mes === actual ? Number(diaDe(ahora).slice(8, 10)) : diasDelMes(mes);
  const sinPrecio = new Set();

  function armar(base, filasDe, aj) {
    const porModelo = new Map(), porDia = new Map();
    let entrada = 0, salida = 0, llamadas = 0, estimadas = 0, equivalente = 0;
    for (const f of filasDe) {
      const p = precioPara(cfg.precios, f.modelo, f.dia);
      const c = costo(p, f.entrada, f.salida);
      if (c === null) sinPrecio.add(f.modelo || '(sin modelo)');
      entrada += f.entrada; salida += f.salida; llamadas += f.llamadas; estimadas += f.estimadas; equivalente += c || 0;
      const k = f.modelo || '(sin modelo)';
      const m = porModelo.get(k) || { modelo: k, entrada: 0, salida: 0, llamadas: 0, costo: 0, sinPrecio: false };
      m.entrada += f.entrada; m.salida += f.salida; m.llamadas += f.llamadas; m.costo += c || 0; if (c === null) m.sinPrecio = true;
      porModelo.set(k, m);
      porDia.set(f.dia, (porDia.get(f.dia) || 0) + (c || 0));
    }
    const gasto = aj.paga ? equivalente : 0;
    const proyeccion = mes === actual && fraccion > 0 ? equivalente / fraccion : equivalente;
    const proyGasto = aj.paga ? proyeccion : 0;
    let estado = 'ok';
    if (aj.paga && aj.tope != null) {
      if (gasto >= aj.tope) estado = 'pasado';
      else if (mes === actual && diasPasados >= 3 && proyGasto >= aj.tope) estado = 'rumbo';
      else if (gasto >= aj.tope * 0.8) estado = 'cerca';
    }
    return {
      ...base, ...aj, entrada, salida, llamadas, estimadoPct: llamadas ? Math.round((estimadas / llamadas) * 100) : 0,
      equivalente: red(equivalente), gasto: red(gasto), proyeccion: red(proyeccion), proyeccionGasto: red(proyGasto),
      proyeccionPoca: mes === actual && diasPasados < 3,
      porLlamada: llamadas ? equivalente / llamadas : null,
      parteDelCobro: aj.cobro ? Math.round((proyGasto / aj.cobro) * 100) : null,
      estado,
      porModelo: [...porModelo.values()].map((m) => ({ ...m, costo: red(m.costo) })).sort((a, b) => b.costo - a.costo || b.llamadas - a.llamadas),
      porDia: [...porDia.entries()].sort().map(([dia, c]) => ({ dia, costo: red(c) })),
    };
  }

  const lista = bots.map((b) => armar({ id: b.id, nombre: b.nombre, empresa: b.empresa, instancia: b.instancia }, filas.filter((f) => f.bot_id === b.id), ajusteBot(cfg, b.id)));
  const panel = armar({ id: null, nombre: 'Panel', empresa: 'Copiloto, resumen semanal e informe' }, filas.filter((f) => f.bot_id === null), { tope: null, paga: cfg.panel.paga, cobro: null });
  // Filas de bots que ya no existen (bot_id que no está): van al total, sin detalle.
  const ids = new Set(bots.map((b) => b.id));
  const huerfanas = filas.filter((f) => f.bot_id !== null && !ids.has(f.bot_id));
  const viejo = huerfanas.length ? armar({ id: -1, nombre: 'Bots borrados', empresa: '' }, huerfanas, { tope: null, paga: true, cobro: null }) : null;
  const todos = [...lista, panel, ...(viejo ? [viejo] : [])];
  const meses = db.prepare('SELECT DISTINCT substr(dia, 1, 7) AS mes FROM ia_uso ORDER BY mes DESC').all().map((r) => r.mes);
  return {
    mes, actual: mes === actual, meses: [...new Set([actual, ...meses])].sort().reverse(),
    diasPasados, diasMes: diasDelMes(mes),
    total: { gasto: red(todos.reduce((a, b) => a + b.gasto, 0)), proyeccion: red(todos.reduce((a, b) => a + b.proyeccionGasto, 0)),
      equivalente: red(todos.reduce((a, b) => a + b.equivalente, 0)), pasados: lista.filter((b) => b.estado === 'pasado').length },
    bots: lista, panel, borrados: viejo, sinPrecio: [...sinPrecio].sort(),
    precios: cfg.precios, fuente: FUENTE_PRECIOS, aviso: cfg.aviso,
  };
}
const red = (v) => Math.round(v * 10000) / 10000;

// ---------- Avisos de tope ----------
const usd = (v) => 'USD ' + (Math.round(v * 100) / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const NOMBRES_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function textoAviso(b, tipo, mes) {
  const nm = NOMBRES_MES[Number(mes.slice(5, 7)) - 1];
  const L = [`⚠️ *Gasto de IA de ${b.nombre}*${b.empresa ? ' (' + b.empresa + ')' : ''}`, ''];
  if (tipo === 'pasado') L.push(`En ${nm} ya lleva ${usd(b.gasto)} de Gemini y pasó el tope de ${usd(b.tope)}.`);
  else L.push(`En ${nm} lleva ${usd(b.gasto)} de Gemini y, a este ritmo, cierra el mes en ${usd(b.proyeccionGasto)}: más que el tope de ${usd(b.tope)}.`);
  if (b.cobro) L.push(`El cliente paga ${usd(b.cobro)} por mes.`);
  L.push('', 'Son números estimados con los tokens que anota n8n. El detalle está en el panel:', `${PANEL_URL}/?gasto=1`);
  return L.join('\n');
}

function crear({ db, n8n, evolution, push = null, log = () => {}, ahora = () => Date.now(), minutos = 15 }) {
  let timer = null, primero = null, corriendo = false, ultima = null;

  async function avisar(texto, { titulo = 'Gasto de IA', tag = 'gasto-ia' } = {}) {
    const cfg = config(db).aviso;
    const canales = [];
    if (push) {
      for (const u of db.prepare("SELECT id FROM usuarios WHERE rol = 'superadmin' AND activo = 1").all()) {
        try { if (await push.avisarUsuario(u.id, { titulo, cuerpo: texto.replace(/\*/g, '').split('\n').filter(Boolean).slice(1, 3).join(' ').slice(0, 180), url: '/?gasto=1', tag })) canales.push('push'); }
        catch (e) { log(e, 'gasto IA: push'); }
      }
    }
    if (cfg.activo && cfg.numero && cfg.botId) {
      const b = db.prepare('SELECT instancia FROM bots WHERE id = ?').get(cfg.botId);
      if (b) {
        try { await evolution.enviarTexto(b.instancia, cfg.numero, texto); canales.push('whatsapp'); }
        catch (e) { log(e, 'gasto IA: WhatsApp'); }
      }
    }
    return [...new Set(canales)];
  }

  // Un aviso por bot y por mes de cada tipo: "va a pasar el tope" (proyección) y "pasó el tope".
  async function revisarTopes() {
    const t = ahora(), mes = mesDe(t);
    const r = resumen(db, mes, { ahora: t });
    let estado = leer(db, 'ia_avisos');
    if (!estado || estado.mes !== mes) estado = { mes, bots: {} };
    const salieron = [];
    for (const b of r.bots) {
      if (b.estado !== 'pasado' && b.estado !== 'rumbo') continue;
      const st = estado.bots[b.id] || {};
      const tipo = b.estado;
      if (st[tipo] || (tipo === 'rumbo' && st.pasado)) continue;
      if (st.falloEn && t - st.falloEn < 30 * 60000) continue;
      const canales = await avisar(textoAviso(b, tipo, mes), { titulo: `Gasto de IA: ${b.nombre}`, tag: 'gasto-ia-' + b.id });
      if (canales.length) { st[tipo] = new Date(t).toISOString(); delete st.falloEn; salieron.push({ bot: b.id, tipo, canales }); }
      else st.falloEn = t;
      estado.bots[b.id] = st;
    }
    guardar(db, 'ia_avisos', estado);
    return salieron;
  }

  async function vuelta() {
    if (corriendo) return null;
    corriendo = true;
    try {
      let rec = null;
      if (n8n && process.env.N8N_API_KEY) rec = await recolectar({ db, n8n, ahora: ahora(), log }).catch((e) => { log(e, 'gasto IA'); return null; });
      const avisos = await revisarTopes().catch((e) => { log(e, 'gasto IA: avisos'); return []; });
      ultima = { cuando: new Date(ahora()).toISOString(), rec, avisos };
      return ultima;
    } finally { corriendo = false; }
  }

  return {
    vuelta, revisarTopes, avisar, ultima: () => ultima, corriendo: () => corriendo,
    anotarPanel: (u) => { try { anotar(db, { botId: null, origen: 'panel', modelo: u.modelo, entrada: u.entrada, salida: u.salida, estimado: false, ms: ahora() }); } catch (e) { log(e, 'gasto IA: panel'); } },
    iniciar() {
      if (timer || process.env.GASTO_IA === '0') return;
      primero = setTimeout(() => vuelta(), 60000); primero.unref?.();
      timer = setInterval(() => vuelta(), minutos * 60000); timer.unref?.();
    },
    parar() { if (primero) clearTimeout(primero); if (timer) clearInterval(timer); primero = timer = null; },
  };
}

module.exports = {
  PRECIOS_BASE, FUENTE_PRECIOS, TOPE_BASE, MES_RE, config, ajusteBot, guardarConfig, precioPara, costo, extraerUso, anotar, medirFetch,
  flujos, sumarFlujo, sacarFlujo, recolectar, resumen, textoAviso, crear, mesDe, diaDe, mesMas, inicioMes,
};
