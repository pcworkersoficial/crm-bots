// Contraseñas (scrypt), sesiones con cookie y control de permisos por rol.
const crypto = require('node:crypto');

const DIAS_SESION = 14;
const COOKIE = 'crm_sesion';

function hashClave(clave) {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(clave, sal, 64);
  return `scrypt$${sal.toString('hex')}$${h.toString('hex')}`;
}

function verificarClave(clave, guardada) {
  const [tipo, salHex, hHex] = String(guardada).split('$');
  if (tipo !== 'scrypt' || !salHex || !hHex) return false;
  const h = crypto.scryptSync(String(clave), Buffer.from(salHex, 'hex'), 64);
  const g = Buffer.from(hHex, 'hex');
  return g.length === h.length && crypto.timingSafeEqual(g, h);
}

function claveTemporal() {
  // 12 caracteres sin letras que se confunden (0/O, 1/l)
  const c = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.randomBytes(12), (b) => c[b % c.length]).join('');
}

function claveValida(clave) {
  return typeof clave === 'string' && clave.length >= 10 && clave.length <= 200;
}

function crearSesion(db, usuarioId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const vence = new Date(Date.now() + DIAS_SESION * 864e5).toISOString();
  db.prepare('INSERT INTO sesiones (token, usuario_id, vence) VALUES (?, ?, ?)').run(token, usuarioId, vence);
  db.prepare('DELETE FROM sesiones WHERE vence < ?').run(new Date().toISOString());
  return { token, vence };
}

function usuarioDeSesion(db, token) {
  if (!token) return null;
  const u = db.prepare(`
    SELECT u.id, u.nombre, u.email, u.rol, u.empresa_id, u.debe_cambiar_clave, e.nombre AS empresa
    FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
    LEFT JOIN empresas e ON e.id = u.empresa_id
    WHERE s.token = ? AND s.vence > ? AND u.activo = 1 AND (u.empresa_id IS NULL OR e.activa = 1)
  `).get(token, new Date().toISOString());
  return u || null;
}

// Frena fuerza bruta: 8 intentos fallidos por IP+email cada 15 minutos.
const intentos = new Map();
function bloqueado(clave) {
  const ahora = Date.now();
  const lista = (intentos.get(clave) || []).filter((t) => ahora - t < 15 * 60e3);
  intentos.set(clave, lista);
  return lista.length >= 8;
}
function registrarFallo(clave) {
  intentos.set(clave, [...(intentos.get(clave) || []), Date.now()]);
}
function limpiarFallos(clave) {
  intentos.delete(clave);
}

// Un superadmin ve todas las empresas; los demás solo la suya.
function puedeVerEmpresa(usuario, empresaId) {
  return usuario.rol === 'superadmin' || usuario.empresa_id === Number(empresaId);
}

module.exports = {
  COOKIE, DIAS_SESION, hashClave, verificarClave, claveTemporal, claveValida,
  crearSesion, usuarioDeSesion, bloqueado, registrarFallo, limpiarFallos, puedeVerEmpresa,
};
