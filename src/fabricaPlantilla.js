// Fábrica de bots, versión "desde la Plantilla": en vez de armar un workflow propio, clona el flujo
// "Plantilla - bot de WhatsApp" de n8n (menú, áreas con número de gestión, comandos del equipo, audios/fotos/PDF,
// catálogo, memoria, pausa, anti-bucle, IA con respaldo) y le carga en el nodo Config lo que se completó en el panel.
//
// Lo único que se toca de la Plantilla:
//   - los paths y webhookId de los dos webhooks (fabrica-<instancia> y fabrica-<instancia>-prueba),
//   - el nodo Config (datos del negocio + modo_prueba y numero_prueba),
//   - la condición de "¿Mensaje válido?", para sumar el modo prueba (solo contesta al número de prueba),
//   - las credenciales, si el .env trae otras (N8N_CRED_*),
//   - la nota amarilla, que pasa a decir que el bot lo maneja el panel.
// Si alguien cambia la Plantilla y le faltan esas piezas, la fábrica avisa en vez de armar un bot roto.

const crypto = require('node:crypto');
const F = require('./fabrica');

const PLANTILLA_ID = () => process.env.FABRICA_PLANTILLA_ID || 'WMCoFnrKYEmRBUgG';
const NODOS_NECESARIOS = ['Config', 'Evolution entrante', 'Prueba sin WhatsApp', 'Mensaje', '¿Mensaje válido?'];
const CAMPOS_CONFIG = ['bot_id', 'negocio', 'asistente', 'presentacion', 'rubro', 'tono', 'menu', 'datos_negocio',
  'reglas_extra', 'areas', 'areas_con_gestion', 'prefijo_gestion', 'texto_numero_gestion', 'catalogo_url',
  'numero_avisos', 'evolution_url', 'clave_prueba'];
const MARCA_PRUEBA = '/*fabrica:modo-prueba*/';
const EMOJIS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const LIMITE_CATALOGO = 400000; // caracteres del catálogo pegado
const MAX_PRODUCTOS = 5000;

const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const renglones = (t) => String(t || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// ---------- Menú ----------
// Opciones una por renglón ("Productos y precios"). Se les saca la numeración si la trajeran.
function opcionesMenu(texto) {
  return renglones(texto).map((l) => l.replace(/^(\d{1,2}\s*[.)\-:]?|[0-9]\uFE0F?\u20E3|🔟)\s*/u, '').replace(/^\*+|\*+$/g, '').trim())
    .filter(Boolean);
}
const esPersona = (o) => /persona|asesor|humano|vendedor|operador|alguien/i.test(sinTildes(o));
function armarMenu(opciones, tratamiento = 'vos') {
  const lista = opciones.slice(0, EMOJIS.length);
  if (!lista.some(esPersona)) lista.splice(Math.min(lista.length, EMOJIS.length - 1), 0, 'Hablar con una persona');
  const usted = tratamiento === 'usted';
  return [
    usted ? '¿En qué lo puedo ayudar? Responda con el número de la opción:' : '¿En qué te puedo ayudar? Respondé con el número de la opción:',
    '',
    ...lista.slice(0, EMOJIS.length).map((o, i) => `${EMOJIS[i]} *${o}*`),
    '',
    usted ? '_Escriba 0 para volver a este menú._' : '_Escribí 0 para volver a este menú._',
  ].join('\n');
}

// ---------- Áreas ----------
// Una por renglón: "Ventas" o "ventas: Ventas". Siempre queda "general" para lo que no encaja (sin número de gestión).
function claveArea(nombre) {
  return sinTildes(nombre).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'area';
}
function leerAreas(texto) {
  const areas = [];
  for (const l of renglones(texto)) {
    const i = l.indexOf(':');
    const nombre = (i > 0 ? l.slice(i + 1) : l).trim();
    let clave = claveArea(i > 0 ? l.slice(0, i) : nombre);
    if (!nombre || areas.some((a) => a.clave === clave)) continue;
    areas.push({ clave, nombre });
  }
  const conGestion = areas.filter((a) => a.clave !== 'general').map((a) => a.clave);
  if (!areas.some((a) => a.clave === 'general')) areas.push({ clave: 'general', nombre: 'Atención general' });
  return { texto: areas.map((a) => `${a.clave}: ${a.nombre}`).join('\n'), conGestion: conGestion.join(', '), areas };
}

