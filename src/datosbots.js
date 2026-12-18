// Lo que los bots guardan en su propio Postgres (el mismo de bot_pausas), solo para leer:
//   - bot_log: una fila por cada respuesta que mandó el bot (instancia, telefono, creado).
//   - bot_gestiones: las consultas que el bot pasó a una persona con número (HL-1001, PCW-1001...).
// El CRM nunca escribe en estas tablas: el estado de cada gestión (abierta, en curso, resuelta)
// se guarda en el SQLite del CRM (tabla gestion_estados), así no se toca la base de los bots.
//
// Sin BOTS_PG_URL / PAUSAS_PG_URL devuelve null y el dashboard muestra solo lo de Evolution.

const ZONA = process.env.TZ_PANEL || 'America/Argentina/Buenos_Aires';
const LIMITE_GESTIONES = 300;
const LIMITE_TELEFONOS = 20000;

// Elige la columna de fecha de bot_gestiones sin suponer su nombre.
function columnaFecha(columnas) {
  const fechas = columnas.filter((c) => /^timestamp|^date/.test(c.data_type));
  const preferidas = ['creado', 'creada', 'created_at', 'fecha', 'creado_en'];
  for (const p of preferidas) if (fechas.some((c) => c.column_name === p)) return p;
  return fechas[0]?.column_name || null;
}

const ident = (n) => '"' + String(n).replace(/"/g, '""') + '"';
const LIMITE_WEB = 300;

// Clave del chat web (ej. "lara") → tabla de memoria "lara_web_memory". Solo letras, números y _.
const claveWebValida = (c) => /^[a-z0-9_]{2,30}$/.test(String(c || ''));
function tablaMemoriaWeb(clave) {
  if (!claveWebValida(clave)) throw new Error('Clave de chat web inválida');
  return clave + '_web_memory';
}

// Un mensaje de la memoria de n8n ({ type: 'human' | 'ai', data: { content } }) → { deMi, texto }.
// A las respuestas del bot se les sacan las etiquetas internas ([[DATOS|...]], [[DERIVAR|...]]).
function normalizarMensajeWeb(m) {
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch { return null; } }
  if (!m || typeof m !== 'object') return null;
  const tipo = m.type || m.data?.type;
  if (tipo !== 'human' && tipo !== 'ai') return null;
  let texto = typeof m.data?.content === 'string' ? m.data.content : typeof m.content === 'string' ? m.content : '';
  if (tipo === 'ai') {
    texto = texto.replace(/\[\[[\s\S]*?\]\]/g, ' ')
      .replace(/\[(https?:\/\/[^\]\s]+)\]\(\1\)/g, '$1')
      .replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
  }
  texto = texto.trim();
  return texto ? { deMi: tipo === 'ai', texto } : null;
}

