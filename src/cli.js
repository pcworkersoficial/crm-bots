// Comandos de mantenimiento. Se corren en el servidor:
//   docker compose exec crm node src/cli.js crear-admin tu@email.com "Tu Nombre"
//   docker compose exec crm node src/cli.js reiniciar-clave tu@email.com
//   docker compose exec crm node src/cli.js equipo-agregar 5491112345678 "Nombre" [Empresa]   (sin empresa: vale para todas)
//   docker compose exec crm node src/cli.js equipo-lista
const { abrir } = require('./db');
const A = require('./auth');
const E = require('./equipo');

const [cmd, email, nombre, empresa] = process.argv.slice(2);
const db = abrir();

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
} else {
  console.log('Uso:\n  node src/cli.js crear-admin EMAIL "NOMBRE"\n  node src/cli.js reiniciar-clave EMAIL\n  node src/cli.js equipo-agregar NUMERO "NOMBRE" [EMPRESA]\n  node src/cli.js equipo-lista');
  process.exit(1);
}