// ---------- Catálogo ----------
// Un producto por renglón: "Nombre | precio | precio anterior | stock | categoría" (también con ; o tabulador),
// o "Nombre $12.500". Sale con el formato que lee la Plantilla: { productos: [ { n, p, o, s, c } ] }.
function leerPrecio(v) {
  const s = String(v ?? '').replace(/[^\d.,]/g, '');
  if (!s) return 0;
  let limpio = s;
  if (s.includes(',')) limpio = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) limpio = s.replace(/\./g, '');
  const n = Number.parseFloat(limpio);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}
const SIN_STOCK = /^(no|sin( stock)?|agotad[oa]|0|false|no hay)$/i;
function leerCatalogo(texto) {
  const productos = [];
  let descartados = 0;
  for (const l of renglones(texto)) {
    if (l.startsWith('#')) continue;
    let partes = l.split(/\s*(?:\||;|\t)\s*/);
    if (partes.length === 1) {
      const m = l.match(/^(.*?)\s*[-–:]?\s*\$\s*([\d.,]+)\s*$/);
      partes = m ? [m[1], m[2]] : [l];
    }
    const n = String(partes[0] || '').trim().slice(0, 200);
    if (!n) { descartados++; continue; }
    if (!productos.length && /^(producto|nombre|art[ií]culo)s?$/i.test(n) && !leerPrecio(partes[1])) continue; // encabezado
    const p = { n, p: leerPrecio(partes[1]) };
    const anterior = leerPrecio(partes[2]);
    if (anterior > p.p && p.p > 0) p.o = anterior;
    if (partes[3] != null && SIN_STOCK.test(String(partes[3]).trim())) p.s = false;
    const c = String(partes[4] || '').split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 5);
    if (c.length) p.c = c;
    productos.push(p);
    if (productos.length >= MAX_PRODUCTOS) break;
  }
  return { productos, descartados };
}

