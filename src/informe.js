// Informe mensual de cada empresa (el "dashboard para el cliente"): lo que pasó con sus bots en un mes cerrado.
//   - cuántas personas escribieron, por WhatsApp y por la web (sin el equipo ni las pruebas), y cuántas dejaron sus datos,
//   - cuánto se tardó en contestar por WhatsApp (bot o equipo) y cuántas quedaron sin respuesta,
//   - gestiones del mes: cuántas, cuántas se resolvieron y en cuánto tiempo,
//   - el embudo del mes: negocios nuevos, ganados (con monto), perdidos (con motivo) y lo que queda abierto,
//   - de qué preguntaron, agrupado en temas por Gemini (sin datos personales; una sola consulta por empresa y por mes),
//   - la comparación con el mes anterior.
// Se arma una vez por mes cerrado y se guarda en el SQLite del panel (tabla informes_mensuales): el día 1 a la mañana
// lo arma solo y avisa a la empresa (push). No guarda mensajes, solo los números y los temas.
const S = require('./semanal');
const E = require('./equipo');
const C = require('./clientes');

const MAX_PAGINAS = Number(process.env.INFORME_MAX_PAGINAS) || 80; // páginas x 250 mensajes de Evolution por bot
const MESES_VISIBLES = 12;
const HORA_ENVIO = Number(process.env.INFORME_MENSUAL_HORA ?? 9);
const SIN_RESPUESTA_MIN = 15;
const RAPIDA_SEG = 5 * 60; // "contestada en menos de 5 minutos"
const NOMBRES_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const mesDe = (ms) => S.diaLocal(ms).slice(0, 7);
const mesValido = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
function mesMas(mes, n) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
// El último mes completo antes de ese momento (hora de Argentina).
const mesCerrado = (ahora = Date.now()) => mesMas(mesDe(ahora), -1);
const nombreMes = (mes) => NOMBRES_MES[Number(mes.slice(5, 7)) - 1] + ' de ' + mes.slice(0, 4);

// Desde el día 1 00:00 hasta el día 1 del mes siguiente 00:00, hora local, en ms.
function rangoMes(mes) {
  const medianoche = (f) => { const aprox = Date.parse(f + 'T00:00:00Z'); return aprox - S.desfase(aprox); };
  const siguiente = mesMas(mes, 1);
  return { desde: medianoche(mes + '-01'), hasta: medianoche(siguiente + '-01'), mes, primero: mes + '-01', ultimo: S.sumarDias(siguiente + '-01', -1) };
}

// ¿Ya es día 1 después de la hora de envío? (para armar y avisar una sola vez por mes)
function esHoraDeArmar(ahora = Date.now()) {
  const f = S.diaLocal(ahora);
  const hora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: process.env.TZ_PANEL || 'America/Argentina/Buenos_Aires', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ahora)));
  return f.endsWith('-01') && hora >= HORA_ENVIO;
}

const mediana = (xs) => {
  if (!xs.length) return null;
  const o = [...xs].sort((a, b) => a - b);
  const m = Math.floor(o.length / 2);
  return o.length % 2 ? o[m] : Math.round((o[m - 1] + o[m]) / 2);
};

// Tiempo de respuesta por WhatsApp. eventos: una lista por charla de { ms, deMi }.
// Cada vez que el cliente escribe después de una respuesta (o por primera vez), se mide hasta el próximo mensaje del negocio.
// Los mensajes seguidos del cliente cuentan como uno. Si nadie contestó y pasaron más de 15 minutos antes del fin del mes,
// queda "sin respuesta".
function tiempos(eventos, hasta) {
  const demoras = [];
  let sinRespuesta = 0;
  for (const ev of eventos) {
    let pendiente = null;
    for (const e of [...ev].sort((a, b) => a.ms - b.ms)) {
      if (!e.deMi) { if (pendiente == null) pendiente = e.ms; }
      else if (pendiente != null) { demoras.push(Math.max(0, Math.round((e.ms - pendiente) / 1000))); pendiente = null; }
    }
    if (pendiente != null && hasta - pendiente > SIN_RESPUESTA_MIN * 60000) sinRespuesta += 1;
  }
  const rapidas = demoras.filter((s) => s <= RAPIDA_SEG).length;
  return {
    contestadas: demoras.length,
    medianaSeg: mediana(demoras),
    rapidasPct: demoras.length ? Math.round((rapidas / demoras.length) * 100) : null,
    sinRespuesta,
  };
}

