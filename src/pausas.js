// Pausa del bot por charla: mientras una charla está pausada, el bot no contesta y responde una persona.
//
// En producción se usa la tabla bot_pausas del Postgres de los bots (PAUSAS_PG_URL): es la misma que
// ya consultan los workflows de n8n antes de contestar, y donde el router de Mateo pausa 12 h cuando el
// dueño responde desde el celular. Así el panel y n8n ven exactamente las mismas pausas.
// Sin PAUSAS_PG_URL (pruebas, desarrollo) se guarda en el SQLite del CRM.
//
// La clave es instancia + teléfono (solo dígitos, lo que va antes de la @).
// "hasta" se devuelve como 'YYYY-MM-DD HH:MM:SS' en UTC, o null si es hasta que alguien la reanude.

const AUTO_MINUTOS = Number(process.env.PAUSA_AUTO_MINUTOS) || 720;
const OPCIONES = [30, 120, 480, 1440, 0]; // 0 = hasta que alguien la reanude

const telefonoDe = (jid) => String(jid || '').split('@')[0].replace(/\D/g, '');

function fechaTexto(v) {
  if (v == null || v === 'infinity') return null;
  const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + (/[zZ+]/.test(String(v).slice(10)) ? '' : 'Z'));
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() > 2900) return null;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

// ---------- SQLite (pruebas) ----------
function deSqlite(db) {
  const ahora = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
  const limpiar = () => db.prepare('DELETE FROM bot_pausas WHERE hasta IS NOT NULL AND hasta <= ?').run(ahora());
  const leer = (instancia, tel) => db.prepare('SELECT hasta, por FROM bot_pausas WHERE instancia = ? AND numero = ?').get(instancia, tel);
  return {
    async activa(instancia, tel) { limpiar(); return leer(instancia, tel) || null; },
    async deInstancia(instancia) {
      limpiar();
      return db.prepare('SELECT numero AS telefono, hasta, por FROM bot_pausas WHERE instancia = ?').all(instancia);
    },
    async pausar(instancia, tel, minutos, por, soloAlargar) {
      limpiar();
      const hasta = minutos > 0 ? new Date(Date.now() + minutos * 60000).toISOString().replace('T', ' ').slice(0, 19) : null;
      const actual = leer(instancia, tel);
      if (soloAlargar && actual && (actual.hasta === null || actual.hasta >= hasta)) return actual;
      db.prepare(`INSERT INTO bot_pausas (instancia, numero, hasta, por) VALUES (?, ?, ?, ?)
                  ON CONFLICT (instancia, numero) DO UPDATE SET hasta = excluded.hasta, por = excluded.por, creada = datetime('now')`)
        .run(instancia, tel, hasta, por);
      return { hasta, por };
    },
    async reanudar(instancia, tel) { db.prepare('DELETE FROM bot_pausas WHERE instancia = ? AND numero = ?').run(instancia, tel); },
  };
}

// ---------- Postgres de los bots (producción) ----------
function dePostgres(url) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 5000 });
  pool.on('error', () => {}); // una conexión caída no tumba el CRM; el próximo pedido reconecta
  let listo = null;
  // La tabla ya la crearon los workflows; esto solo la asegura y suma la columna "por" (quién pausó).
  const preparar = () => (listo ||= pool.query(`
      CREATE TABLE IF NOT EXISTS bot_pausas (instancia text NOT NULL, telefono text NOT NULL, hasta timestamptz,
        PRIMARY KEY (instancia, telefono));
      ALTER TABLE bot_pausas ADD COLUMN IF NOT EXISTS por text;`).catch((e) => { listo = null; throw e; }));
  const q = async (sql, params) => { await preparar(); return (await pool.query(sql, params)).rows; };
  const fila = (r) => r && { hasta: fechaTexto(r.hasta), por: r.por || null };
  return {
    async activa(instancia, tel) {
      return fila((await q('SELECT hasta, por FROM bot_pausas WHERE instancia = $1 AND telefono = $2 AND hasta > now()', [instancia, tel]))[0]) || null;
    },
    async deInstancia(instancia) {
      const rows = await q('SELECT telefono, hasta, por FROM bot_pausas WHERE instancia = $1 AND hasta > now()', [instancia]);
      return rows.map((r) => ({ telefono: r.telefono, ...fila(r) }));
    },
    async pausar(instancia, tel, minutos, por, soloAlargar) {
      const rows = await q(`INSERT INTO bot_pausas (instancia, telefono, hasta, por)
          VALUES ($1, $2, CASE WHEN $3::int > 0 THEN now() + make_interval(mins => $3::int) ELSE 'infinity'::timestamptz END, $4)
          ON CONFLICT (instancia, telefono) DO UPDATE SET
            hasta = CASE WHEN $5::bool AND bot_pausas.hasta > now() THEN GREATEST(bot_pausas.hasta, EXCLUDED.hasta) ELSE EXCLUDED.hasta END,
            por = CASE WHEN $5::bool AND bot_pausas.hasta > EXCLUDED.hasta THEN bot_pausas.por ELSE EXCLUDED.por END
          RETURNING hasta, por`, [instancia, tel, minutos, por, soloAlargar]);
      return fila(rows[0]);
    },
    async reanudar(instancia, tel) { await q('DELETE FROM bot_pausas WHERE instancia = $1 AND telefono = $2', [instancia, tel]); },
    cerrar: () => pool.end(),
  };
}

function crear({ db, url = process.env.PAUSAS_PG_URL } = {}) {
  const store = url ? dePostgres(url) : deSqlite(db);
  return {
    origen: url ? 'postgres' : 'sqlite',
    activa: (instancia, jid) => store.activa(instancia, telefonoDe(jid)),
    async deInstancia(instancia) {
      const filas = await store.deInstancia(instancia);
      return new Map(filas.map((f) => [f.telefono, { hasta: fechaTexto(f.hasta), por: f.por || null }]));
    },
    // minutos = 0 → indefinida. soloAlargar: no acorta una pausa más larga que ya exista.
    pausar: (instancia, jid, { minutos, por = null, soloAlargar = false }) =>
      store.pausar(instancia, telefonoDe(jid), minutos, por, soloAlargar),
    reanudar: (instancia, jid) => store.reanudar(instancia, telefonoDe(jid)),
    cerrar: store.cerrar || (async () => {}),
  };
}

module.exports = { AUTO_MINUTOS, OPCIONES, telefonoDe, fechaTexto, crear };
