// Avisos push del panel instalado como app (Web Push estándar, sin servicios pagos).
// Las claves VAPID se generan solas la primera vez y quedan en el SQLite (tabla ajustes),
// así no hay que tocar el .env. Cada celu o compu que activa los avisos guarda su suscripción
// en push_suscripciones, atada al usuario: solo recibe avisos de los bots que ese usuario puede ver.
const webpushReal = require('web-push');

const ASUNTO = process.env.VAPID_SUBJECT || 'https://pcworkers.com.ar';

function claves(db, webpush = webpushReal) {
  const leer = (k) => db.prepare('SELECT valor FROM ajustes WHERE clave = ?').get(k)?.valor;
  let publica = leer('vapid_publica');
  let privada = leer('vapid_privada');
  if (!publica || !privada) {
    const k = webpush.generateVAPIDKeys();
    const guardar = db.prepare('INSERT OR REPLACE INTO ajustes (clave, valor) VALUES (?, ?)');
    db.transaction(() => { guardar.run('vapid_publica', k.publicKey); guardar.run('vapid_privada', k.privateKey); })();
    publica = k.publicKey; privada = k.privateKey;
  }
  return { publica, privada };
}

// Una suscripción válida viene del navegador: endpoint https y las dos claves en base64url.
function validar(s) {
  const b64 = /^[A-Za-z0-9_-]{16,200}={0,2}$/;
  if (!s || typeof s.endpoint !== 'string' || s.endpoint.length > 1000) return null;
  let u; try { u = new URL(s.endpoint); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const p256dh = s.keys?.p256dh, auth = s.keys?.auth;
  if (!b64.test(String(p256dh || '')) || !b64.test(String(auth || ''))) return null;
  return { endpoint: s.endpoint, p256dh, auth };
}

function crear({ db, webpush = webpushReal, log = () => {} }) {
  const { publica, privada } = claves(db, webpush);
  const opciones = { vapidDetails: { subject: ASUNTO, publicKey: publica, privateKey: privada }, TTL: 6 * 3600, urgency: 'high' };

  function suscribir(usuarioId, s, aparato) {
    const v = validar(s); if (!v) return false;
    db.prepare(`INSERT INTO push_suscripciones (usuario_id, endpoint, p256dh, auth, aparato) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(endpoint) DO UPDATE SET usuario_id = excluded.usuario_id, p256dh = excluded.p256dh,
                auth = excluded.auth, aparato = excluded.aparato`)
      .run(usuarioId, v.endpoint, v.p256dh, v.auth, String(aparato || '').slice(0, 120) || null);
    return true;
  }
  function desuscribir(usuarioId, endpoint) {
    return db.prepare('DELETE FROM push_suscripciones WHERE usuario_id = ? AND endpoint = ?').run(usuarioId, String(endpoint || '')).changes > 0;
  }
  const hay = () => db.prepare('SELECT 1 FROM push_suscripciones LIMIT 1').get() != null;

  // Suscripciones de usuarios activos que pueden ver esa empresa (los superadmin ven todas).
  function destinatarios(empresaId) {
    return db.prepare(`SELECT s.* FROM push_suscripciones s JOIN usuarios u ON u.id = s.usuario_id
                        WHERE u.activo = 1 AND (u.rol = 'superadmin' OR u.empresa_id = ?)`).all(empresaId);
  }
  const deUsuario = (usuarioId) => db.prepare('SELECT * FROM push_suscripciones WHERE usuario_id = ?').all(usuarioId);

  async function mandar(subs, aviso) {
    const cuerpo = JSON.stringify(aviso);
    let ok = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, cuerpo, opciones);
        ok++;
      } catch (e) {
        // 404/410: ese aparato desinstaló la app o sacó el permiso; se borra la suscripción.
        if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_suscripciones WHERE id = ?').run(s.id);
        else log(e, 'aviso push');
      }
    }));
    return ok;
  }

  return {
    clavePublica: publica, suscribir, desuscribir, hay,
    avisarEmpresa: (empresaId, aviso) => mandar(destinatarios(empresaId), aviso),
    avisarUsuario: (usuarioId, aviso) => mandar(deUsuario(usuarioId), aviso),
    cantidad: (usuarioId) => deUsuario(usuarioId).length,
  };
}

module.exports = { crear, validar, claves };
