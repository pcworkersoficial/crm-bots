// Base de datos SQLite: empresas, usuarios, sesiones y los bots (instancias) de cada empresa.
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

function abrir(archivo = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'crm.db')) {
  if (archivo !== ':memory:') fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const db = new Database(archivo);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrar(db);
  return db;
}

// Cada migración corre una sola vez, en orden. Nunca editar una que ya se publicó: agregar otra.
const MIGRACIONES = [
  `CREATE TABLE empresas (
     id INTEGER PRIMARY KEY,
     nombre TEXT NOT NULL,
     activa INTEGER NOT NULL DEFAULT 1,
     creada TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE usuarios (
     id INTEGER PRIMARY KEY,
     empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
     nombre TEXT NOT NULL,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     clave TEXT NOT NULL,
     rol TEXT NOT NULL CHECK (rol IN ('superadmin','admin','agente')),
     activo INTEGER NOT NULL DEFAULT 1,
     debe_cambiar_clave INTEGER NOT NULL DEFAULT 1,
     creado TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE sesiones (
     token TEXT PRIMARY KEY,
     usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
     vence TEXT NOT NULL
   );
   CREATE TABLE bots (
     id INTEGER PRIMARY KEY,
     empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
     nombre TEXT NOT NULL,
     instancia TEXT NOT NULL UNIQUE,
     workflow_id TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  // hasta: fecha UTC 'YYYY-MM-DD HH:MM:SS' en que vuelve el bot; NULL = hasta que alguien la reanude.
  `CREATE TABLE bot_pausas (
     instancia TEXT NOT NULL,
     numero TEXT NOT NULL,
     hasta TEXT,
     por TEXT,
     motivo TEXT NOT NULL DEFAULT 'manual',
     creada TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (instancia, numero)
   );`,
  // Bots hechos con la fábrica: datos del formulario (JSON), modo prueba y número que puede probarlo.
  `ALTER TABLE bots ADD COLUMN fabrica INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE bots ADD COLUMN datos TEXT;
   ALTER TABLE bots ADD COLUMN modo_prueba INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE bots ADD COLUMN numero_prueba TEXT;`,
  // Estado de las gestiones que abren los bots (la gestión vive en bot_gestiones del Postgres de los bots;
  // acá solo se guarda cómo va: abierta, en_curso o resuelta, y quién la tocó).
  `CREATE TABLE gestion_estados (
     numero TEXT PRIMARY KEY,
     estado TEXT NOT NULL CHECK (estado IN ('abierta','en_curso','resuelta')),
     por TEXT,
     actualizado TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  // Clave de cada bot de la fábrica para charlar con él desde el panel (rama "Prueba panel" del workflow).
  `ALTER TABLE bots ADD COLUMN clave_prueba TEXT;`,
  // Avisos push del panel instalado como app: claves VAPID (ajustes) y los aparatos que los activaron.
  `CREATE TABLE ajustes (clave TEXT PRIMARY KEY, valor TEXT NOT NULL);
   CREATE TABLE push_suscripciones (
     id INTEGER PRIMARY KEY,
     usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
     endpoint TEXT NOT NULL UNIQUE,
     p256dh TEXT NOT NULL,
     auth TEXT NOT NULL,
     aparato TEXT,
     creada TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  // Chat de la página web del bot (n8n Chat Trigger): clave del bot en web_contactos y tabla <clave>_web_memory.
  // Lara ya tiene chat web en herlam.com.ar.
  `ALTER TABLE bots ADD COLUMN chat_web TEXT;
   UPDATE bots SET chat_web = 'lara' WHERE lower(nombre) LIKE 'lara%';`,
  // Charlas de la web a las que alguien del equipo ya les escribió (por WhatsApp o por correo) desde el panel.
  `CREATE TABLE web_contactados (
     bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
     sesion TEXT NOT NULL,
     canal TEXT NOT NULL CHECK (canal IN ('whatsapp','correo')),
     destino TEXT,
     por TEXT,
     cuando TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (bot_id, sesion, canal)
   );`,
  // Ficha del cliente: una persona por empresa, identificada por los últimos 10 dígitos de su teléfono
  // (une WhatsApp, chat web y gestiones). Solo se guarda lo que carga el equipo: lo demás se lee de los bots.
  // contacto_ia: el último análisis del copiloto (huella = hash de lo que se le mandó, para no repetirlo).
  `CREATE TABLE contactos (
     id INTEGER PRIMARY KEY,
     empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
     tel TEXT NOT NULL,
     nombre TEXT,
     email TEXT,
     organizacion TEXT,
     localidad TEXT,
     etapa TEXT,
     etiquetas TEXT NOT NULL DEFAULT '[]',
     actualizado_por TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now')),
     actualizado TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (empresa_id, tel)
   );
   CREATE TABLE contacto_notas (
     id INTEGER PRIMARY KEY,
     contacto_id INTEGER NOT NULL REFERENCES contactos(id) ON DELETE CASCADE,
     texto TEXT NOT NULL,
     por TEXT,
     usuario_id INTEGER,
     creada TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE contacto_ia (
     contacto_id INTEGER PRIMARY KEY REFERENCES contactos(id) ON DELETE CASCADE,
     huella TEXT NOT NULL,
     resumen TEXT NOT NULL,
     termometro TEXT NOT NULL CHECK (termometro IN ('frio','tibio','caliente')),
     motivo TEXT NOT NULL,
     proximo_paso TEXT NOT NULL,
     modelo TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE copiloto_uso (
     empresa_id INTEGER NOT NULL,
     mes TEXT NOT NULL,
     analisis INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (empresa_id, mes)
   );`,
  // Números del equipo: el copiloto no los analiza y no aparecen como clientes.
  // empresa_id NULL = vale para todas las empresas (lo carga el administrador general).
  `CREATE TABLE numeros_equipo (
     id INTEGER PRIMARY KEY,
     empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
     tel TEXT NOT NULL,
     nombre TEXT,
     por TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE UNIQUE INDEX numeros_equipo_unico ON numeros_equipo (IFNULL(empresa_id, 0), tel);`,
  // Catálogo que se carga en la fábrica (texto pegado tal cual) y la llave con que n8n lo lee en /catalogo/<llave>.json.
  `ALTER TABLE bots ADD COLUMN catalogo TEXT;
   ALTER TABLE bots ADD COLUMN catalogo_token TEXT;
   ALTER TABLE bots ADD COLUMN catalogo_actualizado TEXT;`,
  // Embudo: monto del negocio (pesos, sin centavos), motivo cuando se pierde y desde cuándo está en la etapa.
  // contacto_etapas guarda cada cambio de etapa (quién y cuándo). contacto_ia suma la etapa que sugiere el copiloto.
  `ALTER TABLE contactos ADD COLUMN monto INTEGER;
   ALTER TABLE contactos ADD COLUMN motivo_perdida TEXT;
   ALTER TABLE contactos ADD COLUMN motivo_nota TEXT;
   ALTER TABLE contactos ADD COLUMN etapa_desde TEXT;
   UPDATE contactos SET etapa_desde = actualizado WHERE etapa IS NOT NULL;
   ALTER TABLE contacto_ia ADD COLUMN etapa_sugerida TEXT;
   ALTER TABLE contacto_ia ADD COLUMN etapa_motivo TEXT;
   CREATE TABLE contacto_etapas (
     id INTEGER PRIMARY KEY,
     contacto_id INTEGER NOT NULL REFERENCES contactos(id) ON DELETE CASCADE,
     de TEXT,
     a TEXT,
     monto INTEGER,
     por TEXT,
     cuando TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX contacto_etapas_contacto ON contacto_etapas (contacto_id);`,
  // Resumen semanal de cada empresa (lunes a domingo): números, temas y gestiones, ya armado (JSON).
  // semana = fecha del lunes (YYYY-MM-DD, hora de Argentina). No guarda los mensajes, solo el resumen.
  `CREATE TABLE resumenes_semanales (
     empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
     semana TEXT NOT NULL,
     datos TEXT NOT NULL,
     por TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (empresa_id, semana)
   );`,
  // Seguimientos: tareas con fecha en la ficha del cliente (vence en UTC 'YYYY-MM-DD HH:MM:SS').
  // asignado_id NULL = de cualquiera de la empresa. hecho NULL = pendiente. avisado = cuándo salió el aviso de vencido.
  // alertas_calientes: último aviso de "cliente caliente sin respuesta" por cliente (desde = ms del mensaje o gestión
  // que quedó sin respuesta), así cada espera avisa una sola vez.
  `CREATE TABLE seguimientos (
     id INTEGER PRIMARY KEY,
     contacto_id INTEGER NOT NULL REFERENCES contactos(id) ON DELETE CASCADE,
     texto TEXT NOT NULL,
     vence TEXT NOT NULL,
     asignado_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
     por TEXT,
     usuario_id INTEGER,
     hecho TEXT,
     hecho_por TEXT,
     avisado TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX seguimientos_pendientes ON seguimientos (hecho, vence);
   CREATE INDEX seguimientos_contacto ON seguimientos (contacto_id);
   CREATE TABLE alertas_calientes (
     contacto_id INTEGER PRIMARY KEY REFERENCES contactos(id) ON DELETE CASCADE,
     desde INTEGER NOT NULL,
     avisado TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  // Marca blanca por empresa (nombre comercial, color #RRGGBB y logo como data URL PNG/JPG/WEBP) y plan
  // (topes de bots, usuarios activos y análisis de IA por mes; NULL = sin tope).
  // informes_mensuales: el informe de cada mes cerrado (mes = 'YYYY-MM', hora de Argentina), ya armado (JSON).
  `ALTER TABLE empresas ADD COLUMN marca_nombre TEXT;
   ALTER TABLE empresas ADD COLUMN marca_color TEXT;
   ALTER TABLE empresas ADD COLUMN marca_logo TEXT;
   ALTER TABLE empresas ADD COLUMN plan_nombre TEXT;
   ALTER TABLE empresas ADD COLUMN plan_bots INTEGER;
   ALTER TABLE empresas ADD COLUMN plan_usuarios INTEGER;
   ALTER TABLE empresas ADD COLUMN plan_ia_mes INTEGER;
   CREATE TABLE informes_mensuales (
     empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
     mes TEXT NOT NULL,
     datos TEXT NOT NULL,
     por TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (empresa_id, mes)
   );`,
  // Gasto de IA por bot: cada llamada a Gemini que se leyó de las ejecuciones de n8n (origen = id del workflow) o que hizo
  // el panel (origen 'panel', bot_id NULL). dia = fecha de Argentina. estimado = 1 si los tokens los estimó n8n.
  // ia_flujos: workflows extra de cada bot (ej. el chat web); el propio del bot es bots.workflow_id.
  // ia_cursor: última ejecución leída de cada workflow. Precios, topes y aviso van en ajustes (ia_config).
  `CREATE TABLE ia_uso (
     id INTEGER PRIMARY KEY,
     bot_id INTEGER,
     origen TEXT NOT NULL,
     ejecucion TEXT,
     nodo TEXT,
     modelo TEXT,
     entrada INTEGER NOT NULL DEFAULT 0,
     salida INTEGER NOT NULL DEFAULT 0,
     estimado INTEGER NOT NULL DEFAULT 0,
     cuando TEXT NOT NULL,
     dia TEXT NOT NULL,
     UNIQUE (origen, ejecucion, nodo)
   );
   CREATE INDEX ia_uso_dia ON ia_uso (dia, bot_id);
   CREATE TABLE ia_flujos (
     workflow_id TEXT PRIMARY KEY,
     bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
     nombre TEXT,
     creado TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE ia_cursor (
     workflow_id TEXT PRIMARY KEY,
     ultimo INTEGER NOT NULL,
     leido TEXT
   );`,
];

function migrar(db) {
  db.exec('CREATE TABLE IF NOT EXISTS migraciones (n INTEGER PRIMARY KEY, aplicada TEXT NOT NULL)');
  const hechas = new Set(db.prepare('SELECT n FROM migraciones').all().map((r) => r.n));
  MIGRACIONES.forEach((sql, i) => {
    if (hechas.has(i)) return;
    db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO migraciones (n, aplicada) VALUES (?, datetime('now'))").run(i);
    })();
  });
}

module.exports = { abrir };