// Gestiones nuevas del mes: cuántas, cuántas ya se resolvieron y la mediana de horas hasta resolverlas.
// La hora de resolución es la del último cambio de estado en el panel.
function resumenGestiones(nuevas) {
  const horas = [];
  for (const g of nuevas) {
    const ini = Date.parse(g.creado || '');
    const fin = g.resuelta ? Date.parse(String(g.resuelta).replace(' ', 'T') + 'Z') : NaN;
    if (Number.isFinite(ini) && Number.isFinite(fin) && fin >= ini) horas.push((fin - ini) / 3600000);
  }
  const porArea = {};
  for (const g of nuevas) { const a = g.area || 'general'; porArea[a] = (porArea[a] || 0) + 1; }
  const m = mediana(horas.map((x) => Math.round(x * 10)));
  return {
    nuevas: nuevas.length,
    resueltas: nuevas.filter((g) => g.estado === 'resuelta').length,
    medianaHorasResolver: m == null ? null : m / 10,
    porArea,
  };
}

const sqlUtc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// Embudo del mes con lo que cargó el equipo en el panel. null si la empresa no usa el embudo.
function embudoDelMes(db, empresaId, desde, hasta) {
  const usa = db.prepare('SELECT 1 FROM contactos WHERE empresa_id = ? AND etapa IS NOT NULL LIMIT 1').get(empresaId)
    || db.prepare('SELECT 1 FROM contacto_etapas ce JOIN contactos c ON c.id = ce.contacto_id WHERE c.empresa_id = ? LIMIT 1').get(empresaId);
  if (!usa) return null;
  const cambios = db.prepare(`SELECT ce.contacto_id, ce.de, ce.a, ce.monto, ce.cuando, c.motivo_perdida, c.etapa AS etapa_actual, c.monto AS monto_actual
                              FROM contacto_etapas ce JOIN contactos c ON c.id = ce.contacto_id
                              WHERE c.empresa_id = ? AND ce.cuando >= ? AND ce.cuando < ? ORDER BY ce.cuando, ce.id`)
    .all(empresaId, sqlUtc(desde), sqlUtc(hasta));
  const nuevos = new Set();
  const ultimo = new Map(); // contacto → último cambio del mes
  for (const f of cambios) {
    if (f.de == null && f.a) nuevos.add(f.contacto_id);
    ultimo.set(f.contacto_id, f);
  }
  let ganados = 0, montoGanado = 0, perdidos = 0;
  const motivos = {};
  for (const f of ultimo.values()) {
    if (f.a === 'ganado') { ganados += 1; montoGanado += (f.monto ?? f.monto_actual) || 0; }
    else if (f.a === 'perdido') {
      perdidos += 1;
      const mot = f.etapa_actual === 'perdido' && f.motivo_perdida ? f.motivo_perdida : 'sin_motivo';
      motivos[mot] = (motivos[mot] || 0) + 1;
    }
  }
  // Lo que quedaba abierto en el momento de armar el informe.
  const filas = db.prepare('SELECT etapa, monto, motivo_perdida, etapa_desde FROM contactos WHERE empresa_id = ?').all(empresaId);
  const cont = C.contadoresEmbudo(filas);
  const abiertosPorEtapa = Object.fromEntries(C.ETAPAS_ABIERTAS.map((e) => [e, { cantidad: cont.porEtapa[e].cantidad, monto: cont.porEtapa[e].monto }]));
  const cerrados = ganados + perdidos;
  return {
    nuevos: nuevos.size, ganados, montoGanado, perdidos, motivos,
    conversionPct: cerrados ? Math.round((ganados / cerrados) * 100) : null,
    abiertos: cont.abiertos, abiertosPorEtapa,
  };
}

