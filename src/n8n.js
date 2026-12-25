// Cliente mínimo de la API pública de n8n (/api/v1) para la fábrica de bots.
// Se usa por adentro de la red de Docker: N8N_URL=http://bots-n8n-1:5678 y N8N_API_KEY (la carga el dueño en el .env).

function cliente({ url = process.env.N8N_URL || 'http://bots-n8n-1:5678', apikey = process.env.N8N_API_KEY, fetchFn = fetch } = {}) {
  const base = String(url || '').replace(/\/+$/, '') + '/api/v1';

  async function llamar(metodo, ruta, cuerpo, espera = 20000) {
    if (!apikey) throw new Error('Falta la API key de n8n (N8N_API_KEY). Cargala con el script cargar-n8n-key.sh');
    let r;
    try {
      r = await fetchFn(base + ruta, {
        method: metodo,
        headers: { 'X-N8N-API-KEY': apikey, 'Content-Type': 'application/json', accept: 'application/json' },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        signal: AbortSignal.timeout(espera),
      });
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? 'n8n no respondió a tiempo' : 'No me pude conectar con n8n');
    }
    const texto = await r.text();
    let datos;
    try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
    if (!r.ok) throw new Error(`n8n: ${datos?.message || `HTTP ${r.status}`}`);
    return datos;
  }

  const enc = encodeURIComponent;
  // La API rechaza campos que no conoce: mandamos solo lo que acepta.
  const limpio = (w) => ({ name: w.name, nodes: w.nodes, connections: w.connections, settings: w.settings || { executionOrder: 'v1' } });
  return {
    crear: (w) => llamar('POST', '/workflows', limpio(w)),
    leer: (id) => llamar('GET', `/workflows/${enc(id)}`),
    actualizar: (id, w) => llamar('PUT', `/workflows/${enc(id)}`, limpio(w)),
    activar: (id) => llamar('POST', `/workflows/${enc(id)}/activate`),
    desactivar: (id) => llamar('POST', `/workflows/${enc(id)}/deactivate`),
    borrar: (id) => llamar('DELETE', `/workflows/${enc(id)}`),
    // Dashboard: ejecuciones que fallaron y nombres de los workflows.
    fallas: (limite = 100) => llamar('GET', `/executions?status=error&limit=${Number(limite) || 100}`),
    workflows: () => llamar('GET', '/workflows?limit=250'),
    // Gasto de IA: ejecuciones de un workflow con sus datos (de la más nueva a la más vieja), de a páginas.
    ejecuciones: (workflowId, { cursor = null, limite = 25 } = {}) => llamar('GET', `/executions?workflowId=${enc(workflowId)}&includeData=true&limit=${Number(limite) || 25}`
      + (cursor ? `&cursor=${enc(cursor)}` : ''), null, 60000),
  };
}

module.exports = { cliente };
