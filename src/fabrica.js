// Fábrica de bots: arma el prompt a partir del formulario y el workflow de n8n listo para importar.
//
// El workflow es el mismo esquema que Lara directa (Herlam), probado en producción:
//   Evolution → Config → Normalizar → [pausa / anti-bucle] → Agente (Gemini + memoria Postgres)
//   → Limpiar → Registrar respuesta (bot_log) → Responder por Evolution → ¿Derivar? → Avisar al equipo
// y además:
//   - si alguien del negocio contesta desde el celular, el bot se pausa 12 h en esa charla (bot_pausas);
//   - modo prueba: el bot solo le contesta a numero_prueba hasta que se pasa a producción.

const crypto = require('node:crypto');

const LIMITE_CAMPO = 8000;
const CAMPOS_TEXTO = ['nombre_bot', 'negocio', 'rubro', 'horarios', 'direccion', 'envios', 'pagos',
  'productos', 'faq', 'derivar_cuando', 'extra'];

// Normaliza y valida lo que viene del formulario. Devuelve { datos } o { error }.
function validarDatos(entrada = {}) {
  const d = {};
  for (const k of CAMPOS_TEXTO) {
    const v = String(entrada[k] ?? '').trim();
    if (v.length > LIMITE_CAMPO) return { error: `El campo "${k}" es demasiado largo (máximo ${LIMITE_CAMPO} caracteres)` };
    d[k] = v;
  }
  d.tratamiento = entrada.tratamiento === 'usted' ? 'usted' : 'vos';
  d.tono = entrada.tono === 'profesional' ? 'profesional' : 'cercano';
  d.numero_avisos = String(entrada.numero_avisos ?? '').replace(/\D/g, '');
  if (!d.nombre_bot || d.nombre_bot.length > 40) return { error: 'Poné el nombre del bot (hasta 40 letras)' };
  if (!d.negocio || d.negocio.length > 80) return { error: 'Poné el nombre del negocio' };
  if (!d.rubro) return { error: 'Contá en una o dos líneas qué hace el negocio' };
  if (d.numero_avisos && (d.numero_avisos.length < 10 || d.numero_avisos.length > 15)) {
    return { error: 'El número para avisos va con código de país, sin espacios (ej: 5491112345678)' };
  }
  return { datos: d };
}

function generarPrompt(d) {
  const vos = d.tratamiento === 'vos';
  const bloque = (titulo, texto) => (texto ? `\n## ${titulo}\n${texto}\n` : '');
  const trato = vos
    ? 'Tratá al cliente de "vos", en castellano rioplatense natural (sin exagerar el lunfardo).'
    : 'Trate al cliente de "usted", con un castellano neutro y cordial.';
  const tono = d.tono === 'profesional'
    ? 'Tono profesional y claro, sin emojis salvo alguno puntual.'
    : 'Tono cercano y amable, como alguien del negocio que conoce bien lo que vende. Podés usar algún emoji, sin abusar.';
  const derivar = d.derivar_cuando ||
    'Reclamos, pedidos especiales o presupuestos que no están en la información, problemas con un pedido, o cuando el cliente pide hablar con una persona.';

  return `Sos ${d.nombre_bot}, el asistente virtual de ${d.negocio} en WhatsApp.
${d.rubro}

# CÓMO HABLAR
- ${trato}
- ${tono}
- Mensajes cortos, como en WhatsApp: 1 a 4 oraciones. Si hace falta una lista, que sea corta.
- Para resaltar usá *asteriscos simples* (formato de WhatsApp). Nada de títulos ni markdown.
- Respondé siempre en el idioma en que te escriben.
- Si te preguntan, decí que sos un asistente virtual del negocio. Nunca digas que sos una persona.

# REGLAS
- Usá SOLO la información de abajo. Si algo no está (un precio, stock, una fecha), no lo inventes: decí que lo consultás con el equipo y derivá.
- No prometas descuentos, plazos ni condiciones que no estén escritos acá.
- No pidas datos sensibles (tarjetas, contraseñas, DNI completo).
- Si el mensaje no tiene que ver con el negocio, respondé con amabilidad y volvé al tema.

# CUÁNDO DERIVAR A UNA PERSONA
${derivar}
Cuando derives, avisale al cliente que una persona del equipo le va a responder a la brevedad, y agregá AL FINAL
de tu mensaje, en una línea aparte, exactamente esta etiqueta (el cliente no la ve):
[DERIVAR|motivo corto|resumen de lo que necesita el cliente en una oración]

# INFORMACIÓN DEL NEGOCIO
${bloque('Horarios', d.horarios)}${bloque('Dirección y zona', d.direccion)}${bloque('Envíos y entregas', d.envios)}${bloque('Medios de pago', d.pagos)}${bloque('Productos, servicios y precios', d.productos)}${bloque('Preguntas frecuentes', d.faq)}${bloque('Indicaciones extra', d.extra)}`.replace(/\n{3,}/g, '\n\n').trim();
}

