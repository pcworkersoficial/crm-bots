// Marca blanca y plan de cada empresa.
//   Marca: nombre comercial, color y logo que ve la gente de esa empresa en el panel y en su informe mensual.
//   Plan: topes de bots, usuarios activos y análisis de IA por mes (vacío = sin tope). Lo carga el administrador general.
// El logo se guarda en el SQLite del panel como imagen (PNG, JPG o WEBP, hasta 150 KB) y se sirve aparte, nunca como SVG
// (un SVG puede traer código).
const crypto = require('node:crypto');

const LOGO_MAX_BYTES = 150 * 1024;
const TOPE_MAX = 100000;
const TIPOS_LOGO = {
  'image/png': (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

const limpiar = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

// Devuelve { datos } listo para guardar o { error }. logo: data URL nueva, '' para sacarlo, undefined para dejarlo como está.
function validarMarca(b = {}) {
  const nombre = limpiar(b.nombre, 60);
  const color = String(b.color ?? '').trim();
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return { error: 'El color va como #RRGGBB (por ejemplo #1D7FE3)' };
  const datos = { nombre: nombre || null, color: color ? color.toUpperCase() : null };
  if (b.logo === undefined) return { datos };
  if (b.logo === '' || b.logo === null) return { datos: { ...datos, logo: null } };
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(b.logo));
  if (!m) return { error: 'El logo tiene que ser una imagen PNG, JPG o WEBP' };
  const bytes = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  if (!bytes.length || !TIPOS_LOGO[m[1]](bytes)) return { error: 'El archivo del logo no es una imagen válida' };
  if (bytes.length > LOGO_MAX_BYTES) return { error: 'El logo pesa más de 150 KB: achicalo y probá de nuevo' };
  return { datos: { ...datos, logo: `data:${m[1]};base64,${bytes.toString('base64')}` } };
}

function guardarMarca(db, empresaId, d) {
  if (d.logo === undefined) {
    db.prepare('UPDATE empresas SET marca_nombre = ?, marca_color = ? WHERE id = ?').run(d.nombre, d.color, empresaId);
  } else {
    db.prepare('UPDATE empresas SET marca_nombre = ?, marca_color = ?, marca_logo = ? WHERE id = ?').run(d.nombre, d.color, d.logo, empresaId);
  }
}

// Lo que necesita el navegador para pintar la marca (el logo va por su propia dirección, con versión para la caché).
function vista(e) {
  if (!e) return null;
  const nombre = e.marca_nombre || null;
  const color = e.marca_color || null;
  const logo = e.marca_logo ? `/api/empresas/${e.id}/logo?v=${crypto.createHash('sha256').update(e.marca_logo).digest('hex').slice(0, 10)}` : null;
  if (!nombre && !color && !logo) return null;
  return { nombre: nombre || e.nombre, color, logo };
}

// Imagen del logo: { tipo, bytes } o null.
function logo(e) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(String(e?.marca_logo || ''));
  return m ? { tipo: m[1], bytes: Buffer.from(m[2], 'base64') } : null;
}

// ---------- Plan ----------
const tope = (v) => {
  if (v === '' || v === null || v === undefined) return { valor: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > TOPE_MAX) return { error: true };
  return { valor: n };
};

function validarPlan(b = {}) {
  const out = { nombre: limpiar(b.nombre, 40) || null };
  for (const [k, etiqueta] of [['bots', 'bots'], ['usuarios', 'usuarios'], ['ia_mes', 'análisis de IA por mes']]) {
    const t = tope(b[k]);
    if (t.error) return { error: `El tope de ${etiqueta} tiene que ser un número entero (o vacío para sin tope)` };
    out[k] = t.valor;
  }
  return { datos: out };
}

function guardarPlan(db, empresaId, d) {
  db.prepare('UPDATE empresas SET plan_nombre = ?, plan_bots = ?, plan_usuarios = ?, plan_ia_mes = ? WHERE id = ?')
    .run(d.nombre, d.bots, d.usuarios, d.ia_mes, empresaId);
}

// Uso y topes de una empresa. iaUsados y topeIaGeneral vienen del copiloto (para no depender de él acá).
function uso(db, empresaId, { iaUsados = 0, topeIaGeneral = null } = {}) {
  const e = db.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
  if (!e) return null;
  const bots = db.prepare('SELECT COUNT(*) n FROM bots WHERE empresa_id = ?').get(empresaId).n;
  const usuarios = db.prepare('SELECT COUNT(*) n FROM usuarios WHERE empresa_id = ? AND activo = 1').get(empresaId).n;
  return {
    empresaId,
    plan: e.plan_nombre || null,
    bots: { usados: bots, tope: e.plan_bots ?? null },
    usuarios: { usados: usuarios, tope: e.plan_usuarios ?? null },
    ia: { usados: iaUsados, tope: e.plan_ia_mes ?? topeIaGeneral, delPlan: e.plan_ia_mes != null },
  };
}

// Tope de análisis del copiloto para esta empresa: el del plan, o el general del .env.
function topeIa(db, empresaId, topeGeneral) {
  const t = db.prepare('SELECT plan_ia_mes FROM empresas WHERE id = ?').get(empresaId)?.plan_ia_mes;
  return t ?? topeGeneral;
}

// ¿Puede sumar uno más? Devuelve null si puede, o el mensaje de error.
function falta(db, empresaId, que, { sumando = 1 } = {}) {
  const e = db.prepare('SELECT nombre, plan_bots, plan_usuarios FROM empresas WHERE id = ?').get(empresaId);
  if (!e) return null;
  if (que === 'bots' && e.plan_bots != null) {
    const n = db.prepare('SELECT COUNT(*) n FROM bots WHERE empresa_id = ?').get(empresaId).n;
    if (n + sumando > e.plan_bots) return `El plan de ${e.nombre} permite ${e.plan_bots} ${e.plan_bots === 1 ? 'bot' : 'bots'}. Para sumar otro hay que subir el tope del plan.`;
  }
  if (que === 'usuarios' && e.plan_usuarios != null) {
    const n = db.prepare('SELECT COUNT(*) n FROM usuarios WHERE empresa_id = ? AND activo = 1').get(empresaId).n;
    if (n + sumando > e.plan_usuarios) return `El plan de ${e.nombre} permite ${e.plan_usuarios} ${e.plan_usuarios === 1 ? 'usuario activo' : 'usuarios activos'}. Para sumar otro hay que subir el tope del plan o bloquear a alguien.`;
  }
  return null;
}

module.exports = { validarMarca, guardarMarca, vista, logo, validarPlan, guardarPlan, uso, topeIa, falta, LOGO_MAX_BYTES };