// ---------- Validación ----------
// Lo mismo que la fábrica de antes, más menú, áreas y catálogo.
function validarDatos(entrada = {}) {
  const v = F.validarDatos(entrada);
  if (v.error) return v;
  const d = { ...v.datos, motor: 'plantilla' };
  for (const k of ['menu_opciones', 'areas']) {
    const t = String(entrada[k] ?? '').trim();
    if (t.length > 4000) return { error: `El campo "${k === 'areas' ? 'Áreas' : 'Opciones del menú'}" es demasiado largo` };
    if (/\[completar/i.test(t)) return { error: `Todavía hay partes de la plantilla sin completar: buscá "[completar" en "${k === 'areas' ? 'Áreas' : 'Opciones del menú'}"` };
    d[k] = t;
  }
  const opciones = opcionesMenu(d.menu_opciones);
  if (!opciones.length) return { error: 'Poné al menos una opción para el menú (una por renglón)' };
  if (opciones.length > 9) return { error: 'El menú admite hasta 9 opciones más la de hablar con una persona' };
  d.menu_opciones = opciones.join('\n');
  if (!d.areas) d.areas = 'Ventas';
  const catalogo = String(entrada.catalogo ?? '');
  if (catalogo.length > LIMITE_CATALOGO) return { error: `El catálogo es demasiado largo (máximo ${LIMITE_CATALOGO.toLocaleString('es-AR')} caracteres)` };
  if (/\[completar/i.test(catalogo)) return { error: 'Todavía hay partes de la plantilla sin completar: buscá "[completar" en "Catálogo"' };
  d.catalogo_url = String(entrada.catalogo_url ?? '').trim();
  if (d.catalogo_url && !/^https?:\/\/[^\s]+$/i.test(d.catalogo_url)) return { error: 'El link del catálogo tiene que empezar con http:// o https://' };
  if (d.catalogo_url && catalogo.trim()) return { error: 'Usá el catálogo pegado o el link, no los dos' };
  return { datos: d, catalogo: catalogo.trim() };
}

// ---------- Config ----------
function tono(d) {
  const usted = d.tratamiento === 'usted';
  const prof = d.tono === 'profesional';
  if (usted) return prof
    ? 'Tratás al cliente de usted, con un castellano neutro, profesional y claro. Sin emojis salvo alguno puntual.'
    : 'Tratás al cliente de usted, con un castellano neutro, cordial y cercano. Emojis de a poco, nunca en cada mensaje.';
  return prof
    ? 'Hablás en español rioplatense, con voseo, en tono profesional y claro. Sin emojis salvo alguno puntual.'
    : 'Hablás en español rioplatense, con voseo, cordial y concreto. Emojis de a poco, nunca en cada mensaje.';
}
function datosNegocio(d) {
  const item = (titulo, texto) => {
    const t = String(texto || '').trim();
    if (!t) return '';
    const lineas = t.split(/\r?\n/);
    return lineas.length === 1 ? `- ${titulo}: ${t}` : `- ${titulo}:\n${lineas.map((l) => '  ' + l).join('\n')}`;
  };
  return [
    item('Horarios', d.horarios || 'el bot responde las 24 horas; las personas del equipo, en horario comercial'),
    item('Dirección y zona', d.direccion), item('Envíos y entregas', d.envios), item('Medios de pago', d.pagos),
    item('Productos, servicios y precios', d.productos), item('Preguntas frecuentes', d.faq),
  ].filter(Boolean).join('\n');
}
function reglasExtra(d) {
  return [d.derivar_cuando ? `Pasá la charla a una persona sobre todo en estos casos: ${d.derivar_cuando}` : '', d.extra || '']
    .filter(Boolean).join('\n');
}
const botId = (instancia) => String(instancia || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

function valoresConfig(d, { instancia, modoPrueba, numeroPrueba, clavePrueba, catalogoUrl, evoUrl }) {
  const usted = d.tratamiento === 'usted';
  const areas = leerAreas(d.areas);
  return {
    bot_id: botId(instancia),
    negocio: d.negocio,
    asistente: d.nombre_bot,
    presentacion: `Soy ${d.nombre_bot}, asistente virtual de *${d.negocio}*.`,
    rubro: d.rubro.replace(/\s*\n\s*/g, ' '),
    tono: tono(d),
    menu: armarMenu(opcionesMenu(d.menu_opciones), d.tratamiento),
    datos_negocio: datosNegocio(d),
    reglas_extra: reglasExtra(d),
    areas: areas.texto,
    areas_con_gestion: areas.conGestion,
    prefijo_gestion: d.prefijo_gestion,
    texto_numero_gestion: usted
      ? 'Su número de gestión es *{numero}*. Consérvelo por si quiere consultar cómo va.'
      : 'Tu número de gestión es *{numero}*. Guardalo por si querés consultar cómo va.',
    catalogo_url: catalogoUrl || '',
    numero_avisos: d.numero_avisos || '',
    evolution_url: evoUrl || 'http://bots-evolution-1:8080',
    clave_prueba: String(clavePrueba || ''),
    modo_prueba: Boolean(modoPrueba),
    numero_prueba: String(numeroPrueba || '').replace(/\D/g, ''),
  };
}

function aplicarConfig(nodo, valores) {
  const lista = (nodo.parameters?.assignments?.assignments || []).map((a) => ({ ...a }));
  for (const [name, value] of Object.entries(valores)) {
    const type = typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string';
    const a = lista.find((x) => x.name === name);
    if (a) { a.value = value; a.type = type; } else lista.push({ id: crypto.randomUUID(), name, value, type });
  }
  nodo.parameters = { ...nodo.parameters, assignments: { assignments: lista } };
}

// Suma el modo prueba a "¿Mensaje válido?": si está prendido, por WhatsApp solo se atiende al número de prueba.
// Los comandos del equipo y la pausa cuando contesta una persona siguen andando igual.
function conModoPrueba(expr) {
  if (String(expr).includes(MARCA_PRUEBA)) return expr;
  const m = String(expr).match(/^=\{\{([\s\S]*)\}\}\s*$/);
  if (!m) throw new Error('La Plantilla cambió: no encuentro la condición de "¿Mensaje válido?"');
  return `={{ ${MARCA_PRUEBA} (() => { const fm = $('Mensaje').first().json; const fc = $('Config').first().json; `
    + `if (fm.modo === 'whatsapp' && (fc.modo_prueba === true || fc.modo_prueba === 'true')) { `
    + `const t = String(fc.numero_prueba || '').replace(/\\D/g, ''); `
    + `if (!(t.length >= 8 && String(fm.realDigits || '').slice(-10) === t.slice(-10))) return false; } `
    + `return (${m[1].trim()}); })() }}`;
}
function parchearModoPrueba(wf) {
  const nodo = wf.nodes.find((n) => n.name === '¿Mensaje válido?');
  const cond = nodo?.parameters?.conditions?.conditions?.[0];
  if (!cond || typeof cond.leftValue !== 'string') throw new Error('La Plantilla cambió: "¿Mensaje válido?" no tiene la condición esperada');
  cond.leftValue = conModoPrueba(cond.leftValue);
}

// Revisa que la Plantilla tenga lo que la fábrica necesita. Devuelve la lista de problemas (vacía = está bien).
function revisarPlantilla(wf) {
  const problemas = [];
  const nodos = wf?.nodes || [];
  for (const n of NODOS_NECESARIOS) if (!nodos.some((x) => x.name === n)) problemas.push(`falta el nodo "${n}"`);
  const conf = nodos.find((n) => n.name === 'Config');
  const nombres = new Set((conf?.parameters?.assignments?.assignments || []).map((a) => a.name));
  if (conf) for (const c of CAMPOS_CONFIG) if (!nombres.has(c)) problemas.push(`al Config le falta "${c}"`);
  const evo = nodos.find((n) => n.name === 'Evolution entrante');
  const prueba = nodos.find((n) => n.name === 'Prueba sin WhatsApp');
  if (evo && evo.type !== 'n8n-nodes-base.webhook') problemas.push('"Evolution entrante" no es un webhook');
  if (prueba && prueba.type !== 'n8n-nodes-base.webhook') problemas.push('"Prueba sin WhatsApp" no es un webhook');
  return problemas;
}

const AJUSTES = ['executionOrder', 'errorWorkflow', 'timezone', 'saveDataErrorExecution', 'saveDataSuccessExecution', 'saveManualExecutions', 'executionTimeout'];
const ajustes = (s = {}) => Object.fromEntries(Object.entries({ executionOrder: 'v1', ...s }).filter(([k]) => AJUSTES.includes(k)));
const nombreWorkflow = (d) => `${d.nombre_bot} - ${d.negocio} (fábrica)`;

function credencial(tipo, actual, cfg) {
  if (tipo === 'postgres' && cfg.credPostgres?.id) return cfg.credPostgres;
  if (tipo === 'googlePalmApi' && cfg.credGemini?.id) return cfg.credGemini;
  if (tipo === 'httpHeaderAuth' && cfg.credEvolution?.id) return cfg.credEvolution;
  return actual;
}

// Arma el workflow del bot nuevo a partir de la Plantilla (tal como la devuelve la API de n8n).
function workflow(plantilla, { instancia, datos, modoPrueba = true, numeroPrueba = '', clavePrueba = '', catalogoUrl = '' }, cfg = {}) {
  const problemas = revisarPlantilla(plantilla);
  if (problemas.length) throw new Error('La Plantilla de n8n no sirve para la fábrica: ' + problemas.join(', '));
  const webhookPath = `fabrica-${instancia}`;
  const pruebaPath = `fabrica-${instancia}-prueba`;
  const nodes = JSON.parse(JSON.stringify(plantilla.nodes)).filter((n) => n.type !== 'n8n-nodes-base.stickyNote');
  for (const n of nodes) {
    n.id = crypto.randomUUID();
    if (n.name === 'Evolution entrante') { n.parameters.path = webhookPath; n.webhookId = crypto.randomUUID(); }
    if (n.name === 'Prueba sin WhatsApp') { n.parameters.path = pruebaPath; n.webhookId = crypto.randomUUID(); }
    if (n.credentials) for (const tipo of Object.keys(n.credentials)) n.credentials[tipo] = credencial(tipo, n.credentials[tipo], cfg);
  }
  nodes.unshift({
    parameters: { content: `## ${datos.nombre_bot} (${datos.negocio})\nBot creado con la **Fábrica del panel** a partir de la Plantilla.\n\nLos datos del negocio se cambian desde el panel (Administrar → Fábrica → Editar): si los tocás acá, el panel los pisa la próxima vez que se guarde.`, height: 200, width: 380, color: 4 },
    name: 'Nota de la fábrica', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-420, -40], id: crypto.randomUUID(),
  });
  const wf = { name: nombreWorkflow(datos), nodes, connections: JSON.parse(JSON.stringify(plantilla.connections || {})), settings: ajustes(plantilla.settings) };
  aplicarConfig(wf.nodes.find((n) => n.name === 'Config'), valoresConfig(datos, { instancia, modoPrueba, numeroPrueba, clavePrueba, catalogoUrl, evoUrl: cfg.evoUrl }));
  parchearModoPrueba(wf);
  return { ...wf, webhookPath, pruebaPath };
}

// Cambia el Config (y el nombre) de un bot ya creado, sin tocar el resto de los nodos.
function actualizarConfig(wf, { instancia, datos, modoPrueba, numeroPrueba, clavePrueba, catalogoUrl }, cfg = {}) {
  const nodo = (wf.nodes || []).find((n) => n.name === 'Config');
  if (!nodo) throw new Error('El workflow no tiene el nodo Config (¿lo editaron a mano?)');
  aplicarConfig(nodo, valoresConfig(datos, { instancia, modoPrueba, numeroPrueba, clavePrueba, catalogoUrl, evoUrl: cfg.evoUrl }));
  parchearModoPrueba(wf);
  return { ...wf, name: nombreWorkflow(datos), settings: ajustes(wf.settings) };
}

// Lo que va a leer el bot, para revisarlo antes de crearlo (el prompt final lo arma la Plantilla en cada mensaje).
function vistaPrevia(d, catalogo = '') {
  const v = valoresConfig(d, { instancia: 'vista' });
  const cat = d.catalogo_url ? `se lee de ${d.catalogo_url}` : catalogo ? `${leerCatalogo(catalogo).productos.length} productos cargados en el panel` : 'sin catálogo';
  const areas = leerAreas(d.areas).areas.map((a) => `${a.nombre}${a.clave === 'general' ? '' : ` (gestión ${d.prefijo_gestion}-1001…)`}`).join(', ');
  return [
    `${v.presentacion.replace(/\*/g, '')} Atiende el WhatsApp de ${d.negocio} (${v.rubro}).`, v.tono, '',
    '— MENÚ (se manda tal cual) —', v.menu, '',
    '— INFORMACIÓN DEL NEGOCIO (lo único que puede afirmar) —', v.datos_negocio,
    v.reglas_extra ? '\n— REGLAS DE ESTE NEGOCIO —\n' + v.reglas_extra : '', '',
    `— DERIVA A — ${areas}`,
    `— CATÁLOGO — ${cat}`,
    `— AVISOS — ${d.numero_avisos ? '+' + d.numero_avisos : 'al chat "Mensajes para mí" del número del bot'}`,
  ].join('\n').replace(/\n{3,}/g, '\n\n');
}

// Número de teléfono falso y estable para cada charla de prueba del panel (la Plantilla separa la memoria por teléfono).
function telefonoDePrueba(sesion) {
  const h = crypto.createHash('sha256').update(String(sesion || 'panel')).digest('hex');
  return '9' + String(Number.parseInt(h.slice(0, 12), 16) % 1e10).padStart(10, '0');
}

module.exports = {
  PLANTILLA_ID, MARCA_PRUEBA, validarDatos, opcionesMenu, armarMenu, leerAreas, leerCatalogo, leerPrecio, valoresConfig,
  workflow, actualizarConfig, revisarPlantilla, conModoPrueba, vistaPrevia, telefonoDePrueba, botId,
};
