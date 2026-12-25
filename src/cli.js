// Comandos de mantenimiento. Se corren en el servidor:
//   docker compose exec crm node src/cli.js crear-admin tu@email.com "Tu Nombre"
//   docker compose exec crm node src/cli.js reiniciar-clave tu@email.com
//   docker compose exec crm node src/cli.js equipo-agregar 5491112345678 "Nombre" [Empresa]   (sin empresa: vale para todas)
//   docker compose exec crm node src/cli.js equipo-lista
// Gasto de IA:
//   node src/cli.js ia-lista                                   (bots, workflows, ajustes y lo gastado este mes)
//   node src/cli.js ia-flujo WORKFLOW_ID INSTANCIA ["nombre"]  (suma un workflow de n8n al bot; ej. el chat web)
//   node src/cli.js ia-bot INSTANCIA [tope=15] [cobro=30] [paga|gratis]
//   node src/cli.js ia-panel paga|gratis                       (si la clave de Gemini del panel es paga o gratis)
//   node src/cli.js ia-aviso NUMERO INSTANCIA                  (a qué número va el aviso de tope y qué bot lo manda)
//   node src/cli.js ia-leer                                    (lee ya las ejecuciones de n8n)
const { abrir } = require('./db');
const A = require('./auth');
const E = require('./equipo');
const GI = require('./gastoia');

const [cmd, email, nombre, empresa] = process.argv.slice(2);
const args = process.argv.slice(3);
const db = abrir();
const botPor = (x) => db.prepare('SELECT * FROM bots WHERE instancia = ? OR id = ?').get(String(x || ''), Number(x) || -1);
const sinBot = (x) => { console.error(`No existe el bot ${x}. Bots: ` + db.prepare('SELECT instancia FROM bots').all().map((b) => b.instancia).join(', ')); process.exit(1); };
const usdTxt = (v) => 'USD ' + (Math.round(v * 100) / 100).toFixed(2);

