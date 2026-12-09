// Pausa del bot por charla: mientras una charla está pausada, n8n no le contesta y responde una persona.
// Se guarda por instancia + número (lo que va antes de la @), así sirve igual para @s.whatsapp.net y @lid.

const AUTO_MINUTOS = Number(process.env.PAUSA_AUTO_MINUTOS) || 120;
const OPCIONES = [30, 120, 480, 1440, 0]; // 0 = hasta que alguien la reanude

const numeroDe = (jid) => String(jid || '').split('@')[0];

function ahoraIso(ms = Date.now()) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function limpiarVencidas(db) {
  db.prepare("DELETE FROM bot_pausas WHERE hasta IS NOT NULL AND hasta <= ?").run(ahoraIso());
}

function activa(db, instancia, jid) {
  limpiarVencidas(db);
  return db.prepare('SELECT hasta, por, motivo FROM bot_pausas WHERE instancia = ? AND numero = ?')
    .get(instancia, numeroDe(jid)) || null;
}

function deInstancia(db, instancia) {
  limpiarVencidas(db);
  const filas = db.prepare('SELECT numero, hasta, por, motivo FROM bot_pausas WHERE instancia = ?').all(instancia);
  return new Map(filas.map((f) => [f.numero, f]));
}

// minutos = 0 → indefinida. Si ya hay una pausa más larga, la automática no la acorta.
function pausar(db, instancia, jid, { minutos, por, motivo = 'manual', soloAlargar = false }) {
  const hasta = minutos > 0 ? ahoraIso(Date.now() + minutos * 60000) : null;
  if (soloAlargar) {
    const actual = activa(db, instancia, jid);
    if (actual && (actual.hasta === null || actual.hasta >= hasta)) return actual;
  }
  db.prepare(`INSERT INTO bot_pausas (instancia, numero, hasta, por, motivo) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (instancia, numero) DO UPDATE SET hasta = excluded.hasta, por = excluded.por,
              motivo = excluded.motivo, creada = datetime('now')`)
    .run(instancia, numeroDe(jid), hasta, por || null, motivo);
  return { hasta, por: por || null, motivo };
}

function reanudar(db, instancia, jid) {
  db.prepare('DELETE FROM bot_pausas WHERE instancia = ? AND numero = ?').run(instancia, numeroDe(jid));
}

module.exports = { AUTO_MINUTOS, OPCIONES, numeroDe, activa, deInstancia, pausar, reanudar };
