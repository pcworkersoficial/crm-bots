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
(no acorta una pausa más larga que ya exista).

El workflow de n8n consulta antes de contestar:

```
GET http://crm-bots:3000/interno/pausa?instancia=<instancia>&jid=<remoteJid>
X-Token: <INTERNO_TOKEN>
→ { "pausado": true|false, "hasta": "YYYY-MM-DD HH:MM:SS" (UTC) | null }
```

Solo responde desde adentro de la red de Docker (rechaza pedidos que vienen por el proxy).
Si el CRM no responde, el nodo de n8n tiene que seguir de largo para que el bot no se quede mudo.
