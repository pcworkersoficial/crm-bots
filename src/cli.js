// Comandos de mantenimiento. Se corren en el servidor:
//   docker compose exec crm node src/cli.js crear-admin tu@email.com "Tu Nombre"
//   docker compose exec crm node src/cli.js reiniciar-clave tu@email.com
const { abrir } = require('./db');
const A = require('./auth');

const [cmd, email, nombre] = process.argv.slice(2);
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
} else {
  console.log('Uso:\n  node src/cli.js crear-admin EMAIL "NOMBRE"\n  node src/cli.js reiniciar-clave EMAIL');
  process.exit(1);
}
