// Números del equipo de cada empresa (dueños, empleados, números de prueba) y de los propios bots.
// Esas charlas no son de clientes: no aparecen en la lista de Clientes y el copiloto no las analiza.
// Se identifican por los últimos 10 dígitos, igual que la ficha del cliente.
//   - numeros_equipo con empresa_id: los carga el administrador de esa empresa (o el general).
//   - numeros_equipo con empresa_id NULL: valen para todas (solo el administrador general).
//   - los números de las instancias de WhatsApp de los bots: se leen de Evolution, valen para todas.
const evo = require('./evolution');

const tel10 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const MAX_POR_EMPRESA = 100;

function lista(db, { empresaId = null, todas = false } = {}) {
  const sql = `SELECT n.id, n.empresa_id, n.tel, n.nombre, n.por, n.creado, e.nombre AS empresa
               FROM numeros_equipo n LEFT JOIN empresas e ON e.id = n.empresa_id`;
  if (todas) return db.prepare(sql + ' ORDER BY n.empresa_id IS NOT NULL, e.nombre, n.nombre').all();
  return db.prepare(sql + ' WHERE n.empresa_id IS NULL OR n.empresa_id = ? ORDER BY n.empresa_id IS NOT NULL, n.nombre').all(empresaId);
}

// Valida y guarda. Devuelve { id } o { error }.
function agregar(db, { empresaId = null, numero, nombre, por }) {
  const tel = tel10(numero);
  if (!tel) return { error: 'Poné el número completo, con característica (ej: 11 5384-5275)' };
  const limpio = String(nombre || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!limpio) return { error: 'Poné de quién es el número' };
  const ya = db.prepare('SELECT 1 FROM numeros_equipo WHERE IFNULL(empresa_id, 0) = ? AND tel = ?').get(empresaId || 0, tel);
  if (ya) return { error: 'Ese número ya está cargado' };
  const cant = db.prepare('SELECT COUNT(*) AS n FROM numeros_equipo WHERE IFNULL(empresa_id, 0) = ?').get(empresaId || 0).n;
  if (cant >= MAX_POR_EMPRESA) return { error: `Hasta ${MAX_POR_EMPRESA} números por empresa` };
  const r = db.prepare('INSERT INTO numeros_equipo (empresa_id, tel, nombre, por) VALUES (?, ?, ?, ?)').run(empresaId, tel, limpio, por || null);
  return { id: r.lastInsertRowid, tel };
}

// Números de WhatsApp de los bots (de Evolution). Se guardan 10 minutos; si Evolution falla, queda lo último que se supo.
function numerosDeBots(evolution, { minutos = 10, log = () => {} } = {}) {
  let cache = { ts: 0, tels: new Map() };
  let enCurso = null;
  return async function () {
    if (Date.now() - cache.ts < minutos * 60000) return cache.tels;
    if (!enCurso) {
      enCurso = Promise.resolve()
        .then(() => (evolution.instancias ? evolution.instancias() : []))
        .then((r) => {
          const tels = new Map();
          for (const [inst, num] of evo.numerosDeInstancias(r)) tels.set(tel10(num), inst);
          cache = { ts: Date.now(), tels };
        })
        .catch((e) => { log(e, 'equipo: instancias'); cache = { ...cache, ts: Date.now() - (minutos - 1) * 60000 }; })
        .finally(() => { enCurso = null; });
    }
    await enCurso;
    return cache.tels;
  };
}

// ¿De quién es este teléfono? Devuelve { nombre, tipo } si es del equipo o de un bot; null si es un cliente.
function quien(db, empresaId, tel, telsBots = new Map()) {
  if (!tel) return null;
  if (telsBots.has(tel)) return { nombre: 'WhatsApp del bot ' + telsBots.get(tel), tipo: 'bot' };
  const n = db.prepare('SELECT nombre FROM numeros_equipo WHERE tel = ? AND (empresa_id IS NULL OR empresa_id = ?) ORDER BY empresa_id IS NULL LIMIT 1')
    .get(tel, empresaId);
  return n ? { nombre: n.nombre, tipo: 'equipo' } : null;
}

// Conjunto de teléfonos a excluir, por empresa: Map empresaId → Set de tel10.
function excluidos(db, empresaIds, telsBots = new Map()) {
  const globales = db.prepare('SELECT tel FROM numeros_equipo WHERE empresa_id IS NULL').all().map((r) => r.tel);
  const porEmpresa = new Map();
  for (const e of empresaIds) {
    const propios = db.prepare('SELECT tel FROM numeros_equipo WHERE empresa_id = ?').all(e).map((r) => r.tel);
    porEmpresa.set(e, new Set([...globales, ...propios, ...telsBots.keys()]));
  }
  return porEmpresa;
}

module.exports = { tel10, lista, agregar, numerosDeBots, quien, excluidos, MAX_POR_EMPRESA };