const MOTIVOS_TEXTO = { precio: 'precio', no_contesto: 'no contestó', eligio_otro: 'eligió a otro', no_tenemos: 'no lo tenemos', no_era_cliente: 'no era cliente', otro: 'otro', sin_motivo: 'sin motivo' };
const pesos = (n) => '$' + Math.round(n || 0).toLocaleString('es-AR');
function duracion(seg) {
  if (seg == null) return '';
  if (seg < 60) return seg + ' s';
  if (seg < 3600) return Math.round(seg / 60) + ' min';
  const h = seg / 3600;
  return (h < 10 ? Math.round(h * 10) / 10 : Math.round(h)).toString().replace('.', ',') + ' h';
}

// Texto listo para pegar en WhatsApp o un mail.
function texto(r, marca) {
  const pl = (n, uno, varios) => n + ' ' + (n === 1 ? uno : varios);
  const L = [`📊 *Informe de ${nombreMes(r.mes)} · ${marca}*`, ''];
  if (!r.total) L.push('Este mes nadie le escribió al bot.');
  else {
    L.push(`Le ${r.total === 1 ? 'escribió 1 persona' : 'escribieron ' + r.total + ' personas'}: ${r.whatsapp} por WhatsApp y ${r.web} por la web.`);
    if (r.conDatos) L.push(`${r.conDatos === 1 ? '1 dejó' : r.conDatos + ' dejaron'} sus datos.`);
  }
  if (r.tiempos.contestadas) {
    L.push(`Tiempo de respuesta por WhatsApp: ${duracion(r.tiempos.medianaSeg)} (mediana); ${r.tiempos.rapidasPct}% contestadas en menos de 5 minutos.`);
  }
  if (r.tiempos.sinRespuesta) L.push(`${pl(r.tiempos.sinRespuesta, 'charla quedó', 'charlas quedaron')} sin respuesta.`);
  L.push('', `*Gestiones*: ${pl(r.gestiones.nuevas, 'nueva', 'nuevas')}, ${pl(r.gestiones.resueltas, 'resuelta', 'resueltas')}` +
    (r.gestiones.medianaHorasResolver != null ? ` (en ${String(r.gestiones.medianaHorasResolver).replace('.', ',')} h, mediana).` : '.'));
  if (r.embudo) {
    L.push('', `*Ventas*: ${pl(r.embudo.nuevos, 'negocio nuevo', 'negocios nuevos')}, ${pl(r.embudo.ganados, 'ganado', 'ganados')}` +
      (r.embudo.montoGanado ? ` (${pesos(r.embudo.montoGanado)})` : '') + `, ${pl(r.embudo.perdidos, 'perdido', 'perdidos')}.`);
    if (r.embudo.abiertos.cantidad) L.push(`Quedan ${pl(r.embudo.abiertos.cantidad, 'negocio abierto', 'negocios abiertos')}` + (r.embudo.abiertos.monto ? ` por ${pesos(r.embudo.abiertos.monto)}.` : '.'));
  }
  if (r.temas.length) { L.push('', '*Qué preguntaron*'); for (const t of r.temas) L.push('• ' + t.tema + (t.personas ? ' (' + t.personas + ')' : '')); }
  if (r.destacado) L.push('', '👀 ' + r.destacado);
  return L.join('\n');
}

