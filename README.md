# CRM para bots de WhatsApp · PC Workers

Panel para ver y contestar las charlas de los bots (Mateo, Lara y los que vengan),
con varias empresas, usuarios y, próximamente, la fábrica de bots.

## Cómo encaja

```
WhatsApp ⇄ Evolution API ⇄ n8n (el bot)      ← los bots no pasan por el CRM
               ⇅
              CRM  (lee las charlas que guarda Evolution y contesta por Evolution)
```

Si el CRM se cae, los bots siguen andando.

## Qué hay

- Varias empresas, cada una con sus usuarios (administrador o agente) y sus bots.
- Bandeja: charlas de cada bot, buscador, historial y respuesta manual.
- Contraseñas con scrypt, sesiones con cookie `httpOnly`, freno a la fuerza bruta,
  encabezado `X-CRM` obligatorio para cualquier cambio y CSP estricta.

Próximo: pausar el bot por charla, fábrica de bots (formulario → QR → bot andando),
etiquetas, notas, embudo y métricas.

## Desarrollo

```sh
npm install
npm test
COOKIE_SECURE=false EVOLUTION_URL=http://127.0.0.1:8081 EVOLUTION_API_KEY=... npm run dev
node src/cli.js crear-admin tu@email.com "Tu Nombre"
```

## Servidor (Contabo)

```sh
cd /opt/crm-bots
cp .env.example .env   # completar EVOLUTION_API_KEY
docker compose up -d --build
docker compose exec crm node src/cli.js crear-admin tu@email.com "Tu Nombre"
```

Los datos quedan en el volumen `crm_datos` (SQLite). Backup:
`docker compose exec crm node -e "require('better-sqlite3')('/app/data/crm.db').backup('/app/data/backup.db')"`

## Pausa del bot por charla

Desde **Charlas** se puede pausar el bot en una charla (30 min, 2 h, 8 h, 24 h o hasta reanudarlo).
Cuando alguien contesta desde el panel, el bot se pausa solo en esa charla durante `PAUSA_AUTO_MINUTOS`
(12 h por defecto; no acorta una pausa más larga que ya exista).

Las pausas viven en la tabla `bot_pausas (instancia, telefono, hasta, por)` del Postgres de los bots
(`PAUSAS_PG_URL`). Es la misma tabla que usan los workflows de n8n:

- antes de contestar: `SELECT EXISTS (SELECT 1 FROM bot_pausas WHERE instancia = $1 AND telefono = $2 AND hasta > now())`
- el router de Mateo pausa 12 h cuando el dueño responde desde el celular.

`telefono` son solo los dígitos (con `@lid` se usa el número real de `remoteJidAlt`). Una pausa
"hasta reanudar" se guarda con `hasta = 'infinity'`.

## Fábrica de bots

En **Administrar → Fábrica de bots** (solo admin general) se completa el formulario del negocio y el panel:

1. arma el prompt (botón *Ver prompt* para revisarlo antes),
2. crea y publica en n8n el workflow `fabrica-<instancia>` (mismo esquema que Lara: pausa, anti-bucle, derivación),
3. crea la instancia en Evolution con el webhook apuntando a n8n y muestra el QR.

El bot nace en **modo prueba**: solo le contesta al número de prueba. *Pasar a producción* lo abre a todos.
*Editar* regenera el prompt y vuelve a publicar el workflow. *Eliminar* borra el workflow y la instancia.
Si algo falla al crear, se deshace lo que se llegó a crear.

Necesita en el `.env`: `N8N_API_KEY` (con `cargar-n8n-key.sh`), `N8N_CRED_POSTGRES_ID` y `N8N_CRED_GEMINI_ID`.
