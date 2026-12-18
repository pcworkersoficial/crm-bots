// Alertas para el administrador general: workflows de n8n que fallaron en las últimas 24 h.
// No avisa de workflows borrados o archivados en n8n, ni de los de prueba (nombre con TEMP, prueba, test o "no publicar").
const HORAS = 24;
const DE_PRUEBA = /\b(temp|prueba|test)\b|no publicar/i;
let cache = null;

const esDePrueba = (nombre) => DE_PRUEBA.test(String(nombre || ''));

async function fallasN8n(n8n, { ahora = Date.now(), minutos = 2 } = {}) {
  if (cache && ahora - cache.t < minutos * 60e3) return cache.datos;
  const [ej, wf] = await Promise.all([n8n.fallas(100), n8n.workflows().catch(() => null)]);
  const listaWf = Array.isArray(wf?.data) ? wf.data : null;
  const nombres = new Map((listaWf || []).filter((w) => !w.isArchived).map((w) => [String(w.id), w.name]));
  const desde = ahora - HORAS * 3600e3;
  const grupos = new Map();
  for (const e of ej?.data || []) {
    const t = Date.parse(e.startedAt || e.stoppedAt || '');
    if (!(t >= desde)) continue;
    const id = String(e.workflowId || '');
    // Si pudimos leer los workflows y este ya no está (borrado o archivado), no hay nada que mirar.
    if (listaWf && !nombres.has(id)) continue;
    if (esDePrueba(nombres.get(id))) continue;
    const g = grupos.get(id) || { workflowId: id, nombre: nombres.get(id) || `Workflow ${id}`, cantidad: 0, ultima: null };
    g.cantidad++;
    if (!g.ultima || t > Date.parse(g.ultima)) g.ultima = new Date(t).toISOString();
    grupos.set(id, g);
  }
  const lista = [...grupos.values()].sort((a, b) => b.cantidad - a.cantidad);
  const datos = { horas: HORAS, total: lista.reduce((a, g) => a + g.cantidad, 0), workflows: lista };
  cache = { t: ahora, datos };
  return datos;
}

const limpiarCache = () => { cache = null; };
module.exports = { fallasN8n, limpiarCache, esDePrueba, HORAS };
