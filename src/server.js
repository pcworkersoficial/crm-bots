// Servidor del CRM: API JSON en /api y el panel (archivos estáticos) en /.
const path = require('node:path');
const crypto = require('node:crypto');
const Fastify = require('fastify');
const { abrir } = require('./db');
const A = require('./auth');
const evo = require('./evolution');
const metricas = require('./metricas');
const P = require('./pausas');
const F = require('./fabrica');
const FP = require('./fabricaPlantilla');
const n8nApi = require('./n8n');
const D = require('./datosbots');
const PL = require('./plantillas');
const G = require('./gestiones');
const alertas = require('./alertas');
const PU = require('./push');
const AV = require('./avisos');
const T = require('./telefonos');
const C = require('./clientes');
const CP = require('./copiloto');
const E = require('./equipo');
const S = require('./semanal');
const SG = require('./seguimientos');
const M = require('./marca');
const I = require('./informe');
const GI = require('./gastoia');

function construir({ db = abrir(), evolution = evo.cliente(), n8n = n8nApi.cliente(), logger = true, pausas, datos, fetchFn = fetch, webpush } = {}) {
  pausas = pausas || P.crear({ db });
  // Respuestas y gestiones que guardan los bots en su Postgres (null = no configurado).
  datos = datos === undefined ? D.crear() : datos;
  const app = Fastify({ logger, trustProxy: true, bodyLimit: 256 * 1024 });
  const push = PU.crear({ db, webpush, log: (e, m) => app.log.warn(e, m) });
  const avisos = AV.crear({ db, evolution, pausas, datos, push, log: (e, m) => app.log.warn(e, m) });
  app.decorate('avisos', avisos);
  const numerosBots = E.numerosDeBots(evolution, { log: (e, m) => app.log.warn(e, m) });
  // Gasto de IA: lee de n8n lo que gastan los bots y anota lo que gasta el panel (todo lo que llama a Gemini pasa por fetchIa).
  const gasto = GI.crear({ db, n8n, evolution, push, log: (e, m) => app.log.warn(e, m) });
  app.decorate('gasto', gasto);
  const fetchIa = GI.medirFetch(fetchFn, (u) => gasto.anotarPanel(u));
  const semanal = S.crear({ db, evolution, datos, push, fetchFn: fetchIa, numerosBots, log: (e, m) => app.log.warn(e, m) });
  app.decorate('semanal', semanal);
  const vigia = SG.crearVigia({ db, evolution, datos, push, numerosBots, log: (e, m) => app.log.warn(e, m) });
  app.decorate('vigia', vigia);
  const informe = I.crear({ db, evolution, datos, push, fetchFn: fetchIa, numerosBots, log: (e, m) => app.log.warn(e, m) });
  app.decorate('informe', informe);
  const cookieSegura = process.env.COOKIE_SECURE !== 'false';

  app.register(require('@fastify/cookie'));
  app.register(require('@fastify/static'), { root: path.join(__dirname, '..', 'public') });

  app.addHook('onSend', async (req, rep) => {
    rep.header('X-Content-Type-Options', 'nosniff');
    rep.header('X-Frame-Options', 'DENY');
    rep.header('Referrer-Policy', 'same-origin');
    rep.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'");
    // App instalable (PWA): el service worker y el manifiesto se revisan siempre, así los cambios llegan solos.
    const ruta = req.url.split('?')[0];
    if (ruta === '/sw.js' || ruta === '/manifest.webmanifest') rep.header('Cache-Control', 'no-cache');
    if (ruta === '/manifest.webmanifest') rep.header('Content-Type', 'application/manifest+json; charset=utf-8');
  });

  // Cualquier pedido que cambia algo tiene que traer el encabezado X-CRM (otro sitio no puede mandarlo sin permiso).
  app.addHook('preHandler', async (req, rep) => {
    if (!req.url.startsWith('/api/')) return;
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-crm'] !== '1') {
      return rep.code(403).send({ error: 'Pedido no permitido' });
    }
    req.usuario = A.usuarioDeSesion(db, req.cookies[A.COOKIE]);
    const libres = ['/api/login'];
    const sinCambiarClave = ['/api/yo', '/api/cambiar-clave', '/api/logout'];
    if (libres.includes(req.routeOptions.url)) return;
    if (!req.usuario) return rep.code(401).send({ error: 'Tenés que iniciar sesión' });
    if (req.usuario.debe_cambiar_clave && !sinCambiarClave.includes(req.routeOptions.url)) {
      return rep.code(403).send({ error: 'Primero cambiá tu contraseña', cambiarClave: true });
    }
  });

  const soloSuper = async (req, rep) => {
    if (req.usuario?.rol !== 'superadmin') return rep.code(403).send({ error: 'Solo para el administrador general' });
  };
  const soloAdmin = async (req, rep) => {
    if (!['superadmin', 'admin'].includes(req.usuario?.rol)) return rep.code(403).send({ error: 'Solo para administradores' });
  };
  const falla = (rep, codigo, error) => rep.code(codigo).send({ error });

  // ---------- Sesión ----------
  app.post('/api/login', async (req, rep) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const clave = String(req.body?.clave || '');
    const llave = `${req.ip}|${email}`;
    if (A.bloqueado(llave)) return falla(rep, 429, 'Demasiados intentos. Esperá 15 minutos.');
    const u = db.prepare('SELECT id, clave, activo FROM usuarios WHERE email = ?').get(email);
    if (!u || !u.activo || !A.verificarClave(clave, u.clave)) {
      A.registrarFallo(llave);
      return falla(rep, 401, 'Email o contraseña incorrectos');
    }
    A.limpiarFallos(llave);
    const s = A.crearSesion(db, u.id);
    rep.setCookie(A.COOKIE, s.token, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: cookieSegura, maxAge: A.DIAS_SESION * 86400,
    });
    return { ok: true };
  });

  app.post('/api/logout', async (req, rep) => {
    db.prepare('DELETE FROM sesiones WHERE token = ?').run(req.cookies[A.COOKIE] || '');
    rep.clearCookie(A.COOKIE, { path: '/' });
    return { ok: true };
  });

  // La pestaña Clientes arranca solo para el administrador general (se prueba con Mateo antes de abrírsela
  // a las empresas). CLIENTES_PARA_TODOS=1 la abre a todos los usuarios.
  const clientesVisible = (u) => u?.rol === 'superadmin' || process.env.CLIENTES_PARA_TODOS === '1';
  app.get('/api/yo', async (req) => {
    const clientes = clientesVisible(req.usuario);
    // Marca blanca: la gente de una empresa con marca cargada ve su nombre, color y logo (el administrador general, la de PC Workers).
    const marca = req.usuario.empresa_id ? M.vista(db.prepare('SELECT * FROM empresas WHERE id = ?').get(req.usuario.empresa_id)) : null;
    return { ...req.usuario, clientes, agendaVencidos: clientes ? SG.cuantosVencidos(db, req.usuario) : 0, marca };
  });

  app.post('/api/cambiar-clave', async (req, rep) => {
    const { actual, nueva } = req.body || {};
    const u = db.prepare('SELECT clave FROM usuarios WHERE id = ?').get(req.usuario.id);
    if (!A.verificarClave(actual, u.clave)) return falla(rep, 400, 'La contraseña actual no es correcta');
    if (!A.claveValida(nueva)) return falla(rep, 400, 'La contraseña nueva tiene que tener al menos 10 caracteres');
    if (nueva === actual) return falla(rep, 400, 'La contraseña nueva tiene que ser distinta');
    db.prepare('UPDATE usuarios SET clave = ?, debe_cambiar_clave = 0 WHERE id = ?').run(A.hashClave(nueva), req.usuario.id);
    db.prepare('DELETE FROM sesiones WHERE usuario_id = ? AND token <> ?').run(req.usuario.id, req.cookies[A.COOKIE]);
    return { ok: true };
  });

  // ---------- Empresas (solo superadmin) ----------
  app.get('/api/empresas', { preHandler: soloSuper }, async () =>
    db.prepare(`SELECT e.*, (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id = e.id) AS usuarios,
                (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id = e.id AND u.activo = 1) AS usuarios_activos,
                (SELECT COUNT(*) FROM bots b WHERE b.empresa_id = e.id) AS bots FROM empresas e ORDER BY e.nombre`).all()
      // El logo no viaja en la lista (es pesado): va por su propia dirección.
      .map(({ marca_logo, ...e }) => ({ ...e, marca: M.vista({ ...e, marca_logo }) })));

  app.post('/api/empresas', { preHandler: soloSuper }, async (req, rep) => {
    const nombre = String(req.body?.nombre || '').trim();
    if (nombre.length < 2 || nombre.length > 80) return falla(rep, 400, 'Poné un nombre de empresa válido');
    const r = db.prepare('INSERT INTO empresas (nombre) VALUES (?)').run(nombre);
    return { id: r.lastInsertRowid };
  });

  app.patch('/api/empresas/:id', { preHandler: soloSuper }, async (req, rep) => {
    const e = db.prepare('SELECT * FROM empresas WHERE id = ?').get(req.params.id);
    if (!e) return falla(rep, 404, 'No existe esa empresa');
    const nombre = req.body?.nombre != null ? String(req.body.nombre).trim() : e.nombre;
    const activa = req.body?.activa != null ? (req.body.activa ? 1 : 0) : e.activa;
    if (nombre.length < 2 || nombre.length > 80) return falla(rep, 400, 'Poné un nombre de empresa válido');
    db.prepare('UPDATE empresas SET nombre = ?, activa = ? WHERE id = ?').run(nombre, activa, e.id);
    return { ok: true };
  });

  // ---------- Marca blanca y plan de cada empresa ----------
  function empresaDeRuta(req, rep) {
    const e = db.prepare('SELECT * FROM empresas WHERE id = ?').get(Number(req.params.id) || 0);
    if (!e || !A.puedeVerEmpresa(req.usuario, e.id)) { falla(rep, 404, 'No existe esa empresa'); return null; }
    return e;
  }
  app.put('/api/empresas/:id/marca', { preHandler: soloSuper, bodyLimit: 400 * 1024 }, async (req, rep) => {
    const e = empresaDeRuta(req, rep); if (!e) return rep;
    const v = M.validarMarca(req.body || {});
    if (v.error) return falla(rep, 400, v.error);
    M.guardarMarca(db, e.id, v.datos);
    return { ok: true, marca: M.vista(db.prepare('SELECT * FROM empresas WHERE id = ?').get(e.id)) };
  });
  app.put('/api/empresas/:id/plan', { preHandler: soloSuper }, async (req, rep) => {
    const e = empresaDeRuta(req, rep); if (!e) return rep;
    const v = M.validarPlan(req.body || {});
    if (v.error) return falla(rep, 400, v.error);
    M.guardarPlan(db, e.id, v.datos);
    return { ok: true, uso: usoDe(e.id) };
  });
  app.get('/api/empresas/:id/logo', async (req, rep) => {
    const e = empresaDeRuta(req, rep); if (!e) return rep;
    const l = M.logo(e);
    if (!l) return falla(rep, 404, 'Esa empresa no tiene logo');
    rep.header('Cache-Control', 'private, max-age=604800');
    return rep.type(l.tipo).send(l.bytes);
  });
  const usoDe = (empresaId) => M.uso(db, empresaId, { iaUsados: CP.usados(db, empresaId), topeIaGeneral: CP.config().tope });
  // Lo que usa cada empresa de su plan: el administrador de la empresa ve el suyo; el general, el de cualquiera.
  app.get('/api/plan', { preHandler: soloAdmin }, async (req, rep) => {
    const empresaId = req.usuario.rol === 'superadmin' ? Number(req.query.empresa) || 0 : req.usuario.empresa_id;
    const u = empresaId && usoDe(empresaId);
    if (!u) return falla(rep, 404, 'No existe esa empresa');
    return u;
  });

  // ---------- Usuarios ----------
  app.get('/api/usuarios', { preHandler: soloAdmin }, async (req) => {
    const sql = `SELECT u.id, u.nombre, u.email, u.rol, u.activo, u.empresa_id, e.nombre AS empresa
                 FROM usuarios u LEFT JOIN empresas e ON e.id = u.empresa_id`;
    if (req.usuario.rol === 'superadmin') return db.prepare(sql + ' ORDER BY e.nombre, u.nombre').all();
    return db.prepare(sql + ' WHERE u.empresa_id = ? ORDER BY u.nombre').all(req.usuario.empresa_id);
  });

  app.post('/api/usuarios', { preHandler: soloAdmin }, async (req, rep) => {
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    const rol = b.rol === 'admin' ? 'admin' : 'agente';
    const empresaId = req.usuario.rol === 'superadmin' ? Number(b.empresa_id) : req.usuario.empresa_id;
    if (!nombre || nombre.length > 80) return falla(rep, 400, 'Poné el nombre');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return falla(rep, 400, 'El email no es válido');
    if (!db.prepare('SELECT 1 FROM empresas WHERE id = ?').get(empresaId)) return falla(rep, 400, 'Elegí una empresa');
    if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) return falla(rep, 400, 'Ya hay un usuario con ese email');
    const topeUsuarios = M.falta(db, empresaId, 'usuarios');
    if (topeUsuarios) return falla(rep, 409, topeUsuarios);
    const temporal = A.claveTemporal();
    const r = db.prepare('INSERT INTO usuarios (empresa_id, nombre, email, clave, rol) VALUES (?, ?, ?, ?, ?)')
      .run(empresaId, nombre, email, A.hashClave(temporal), rol);
    // La contraseña temporal se muestra una sola vez; al entrar, el usuario la tiene que cambiar.
    return { id: r.lastInsertRowid, claveTemporal: temporal };
  });

  function usuarioEditable(req, rep) {
    const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(req.params.id);
    if (!u || u.rol === 'superadmin' || !A.puedeVerEmpresa(req.usuario, u.empresa_id)) {
      falla(rep, 404, 'No existe ese usuario');
      return null;
    }
    return u;
  }

  app.patch('/api/usuarios/:id', { preHandler: soloAdmin }, async (req, rep) => {
    const u = usuarioEditable(req, rep); if (!u) return rep;
    if (u.id === req.usuario.id) return falla(rep, 400, 'No podés cambiar tu propio usuario desde acá');
    const rol = req.body?.rol ? (req.body.rol === 'admin' ? 'admin' : 'agente') : u.rol;
    const activo = req.body?.activo != null ? (req.body.activo ? 1 : 0) : u.activo;
    if (activo && !u.activo) {
      const topeUsuarios = M.falta(db, u.empresa_id, 'usuarios');
      if (topeUsuarios) return falla(rep, 409, topeUsuarios);
    }
    db.prepare('UPDATE usuarios SET rol = ?, activo = ? WHERE id = ?').run(rol, activo, u.id);
    if (!activo) db.prepare('DELETE FROM sesiones WHERE usuario_id = ?').run(u.id);
    return { ok: true };
  });

  app.post('/api/usuarios/:id/reiniciar-clave', { preHandler: soloAdmin }, async (req, rep) => {
    const u = usuarioEditable(req, rep); if (!u) return rep;
    const temporal = A.claveTemporal();
    db.prepare('UPDATE usuarios SET clave = ?, debe_cambiar_clave = 1 WHERE id = ?').run(A.hashClave(temporal), u.id);
    db.prepare('DELETE FROM sesiones WHERE usuario_id = ?').run(u.id);
    return { claveTemporal: temporal };
  });

  // ---------- Bots (instancias de Evolution) ----------
  app.get('/api/bots', async (req) => {
    const sql = 'SELECT b.*, e.nombre AS empresa FROM bots b JOIN empresas e ON e.id = b.empresa_id';
    // La clave de prueba y la llave del catálogo no salen del servidor; el catálogo se pide aparte (es largo).
    const sinClave = ({ clave_prueba, catalogo_token, catalogo, ...b }) => ({ ...b, tiene_catalogo: Boolean(catalogo) });
    if (req.usuario.rol === 'superadmin') return db.prepare(sql + ' ORDER BY e.nombre, b.nombre').all().map(sinClave);
    return db.prepare(sql + ' WHERE b.empresa_id = ? ORDER BY b.nombre').all(req.usuario.empresa_id).map(sinClave);
  });

  app.post('/api/bots', { preHandler: soloSuper }, async (req, rep) => {
    const b = req.body || {};
    const nombre = String(b.nombre || '').trim();
    const instancia = String(b.instancia || '').trim();
    if (!nombre) return falla(rep, 400, 'Poné el nombre del bot');
    if (!/^[a-zA-Z0-9_-]{2,40}$/.test(instancia)) return falla(rep, 400, 'La instancia va sin espacios (letras, números, - o _)');
    if (!db.prepare('SELECT 1 FROM empresas WHERE id = ?').get(b.empresa_id)) return falla(rep, 400, 'Elegí una empresa');
    if (db.prepare('SELECT 1 FROM bots WHERE instancia = ?').get(instancia)) return falla(rep, 400, 'Esa instancia ya está cargada');
    const topeBots = M.falta(db, b.empresa_id, 'bots');
    if (topeBots) return falla(rep, 409, topeBots);
    const r = db.prepare('INSERT INTO bots (empresa_id, nombre, instancia) VALUES (?, ?, ?)').run(b.empresa_id, nombre, instancia);
    return { id: r.lastInsertRowid };
  });

  app.delete('/api/bots/:id', { preHandler: soloSuper }, async (req) => {
    // Solo lo saca del CRM: no toca Evolution ni n8n.
    db.prepare('DELETE FROM bots WHERE id = ?').run(req.params.id);
    return { ok: true };
  });

  function botVisible(req, rep) {
    const b = db.prepare('SELECT * FROM bots WHERE id = ?').get(req.params.id);
    if (!b || !A.puedeVerEmpresa(req.usuario, b.empresa_id)) {
      falla(rep, 404, 'No existe ese bot');
      return null;
    }
    return b;
  }
  const jidValido = (j) => /^[0-9]{6,20}@(s\.whatsapp\.net|lid)$/.test(j);

  // ---------- Bandeja de charlas ----------
  app.get('/api/bots/:id/estado', async (req, rep) => {
    const b = botVisible(req, rep); if (!b) return rep;
    try {
      const r = await evolution.estado(b.instancia);
      return { estado: r?.instance?.state || r?.state || 'desconocido' };
    } catch (e) { return falla(rep, 502, e.message); }
  });

  app.get('/api/bots/:id/chats', async (req, rep) => {
    const b = botVisible(req, rep); if (!b) return rep;
    try {
      const lista = evo.normalizarChats(await evolution.chats(b.instancia)).slice(0, 300);
      // Si la base de pausas no responde, la bandeja igual se muestra.
      const mapa = await pausas.deInstancia(b.instancia).catch((e) => { req.log.warn(e, 'pausas'); return new Map(); });
      return lista.map((c) => ({ ...c, pausa: mapa.get(P.telefonoDe(c.jid)) || null }));
    } catch (e) { return falla(rep, 502, e.message); }
  });

  app.get('/api/bots/:id/chats/:jid/mensajes', async (req, rep) => {
    const b = botVisible(req, rep); if (!b) return rep;
    if (!jidValido(req.params.jid)) return falla(rep, 400, 'Chat inválido');
    const pagina = Math.max(1, Math.min(500, Number(req.query.pagina) || 1));
    try { return evo.normalizarMensajes(await evolution.mensajes(b.instancia, req.params.jid, pagina)); }
    catch (e) { return falla(rep, 502, e.message); }
  });

  // ---------- Chat de la página web (solo lectura: a la web no se le puede contestar después) ----------
  function botWeb(req, rep) {
    const b = botVisible(req, rep); if (!b) return null;
    if (!b.chat_web || !D.claveWebValida(b.chat_web)) { falla(rep, 404, 'Este bot no tiene chat web'); return null; }
    if (!datos || !datos.webCharlas) { falla(rep, 503, 'El panel no tiene acceso a la base de los bots (BOTS_PG_URL)'); return null; }
    return b;
  }

  const sesionValida = (s) => /^[\w.:-]{1,120}$/.test(String(s || ''));
  function contactados(botId) {
    const m = new Map();
    for (const f of db.prepare('SELECT sesion, canal, destino, por, cuando FROM web_contactados WHERE bot_id = ?').all(botId)) {
      const x = m.get(f.sesion) || {};
      x[f.canal] = { destino: f.destino, por: f.por, cuando: f.cuando };
      m.set(f.sesion, x);
    }
    return m;
  }
  const anotarContacto = (botId, sesion, canal, destino, por) => db.prepare(
    `INSERT INTO web_contactados (bot_id, sesion, canal, destino, por) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (bot_id, sesion, canal) DO UPDATE SET destino = excluded.destino, por = excluded.por, cuando = datetime('now')`)
    .run(botId, sesion, canal, destino, por);

  app.get('/api/bots/:id/web', async (req, rep) => {
    const b = botWeb(req, rep); if (!b) return rep;
    try {
      const yaEscritos = contactados(b.id);
      return (await datos.webCharlas(b.chat_web)).map((c) => ({
        ...c, whatsapp: T.telefonoWhatsApp(c.telefono), contactado: yaEscritos.get(c.id) || null,
      }));
    }
    catch (e) { req.log.warn(e, 'chat web'); return falla(rep, 502, 'No pude leer las charlas de la web'); }
  });

  app.get('/api/bots/:id/web/:sesion', async (req, rep) => {
    const b = botWeb(req, rep); if (!b) return rep;
    const sesion = String(req.params.sesion || '');
    if (!sesionValida(sesion)) return falla(rep, 400, 'Charla inválida');
    try { return { mensajes: await datos.webMensajes(b.chat_web, sesion) }; }
    catch (e) { req.log.warn(e, 'chat web'); return falla(rep, 502, 'No pude leer la charla'); }
  });

  // Escribirle por WhatsApp (desde el número del bot) a alguien que dejó su teléfono en el chat de la web.
  // Desde ahí la charla sigue en Charlas como cualquier otra, y el bot queda en pausa en esa charla.
  app.post('/api/bots/:id/web/:sesion/whatsapp', async (req, rep) => {
    const b = botWeb(req, rep); if (!b) return rep;
    const sesion = String(req.params.sesion || '');
    if (!sesionValida(sesion)) return falla(rep, 400, 'Charla inválida');
    const numero = String(req.body?.numero || '').replace(/\D/g, '');
    if (numero.length < 11 || numero.length > 15) return falla(rep, 400, 'Revisá el número: va con código de país y de área, por ejemplo 5491155551234');
    const texto = String(req.body?.texto || '').trim();
    if (!texto || texto.length > 4000) return falla(rep, 400, 'Escribí un mensaje (hasta 4000 caracteres)');
    const jid = numero + '@s.whatsapp.net';
    try {
      avisos.notarEnvioPanel(b.instancia, jid);
      await evolution.enviarTexto(b.instancia, numero, texto);
    } catch (e) {
      const sinWa = /no tiene WhatsApp|exists/i.test(e.message);
      return falla(rep, 502, sinWa ? 'Ese número no tiene WhatsApp (o está mal escrito)' : e.message);
    }
    const pausa = await pausas.pausar(b.instancia, jid, { minutos: P.AUTO_MINUTOS, por: req.usuario.nombre, soloAlargar: true })
      .catch((e) => { req.log.warn(e, 'pausa automática'); return null; });
    anotarContacto(b.id, sesion, 'whatsapp', numero, req.usuario.nombre);
    return { ok: true, jid, pausa };
  });

  // El correo sale desde el programa de mail del que usa el panel: acá solo se anota que se le escribió.
  app.post('/api/bots/:id/web/:sesion/correo', async (req, rep) => {
    const b = botWeb(req, rep); if (!b) return rep;
    const sesion = String(req.params.sesion || '');
    if (!sesionValida(sesion)) return falla(rep, 400, 'Charla inválida');
    const email = String(req.body?.email || '').trim().slice(0, 200);
    anotarContacto(b.id, sesion, 'correo', email, req.usuario.nombre);
    return { ok: true };
  });

  app.post('/api/bots/:id/chats/:jid/enviar', async (req, rep) => {
    const b = botVisible(req, rep); if (!b) return rep;
    if (!jidValido(req.params.jid)) return falla(rep, 400, 'Chat inválido');
    const texto = String(req.body?.texto || '').trim();
    if (!texto || texto.length > 4000) return falla(rep, 400, 'Escribí un mensaje (hasta 4000 caracteres)');
    try {
      avisos.notarEnvioPanel(b.instancia, req.params.jid);
      await evolution.enviarTexto(b.instancia, req.params.jid.split('@')[0], texto);
      // Si contesta una persona, el bot se calla un rato en esa charla para no pisarla.
      const pausa = await pausas.pausar(b.instancia, req.params.jid, {
        minutos: P.AUTO_MINUTOS, por: req.usuario.nombre, soloAlargar: true,
      }).catch((e) => { req.log.warn(e, 'pausa automática'); return null; });
      return { ok: true, pausa };
    } catch (e) { return falla(rep, 502, e.message); }
  });

  // ---------- Fábrica de bots ----------
  const cfgFabrica = () => ({
    evoUrl: String(process.env.EVOLUTION_URL || '').replace(/\/+$/, ''),
    evoKey: process.env.EVOLUTION_API_KEY || '',
    n8nUrl: String(process.env.N8N_URL || 'http://bots-n8n-1:5678').replace(/\/+$/, ''),
    credPostgres: { id: process.env.N8N_CRED_POSTGRES_ID || '', name: process.env.N8N_CRED_POSTGRES_NOMBRE || 'Postgres Bots' },
    credGemini: { id: process.env.N8N_CRED_GEMINI_ID || '', name: process.env.N8N_CRED_GEMINI_NOMBRE || 'Google Gemini(PaLM) Api account' },
    // Opcional: credencial "Header Auth" de n8n con la clave de Evolution, para no escribirla en cada workflow.
    credEvolution: process.env.N8N_CRED_EVOLUTION_ID ? { id: process.env.N8N_CRED_EVOLUTION_ID, name: process.env.N8N_CRED_EVOLUTION_NOMBRE || 'Evolution API' } : null,
    modelo: process.env.FABRICA_MODELO || 'models/gemini-3.5-flash-lite',
  });
  const faltaConfig = () => {
    const c = cfgFabrica();
    const falta = [];
    if (!process.env.N8N_API_KEY) falta.push('la API key de n8n');
    if (!c.evoUrl || !c.evoKey) falta.push('los datos de Evolution');
    if (!c.credPostgres.id || !c.credGemini.id) falta.push('las credenciales de n8n (Postgres y Gemini)');
    return falta;
  };
  const datosDe = (b) => { try { return JSON.parse(b.datos || '{}'); } catch { return {}; } };
  const telPrueba = (v) => String(v || '').replace(/\D/g, '');
  // Dos bots no pueden compartir el prefijo de gestión (DP-1001 tiene que ser de uno solo).
  const prefijoEnUso = (prefijo, menosId = 0) => db.prepare('SELECT id, datos FROM bots WHERE fabrica = 1 AND id != ?').all(menosId)
    .some((b) => datosDe(b).prefijo_gestion === prefijo);

  const LIMITE_FABRICA = 1024 * 1024; // el catálogo pegado puede ser largo
  const esPlantilla = (b) => datosDe(b).motor === 'plantilla';
  const catalogoBase = () => String(process.env.FABRICA_CATALOGO_URL || 'http://crm-bots:3000').replace(/\/+$/, '');
  const hoy = () => new Date().toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
  // URL que va al Config: el catálogo pegado en el panel, o el link externo, o nada.
  const urlCatalogo = (datos, token) => (datos.catalogo_url ? datos.catalogo_url : token ? `${catalogoBase()}/catalogo/${token}.json` : '');

  app.get('/api/fabrica/plantillas', { preHandler: soloSuper }, async () => PL.lista());

  app.get('/api/fabrica/estado', { preHandler: soloSuper }, async () => ({ falta: faltaConfig() }));

  app.post('/api/fabrica/vista-previa', { preHandler: soloSuper, bodyLimit: LIMITE_FABRICA }, async (req, rep) => {
    const viejo = req.body?.motor === 'anterior';
    const v = viejo ? F.validarDatos(req.body?.datos) : FP.validarDatos({ ...req.body?.datos, catalogo: req.body?.catalogo });
    if (v.error) return falla(rep, 400, v.error);
    if (viejo) return { prompt: F.generarPrompt(v.datos) };
    const cat = v.catalogo ? FP.leerCatalogo(v.catalogo) : null;
    return { prompt: FP.vistaPrevia(v.datos, v.catalogo), menu: FP.valoresConfig(v.datos, {}).menu,
      catalogo: cat ? { productos: cat.productos.length, descartados: cat.descartados, muestra: cat.productos.slice(0, 5) } : null };
  });

  // Catálogo de un bot de la fábrica, en el formato que lee la Plantilla. Lo pide n8n por adentro de Docker;
  // la llave es larga y al azar, así que no hace falta sesión (son productos y precios, nada privado).
  app.get('/catalogo/:archivo', async (req, rep) => {
    const m = String(req.params.archivo || '').match(/^([A-Za-z0-9_-]{20,80})\.json$/);
    const b = m && db.prepare('SELECT catalogo, catalogo_actualizado FROM bots WHERE catalogo_token = ? AND fabrica = 1').get(m[1]);
    if (!b || !b.catalogo) return falla(rep, 404, 'No existe ese catálogo');
    rep.header('Cache-Control', 'no-store');
    return { actualizado: b.catalogo_actualizado || '', productos: FP.leerCatalogo(b.catalogo).productos };
  });

  app.post('/api/fabrica', { preHandler: soloSuper, bodyLimit: LIMITE_FABRICA }, async (req, rep) => {
    const b = req.body || {};
    const falta = faltaConfig();
    if (falta.length) return falla(rep, 400, 'Para usar la fábrica falta configurar: ' + falta.join(', '));
    const instancia = String(b.instancia || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(instancia)) return falla(rep, 400, 'La instancia va en minúsculas, sin espacios (letras, números, - o _)');
    if (!db.prepare('SELECT 1 FROM empresas WHERE id = ?').get(b.empresa_id)) return falla(rep, 400, 'Elegí una empresa');
    if (db.prepare('SELECT 1 FROM bots WHERE instancia = ?').get(instancia)) return falla(rep, 400, 'Esa instancia ya está cargada');
    const topeBots = M.falta(db, b.empresa_id, 'bots');
    if (topeBots) return falla(rep, 409, topeBots);
    const v = FP.validarDatos({ ...b.datos, catalogo: b.catalogo });
    if (v.error) return falla(rep, 400, v.error);
    if (prefijoEnUso(v.datos.prefijo_gestion)) return falla(rep, 400, `El prefijo ${v.datos.prefijo_gestion} ya lo usa otro bot: elegí otro`);
    const numeroPrueba = telPrueba(b.numero_prueba);
    if (numeroPrueba.length < 10) return falla(rep, 400, 'Poné el número desde el que vas a probar el bot (con código de país)');

    const cfg = cfgFabrica();
    const clavePrueba = crypto.randomBytes(18).toString('base64url');
    const token = v.catalogo ? crypto.randomBytes(24).toString('base64url') : null;
    let plantilla;
    try { plantilla = await n8n.leer(FP.PLANTILLA_ID()); } catch (e) {
      req.log.error(e, 'fábrica: leer plantilla');
      return falla(rep, 502, 'No pude leer la Plantilla en n8n: ' + e.message);
    }
    let wf;
    try {
      wf = FP.workflow(plantilla, { instancia, datos: v.datos, modoPrueba: true, numeroPrueba, clavePrueba, catalogoUrl: urlCatalogo(v.datos, token) }, cfg);
    } catch (e) { return falla(rep, 502, e.message); }
    let creado = null; let instanciaCreada = false;
    try {
      creado = await n8n.crear(wf);
      await n8n.activar(creado.id);
      await evolution.crearInstancia(instancia, `${cfg.n8nUrl}/webhook/${wf.webhookPath}`);
      instanciaCreada = true;
      const r = db.prepare(`INSERT INTO bots (empresa_id, nombre, instancia, workflow_id, fabrica, datos, modo_prueba, numero_prueba, clave_prueba,
                                              catalogo, catalogo_token, catalogo_actualizado)
                            VALUES (?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?)`)
        .run(b.empresa_id, v.datos.nombre_bot, instancia, creado.id, JSON.stringify(v.datos), numeroPrueba, clavePrueba,
          v.catalogo || null, token, v.catalogo ? hoy() : null);
      return { id: r.lastInsertRowid, workflow_id: creado.id };
    } catch (e) {
      req.log.error(e, 'fábrica: crear bot');
      // Deshacer lo que se llegó a crear para no dejar basura.
      if (instanciaCreada) await evolution.borrarInstancia(instancia).catch(() => {});
      if (creado?.id) await n8n.borrar(creado.id).catch(() => {});
      return falla(rep, 502, 'No se pudo crear el bot: ' + e.message);
    }
  });

  function botDeFabrica(req, rep) {
    const b = db.prepare('SELECT * FROM bots WHERE id = ? AND fabrica = 1').get(req.params.id);
    if (!b) { falla(rep, 404, 'No existe ese bot de la fábrica'); return null; }
    return b;
  }

  // Datos para editar un bot de la fábrica (incluye el catálogo pegado, que /api/bots no manda).
  app.get('/api/fabrica/:id', { preHandler: soloSuper }, async (req, rep) => {
    const b = botDeFabrica(req, rep); if (!b) return rep;
    return { id: b.id, datos: datosDe(b), catalogo: b.catalogo || '', catalogo_actualizado: b.catalogo_actualizado || null, motor: esPlantilla(b) ? 'plantilla' : 'anterior' };
  });

  app.put('/api/fabrica/:id', { preHandler: soloSuper, bodyLimit: LIMITE_FABRICA }, async (req, rep) => {
    const b = botDeFabrica(req, rep); if (!b) return rep;
    const plantilla = esPlantilla(b);
    const conDatos = Boolean(req.body?.datos);
    let v;
    if (!conDatos) v = { datos: datosDe(b), catalogo: b.catalogo || '' };
    else v = plantilla ? FP.validarDatos({ ...req.body.datos, catalogo: req.body.catalogo }) : F.validarDatos(req.body.datos);
    if (v.error) return falla(rep, 400, v.error);
    if (conDatos && prefijoEnUso(v.datos.prefijo_gestion, b.id)) return falla(rep, 400, `El prefijo ${v.datos.prefijo_gestion} ya lo usa otro bot: elegí otro`);
    const modoPrueba = req.body?.modo_prueba != null ? Boolean(req.body.modo_prueba) : Boolean(b.modo_prueba);
    const numeroPrueba = req.body?.numero_prueba != null ? telPrueba(req.body.numero_prueba) : b.numero_prueba;
    if (modoPrueba && String(numeroPrueba || '').length < 10) return falla(rep, 400, 'En modo prueba hace falta el número que prueba el bot');
    const catalogo = plantilla ? (v.catalogo || '') : null;
    const token = catalogo ? (b.catalogo_token || crypto.randomBytes(24).toString('base64url')) : b.catalogo_token;
    try {
      const actual = await n8n.leer(b.workflow_id);
      const wf = plantilla
        ? FP.actualizarConfig(actual, { instancia: b.instancia, datos: v.datos, modoPrueba, numeroPrueba, clavePrueba: b.clave_prueba, catalogoUrl: urlCatalogo(v.datos, catalogo ? token : null) }, cfgFabrica())
        : F.actualizarConfig(actual, { datos: v.datos, modoPrueba, numeroPrueba, clavePrueba: b.clave_prueba });
      await n8n.actualizar(b.workflow_id, wf);
      // Volver a publicar para que tome la versión nueva.
      await n8n.activar(b.workflow_id).catch(async () => { await n8n.desactivar(b.workflow_id); await n8n.activar(b.workflow_id); });
    } catch (e) {
      req.log.error(e, 'fábrica: actualizar');
      return falla(rep, 502, 'No se pudo actualizar el bot en n8n: ' + e.message);
    }
    db.prepare('UPDATE bots SET nombre = ?, datos = ?, modo_prueba = ?, numero_prueba = ? WHERE id = ?')
      .run(v.datos.nombre_bot, JSON.stringify(v.datos), modoPrueba ? 1 : 0, numeroPrueba, b.id);
    if (plantilla && conDatos) {
      const cambio = (catalogo || null) !== (b.catalogo || null);
      db.prepare('UPDATE bots SET catalogo = ?, catalogo_token = ?, catalogo_actualizado = ? WHERE id = ?')
        .run(catalogo || null, token || null, catalogo ? (cambio ? hoy() : b.catalogo_actualizado) : null, b.id);
    }
    return { ok: true };
  });

  // Charlar con el bot desde el panel, sin WhatsApp (rama "Prueba panel" del workflow).
  app.post('/api/fabrica/:id/probar', { preHandler: soloSuper }, async (req, rep) => {
    const b = botDeFabrica(req, rep); if (!b) return rep;
    if (!b.clave_prueba) return falla(rep, 400, 'Este bot se creó antes de la prueba desde el panel: probalo por WhatsApp');
    const texto = String(req.body?.texto || '').trim();
    if (!texto || texto.length > 2000) return falla(rep, 400, 'Escribí un mensaje (hasta 2000 caracteres)');
    const sesion = String(req.body?.sesion || 'panel').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'panel';
    const url = `${cfgFabrica().n8nUrl}/webhook/fabrica-${encodeURIComponent(b.instancia)}-prueba`;
    const plantilla = esPlantilla(b);
    // Los bots hechos desde la Plantilla usan la entrada "Prueba sin WhatsApp" (otra forma de pedido y de respuesta).
    const pedido = plantilla
      ? { headers: { 'Content-Type': 'application/json', 'x-clave-prueba': b.clave_prueba },
        body: JSON.stringify({ telefono: FP.telefonoDePrueba(`${b.id}:${sesion}`), nombre: 'Prueba del panel', mensaje: texto.slice(0, 1000) }) }
      : { headers: { 'Content-Type': 'application/json', 'x-prueba': b.clave_prueba }, body: JSON.stringify({ texto, sesion }) };
    let r;
    try {
      r = await fetchFn(url, { method: 'POST', ...pedido, signal: AbortSignal.timeout(60000) });
    } catch (e) {
      req.log.warn(e, 'probar bot');
      return falla(rep, 502, e.name === 'TimeoutError' ? 'El bot tardó demasiado en contestar' : 'No me pude conectar con n8n');
    }
    const cuerpo = await r.json().catch(() => null);
    if (plantilla) {
      const mensajes = Array.isArray(cuerpo?.respuesta) ? cuerpo.respuesta.map(String).filter(Boolean) : [];
      if (!r.ok || !mensajes.length) {
        return falla(rep, 502, r.status === 404 ? 'n8n no encontró la prueba de este bot (¿el workflow está apagado?)' : 'El bot no pudo contestar: ' + (cuerpo?.error || cuerpo?.message || `HTTP ${r.status}`));
      }
      return { reply: mensajes[0], mensajes, derivar: Boolean(cuerpo.derivado_a), motivo: String(cuerpo.derivado_a || ''), resumen: '',
        numero_gestion: cuerpo.numero_gestion ? String(cuerpo.numero_gestion) : null };
    }
    if (!r.ok || !cuerpo || typeof cuerpo.reply !== 'string') {
      return falla(rep, 502, r.status === 404 ? 'n8n no encontró la prueba de este bot (¿el workflow está apagado?)' : 'El bot no pudo contestar: ' + (cuerpo?.error || cuerpo?.message || `HTTP ${r.status}`));
    }
    return { reply: cuerpo.reply, derivar: Boolean(cuerpo.derivar), motivo: String(cuerpo.motivo || ''), resumen: String(cuerpo.resumen || '') };
  });

  app.delete('/api/fabrica/:id', { preHandler: soloSuper }, async (req, rep) => {
    const b = botDeFabrica(req, rep); if (!b) return rep;
    const errores = [];
    await evolution.borrarInstancia(b.instancia).catch((e) => errores.push(e.message));
    if (b.workflow_id) await n8n.borrar(b.workflow_id).catch((e) => errores.push(e.message));
    db.prepare('DELETE FROM bots WHERE id = ?').run(b.id);
    return { ok: true, avisos: errores };
  });

  // ---------- Conexión del WhatsApp de un bot (QR o código de vinculación) ----------
  // Sirve para los bots de la fábrica y para los que ya existían (Lara, Mateo). Lo ve el administrador general
  // y el administrador de la empresa dueña del bot. Nunca desconecta, borra ni recrea la instancia, y si ya
  // está conectada no genera nada.
  const estadoDe = (r) => r?.instance?.state || r?.state || 'desconocido';
  const terminaEn = (num) => (num ? String(num).slice(-4) : null);
  async function numeroDeBot(b) {
    const mapa = evo.numerosDeInstancias(await evolution.instancias(b.instancia));
    return mapa.get(b.instancia) || null;
  }
  function botDeAdmin(req, rep) {
    const b = botVisible(req, rep); if (!b) return null;
    if (!['superadmin', 'admin'].includes(req.usuario.rol)) { falla(rep, 403, 'Solo para administradores'); return null; }
    return b;
  }

  app.get('/api/bots/:id/conexion', async (req, rep) => {
    const b = botDeAdmin(req, rep); if (!b) return rep;
    let estado;
    try { estado = estadoDe(await evolution.estado(b.instancia)); } catch (e) { return falla(rep, 502, e.message); }
    const numero = await numeroDeBot(b).catch((e) => { req.log.warn(e, 'conexión: número'); return null; });
    return { estado, terminaEn: terminaEn(numero) };
  });

  app.get('/api/bots/:id/qr', async (req, rep) => {
    const b = botDeAdmin(req, rep); if (!b) return rep;
    try {
      const estado = estadoDe(await evolution.estado(b.instancia));
      if (estado === 'open') return { estado };
      const r = await evolution.conectar(b.instancia);
      return { estado, qr: r?.base64 || r?.qrcode?.base64 || null, codigo: r?.pairingCode || null };
    } catch (e) { return falla(rep, 502, e.message); }
  });

  // Código de 8 caracteres para vincular sin escanear (WhatsApp → Dispositivos vinculados → Vincular con número).
  // El número sale de la propia instancia; se puede pedir uno por minuto para no molestar a WhatsApp.
  const ultimoCodigo = new Map();
  const ESPERA_CODIGO_MS = 60000;
  app.post('/api/bots/:id/codigo', async (req, rep) => {
    const b = botDeAdmin(req, rep); if (!b) return rep;
    const espera = ESPERA_CODIGO_MS - (Date.now() - (ultimoCodigo.get(b.id) || 0));
    if (espera > 0) return falla(rep, 429, `Esperá ${Math.ceil(espera / 1000)} segundos antes de pedir otro código`);
    try {
      const estado = estadoDe(await evolution.estado(b.instancia));
      if (estado === 'open') return { estado };
      const numero = await numeroDeBot(b);
      if (!numero) return falla(rep, 400, 'No sé el número de WhatsApp de este bot: usá el QR');
      ultimoCodigo.set(b.id, Date.now());
      req.log.info({ bot: b.instancia, usuario: req.usuario.id }, 'código de vinculación pedido');
      const r = await evolution.conectar(b.instancia, numero);
      const codigo = r?.pairingCode || r?.code_pairing || null;
      if (!codigo || !/^[A-Z0-9-]{6,12}$/i.test(String(codigo))) {
        return falla(rep, 409, 'WhatsApp no dio el código (puede haber un QR en curso). Usá el QR o probá de nuevo en un par de minutos.');
      }
      return { estado, codigo: String(codigo).toUpperCase(), terminaEn: terminaEn(numero) };
    } catch (e) { return falla(rep, 502, e.message); }
  });

  // ---------- Números del equipo (no son clientes: el copiloto no los analiza) ----------
  app.get('/api/equipo', { preHandler: soloAdmin }, async (req) => {
    const esSuper = req.usuario.rol === 'superadmin';
    const numeros = E.lista(db, { empresaId: req.usuario.empresa_id, todas: esSuper });
    const bots = await numerosBots().catch(() => new Map());
    return {
      numeros: numeros.map((n) => ({ ...n, global: n.empresa_id == null, editable: esSuper || n.empresa_id === req.usuario.empresa_id })),
      bots: [...bots.entries()].map(([tel, instancia]) => ({ tel, instancia }))
        .filter((x) => esSuper || db.prepare('SELECT 1 FROM bots WHERE instancia = ? AND empresa_id = ?').get(x.instancia, req.usuario.empresa_id)),
    };
  });

  app.post('/api/equipo', { preHandler: soloAdmin }, async (req, rep) => {
    const b = req.body || {};
    let empresaId = req.usuario.empresa_id;
    if (req.usuario.rol === 'superadmin') {
      empresaId = b.empresa_id ? Number(b.empresa_id) : null;
      if (empresaId && !db.prepare('SELECT 1 FROM empresas WHERE id = ?').get(empresaId)) return falla(rep, 400, 'Elegí una empresa');
    }
    const r = E.agregar(db, { empresaId, numero: b.numero, nombre: b.nombre, por: req.usuario.nombre });
    if (r.error) return falla(rep, 400, r.error);
    return { id: r.id };
  });

  app.delete('/api/equipo/:id', { preHandler: soloAdmin }, async (req, rep) => {
    const n = db.prepare('SELECT * FROM numeros_equipo WHERE id = ?').get(req.params.id);
    const puede = n && (req.usuario.rol === 'superadmin' || (n.empresa_id != null && n.empresa_id === req.usuario.empresa_id));
    if (!puede) return falla(rep, 404, 'No existe ese número');
    db.prepare('DELETE FROM numeros_equipo WHERE id = ?').run(n.id);
    return { ok: true };
  });

  // ---------- Pausa del bot por charla ----------
  app.post('/api/bots/:id/chats/:jid/pausa', async (req, rep) => {
    const b = botVisible(req, rep); if (!b) return rep;
    if (!jidValido(req.params.jid)) return falla(rep, 400, 'Chat inválido');
    const minutos = Number(req.body?.minutos);
    if (!P.OPCIONES.includes(minutos)) return falla(rep, 400, 'Elegí por cuánto tiempo pausar');
    try { return { pausa: await pausas.pausar(b.instancia, req.params.jid, { minutos, por: req.usuario.nombre }) }; }
    catch (e) { req.log.error(e, 'pausar'); return falla(rep, 502, 'No pude guardar la pausa (base de datos de los bots)'); }
  });

  app.delete('/api/bots/:id/chats/:jid/pausa', async (req, rep) => {
    const b = botVisible(req, rep); if (!b) return rep;
    if (!jidValido(req.params.jid)) return falla(rep, 400, 'Chat inválido');
    try { await pausas.reanudar(b.instancia, req.params.jid); return { ok: true }; }
    catch (e) { req.log.error(e, 'reanudar'); return falla(rep, 502, 'No pude reanudar el bot (base de datos de los bots)'); }
  });

  // ---------- Dashboard ----------
  const periodo = (q) => (metricas.PERIODOS.includes(Number(q)) ? Number(q) : 7);
  const botsVisibles = (usuario) => {
    const sql = 'SELECT b.*, e.nombre AS empresa FROM bots b JOIN empresas e ON e.id = b.empresa_id';
    return usuario.rol === 'superadmin'
      ? db.prepare(sql + ' WHERE e.activa = 1 ORDER BY e.nombre, b.nombre').all()
      : db.prepare(sql + ' WHERE b.empresa_id = ? ORDER BY b.nombre').all(usuario.empresa_id);
  };

  // Lo que el bot registró en su Postgres: respuestas y gestiones, ya con el estado del CRM.
  async function atencionDe(b, dias, log) {
    if (!datos) return null;
    try {
      const [respuestas, gestiones] = await Promise.all([
        datos.respuestas(b.instancia, dias).catch((e) => { log.warn(e, 'bot_log'); return null; }),
        datos.gestiones(b.instancia, null),
      ]);
      return G.resumir({ gestiones: G.conEstado(db, gestiones), respuestas, dias });
    } catch (e) {
      log.warn(e, 'datos de los bots');
      return { error: 'No pude leer las gestiones de este bot' };
    }
  }

  app.get('/api/resumen', async (req) => {
    const dias = periodo(req.query.dias);
    const forzar = req.query.recargar === '1';
    return Promise.all(botsVisibles(req.usuario).map(async (b) => {
      const base = { id: b.id, nombre: b.nombre, empresa: b.empresa };
      const [evo, atencion] = await Promise.all([
        metricas.resumen(evolution, b.instancia, { minutos: forzar ? 0 : 3, dias }).then((r) => ({ r }), (e) => ({ e })),
        atencionDe(b, dias, req.log),
      ]);
      if (evo.e) return { ...base, periodo: dias, error: evo.e.message, atencion };
      return { ...base, ...evo.r, atencion };
    }));
  });

  // Todas las gestiones de los bots que el usuario puede ver.
  app.get('/api/gestiones', async (req, rep) => {
    if (!datos) return { configurado: false, gestiones: [] };
    const dias = [7, 30, 90].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
    const estado = G.ESTADOS.includes(req.query.estado) ? req.query.estado : null;
    const desde = Date.now() - dias * 86400e3;
    const lista = [];
    const errores = [];
    await Promise.all(botsVisibles(req.usuario).map(async (b) => {
      try {
        const gs = G.conEstado(db, await datos.gestiones(b.instancia, null));
        for (const g of gs) {
          // Las pendientes se ven siempre; las resueltas, solo las del período.
          if (g.estado === 'resuelta' && g.creado && Date.parse(g.creado) < desde) continue;
          if (estado && g.estado !== estado) continue;
          lista.push({ ...g, bot: { id: b.id, nombre: b.nombre, empresa: b.empresa, empresa_id: b.empresa_id } });
        }
      } catch (e) { req.log.warn(e, 'gestiones'); errores.push(b.nombre); }
    }));
    lista.sort((a, c) => String(c.creado || '').localeCompare(String(a.creado || '')) || c.numero.localeCompare(a.numero));
    return { configurado: true, dias, gestiones: lista, errores };
  });

  app.patch('/api/gestiones/:numero', async (req, rep) => {
    if (!datos) return falla(rep, 400, 'Falta conectar la base de los bots');
    const numero = String(req.params.numero || '');
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(numero)) return falla(rep, 400, 'Número de gestión inválido');
    const estado = String(req.body?.estado || '');
    if (!G.ESTADOS.includes(estado)) return falla(rep, 400, 'Elegí abierta, en curso o resuelta');
    let instancia;
    try { instancia = await datos.instanciaDe(numero); } catch (e) { req.log.warn(e, 'gestión'); return falla(rep, 502, 'No pude leer la base de los bots'); }
    const b = instancia && db.prepare('SELECT * FROM bots WHERE instancia = ?').get(instancia);
    if (!b || !A.puedeVerEmpresa(req.usuario, b.empresa_id)) return falla(rep, 404, 'No existe esa gestión');
    G.guardarEstado(db, numero, estado, req.usuario.nombre);
    return { ok: true, numero, estado };
  });

  // ---------- Clientes: ficha de cada persona y copiloto con IA ----------
  // Una persona = empresa + últimos 10 dígitos del teléfono. Se arma con lo que ya guardan Evolution y la base
  // de los bots; en el SQLite del panel solo va lo que carga el equipo (datos, etapa, etiquetas, notas) y el análisis.
  const botsDeEmpresa = (empresaId) => db.prepare(`SELECT b.*, e.nombre AS empresa FROM bots b JOIN empresas e ON e.id = b.empresa_id
                                                   WHERE b.empresa_id = ? ORDER BY b.nombre`).all(empresaId);
  const iaDe = (contactoId) => (contactoId ? db.prepare('SELECT * FROM contacto_ia WHERE contacto_id = ?').get(contactoId) || null : null);
  const logDe = (req) => (e, m) => req.log.warn(e, m);
  app.addHook('preHandler', async (req, rep) => {
    if (['/api/clientes', '/api/embudo', '/api/agenda', '/api/seguimientos'].some((r) => req.url.startsWith(r)) && req.usuario && !clientesVisible(req.usuario)) {
      return rep.code(403).send({ error: 'La ficha del cliente todavía no está habilitada para tu empresa' });
    }
  });

  // Lista de clientes de esos bots: lo que dicen las charlas y gestiones más lo que cargó el equipo.
  // sueltas: suma las fichas cargadas a mano cuya charla ya no aparece en los bots (por ejemplo, muy vieja).
  async function listaClientes(req, bots, { sueltas = true } = {}) {
    const { personas, errores } = await C.recolectar({ db, bots, evolution, datos, log: logDe(req) });
    // Las charlas del equipo y de los propios bots no son clientes.
    const excl = E.excluidos(db, [...new Set(bots.map((b) => b.empresa_id))], await numerosBots());
    const esEquipo = (empresaId, tel) => Boolean(excl.get(empresaId)?.has(tel));
    let ocultosEquipo = 0;
    for (const [k, p] of personas) if (esEquipo(p.empresaId, p.tel)) { personas.delete(k); ocultosEquipo += 1; }
    const lista = [...personas.values()].map((p) => {
      const c = C.contacto(db, p.empresaId, p.tel);
      return C.resumenPersona(p, c, c && iaDe(c.id));
    });
    if (sueltas) {
      const empresas = [...new Set(bots.map((b) => b.empresa_id))];
      const nombres = new Map(bots.map((b) => [b.empresa_id, b.empresa]));
      for (const e of empresas) {
        for (const c of db.prepare('SELECT * FROM contactos WHERE empresa_id = ?').all(e)) {
          if (personas.has(e + ':' + c.tel) || esEquipo(e, c.tel)) continue;
          const vacia = { empresaId: e, empresa: nombres.get(e), tel: c.tel, numero: '', nombre: '', ultimo: null, ultimoTexto: '',
            ultimoDeMi: false, canales: new Set(), bots: new Map(), gestiones: [] };
          lista.push(C.resumenPersona(vacia, C.contacto(db, e, c.tel), iaDe(c.id)));
        }
      }
    }
    // El próximo seguimiento pendiente de cada uno (para la lista y las tarjetas del embudo).
    const prox = SG.proximos(db, [...new Set(bots.map((b) => b.empresa_id))]);
    for (const x of lista) x.seguimiento = prox.get(x.empresaId + ':' + x.tel) || null;
    lista.sort((a, b) => (b.ultimo || 0) - (a.ultimo || 0));
    return { lista, errores, ocultosEquipo };
  }

  app.get('/api/clientes', async (req) => {
    let bots = botsVisibles(req.usuario);
    const botId = Number(req.query.bot) || 0;
    if (botId) bots = bots.filter((b) => b.id === botId);
    const { lista, errores, ocultosEquipo } = await listaClientes(req, bots, { sueltas: !botId });
    return { clientes: lista.slice(0, 600), errores, etapas: C.ETAPAS, ocultosEquipo };
  });

  // ---------- Embudo: los negocios de una empresa por etapa ----------
  // Las tarjetas son los clientes con etapa cargada; "para clasificar" son los que charlaron en los últimos 30 días
  // y todavía no tienen etapa (primero los que el copiloto ya sugirió). Los contadores salen solo del SQLite del panel.
  const DIAS_CLASIFICAR = 30;
  app.get('/api/embudo', async (req, rep) => {
    const bots = botsVisibles(req.usuario);
    const empresas = [...new Map(bots.map((b) => [b.empresa_id, { id: b.empresa_id, nombre: b.empresa }])).values()]
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    if (!empresas.length) return { empresas: [], empresaId: null, tarjetas: [], clasificar: [], contadores: C.contadoresEmbudo([]), etapas: C.ETAPAS, motivos: C.MOTIVOS_PERDIDA, errores: [] };
    const pedida = Number(req.query.empresa) || 0;
    const empresa = pedida ? empresas.find((e) => e.id === pedida) : empresas[0];
    if (!empresa || !A.puedeVerEmpresa(req.usuario, empresa.id)) return falla(rep, 404, 'No existe esa empresa');
    const { lista, errores } = await listaClientes(req, bots.filter((b) => b.empresa_id === empresa.id));
    const tarjetas = lista.filter((c) => c.etapa);
    const desde = Date.now() - DIAS_CLASIFICAR * 86400000;
    const clasificar = lista.filter((c) => !c.etapa && c.ultimo && c.ultimo >= desde)
      .sort((a, b) => (b.sugerida ? 1 : 0) - (a.sugerida ? 1 : 0) || (b.ultimo || 0) - (a.ultimo || 0))
      .slice(0, 40);
    const filas = db.prepare('SELECT etapa, monto, motivo_perdida, etapa_desde FROM contactos WHERE empresa_id = ?').all(empresa.id);
    return {
      empresas, empresaId: empresa.id, tarjetas, clasificar, contadores: C.contadoresEmbudo(filas),
      etapas: C.ETAPAS, motivos: C.MOTIVOS_PERDIDA, errores,
    };
  });

  // Valida empresa y teléfono de la ruta. Devuelve { empresa, tel } o null (y ya contestó el error).
  function clienteDeRuta(req, rep) {
    const empresaId = Number(req.params.empresa);
    const tel = String(req.params.tel || '');
    if (!C.telValido(tel)) { falla(rep, 400, 'Teléfono inválido'); return null; }
    const empresa = empresaId && db.prepare('SELECT * FROM empresas WHERE id = ?').get(empresaId);
    if (!empresa || !A.puedeVerEmpresa(req.usuario, empresaId)) { falla(rep, 404, 'No existe ese cliente'); return null; }
    return { empresa, tel };
  }

  async function armarFicha(req, rep) {
    const r = clienteDeRuta(req, rep); if (!r) return null;
    const { empresa, tel } = r;
    const bots = botsDeEmpresa(empresa.id);
    const { personas, errores } = await C.recolectar({ db, bots, evolution, datos, log: logDe(req), soloTel: tel });
    const c = C.contacto(db, empresa.id, tel);
    let p = personas.get(empresa.id + ':' + tel);
    if (!p && !c) { falla(rep, 404, 'No encontré charlas ni gestiones de ese número'); return null; }
    if (!p) {
      p = { empresaId: empresa.id, empresa: empresa.nombre, tel, numero: '', nombre: '', ultimo: null, ultimoTexto: '',
        ultimoDeMi: false, canales: new Set(), bots: new Map(), chats: [], web: [], gestiones: [] };
    }
    // Gestión sin la charla a la vista (la lista de Evolution trae las últimas): se busca la charla por el número.
    if (!p.chats.length) {
      const vistos = new Set();
      for (const g of p.gestiones) {
        const b = bots.find((x) => x.id === g.botId);
        const num = String(g.telefono || '').replace(/\D/g, '');
        if (!b || num.length < 11 || vistos.has(b.id)) continue;
        vistos.add(b.id);
        p.chats.push({ botId: b.id, bot: b.nombre, instancia: b.instancia, jid: num + '@s.whatsapp.net', ts: null });
      }
    }
    const { items, avisos } = await C.lineaDeTiempo(p, { evolution, datos, db, contactoId: c && c.id, log: logDe(req) });
    if (items.some((i) => i.tipo === 'wa')) p.canales.add('whatsapp');
    const equipo = E.quien(db, empresa.id, tel, await numerosBots());
    return { empresa, tel, p, c, bots, items, equipo, avisos: errores.map((e) => 'No pude leer ' + e + '.').concat(avisos) };
  }

  // La etapa sugerida solo se muestra si es distinta de la que ya cargó el equipo.
  const vistaIa = (ia, items, c) => (ia ? {
    resumen: ia.resumen, termometro: ia.termometro, motivo: ia.motivo, proximoPaso: ia.proximo_paso, modelo: ia.modelo,
    creado: ia.creado, vigente: ia.huella === CP.huella(C.transcripcion(items)),
    etapaSugerida: ia.etapa_sugerida && ia.etapa_sugerida !== (c?.etapa || null) ? ia.etapa_sugerida : null,
    etapaMotivo: ia.etapa_sugerida && ia.etapa_sugerida !== (c?.etapa || null) ? ia.etapa_motivo || '' : null,
  } : null);

  app.get('/api/clientes/:empresa/:tel', async (req, rep) => {
    const f = await armarFicha(req, rep); if (!f) return rep;
    const { p, c } = f;
    const web = [...p.web].sort((a, b) => String(b.actualizado || '').localeCompare(String(a.actualizado || '')));
    const deWeb = (k) => (web.find((w) => w[k]) || {})[k] || '';
    const cfg = CP.config();
    return {
      empresaId: f.empresa.id, empresa: f.empresa.nombre, tel: f.tel, numero: p.numero,
      contacto: {
        nombre: c?.nombre || '', email: c?.email || '', organizacion: c?.organizacion || '', localidad: c?.localidad || '',
        etapa: c?.etapa || null, etiquetas: c?.etiquetas || [], actualizado: c?.actualizado || null, actualizadoPor: c?.actualizado_por || null,
        monto: c?.monto ?? null, motivoPerdida: c?.motivo_perdida || null, motivoNota: c?.motivo_nota || null, etapaDesde: C.msSqlite(c?.etapa_desde),
      },
      // Lo que se sabe sin que nadie lo cargue: sirve de sugerencia en el formulario.
      detectado: { nombre: p.nombre || deWeb('nombre'), email: deWeb('email'), organizacion: deWeb('empresa'), localidad: deWeb('localidad') },
      canales: [...p.canales],
      chats: p.chats.map((x) => ({ botId: x.botId, bot: x.bot, jid: x.jid })),
      linea: f.items,
      ultimaActividad: C.ultimaActividad(f.items),
      avisos: f.avisos,
      etapas: C.ETAPAS,
      motivos: C.MOTIVOS_PERDIDA,
      ia: vistaIa(iaDe(c && c.id), f.items, c),
      equipo: f.equipo,
      copiloto: { activo: Boolean(cfg.clave), tope: M.topeIa(db, f.empresa.id, cfg.tope), usados: CP.usados(db, f.empresa.id) },
      seguimientos: SG.deContacto(db, c && c.id),
      asignables: SG.asignables(db, f.empresa.id),
    };
  });

  // ---------- Seguimientos: tareas con fecha en la ficha ----------
  app.post('/api/clientes/:empresa/:tel/seguimientos', async (req, rep) => {
    const r = clienteDeRuta(req, rep); if (!r) return rep;
    const v = SG.validar(db, r.empresa.id, req.body || {});
    if (v.error) return falla(rep, 400, v.error);
    const id = C.asegurarContacto(db, r.empresa.id, r.tel);
    const s = SG.crear(db, id, v.campos, req.usuario);
    if (s.error) return falla(rep, 400, s.error);
    return { id: s.id, seguimientos: SG.deContacto(db, id) };
  });

  // Un seguimiento de una empresa que el usuario puede ver (o null, y ya contestó 404).
  function seguimientoDeRuta(req, rep) {
    const s = SG.uno(db, req.params.id);
    if (!s || !A.puedeVerEmpresa(req.usuario, s.empresa_id)) { falla(rep, 404, 'No existe ese seguimiento'); return null; }
    return s;
  }
  // { hecho: true|false } marca hecho o lo vuelve a abrir; { fecha, hora } lo pospone; { texto } o { asignado_id } lo edita.
  app.patch('/api/seguimientos/:id', async (req, rep) => {
    const s = seguimientoDeRuta(req, rep); if (!s) return rep;
    const b = req.body || {};
    const v = SG.validar(db, s.empresa_id, b, { parcial: true });
    if (v.error) return falla(rep, 400, v.error);
    if (b.hecho !== undefined && typeof b.hecho !== 'boolean') return falla(rep, 400, 'hecho tiene que ser sí o no');
    SG.editar(db, s.id, v.campos, { hecho: b.hecho, por: req.usuario.nombre });
    return { ok: true, seguimiento: SG.deContacto(db, s.contacto_id).find((x) => x.id === s.id) || null };
  });
  app.delete('/api/seguimientos/:id', async (req, rep) => {
    const s = seguimientoDeRuta(req, rep); if (!s) return rep;
    const esAdmin = ['superadmin', 'admin'].includes(req.usuario.rol);
    if (s.usuario_id !== req.usuario.id && !esAdmin) return falla(rep, 403, 'Solo quien lo cargó (o un administrador) lo puede borrar');
    db.prepare('DELETE FROM seguimientos WHERE id = ?').run(s.id);
    return { ok: true };
  });

  // ---------- Agenda: vencidos, hoy, próximos 7 días y calientes que esperan respuesta ----------
  app.get('/api/agenda', async (req, rep) => {
    const empresas = empresasVisibles(req.usuario);
    const horas = SG.config(db).calientes.horas;
    if (!empresas.length) return { empresas: [], empresaId: null, vencidos: [], hoy: [], proximos: [], calientes: [], hechosHoy: 0, horas, errores: [] };
    const pedida = Number(req.query.empresa) || 0;
    const empresa = pedida ? empresas.find((e) => e.id === pedida) : empresas[0];
    if (!empresa) return falla(rep, 404, 'No existe esa empresa');
    const soloDe = req.query.mios === '1' ? req.usuario.id : null;
    const ag = SG.agenda(db, empresa.id, { soloDe });
    let calientes = [], errores = [];
    try {
      const r = await vigia.calientesDe(empresa.id, { horas });
      calientes = r.lista.map(({ contactoId, ...x }) => x); errores = r.errores;
    } catch (e) { req.log.warn(e, 'agenda: calientes'); errores = ['los bots de ' + empresa.nombre]; }
    return { empresas, empresaId: empresa.id, ...ag, calientes, horas, errores };
  });

  // ---------- Ajustes de alertas y parte diario (administrador general) ----------
  const vistaConfig = () => {
    const cfg = SG.config(db);
    const ultimo = db.prepare("SELECT valor FROM ajustes WHERE clave = 'parte_ultimo'").get()?.valor || null;
    return { ...cfg, parte: { ...cfg.parte, ultimo } };
  };
  app.get('/api/ajustes/seguimientos', { preHandler: soloSuper }, async () => vistaConfig());
  app.put('/api/ajustes/seguimientos', { preHandler: soloSuper }, async (req, rep) => {
    const r = SG.guardarConfig(db, req.body || {});
    if (r.error) return falla(rep, 400, r.error);
    return vistaConfig();
  });
  app.post('/api/ajustes/parte/vista-previa', { preHandler: soloSuper }, async (req, rep) => {
    try { return { texto: await vigia.armarParte() }; }
    catch (e) { req.log.warn(e, 'parte'); return falla(rep, 502, 'No pude armar el parte'); }
  });
  // Lo manda ahora al número guardado (sirve para probar). No cuenta como el parte del día.
  app.post('/api/ajustes/parte/probar', { preHandler: soloSuper }, async (req, rep) => {
    try { const r = await vigia.mandarParte(); return { ok: true, bot: r.bot }; }
    catch (e) { req.log.warn(e, 'parte'); return falla(rep, 502, 'No pude mandar el parte: ' + e.message); }
  });

  app.patch('/api/clientes/:empresa/:tel', async (req, rep) => {
    const r = clienteDeRuta(req, rep); if (!r) return rep;
    const v = C.validarDatos(req.body || {});
    if (v.error) return falla(rep, 400, v.error);
    const g = C.guardarDatos(db, r.empresa.id, r.tel, v.campos, req.usuario.nombre);
    if (g.error) return falla(rep, 400, g.error);
    return { ok: true, contacto: C.contacto(db, r.empresa.id, r.tel) };
  });

  // "No, gracias" a la etapa que sugirió el copiloto: deja de mostrarse hasta el próximo análisis.
  app.post('/api/clientes/:empresa/:tel/sugerencia/descartar', async (req, rep) => {
    const r = clienteDeRuta(req, rep); if (!r) return rep;
    const c = C.contacto(db, r.empresa.id, r.tel);
    if (c) db.prepare('UPDATE contacto_ia SET etapa_sugerida = NULL, etapa_motivo = NULL WHERE contacto_id = ?').run(c.id);
    return { ok: true };
  });

  app.post('/api/clientes/:empresa/:tel/notas', async (req, rep) => {
    const r = clienteDeRuta(req, rep); if (!r) return rep;
    const texto = String(req.body?.texto || '').trim();
    if (!texto || texto.length > 2000) return falla(rep, 400, 'Escribí la nota (hasta 2000 caracteres)');
    const id = C.asegurarContacto(db, r.empresa.id, r.tel);
    const n = db.prepare('INSERT INTO contacto_notas (contacto_id, texto, por, usuario_id) VALUES (?, ?, ?, ?)')
      .run(id, texto, req.usuario.nombre, req.usuario.id);
    return { id: n.lastInsertRowid };
  });

  app.delete('/api/clientes/:empresa/:tel/notas/:nota', async (req, rep) => {
    const r = clienteDeRuta(req, rep); if (!r) return rep;
    const n = db.prepare(`SELECT n.* FROM contacto_notas n JOIN contactos c ON c.id = n.contacto_id
                           WHERE n.id = ? AND c.empresa_id = ? AND c.tel = ?`).get(req.params.nota, r.empresa.id, r.tel);
    if (!n) return falla(rep, 404, 'No existe esa nota');
    const esAdmin = ['superadmin', 'admin'].includes(req.usuario.rol);
    if (n.usuario_id !== req.usuario.id && !esAdmin) return falla(rep, 403, 'Solo quien escribió la nota (o un administrador) la puede borrar');
    db.prepare('DELETE FROM contacto_notas WHERE id = ?').run(n.id);
    return { ok: true };
  });

  // Copiloto: analiza la historia con Gemini. Si nada cambió desde el último análisis, devuelve el guardado sin gastar.
  app.post('/api/clientes/:empresa/:tel/copiloto', async (req, rep) => {
    const cfg = CP.config();
    if (!cfg.clave) return falla(rep, 400, 'El copiloto todavía no está activado (falta la clave de Gemini del panel)');
    const f = await armarFicha(req, rep); if (!f) return rep;
    if (f.equipo) return falla(rep, 400, `Ese número es de ${f.equipo.nombre}: el copiloto no analiza charlas del equipo ni de los bots`);
    const historia = C.transcripcion(f.items);
    if (!f.items.some((i) => i.tipo !== 'nota')) return falla(rep, 400, 'Todavía no hay charla para analizar');
    const huella = CP.huella(historia);
    const id = C.asegurarContacto(db, f.empresa.id, f.tel);
    const previo = iaDe(id);
    if (previo && previo.huella === huella) return { ia: vistaIa(previo, f.items, C.contacto(db, f.empresa.id, f.tel)), repetido: true };
    const topeIa = M.topeIa(db, f.empresa.id, cfg.tope);
    if (CP.usados(db, f.empresa.id) >= topeIa) {
      return falla(rep, 429, topeIa ? `Este mes ya se usaron los ${topeIa} análisis del copiloto de ${f.empresa.nombre}` : `El plan de ${f.empresa.nombre} no incluye análisis del copiloto`);
    }
    const c = C.contacto(db, f.empresa.id, f.tel);
    const contexto = [
      `Datos cargados por el equipo: nombre ${c?.nombre || f.p.nombre || 'sin cargar'}`,
      c?.organizacion ? `organización ${c.organizacion}` : null,
      c?.localidad ? `localidad ${c.localidad}` : null,
      c?.etapa ? `etapa ${c.etapa}` : null,
      c?.etiquetas?.length ? `etiquetas ${c.etiquetas.join(', ')}` : null,
    ].filter(Boolean).join('; ') + '.';
    const negocio = f.empresa.nombre + (f.bots.length ? ` (bots: ${f.bots.map((b) => b.nombre).join(', ')})` : '');
    let r;
    const mensajesCliente = C.mensajesDelCliente(f.items);
    try { r = await CP.analizar({ historia, contexto, negocio, mensajesCliente, fetchFn: fetchIa, cfg }); }
    catch (e) { req.log.warn(e, 'copiloto'); return falla(rep, 502, e.message); }
    CP.sumarUso(db, f.empresa.id);
    db.prepare(`INSERT INTO contacto_ia (contacto_id, huella, resumen, termometro, motivo, proximo_paso, modelo, etapa_sugerida, etapa_motivo)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (contacto_id) DO UPDATE SET huella = excluded.huella, resumen = excluded.resumen, termometro = excluded.termometro,
                  motivo = excluded.motivo, proximo_paso = excluded.proximo_paso, modelo = excluded.modelo,
                  etapa_sugerida = excluded.etapa_sugerida, etapa_motivo = excluded.etapa_motivo, creado = datetime('now')`)
      .run(id, huella, r.resumen, r.termometro, r.motivo, r.proximo_paso, r.modelo, r.etapa_sugerida, r.etapa_motivo);
    return { ia: vistaIa(iaDe(id), f.items, c) };
  });

  // Alertas para el administrador general (fallas de n8n en las últimas 24 h).
  app.get('/api/alertas', { preHandler: soloSuper }, async (req) => {
    if (!process.env.N8N_API_KEY) return { n8n: { sinConfigurar: true } };
    try { return { n8n: await alertas.fallasN8n(n8n) }; }
    catch (e) { req.log.warn(e, 'alertas n8n'); return { n8n: { error: e.message } }; }
  });

  // ---------- Resumen semanal (lunes a domingo) de cada empresa ----------
  // Se arma solo el lunes a la mañana (y avisa por push); si alguien lo abre antes, se arma en ese momento.
  // Las semanas anteriores quedan guardadas. Rehacerlo (vuelve a consultar a Gemini) es solo del administrador general.
  function empresasVisibles(usuario) {
    return [...new Map(botsVisibles(usuario).map((b) => [b.empresa_id, { id: b.empresa_id, nombre: b.empresa }])).values()]
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  }
  app.get('/api/semanal', async (req, rep) => {
    const empresas = empresasVisibles(req.usuario);
    const cerrada = S.semanaCerrada();
    if (!empresas.length) return { empresas: [], empresaId: null, semana: cerrada, semanas: [], resumen: null };
    const pedida = Number(req.query.empresa) || 0;
    const empresa = pedida ? empresas.find((e) => e.id === pedida) : empresas[0];
    if (!empresa) return falla(rep, 404, 'No existe esa empresa');
    let semana = S.semanaValida(req.query.semana) ? req.query.semana : cerrada;
    if (semana > cerrada) semana = cerrada; // la semana en curso todavía no terminó
    let resumen = semanal.guardado(empresa.id, semana);
    // Se arma en el momento solo la última semana cerrada (las viejas ya no tienen todos los mensajes en Evolution).
    if (!resumen && semana === cerrada) {
      try { resumen = await semanal.armar(empresa.id, semana, req.usuario.nombre); }
      catch (e) { req.log.warn(e, 'semanal'); return falla(rep, 502, 'No pude armar el resumen de esta semana'); }
    }
    const semanas = [...new Set([cerrada, ...semanal.semanas(empresa.id)])].sort().reverse();
    return { empresas, empresaId: empresa.id, semana, semanas, resumen, rehacer: req.usuario.rol === 'superadmin' };
  });

  app.post('/api/semanal/rehacer', { preHandler: soloSuper }, async (req, rep) => {
    const empresaId = Number(req.body?.empresa) || 0;
    const semana = String(req.body?.semana || '');
    if (!db.prepare('SELECT 1 FROM empresas WHERE id = ?').get(empresaId)) return falla(rep, 400, 'Elegí una empresa');
    if (!S.semanaValida(semana) || semana > S.semanaCerrada()) return falla(rep, 400, 'Elegí una semana que ya haya terminado');
    try { return { resumen: await semanal.armar(empresaId, semana, req.usuario.nombre) }; }
    catch (e) { req.log.warn(e, 'semanal'); return falla(rep, 502, 'No pude armar el resumen'); }
  });

  // ---------- Informe mensual (el dashboard para el cliente) ----------
  // Se arma solo el día 1 a la mañana (y avisa por push); si alguien abre el último mes cerrado antes, se arma en ese momento.
  // Los meses anteriores quedan guardados. Rehacerlo es solo del administrador general.
  app.get('/api/informe', async (req, rep) => {
    const empresas = empresasVisibles(req.usuario);
    const cerrado = I.mesCerrado();
    if (!empresas.length) return { empresas: [], empresaId: null, mes: cerrado, meses: [], informe: null, marca: null };
    const pedida = Number(req.query.empresa) || 0;
    const empresa = pedida ? empresas.find((e) => e.id === pedida) : empresas[0];
    if (!empresa) return falla(rep, 404, 'No existe esa empresa');
    let mes = I.mesValido(req.query.mes) ? req.query.mes : cerrado;
    if (mes > cerrado) mes = cerrado; // el mes en curso todavía no terminó
    let inf = informe.guardado(empresa.id, mes);
    if (!inf && mes === cerrado) {
      try { inf = await informe.armar(empresa.id, mes, req.usuario.nombre); }
      catch (e) { req.log.warn(e, 'informe'); return falla(rep, 502, 'No pude armar el informe de este mes'); }
    }
    const meses = [...new Set([cerrado, ...informe.meses(empresa.id)])].sort().reverse();
    const fila = db.prepare('SELECT * FROM empresas WHERE id = ?').get(empresa.id);
    return {
      empresas, empresaId: empresa.id, mes, meses, informe: inf, rehacer: req.usuario.rol === 'superadmin',
      marca: M.vista(fila) || { nombre: fila.nombre, color: null, logo: null }, motivos: I.MOTIVOS_TEXTO,
    };
  });
  app.post('/api/informe/rehacer', { preHandler: soloSuper }, async (req, rep) => {
    const empresaId = Number(req.body?.empresa) || 0;
    const mes = String(req.body?.mes || '');
    if (!db.prepare('SELECT 1 FROM empresas WHERE id = ?').get(empresaId)) return falla(rep, 400, 'Elegí una empresa');
    if (!I.mesValido(mes) || mes > I.mesCerrado()) return falla(rep, 400, 'Elegí un mes que ya haya terminado');
    try { return { informe: await informe.armar(empresaId, mes, req.usuario.nombre) }; }
    catch (e) { req.log.warn(e, 'informe'); return falla(rep, 502, 'No pude armar el informe'); }
  });

  // ---------- Gasto de IA por bot (solo el administrador general) ----------
  function vistaGasto(mes) {
    const r = GI.resumen(db, mes);
    const cfg = GI.config(db);
    const nombres = new Map(db.prepare('SELECT id, nombre FROM bots').all().map((b) => [b.id, b.nombre]));
    const cursores = new Map(db.prepare('SELECT workflow_id, leido FROM ia_cursor').all().map((c) => [c.workflow_id, c.leido]));
    return {
      ...r,
      flujos: GI.flujos(db).map((f) => ({ ...f, bot: nombres.get(f.botId) || '', leido: cursores.get(f.workflowId) || null })),
      ajustes: { bots: Object.fromEntries(r.bots.map((b) => [b.id, GI.ajusteBot(cfg, b.id)])), panel: cfg.panel, aviso: cfg.aviso },
      n8n: Boolean(process.env.N8N_API_KEY), ultima: gasto.ultima(), topeBase: GI.TOPE_BASE,
    };
  }
  app.get('/api/gasto', { preHandler: soloSuper }, async (req) => {
    const mes = GI.MES_RE.test(String(req.query.mes || '')) ? req.query.mes : GI.mesDe(Date.now());
    return vistaGasto(mes);
  });
  app.put('/api/gasto/ajustes', { preHandler: soloSuper }, async (req, rep) => {
    const r = GI.guardarConfig(db, req.body || {});
    if (r.error) return falla(rep, 400, r.error);
    return { ok: true };
  });
  app.post('/api/gasto/actualizar', { preHandler: soloSuper }, async (req, rep) => {
    if (gasto.corriendo()) return falla(rep, 409, 'Ya se está actualizando: esperá un minuto');
    const r = await gasto.vuelta();
    return { ok: true, ultima: r };
  });
  app.get('/api/gasto/workflows', { preHandler: soloSuper }, async (req, rep) => {
    if (!process.env.N8N_API_KEY) return falla(rep, 400, 'Falta la API key de n8n (N8N_API_KEY)');
    try {
      const r = await n8n.workflows();
      return { workflows: (r?.data || []).filter((w) => !w.isArchived).map((w) => ({ id: String(w.id), nombre: w.name, activo: Boolean(w.active) })).sort((a, b) => a.nombre.localeCompare(b.nombre)) };
    } catch (e) { req.log.warn(e, 'gasto: workflows'); return falla(rep, 502, e.message); }
  });
  app.post('/api/gasto/flujos', { preHandler: soloSuper }, async (req, rep) => {
    const r = GI.sumarFlujo(db, { workflowId: req.body?.workflowId, botId: req.body?.botId, nombre: req.body?.nombre });
    if (r.error) return falla(rep, 400, r.error);
    return { ok: true };
  });
  app.delete('/api/gasto/flujos/:wf', { preHandler: soloSuper }, async (req, rep) => {
    if (!GI.sacarFlujo(db, req.params.wf)) return falla(rep, 404, 'Ese workflow no estaba sumado a ningún bot');
    return { ok: true };
  });
  app.post('/api/gasto/aviso/probar', { preHandler: soloSuper }, async (req, rep) => {
    const canales = await gasto.avisar('🧪 *Aviso de prueba del gasto de IA*\n\nSi te llega esto, los avisos de tope andan.', { titulo: 'Gasto de IA: prueba', tag: 'gasto-ia-prueba' });
    if (!canales.length) return falla(rep, 409, 'No salió por ningún lado: cargá el número y el bot que lo manda, o activá los avisos en este aparato');
    return { ok: true, canales };
  });

  app.get('/salud', async () => ({ ok: true, pausas: pausas.origen }));
  // ---------- Avisos push (app instalada) ----------
  app.get('/api/push/clave', async (req) => ({ clave: push.clavePublica, activos: push.cantidad(req.usuario.id) }));
  app.post('/api/push/suscribir', async (req, rep) => {
    if (!push.suscribir(req.usuario.id, req.body?.suscripcion, req.body?.aparato)) return falla(rep, 400, 'Suscripción inválida');
    if (req.body?.silencioso !== true) await push.avisarUsuario(req.usuario.id, { titulo: 'Avisos activados', cuerpo: 'Te aviso cuando entre una charla nueva o el bot derive una gestión.', url: '/', tag: 'avisos-activados' });
    return { ok: true };
  });
  app.post('/api/push/desuscribir', async (req) => ({ ok: push.desuscribir(req.usuario.id, req.body?.endpoint) }));
  app.post('/api/push/probar', async (req, rep) => {
    const n = await push.avisarUsuario(req.usuario.id, { titulo: 'Aviso de prueba', cuerpo: 'Si ves esto, los avisos andan.', url: '/', tag: 'avisos-prueba' });
    if (!n) return falla(rep, 409, 'No hay aparatos con avisos activados');
    return { ok: true, enviados: n };
  });

  app.addHook('onClose', async () => { avisos.parar(); semanal.parar(); vigia.parar(); informe.parar(); gasto.parar(); await pausas.cerrar(); if (datos) await datos.cerrar(); });
  return app;
}

if (require.main === module) {
  const app = construir();
  app.listen({ host: '0.0.0.0', port: Number(process.env.PORT) || 3000 }).then(() => { app.avisos.iniciar(); app.semanal.iniciar(); app.vigia.iniciar(); app.informe.iniciar(); app.gasto.iniciar(); }).catch((e) => {
    app.log.error(e);
    process.exit(1);
  });
}

module.exports = { construir };