if (cmd === 'crear-admin' && email) {
  if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) {
    console.error('Ya existe un usuario con ese email.');
    process.exit(1);
  }
  const temporal = A.claveTemporal();
  db.prepare("INSERT INTO usuarios (empresa_id, nombre, email, clave, rol) VALUES (NULL, ?, ?, ?, 'superadmin')")
    .run(nombre || 'Administrador', email.toLowerCase(), A.hashClave(temporal));
  console.log(`Administrador creado: ${email}\nContraseña temporal: ${temporal}\nAl entrar te va a pedir que la cambies.`);
} else if (cmd === 'reiniciar-clave' && email) {
  const temporal = A.claveTemporal();
  const r = db.prepare('UPDATE usuarios SET clave = ?, debe_cambiar_clave = 1 WHERE email = ?').run(A.hashClave(temporal), email.toLowerCase());
  if (!r.changes) { console.error('No existe ese usuario.'); process.exit(1); }
  db.prepare('DELETE FROM sesiones WHERE usuario_id = (SELECT id FROM usuarios WHERE email = ?)').run(email.toLowerCase());
  console.log(`Contraseña temporal para ${email}: ${temporal}`);
} else if (cmd === 'equipo-agregar' && email) {
  let empresaId = null;
  if (empresa) {
    const e = db.prepare('SELECT id, nombre FROM empresas WHERE lower(nombre) = lower(?) OR id = ?').get(empresa, Number(empresa) || -1);
    if (!e) { console.error('No existe la empresa ' + empresa); process.exit(1); }
    empresaId = e.id;
  }
  const r = E.agregar(db, { empresaId, numero: email, nombre, por: 'consola' });
  if (r.error) { console.error(r.error); process.exit(1); }
  console.log(`Número del equipo cargado (${empresa || 'todas las empresas'}): termina en ${r.tel.slice(-4)}`);
} else if (cmd === 'equipo-lista') {
  for (const n of E.lista(db, { todas: true })) console.log(`${n.id}\t${n.empresa || 'todas'}\t…${n.tel.slice(-4)}\t${n.nombre}`);
} else if (cmd === 'ia-lista') {
  const r = GI.resumen(db, GI.mesDe(Date.now()));
  for (const b of [...r.bots, r.panel]) {
    console.log(`${b.id ?? '-'}\t${b.instancia || 'panel'}\t${b.nombre} (${b.empresa})\t${b.paga ? 'clave paga' : 'clave gratis'}\ttope ${b.tope == null ? '-' : usdTxt(b.tope)}\tcobro ${b.cobro == null ? '-' : usdTxt(b.cobro)}\tllamadas ${b.llamadas}\tgastado ${usdTxt(b.gasto)} (equivale ${usdTxt(b.equivalente)})\tproyección ${usdTxt(b.proyeccionGasto)}`);
  }
  for (const f of GI.flujos(db)) console.log(`workflow ${f.workflowId} -> bot ${f.botId}${f.propio ? ' (propio)' : ''}${f.nombre ? ' ' + f.nombre : ''}`);
  const av = GI.config(db).aviso;
  console.log(`aviso: ${av.activo ? 'activo' : 'apagado'}, número ${av.numero ? '…' + av.numero.slice(-4) : '(sin cargar)'}, bot ${av.botId || '(sin elegir)'}`);
  if (r.sinPrecio.length) console.log('modelos sin precio: ' + r.sinPrecio.join(', '));
} else if (cmd === 'ia-flujo' && email) {
  const b = botPor(nombre); if (!b) sinBot(nombre);
  const r = GI.sumarFlujo(db, { workflowId: email, botId: b.id, nombre: empresa || null });
  if (r.error) { console.error(r.error); process.exit(1); }
  console.log(`Workflow ${email} sumado a ${b.nombre}`);
} else if (cmd === 'ia-bot' && email) {
  const b = botPor(email); if (!b) sinBot(email);
  const actual = GI.ajusteBot(GI.config(db), b.id);
  const nuevo = { ...actual };
  for (const a of args.slice(1)) {
    if (a === 'paga') nuevo.paga = true; else if (a === 'gratis') nuevo.paga = false;
    else if (/^tope=/.test(a)) nuevo.tope = a.slice(5) === '' ? null : Number(a.slice(5));
    else if (/^cobro=/.test(a)) nuevo.cobro = a.slice(6) === '' ? null : Number(a.slice(6));
    else { console.error('No entiendo ' + a); process.exit(1); }
  }
  const r = GI.guardarConfig(db, { bots: { [b.id]: nuevo } });
  if (r.error) { console.error(r.error); process.exit(1); }
  console.log(`${b.nombre}: ${nuevo.paga ? 'clave paga' : 'clave gratis'}, tope ${nuevo.tope == null ? 'sin tope' : usdTxt(nuevo.tope)}, cobro ${nuevo.cobro == null ? '-' : usdTxt(nuevo.cobro)}`);
} else if (cmd === 'ia-panel' && ['paga', 'gratis'].includes(email)) {
  GI.guardarConfig(db, { panel: { paga: email === 'paga' } });
  console.log('Clave de Gemini del panel: ' + email);
} else if (cmd === 'ia-aviso' && email) {
  const b = botPor(nombre); if (!b) sinBot(nombre);
  const r = GI.guardarConfig(db, { aviso: { numero: email, botId: b.id, activo: true } });
  if (r.error) { console.error(r.error); process.exit(1); }
  console.log(`Aviso de tope: al número terminado en ${String(email).replace(/\D/g, '').slice(-4)}, desde ${b.nombre}`);
} else if (cmd === 'ia-leer') {
  const n8n = require('./n8n').cliente();
  GI.recolectar({ db, n8n, log: (e, m) => console.error(m + ': ' + e.message) }).then((r) => {
    console.log(`Workflows: ${r.flujos}, ejecuciones leídas: ${r.ejecuciones}, llamadas a la IA nuevas: ${r.llamadas}${r.errores.length ? ', errores: ' + r.errores.map((x) => x.workflowId + ' ' + x.error).join('; ') : ''}`);
  }).catch((e) => { console.error(e.message); process.exit(1); });
} else {
  console.log('Uso:\n  node src/cli.js crear-admin EMAIL "NOMBRE"\n  node src/cli.js reiniciar-clave EMAIL\n  node src/cli.js equipo-agregar NUMERO "NOMBRE" [EMPRESA]\n  node src/cli.js equipo-lista\n  node src/cli.js ia-lista | ia-flujo WF INSTANCIA | ia-bot INSTANCIA [tope=15] [cobro=30] [paga|gratis] | ia-panel paga|gratis | ia-aviso NUMERO INSTANCIA | ia-leer');
  process.exit(1);
}