const LIMPIAR_JS = `// Saca la etiqueta de derivación y deja el texto listo para WhatsApp.
const content = String($json.output || '').trim();
const re = /\\[\\s*DERIVAR\\s*\\|\\s*([^|\\]]+?)\\s*\\|\\s*([^\\]]*?)\\s*\\]/i;
const m = content.match(re);
let reply = content.replace(re, '').replace(/\\[[A-ZÁÉÍÓÚÑ_]{3,}[^\\]]*\\]/g, '')
  .replace(/\\*\\*(.+?)\\*\\*/g, '*$1*').replace(/^#+\\s*/gm, '').replace(/\\n{3,}/g, '\\n\\n').trim();
if (!reply) reply = 'Gracias por escribirnos. En un momento te responde alguien del equipo.';
return [{ json: { reply, derivar: !!m, motivo: m ? m[1].trim() : '', resumen: m ? m[2].trim() : '' } }];`;

const NORMALIZAR_JS = `// Datos del mensaje de Evolution + reglas de modo prueba.
const b = $('Evolution entrante').first().json.body || {};
const cfg = $('Config').first().json;
const d = b.data || {};
const key = d.key || {};
const m = d.message || {};
const text = m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || '';
const jid = key.remoteJid || '';
const alt = key.remoteJidAlt || '';
const real = (jid.includes('@lid') && alt) ? alt : jid;
const realDigits = String(real).split('@')[0].replace(/\\D/g, '');
const esUpsert = String(b.event || '').toLowerCase().includes('upsert');
const comun = !!text && esUpsert && !jid.includes('@g.us') && !jid.includes('status@broadcast');
const enPrueba = cfg.modo_prueba === true || cfg.modo_prueba === 'true';
const tel = String(cfg.numero_prueba || '').replace(/\\D/g, '');
const permitido = !enPrueba || (tel.length >= 8 && realDigits.slice(-10) === tel.slice(-10));
return [{ json: {
  instance: b.instance, jid, realDigits, text, name: d.pushName || '',
  valid: comun && key.fromMe === false && permitido,
  // Lo escribió una persona desde el celular del negocio (no el bot): pausa el bot en esa charla.
  manual: comun && key.fromMe === true,
} }];`;

function si(nombre, expresion, posicion) {
  return {
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{ id: crypto.randomUUID(), leftValue: `={{ ${expresion} }}`, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and',
      },
      options: {},
    },
    name: nombre, type: 'n8n-nodes-base.if', typeVersion: 2.2, position: posicion, id: crypto.randomUUID(),
  };
}

function consulta(nombre, sql, params, posicion, cred, extra = {}) {
  return {
    parameters: { operation: 'executeQuery', query: sql, options: { queryReplacement: `={{ [${params}] }}` } },
    name: nombre, type: 'n8n-nodes-base.postgres', typeVersion: 2.5, position: posicion, id: crypto.randomUUID(),
    credentials: { postgres: cred }, onError: 'continueRegularOutput', ...extra,
  };
}

