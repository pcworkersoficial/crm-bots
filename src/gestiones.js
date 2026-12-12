// Gestiones (consultas que el bot pasó a una persona) y los números del dashboard que salen de ellas.
const ESTADOS = ['abierta', 'en_curso', 'resuelta'];
const HORAS_VIEJA = 24; // una gestión sin resolver después de esto se marca como demorada

function estados(db, numeros) {
  if (!numeros.length) return new Map();
  const marcas = numeros.map(() => '?').join(',');
  const filas = db.prepare(`SELECT numero, estado, por, actualizado FROM gestion_estados WHERE numero IN (${marcas})`).all(...numeros);
  return new Map(filas.map((f) => [f.numero, f]));
}

// Suma el estado guardado en el CRM a cada gestión (sin estado = abierta).
function conEstado(db, lista) {
  const mapa = estados(db, lista.map((g) => g.numero));
  return lista.map((g) => {
    const e = mapa.get(g.numero);
    return { ...g, estado: e?.estado || 'abierta', estadoPor: e?.por || null, estadoActualizado: e?.actualizado || null };
  });
}

function guardarEstado(db, numero, estado, por) {
  if (!ESTADOS.includes(estado)) throw new Error('Estado inválido');
  db.prepare(`INSERT INTO gestion_estados (numero, estado, por) VALUES (?, ?, ?)
              ON CONFLICT (numero) DO UPDATE SET estado = excluded.estado, por = excluded.por, actualizado = datetime('now')`)
    .run(numero, estado, por);
}

const demorada = (g, ahora) => g.estado !== 'resuelta' && g.creado && ahora - Date.parse(g.creado) > HORAS_VIEJA * 3600e3;

// gestiones: con estado y fecha ISO. respuestas: { total, porDia, telefonos } de bot_log (o null).
function resumir({ gestiones, respuestas, dias, ahora = Date.now() }) {
  const desde = ahora - dias * 86400e3;
  const delPeriodo = gestiones.filter((g) => !g.creado || Date.parse(g.creado) >= desde);
  const porArea = {};
  for (const g of delPeriodo) porArea[g.area] = (porArea[g.area] || 0) + 1;
  const pendientes = gestiones.filter((g) => g.estado !== 'resuelta');

  let charlasBot = null; let resolvioSolo = null;
  if (respuestas) {
    charlasBot = respuestas.telefonos.length;
    const conGestion = new Set(delPeriodo.map((g) => g.telefono.slice(-10)).filter(Boolean));
    const derivadas = respuestas.telefonos.filter((t) => conGestion.has(String(t).slice(-10))).length;
    resolvioSolo = charlasBot ? Math.round(((charlasBot - derivadas) / charlasBot) * 100) : null;
  }
  return {
    respuestasBot: respuestas ? respuestas.total : null,
    respuestasPorDia: respuestas ? respuestas.porDia : null,
    charlasBot,
    resolvioSolo,
    gestionesPeriodo: delPeriodo.length,
    porArea,
    resueltasPeriodo: delPeriodo.filter((g) => g.estado === 'resuelta').length,
    pendientes: pendientes.length,
    demoradas: pendientes.filter((g) => demorada(g, ahora)).length,
    ultimasPendientes: pendientes.slice(0, 8),
  };
}

module.exports = { ESTADOS, HORAS_VIEJA, conEstado, guardarEstado, resumir, demorada };