function crear({ db, evolution, datos, push = null, fetchFn = fetch, numerosBots = async () => new Map(), log = () => {}, ahora = () => Date.now() }) {
  const enCurso = new Map();
  let timer = null;

  const botsDe = (empresaId) => db.prepare('SELECT * FROM bots WHERE empresa_id = ? ORDER BY nombre').all(empresaId);
  const guardado = (empresaId, mes) => {
    const f = db.prepare('SELECT datos, creado, por FROM informes_mensuales WHERE empresa_id = ? AND mes = ?').get(empresaId, mes);
    if (!f) return null;
    try { return { ...JSON.parse(f.datos), creado: f.creado, por: f.por }; } catch { return null; }
  };
  const meses = (empresaId) => db.prepare('SELECT mes FROM informes_mensuales WHERE empresa_id = ? ORDER BY mes DESC LIMIT ?')
    .all(empresaId, MESES_VISIBLES).map((f) => f.mes);

  async function armar(empresaId, mes, por = 'automático') {
    const clave = empresaId + '|' + mes;
    if (enCurso.has(clave)) return enCurso.get(clave);
    const p = (async () => {
      const e = db.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
      const bots = botsDe(empresaId);
      const rg = rangoMes(mes);
      const excl = E.excluidos(db, [empresaId], await numerosBots()).get(empresaId) || new Set();
      const base = await S.recolectar({ bots, evolution, datos, db, excl, desde: rg.desde, hasta: rg.hasta, log, maxPaginas: MAX_PAGINAS, tiempos: true });
      const ia = await S.temas({ charlas: base.charlas, negocio: e?.marca_nombre || e?.nombre || '', fetchFn, periodo: 'este mes' });
      const ant = guardado(empresaId, mesMas(mes, -1));
      const r = {
        mes, primero: rg.primero, ultimo: rg.ultimo,
        total: base.total, whatsapp: base.whatsapp, web: base.web, conDatos: base.conDatos.length,
        tiempos: tiempos(base.eventos, rg.hasta),
        gestiones: resumenGestiones(base.gestionesNuevas),
        gestionesSinResolver: base.gestionesAbiertas.length,
        embudo: embudoDelMes(db, empresaId, rg.desde, rg.hasta),
        temas: ia.temas, destacado: ia.destacado, ia: ia.ia,
        anterior: ant ? { total: ant.total, medianaSeg: ant.tiempos?.medianaSeg ?? null, gestiones: ant.gestiones?.nuevas ?? null,
          ganados: ant.embudo?.ganados ?? null, montoGanado: ant.embudo?.montoGanado ?? null } : null,
        bots: bots.map((b) => b.nombre),
        errores: base.errores,
        incompletos: base.incompletos,
      };
      r.texto = texto(r, e?.marca_nombre || e?.nombre || '');
      db.prepare(`INSERT INTO informes_mensuales (empresa_id, mes, datos, por) VALUES (?, ?, ?, ?)
                  ON CONFLICT (empresa_id, mes) DO UPDATE SET datos = excluded.datos, por = excluded.por, creado = datetime('now')`)
        .run(empresaId, mes, JSON.stringify(r), por);
      return guardado(empresaId, mes);
    })().finally(() => enCurso.delete(clave));
    enCurso.set(clave, p);
    return p;
  }

  // El día 1 después de la hora de envío: arma el mes que terminó para cada empresa activa con bots y avisa a su gente.
  async function vuelta() {
    if (process.env.INFORME_MENSUAL === '0' || !esHoraDeArmar(ahora())) return [];
    const mes = mesCerrado(ahora());
    const hechas = [];
    const empresas = db.prepare('SELECT DISTINCT e.id FROM empresas e JOIN bots b ON b.empresa_id = e.id WHERE e.activa = 1').all();
    for (const { id } of empresas) {
      if (guardado(id, mes)) continue;
      try {
        const r = await armar(id, mes);
        hechas.push(id);
        if (push) {
          await push.avisarEmpresa(id, {
            titulo: 'Informe de ' + nombreMes(mes),
            cuerpo: `${r.total === 1 ? '1 persona escribió' : r.total + ' personas escribieron'} a tus bots en ${NOMBRES_MES[Number(mes.slice(5)) - 1]}.`,
            url: '/?informe=' + mes, tag: 'informe-' + mes,
          }).catch((x) => log(x, 'informe: push'));
        }
      } catch (x) { log(x, 'informe: armar ' + id); }
    }
    return hechas;
  }

  return {
    armar, guardado, meses, vuelta,
    iniciar(minutos = 15) { if (!timer) { timer = setInterval(() => vuelta().catch((x) => log(x, 'informe')), minutos * 60000); timer.unref?.(); } },
    parar() { if (timer) { clearInterval(timer); timer = null; } },
  };
}

module.exports = {
  crear, tiempos, resumenGestiones, embudoDelMes, texto, mesDe, mesValido, mesMas, mesCerrado, nombreMes, rangoMes, esHoraDeArmar,
  duracion, MOTIVOS_TEXTO,
};