function envioEvolution(nombre, evoUrl, evoKey, numeroExpr, textoExpr, posicion) {
  return {
    parameters: {
      method: 'POST',
      url: `=${evoUrl}/message/sendText/{{ $('Normalizar').first().json.instance }}`,
      sendHeaders: true, headerParameters: { parameters: [{ name: 'apikey', value: evoKey }] },
      sendBody: true, specifyBody: 'json',
      jsonBody: `={{ JSON.stringify({ number: ${numeroExpr}, text: ${textoExpr} }) }}`,
      options: {},
    },
    name: nombre, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: posicion, id: crypto.randomUUID(),
  };
}

function asignacionesConfig({ datos, modoPrueba, numeroPrueba }) {
  const a = (name, value, type = 'string') => ({ id: crypto.randomUUID(), name, value, type });
  return [
    a('nombre_bot', datos.nombre_bot),
    a('instrucciones', generarPrompt(datos)),
    a('numero_avisos', datos.numero_avisos || ''),
    a('modo_prueba', Boolean(modoPrueba), 'boolean'),
    a('numero_prueba', String(numeroPrueba || '').replace(/\D/g, '')),
  ];
}

// Arma el workflow completo. cfg: { evoUrl, evoKey, credPostgres:{id,name}, credGemini:{id,name}, modelo }
function workflow({ instancia, datos, modoPrueba = true, numeroPrueba = '' }, cfg) {
  const webhookPath = `fabrica-${instancia}`;
  const N = "$('Normalizar').first().json";
  const L = "$('Limpiar respuesta').first().json";
  const nodos = [
    { parameters: { httpMethod: 'POST', path: webhookPath, options: {} }, name: 'Evolution entrante',
      type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 300], id: crypto.randomUUID(), webhookId: crypto.randomUUID() },
    { parameters: { assignments: { assignments: asignacionesConfig({ datos, modoPrueba, numeroPrueba }) }, options: {} },
      name: 'Config', type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [220, 300], id: crypto.randomUUID() },
    { parameters: { jsCode: NORMALIZAR_JS }, name: 'Normalizar', type: 'n8n-nodes-base.code', typeVersion: 2,
      position: [440, 300], id: crypto.randomUUID() },
    si('¿Lo escribió el equipo?', '$json.manual === true', [660, 520]),
    consulta('Pausar bot en esa charla',
      "INSERT INTO bot_pausas (instancia, telefono, hasta) SELECT $1, $2, now() + interval '12 hours' WHERE NOT EXISTS (SELECT 1 FROM bot_log WHERE instancia = $1 AND telefono = $2 AND creado > now() - interval '45 seconds') ON CONFLICT (instancia, telefono) DO UPDATE SET hasta = GREATEST(bot_pausas.hasta, EXCLUDED.hasta);",
      '$json.instance, $json.realDigits', [880, 520], cfg.credPostgres),
    si('¿Mensaje válido?', '$json.valid === true', [660, 300]),
    consulta('¿Bot en pausa?',
      'SELECT EXISTS (SELECT 1 FROM bot_pausas WHERE instancia = $1 AND telefono = $2 AND hasta > now()) AS pausado;',
      `${N}.instance, ${N}.realDigits`, [880, 300], cfg.credPostgres, { alwaysOutputData: true }),
    si('¿Atender?', '$json.pausado !== true', [1100, 300]),
    { parameters: { promptType: 'define', text: `={{ ${N}.text }}`,
        options: { systemMessage: "={{ $('Config').first().json.instrucciones }}" } },
      name: 'Agente', type: '@n8n/n8n-nodes-langchain.agent', typeVersion: 1.7, position: [1340, 300], id: crypto.randomUUID() },
    { parameters: { modelName: cfg.modelo || 'models/gemini-3.5-flash-lite', options: {} }, name: 'Gemini',
      type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini', typeVersion: 1, position: [1300, 520], id: crypto.randomUUID(),
      credentials: { googlePalmApi: cfg.credGemini } },
    { parameters: { sessionIdType: 'customKey', sessionKey: `={{ ${N}.instance + ':' + ${N}.realDigits }}`,
        tableName: 'fabrica_memory', contextWindowLength: 20 }, name: 'Memoria',
      type: '@n8n/n8n-nodes-langchain.memoryPostgresChat', typeVersion: 1.3, position: [1440, 520], id: crypto.randomUUID(),
      credentials: { postgres: cfg.credPostgres } },
    { parameters: { jsCode: LIMPIAR_JS }, name: 'Limpiar respuesta', type: 'n8n-nodes-base.code', typeVersion: 2,
      position: [1640, 300], id: crypto.randomUUID() },
    consulta('Registrar respuesta', 'INSERT INTO bot_log (instancia, telefono) VALUES ($1, $2);',
      `${N}.instance, ${N}.realDigits`, [1860, 300], cfg.credPostgres, { alwaysOutputData: true }),
    envioEvolution('Responder por Evolution', cfg.evoUrl, cfg.evoKey, `${N}.jid`, `${L}.reply`, [2080, 300]),
    si('¿Derivar?', `${L}.derivar && !!$('Config').first().json.numero_avisos`, [2300, 300]),
    envioEvolution('Avisar al equipo', cfg.evoUrl, cfg.evoKey, "String($('Config').first().json.numero_avisos)",
      `'🔔 ' + $('Config').first().json.nombre_bot + ' derivó una consulta\\nCliente: ' + ${N}.name + ' (+' + ${N}.realDigits + ')\\nMotivo: ' + ${L}.motivo + '\\nResumen: ' + ${L}.resumen`,
      [2520, 220]),
  ];
  const c = (de, a, salida = 0, tipo = 'main') => ({ de, a, salida, tipo });
  const enlaces = [
    c('Evolution entrante', 'Config'), c('Config', 'Normalizar'),
    c('Normalizar', '¿Mensaje válido?'), c('Normalizar', '¿Lo escribió el equipo?'),
    c('¿Lo escribió el equipo?', 'Pausar bot en esa charla'),
    c('¿Mensaje válido?', '¿Bot en pausa?'), c('¿Bot en pausa?', '¿Atender?'), c('¿Atender?', 'Agente'),
    c('Gemini', 'Agente', 0, 'ai_languageModel'), c('Memoria', 'Agente', 0, 'ai_memory'),
    c('Agente', 'Limpiar respuesta'), c('Limpiar respuesta', 'Registrar respuesta'),
    c('Registrar respuesta', 'Responder por Evolution'), c('Responder por Evolution', '¿Derivar?'),
    c('¿Derivar?', 'Avisar al equipo'),
  ];
  const connections = {};
  for (const e of enlaces) {
    connections[e.de] ||= {};
    connections[e.de][e.tipo] ||= [[]];
    connections[e.de][e.tipo][e.salida].push({ node: e.a, type: e.tipo, index: 0 });
  }
  return {
    name: `${datos.nombre_bot} - ${datos.negocio} (fábrica)`,
    nodes: nodos, connections, settings: { executionOrder: 'v1' }, webhookPath,
  };
}

// Cambia solo el nodo Config de un workflow ya creado (datos, modo prueba).
function actualizarConfig(wf, { datos, modoPrueba, numeroPrueba }) {
  const nodo = (wf.nodes || []).find((n) => n.name === 'Config');
  if (!nodo) throw new Error('El workflow no tiene el nodo Config (¿lo editaron a mano?)');
  nodo.parameters.assignments = { assignments: asignacionesConfig({ datos, modoPrueba, numeroPrueba }) };
  const nombre = `${datos.nombre_bot} - ${datos.negocio} (fábrica)`;
  return { ...wf, name: nombre };
}

module.exports = { validarDatos, generarPrompt, workflow, actualizarConfig, NORMALIZAR_JS, LIMPIAR_JS };
