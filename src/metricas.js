// Números del dashboard de cada bot, calculados con lo que Evolution ya guarda.
// Se cachean unos minutos para no castigar a Evolution con cada recarga del panel.
const evo = require('./evolution');

const ZONA = process.env.TZ_PANEL || 'America/Argentina/Buenos_Aires';
const PERIODOS = [7, 30]; // días que se pueden pedir
const paginasPara = (dias) => (dias > 7 ? 24 : 12); // tope de lectura: páginas x 250 mensajes
const SIN_RESPUESTA_MIN = 15; // minutos sin contestar para avisar

const fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtHora = new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', hourCycle: 'h23' });
const dia = (seg) => fmtDia.format(new Date(seg * 1000));
const hora = (seg) => Number(fmtHora.format(new Date(seg * 1000)));

function ultimosDias(ahoraSeg, dias = 7) {
  const out = [];
  for (let i = dias - 1; i >= 0; i--) out.push(dia(ahoraSeg - i * 86400));
  return out;
}

async function leerMensajesRecientes(evolution, instancia, desdeSeg, maxPaginas = 12) {
  const todos = [];
  for (let p = 1; p <= maxPaginas; p++) {
    const resp = await evolution.mensajesTodos(instancia, p);
    const arr = Array.isArray(resp) ? resp : resp?.messages?.records || resp?.records || [];
    if (!arr.length) break;
    let masViejo = Infinity;
    for (const m of arr) {
      const ts = Number(m.messageTimestamp) || 0;
      masViejo = Math.min(masViejo, ts);
      const jid = m.key?.remoteJid || '';
      if (ts >= desdeSeg && !jid.endsWith('@g.us') && !jid.endsWith('@broadcast')) {
        todos.push({ ts, deMi: Boolean(m.key?.fromMe), jid });
      }
    }
    const paginas = resp?.messages?.pages ?? resp?.pages ?? 1;
    if (masViejo < desdeSeg || p >= paginas) break;
  }
  return todos;
}

async function calcular(evolution, instancia, ahoraSeg = Math.floor(Date.now() / 1000), dias = 7) {
  const desde = ahoraSeg - dias * 86400;
  const hoy = dia(ahoraSeg);

  const [estadoR, chatsR, msgs] = await Promise.all([
    evolution.estado(instancia).catch(() => null),
    evolution.chats(instancia),
    leerMensajesRecientes(evolution, instancia, desde, paginasPara(dias)).catch(() => []),
  ]);

  const chats = evo.normalizarChats(chatsR);
  const sinResponder = chats
    .filter((c) => c.ts && !c.ultimoDeMi && c.ts >= desde && ahoraSeg - c.ts >= SIN_RESPUESTA_MIN * 60)
    .slice(0, 20)
    .map((c) => ({ jid: c.jid, nombre: c.nombre || `+${c.numero}`, desde: c.ts, texto: c.ultimoTexto }));

  const serie = ultimosDias(ahoraSeg, dias).map((f) => ({ fecha: f, entrantes: 0, salientes: 0 }));
  const porDia = Object.fromEntries(serie.map((d) => [d.fecha, d]));
  const horas = Array(24).fill(0);
  const contactosSemana = new Set();
  const contactosHoy = new Set();
  for (const m of msgs) {
    const d = porDia[dia(m.ts)];
    if (!d) continue;
    if (m.deMi) d.salientes++;
    else {
      d.entrantes++;
      horas[hora(m.ts)]++;
      contactosSemana.add(m.jid);
      if (d.fecha === hoy) contactosHoy.add(m.jid);
    }
  }

  // Si Evolution no devolvió mensajes, por lo menos contamos charlas por su último movimiento.
  const charlasSemana = contactosSemana.size || chats.filter((c) => c.ts >= desde).length;
  const charlasHoy = contactosHoy.size || chats.filter((c) => c.ts && dia(c.ts) === hoy).length;
  const entrantes = serie.reduce((a, d) => a + d.entrantes, 0);
  const salientes = serie.reduce((a, d) => a + d.salientes, 0);
  const picoHora = horas.some((n) => n) ? horas.indexOf(Math.max(...horas)) : null;

  return {
    estado: estadoR?.instance?.state || estadoR?.state || 'desconocido',
    charlasHoy,
    charlasSemana,
    contactosTotal: chats.length,
    mensajes: { entrantes, salientes },
    sinResponder,
    periodo: dias,
    dias: serie,
    horas,
    picoHora,
    calculado: ahoraSeg,
  };
}

const cache = new Map();
async function resumen(evolution, instancia, { minutos = 3, dias = 7 } = {}) {
  const clave = instancia + '|' + dias;
  const c = cache.get(clave);
  if (c && Date.now() - c.t < minutos * 60e3) return c.datos;
  const datos = await calcular(evolution, instancia, undefined, dias);
  cache.set(clave, { t: Date.now(), datos });
  return datos;
}

module.exports = { calcular, resumen, dia, hora, cache, PERIODOS };
