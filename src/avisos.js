// Vigila los bots cada tanto y manda un aviso push cuando:
//   1. entra una charla nueva: un chat que no se movía hace QUIETO_MIN minutos (o que nunca se vio) tiene movimiento;
//   2. escribe un cliente en una charla con el bot en pausa (ahí contesta una persona, así que avisa cada mensaje);
//   3. el bot deriva una gestión: aparece un número nuevo en bot_gestiones (HL-1001, PCW-1001...).
// Lee lo mismo que el panel (Evolution y el Postgres de los bots); no toca los bots ni n8n.
// La primera vuelta de cada bot solo toma nota de cómo está todo, así un reinicio no manda avisos viejos.
// Por privacidad, el aviso dice quién escribió y en qué bot, no el texto del mensaje.
const evo = require('./evolution');
const P = require('./pausas');

const QUIETO_MIN = Number(process.env.AVISOS_QUIETO_MIN) || 120;
const SEGUNDOS = Math.max(15, Number(process.env.AVISOS_SEGUNDOS) || 30);

function crear({ db, evolution, pausas, datos, push, log = () => {}, ahora = () => Date.now() }) {
  const vistos = new Map();   // bot.id → { chats: Map(jid → {ts, deMi}), gestiones: Set(numero) }
  const enviadosPanel = new Map(); // `${instancia}|${jid}` → ms: lo que manda una persona desde el panel no avisa
  let corriendo = false, timer = null;

  function notarEnvioPanel(instancia, jid) { enviadosPanel.set(instancia + '|' + jid, ahora()); }
  function mandadoDesdePanel(instancia, jid) {
    const t = enviadosPanel.get(instancia + '|' + jid);
    return t != null && ahora() - t < 5 * 60000;
  }

  const quien = (c) => c.nombre || (c.numeroReal ? '+' + c.numeroReal : null) || '+' + c.numero;

  async function revisarBot(b) {
    const previo = vistos.get(b.id);
    const nuevo = { chats: new Map(), gestiones: new Set(previo ? previo.gestiones : []) };
    const avisos = [];

    const chats = evo.normalizarChats(await evolution.chats(b.instancia)).slice(0, 300);
    let mapaPausas = new Map();
    if (previo) mapaPausas = await pausas.deInstancia(b.instancia).catch(() => new Map());
    for (const c of chats) {
      nuevo.chats.set(c.jid, { ts: c.ts, deMi: c.ultimoDeMi });
      if (!previo) continue;
      const antes = previo.chats.get(c.jid);
      if (antes && c.ts <= antes.ts) continue;
      if (mandadoDesdePanel(b.instancia, c.jid) && c.ultimoDeMi) continue;
      const url = '/?charla=' + b.id + ':' + encodeURIComponent(c.jid);
      const enPausa = mapaPausas.has(P.telefonoDe(c.jid));
      if (enPausa && !c.ultimoDeMi) {
        avisos.push({ titulo: b.nombre + ': escribió ' + quien(c), cuerpo: 'El bot está en pausa en esta charla. Te toca contestar.', url, tag: 'charla-' + b.id + '-' + c.jid });
      } else if (!antes || ahora() / 1000 - antes.ts > QUIETO_MIN * 60) {
        avisos.push({ titulo: 'Nueva charla en ' + b.nombre, cuerpo: quien(c) + ' escribió al bot.', url, tag: 'charla-' + b.id + '-' + c.jid });
      }
    }

    if (datos) {
      const gs = await datos.gestiones(b.instancia, 2).catch((e) => { log(e, 'avisos gestiones'); return null; });
      if (gs) {
        for (const g of gs) {
          if (!nuevo.gestiones.has(g.numero) && previo) {
            const area = g.area && g.area !== 'general' ? ' · ' + g.area : '';
            avisos.push({
              titulo: 'Gestión ' + g.numero + area + ' (' + b.nombre + ')',
              cuerpo: (g.nombre || (g.telefono ? '+' + g.telefono : 'Un cliente')) + ' necesita que lo atienda una persona.',
              url: '/?gestion=' + encodeURIComponent(g.numero), tag: 'gestion-' + g.numero,
            });
          }
          nuevo.gestiones.add(g.numero);
        }
      }
    }
    vistos.set(b.id, nuevo);
    for (const a of avisos.slice(0, 10)) await push.avisarEmpresa(b.empresa_id, a);
    return avisos;
  }

  // Una vuelta por todos los bots. Sin nadie con avisos activados no hace nada (y la próxima vuelta arranca de cero).
  async function revisar() {
    if (corriendo) return [];
    if (!push.hay()) { vistos.clear(); return []; }
    corriendo = true;
    const todos = [];
    try {
      for (const b of db.prepare('SELECT * FROM bots').all()) {
        try { todos.push(...await revisarBot(b)); } catch (e) { log(e, 'avisos ' + b.instancia); }
      }
      for (const [k, t] of enviadosPanel) if (ahora() - t > 10 * 60000) enviadosPanel.delete(k);
    } finally { corriendo = false; }
    return todos;
  }

  return {
    revisar, notarEnvioPanel,
    iniciar() { if (!timer) { timer = setInterval(revisar, SEGUNDOS * 1000); timer.unref?.(); } },
    parar() { if (timer) { clearInterval(timer); timer = null; } },
  };
}

module.exports = { crear, QUIETO_MIN };
