// Cliente mínimo de Evolution API v2. Lee las charlas que Evolution ya guarda y manda mensajes.
// Los bots NO pasan por el CRM: siguen yendo Evolution → n8n directo.

function cliente({ url = process.env.EVOLUTION_URL, apikey = process.env.EVOLUTION_API_KEY, fetchFn = fetch } = {}) {
  const base = String(url || '').replace(/\/+$/, '');

  async function llamar(metodo, ruta, cuerpo) {
    if (!base || !apikey) throw new Error('Falta configurar EVOLUTION_URL y EVOLUTION_API_KEY');
    let r;
    try {
      r = await fetchFn(base + ruta, {
        method: metodo,
        headers: { apikey, 'Content-Type': 'application/json' },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      throw new Error(e.name === 'TimeoutError' ? 'Evolution no respondió a tiempo' : 'No me pude conectar con Evolution');
    }
    const texto = await r.text();
    let datos;
    try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
    if (!r.ok) {
      // Evolution a veces manda objetos en message (ej. { exists: false } cuando el número no tiene WhatsApp).
      const partes = datos?.response?.message?.map?.((m) => (m && typeof m === 'object'
        ? (m.exists === false ? 'el número no tiene WhatsApp' : JSON.stringify(m)) : String(m)));
      const msg = partes?.join(', ') || datos?.message || `HTTP ${r.status}`;
      throw new Error(`Evolution: ${msg}`);
    }
    return datos;
  }

  const enc = encodeURIComponent;
  return {
    estado: (inst) => llamar('GET', `/instance/connectionState/${enc(inst)}`),
    chats: (inst) => llamar('POST', `/chat/findChats/${enc(inst)}`, {}),
    mensajes: (inst, remoteJid, pagina = 1) =>
      llamar('POST', `/chat/findMessages/${enc(inst)}`, { where: { key: { remoteJid } }, page: pagina, offset: 50 }),
    mensajesTodos: (inst, pagina = 1) =>
      llamar('POST', `/chat/findMessages/${enc(inst)}`, { where: {}, page: pagina, offset: 250 }),
    enviarTexto: (inst, numero, texto) =>
      llamar('POST', `/message/sendText/${enc(inst)}`, { number: numero, text: texto }),
    // Fábrica de bots
    crearInstancia: (inst, webhookUrl) => llamar('POST', '/instance/create', {
      instanceName: inst, integration: 'WHATSAPP-BAILEYS', qrcode: true, groupsIgnore: true, rejectCall: false,
      webhook: { url: webhookUrl, byEvents: false, base64: false, events: ['MESSAGES_UPSERT'] },
    }),
    // Pide el QR (o, con número, el código de vinculación). Nunca desconecta ni borra la instancia.
    conectar: (inst, numero) => llamar('GET', `/instance/connect/${enc(inst)}` + (numero ? `?number=${enc(numero)}` : '')),
    // Datos de las instancias (sirve para saber el número de WhatsApp de cada bot).
    instancias: (inst) => llamar('GET', '/instance/fetchInstances' + (inst ? `?instanceName=${enc(inst)}` : '')),
    async borrarInstancia(inst) {
      try { await llamar('DELETE', `/instance/logout/${enc(inst)}`); } catch { /* puede no estar conectada */ }
      return llamar('DELETE', `/instance/delete/${enc(inst)}`);
    },
  };
}

// --- Normalización: Evolution cambia la forma de las respuestas entre versiones ---

function textoDeMensaje(m) {
  const c = m?.message || {};
  return (
    c.conversation ||
    c.extendedTextMessage?.text ||
    c.imageMessage?.caption ||
    c.videoMessage?.caption ||
    c.documentMessage?.fileName ||
    (c.audioMessage ? '🎤 Audio' : '') ||
    (c.imageMessage ? '📷 Foto' : '') ||
    (c.stickerMessage ? '🙂 Sticker' : '') ||
    (c.locationMessage ? '📍 Ubicación' : '') ||
    ''
  );
}

function normalizarChats(lista) {
  const arr = Array.isArray(lista) ? lista : lista?.chats || lista?.records || [];
  return arr
    .map((c) => {
      const jid = c.remoteJid || c.id || c.key?.remoteJid;
      if (!jid || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid === 'status@broadcast') return null;
      const ultimo = c.lastMessage || null;
      const ts = Number(ultimo?.messageTimestamp) || Date.parse(c.updatedAt || '') / 1000 || 0;
      return {
        jid,
        numero: jid.split('@')[0],
        // En charlas @lid, el número real viene aparte (sirve para encontrar la charla de una gestión).
        numeroReal: String(ultimo?.key?.remoteJidAlt || c.remoteJidAlt || (jid.endsWith('@lid') ? '' : jid)).split('@')[0].replace(/\D/g, '') || null,
        nombre: c.pushName || c.name || ultimo?.pushName || null,
        foto: c.profilePicUrl || null,
        ultimoTexto: ultimo ? textoDeMensaje(ultimo) : '',
        ultimoDeMi: Boolean(ultimo?.key?.fromMe),
        ts,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.ts - a.ts);
}

function normalizarMensajes(resp) {
  const arr = Array.isArray(resp) ? resp : resp?.messages?.records || resp?.records || [];
  const total = resp?.messages?.pages ?? resp?.pages ?? 1;
  const mensajes = arr
    .map((m) => ({
      id: m.key?.id || m.id,
      deMi: Boolean(m.key?.fromMe),
      texto: textoDeMensaje(m),
      ts: Number(m.messageTimestamp) || 0,
      nombre: m.pushName || null,
    }))
    .filter((m) => m.texto)
    .sort((a, b) => a.ts - b.ts);
  return { mensajes, paginas: total };
}

// Número de WhatsApp de cada instancia: { nombre → dígitos }. Evolution v2 usa name/ownerJid;
// las versiones viejas mandan { instance: { instanceName, owner } }.
function numerosDeInstancias(resp) {
  const arr = Array.isArray(resp) ? resp : resp ? [resp] : [];
  const mapa = new Map();
  for (const x of arr) {
    const i = x?.instance && typeof x.instance === 'object' ? { ...x, ...x.instance } : x || {};
    const nombre = i.name || i.instanceName;
    const jid = i.ownerJid || i.owner || i.number || '';
    const numero = String(jid).split('@')[0].split(':')[0].replace(/\D/g, '');
    if (nombre && numero.length >= 10) mapa.set(String(nombre), numero);
  }
  return mapa;
}

module.exports = { cliente, normalizarChats, normalizarMensajes, textoDeMensaje, numerosDeInstancias };