// consultar(sql, params) → filas. Se inyecta en las pruebas.
function deConsultas(consultar) {
  let cols = null;
  async function columnasGestiones() {
    if (cols) return cols;
    const filas = await consultar(
      `SELECT column_name, data_type FROM information_schema.columns
        WHERE table_name = 'bot_gestiones' AND table_schema = current_schema()`, []);
    const nombres = new Set(filas.map((f) => f.column_name));
    cols = { existe: filas.length > 0, fecha: columnaFecha(filas), tiene: (n) => nombres.has(n) };
    return cols;
  }

  return {
    // Respuestas del bot en los últimos `dias` días: total, por día (hora de Argentina) y teléfonos atendidos.
    async respuestas(instancia, dias) {
      const [porDia, tels] = await Promise.all([
        consultar(`SELECT to_char(creado AT TIME ZONE $3, 'YYYY-MM-DD') AS fecha, count(*)::int AS n
                     FROM bot_log WHERE instancia = $1 AND creado > now() - make_interval(days => $2::int)
                    GROUP BY 1 ORDER BY 1`, [instancia, dias, ZONA]),
        consultar(`SELECT DISTINCT telefono FROM bot_log
                    WHERE instancia = $1 AND creado > now() - make_interval(days => $2::int) LIMIT ${LIMITE_TELEFONOS}`,
        [instancia, dias]),
      ]);
      return {
        total: porDia.reduce((a, f) => a + Number(f.n), 0),
        porDia: Object.fromEntries(porDia.map((f) => [f.fecha, Number(f.n)])),
        telefonos: tels.map((f) => String(f.telefono)),
      };
    },

    // Gestiones del bot. Con dias = null trae las últimas sin mirar la fecha.
    async gestiones(instancia, dias) {
      const c = await columnasGestiones();
      if (!c.existe) return [];
      const campos = ['numero', 'area', 'resumen', 'nombre', 'telefono'].filter((n) => c.tiene(n)).map(ident);
      const fecha = c.fecha ? `, ${ident(c.fecha)} AS creado` : ', NULL::timestamptz AS creado';
      const filtroFecha = c.fecha && dias ? ` AND ${ident(c.fecha)} > now() - make_interval(days => $2::int)` : '';
      const orden = c.fecha ? `${ident(c.fecha)} DESC` : 'numero DESC';
      const params = filtroFecha ? [instancia, dias] : [instancia];
      const filas = await consultar(`SELECT ${campos.join(', ')}${fecha} FROM bot_gestiones
                                      WHERE instancia = $1${filtroFecha} ORDER BY ${orden} LIMIT ${LIMITE_GESTIONES}`, params);
      return filas.map((f) => ({
        numero: String(f.numero),
        area: f.area ? String(f.area) : 'general',
        resumen: f.resumen ? String(f.resumen) : '',
        nombre: f.nombre ? String(f.nombre) : '',
        telefono: f.telefono ? String(f.telefono).replace(/\D/g, '') : '',
        creado: f.creado ? new Date(f.creado).toISOString() : null,
      }));
    },

    // ---------- Chat de la página web ----------
    // web_contactos: una fila por charla de la web (la escribe el workflow de n8n), con los datos que dejó la persona.
    // <clave>_web_memory: el historial que guarda la memoria del agente (session_id, message jsonb).
    // Trae también las charlas viejas que están en la memoria pero no en web_contactos (sin fecha ni datos).
    async webCharlas(clave) {
      const tabla = tablaMemoriaWeb(clave);
      const existe = await consultar(
        `SELECT to_regclass($1) IS NOT NULL AS memoria, to_regclass('web_contactos') IS NOT NULL AS contactos`, [tabla]);
      const { memoria, contactos } = existe[0] || {};
      if (!memoria && !contactos) return [];
      const conDatos = contactos ? await consultar(
        `SELECT session_id, nombre, telefono, email, empresa, localidad, primer_mensaje, mensajes, creado, actualizado
           FROM web_contactos WHERE bot = $1 AND session_id NOT LIKE 'mcp-session-%'
          ORDER BY actualizado DESC LIMIT ${LIMITE_WEB}`, [clave]) : [];
      const vistas = new Set(conDatos.map((f) => String(f.session_id)));
      const viejas = memoria ? await consultar(
        `SELECT session_id, count(*)::int AS n, max(id) AS ult FROM ${ident(tabla)}
          WHERE session_id NOT LIKE 'mcp-session-%' GROUP BY session_id ORDER BY ult DESC LIMIT ${LIMITE_WEB}`, []) : [];
      const fecha = (v) => (v ? new Date(v).toISOString() : null);
      const txt = (v) => (v == null ? '' : String(v));
      return conDatos.map((f) => ({
        id: String(f.session_id), nombre: txt(f.nombre), telefono: txt(f.telefono), email: txt(f.email),
        empresa: txt(f.empresa), localidad: txt(f.localidad), primerMensaje: txt(f.primer_mensaje),
        mensajes: Number(f.mensajes) || 0, creado: fecha(f.creado), actualizado: fecha(f.actualizado),
      })).concat(viejas.filter((f) => !vistas.has(String(f.session_id))).map((f) => ({
        id: String(f.session_id), nombre: '', telefono: '', email: '', empresa: '', localidad: '', primerMensaje: '',
        mensajes: Math.ceil(Number(f.n) / 2), creado: null, actualizado: null,
      })));
    },

    async webMensajes(clave, sesion) {
      const tabla = tablaMemoriaWeb(clave);
      const ok = await consultar('SELECT to_regclass($1) IS NOT NULL AS ok', [tabla]);
      if (!ok[0]?.ok) return [];
      const filas = await consultar(`SELECT message FROM ${ident(tabla)} WHERE session_id = $1 ORDER BY id LIMIT 500`, [sesion]);
      return filas.map((f) => normalizarMensajeWeb(f.message)).filter(Boolean);
    },

    // A qué bot pertenece una gestión (para controlar permisos antes de cambiarle el estado).
    async instanciaDe(numero) {
      const c = await columnasGestiones();
      if (!c.existe) return null;
      const f = (await consultar('SELECT instancia FROM bot_gestiones WHERE numero = $1 LIMIT 1', [numero]))[0];
      return f ? String(f.instancia) : null;
    },
  };
}

function crear({ url = process.env.BOTS_PG_URL || process.env.PAUSAS_PG_URL, consultar } = {}) {
  if (consultar) return { ...deConsultas(consultar), cerrar: async () => {} };
  if (!url) return null;
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
  pool.on('error', () => {});
  return { ...deConsultas(async (sql, p) => (await pool.query(sql, p)).rows), cerrar: () => pool.end() };
}

module.exports = { crear, columnaFecha, claveWebValida, normalizarMensajeWeb };
