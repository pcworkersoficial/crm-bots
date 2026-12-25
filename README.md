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

- Resumen (dashboard) de 7 o 30 días, gestiones y alertas: ver más abajo.
- Chat web: las charlas del chat de la página web del bot (solo lectura) con los datos que dejó cada persona.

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

1. lee en n8n la **Plantilla - bot de WhatsApp** (`FABRICA_PLANTILLA_ID`, por defecto `WMCoFnrKYEmRBUgG`) y la clona,
2. le carga en el nodo **Config** lo del formulario (nombre, rubro, tono, menú, datos del negocio, áreas, prefijo,
   catálogo, número de avisos) y crea y publica el workflow `fabrica-<instancia>`,
3. crea la instancia en Evolution con el webhook apuntando a n8n y muestra el QR.

Así cada bot nuevo trae todo lo de la Plantilla: menú numerado, derivación por áreas con número de gestión,
comandos del equipo (`gestiones`, `FX-1001 resuelta`, `ayuda`), audios/fotos/videos cortos/PDF leídos por Gemini,
memoria, pausa cuando contesta una persona, anti-bucle, IA con respaldo y catálogo. Si alguien cambia la Plantilla
y le falta alguna pieza que la fábrica necesita (el Config, los dos webhooks, "¿Mensaje válido?"), la fábrica avisa
en vez de armar un bot roto. La Plantilla en sí nunca se modifica ni se publica.

De la Plantilla se cambian solo: los paths y webhookId de los dos webhooks, el Config, la condición de
"¿Mensaje válido?" (para sumar el modo prueba), las credenciales si el `.env` trae otras y la nota amarilla.

El bot nace en **modo prueba**: solo le contesta al número de prueba. *Pasar a producción* lo abre a todos.

- **Menú**: opciones una por renglón; el panel arma el texto con 1️⃣ 2️⃣… y suma "Hablar con una persona" si falta.
- **Áreas**: una por renglón; cada una da número de gestión (`FX-1001`) y siempre queda "Atención general".
- **Catálogo** (opcional): se pega en el panel, un producto por renglón (`Producto | precio | precio anterior | stock | categoría`,
  o `Martillo $12.500`). n8n lo lee en `/catalogo/<llave>.json` por adentro de Docker (`FABRICA_CATALOGO_URL`,
  por defecto `http://crm-bots:3000`) y solo le pasa a la IA los productos que coinciden con cada mensaje.
  También se puede poner el link a un JSON propio (formato de Universo Colón).
- **Plantillas por rubro** (ferretería, servicio técnico, comercio, gastronomía, salud, servicios): llenan el
  formulario con lo típico. Lo que depende del negocio queda marcado `[completar: ...]` y la fábrica no deja
  crear el bot hasta que no quede ninguna marca.
- **Probar desde el panel** (*Probar* en la tabla de bots, o desde el QR): charla con el bot sin WhatsApp por la
  entrada *Prueba sin WhatsApp* de la Plantilla, protegida con una clave propia de cada bot que nunca sale del
  servidor. No manda WhatsApp ni avisa al equipo; si deriva, la gestión sale como `FX-PRUEBA-…`.
- **Número de gestión**: cuando el bot deriva a un área con gestión, la registra en `bot_gestiones` con el prefijo
  del bot, le manda el número al cliente y lo incluye en el aviso al equipo. Dos bots no pueden compartir prefijo
  (HL, PCW, UC y EJ están reservados).

*Editar* cambia el Config y vuelve a publicar el workflow (no toca el resto de los nodos). *Eliminar* borra el
workflow y la instancia. Si algo falla al crear, se deshace lo que se llegó a crear.

Los bots creados con la fábrica anterior (workflow propio, sin menú ni áreas) siguen andando: *Editar*, *Probar*
y *Pasar a producción* reconocen cuál es cuál.

Necesita en el `.env`: `N8N_API_KEY` (con `cargar-n8n-key.sh`), `N8N_CRED_POSTGRES_ID` y `N8N_CRED_GEMINI_ID`.
Opcional: `N8N_CRED_EVOLUTION_ID` (si no, se usa la credencial de Evolution que ya tiene la Plantilla).

## Dashboard (Resumen) y gestiones

**Resumen** muestra, para 7 o 30 días:

- Lo de Evolution: si el WhatsApp está conectado, charlas, mensajes, hora pico y quién espera respuesta.
- Lo que registran los bots en su Postgres (solo lectura): respuestas del bot (`bot_log`), gestiones
  (`bot_gestiones`, HL-1001, PCW-1001...), gestiones por área, pendientes y demoradas (más de 24 h),
  y cuántas charlas se resolvieron sin pasar a una persona (charlas del bot sin gestión).
- Una frase en criollo con lo que hizo el bot, pensada para mostrársela al cliente, y el botón
  *Imprimir o guardar PDF* que arma una versión limpia para mandar.
- Solo para el administrador general: *Para mirar* (bots desconectados, gestiones demoradas y
  workflows de n8n que fallaron en las últimas 24 h; esto último necesita `N8N_API_KEY`).

**Gestiones** lista las consultas que los bots pasaron a una persona, con buscador y filtros, y deja
marcarlas como *abierta*, *en curso* o *resuelta*. El estado se guarda en el SQLite del CRM
(`gestion_estados`): el CRM nunca escribe en `bot_log` ni en `bot_gestiones`.

La base de los bots se toma de `BOTS_PG_URL` o, si no está, de `PAUSAS_PG_URL` (es la misma).
Cada cliente ve solo los bots de su empresa.

## Chat web

Los bots que también atienden en una página web (n8n Chat Trigger, por ejemplo Lara en herlam.com.ar) no pasan
por Evolution, así que sus charlas se leen del Postgres de los bots (`BOTS_PG_URL`):

- `web_contactos (bot, session_id, nombre, telefono, email, empresa, localidad, primer_mensaje, mensajes, creado, actualizado)`:
  la escribe el workflow de n8n en cada mensaje. El bot le pide los datos a la persona y los anota con
  `[[DATOS|nombre=...|telefono=...|email=...|empresa=...|localidad=...]]`, que el workflow saca antes de responder.
- `<clave>_web_memory`: el historial de la memoria del agente.

La columna `bots.chat_web` dice la clave (ej. `lara`). A la web no se le puede contestar después, así que desde la
ficha de cada charla se le escribe a la persona:

- **Por WhatsApp**, desde el número del bot (Evolution). El teléfono que escribió se pasa a formato WhatsApp
  (`src/telefonos.js`, pensado para Argentina) y se puede corregir antes de mandar. El bot queda en pausa en esa
  charla (`PAUSA_AUTO_MINUTOS`) y la conversación sigue en **Charlas**.
- **Por correo**, con el programa de mail de quien usa el panel (link `mailto:` con el saludo armado).

Lo que se le escribió queda anotado en `web_contactados` (SQLite del panel). También se descarga la lista de
contactos en CSV.

## Clientes: ficha del cliente y copiloto

La pestaña **Clientes** junta a cada persona en una sola ficha: una persona por empresa, identificada por los
últimos 10 dígitos de su teléfono. Se arma con lo que ya existe, sin tocar los bots:

- las charlas de WhatsApp de los bots de la empresa (Evolution; en charlas `@lid` se usa el número real),
- las charlas del chat web donde la persona dejó su teléfono (`web_contactos`),
- las gestiones que el bot pasó a una persona (`bot_gestiones`), con su estado.

En la ficha el equipo carga nombre, correo, empresa o institución, localidad, **etapa** (consulta, presupuesto,
negociación, ganado, perdido), etiquetas y **notas internas**. Eso vive en el SQLite del panel (`contactos`,
`contacto_notas`). También se llega a la ficha desde **Charlas** y desde **Gestiones** (botón *Ficha del cliente*).

Por ahora la pestaña la ve solo el administrador general, para probarla con Mateo. Con `CLIENTES_PARA_TODOS=1`
la ven todos los usuarios (cada uno, los clientes de su empresa).

**Copiloto**: lee la historia de la persona con Gemini y devuelve un resumen, un termómetro (frío, tibio o caliente)
con el motivo y el próximo paso sugerido. Nunca le manda nada al cliente y no da probabilidades en número.

- Se analiza solo al abrir la ficha si hubo novedades y la charla quedó quieta 30 minutos; si no, con *Analizar ahora*.
- Si nada cambió desde el último análisis, devuelve el guardado (`contacto_ia`) sin volver a llamar a Gemini.
- Tope por empresa y por mes (`COPILOTO_TOPE_MES`, 500 por defecto), contado en `copiloto_uso`.
- Necesita `GEMINI_API_KEY` en el `.env` (clave de Google AI Studio). Sin clave, el copiloto queda apagado y la ficha
  anda igual. Modelo: `COPILOTO_MODELO` (por defecto `gemini-3.5-flash-lite`).

## Embudo

La pestaña **Embudo** (la ve quien ve Clientes) muestra los negocios de una empresa en cinco columnas: consulta,
presupuesto, negociación, ganado y perdido. Arriba, los contadores: negocios en curso y plata en juego, ganados y
perdidos de los últimos 30 días (con el motivo más común) y cuántos se ganaron de los que se cerraron.

- Las tarjetas se mueven arrastrándolas o con *Mover a…* (en el celu). Pasar a **ganado** pregunta el monto y pasar a
  **perdido** pide el motivo (precio, dejó de contestar, eligió a otro, no tenemos lo que busca, no era una venta u
  otro, con una línea). Al salir de perdido el motivo se borra.
- Ganado y perdido muestran los últimos 30 días; los anteriores se ven con un botón.
- **Para clasificar**: los que charlaron en los últimos 30 días y no tienen etapa, primero los que la IA ya miró.
- El copiloto ahora también **sugiere la etapa** con el motivo. Se muestra en la ficha y en el embudo solo si es
  distinta de la cargada, y nunca se aplica sola: *Pasar* la confirma y *No, gracias* la descarta hasta el próximo análisis.
- Cada cambio de etapa queda en `contacto_etapas` (de, a, monto, quién y cuándo). El monto (pesos, sin centavos),
  el motivo y desde cuándo está en la etapa viven en `contactos`. Los contadores salen solo del SQLite del panel.
- Como cambió lo que se le pide al modelo, los análisis guardados aparecen "con novedades" y se rehacen la próxima vez
  que se abre cada ficha (respetando el tope del mes).

## Seguimientos, alertas y parte diario

- **Seguimientos**: en la ficha de cada cliente se cargan tareas con fecha y hora ("llamarlo el jueves por el presupuesto"),
  para alguien del equipo o para cualquiera. Se marcan hechas, se posponen (1 hora, mañana, 3 días, una semana) o se borran.
  El botón **Agendar este paso** del copiloto copia su próximo paso sugerido al formulario. Las tarjetas del embudo y la lista
  de Clientes muestran el próximo seguimiento de cada uno.
- **Agenda** (pestaña, la ve quien ve Clientes): vencidos, para hoy, próximos 7 días y clientes calientes que esperan respuesta.
  La pestaña muestra cuántos seguimientos vencidos tenés (tuyos o sin asignar).
- **Aviso push** cuando vence un seguimiento: a quien lo tiene asignado, o a toda la empresa si no tiene a nadie.
- **Cliente caliente sin respuesta**: si la IA lo marcó caliente (o está en negociación) y escribió por WhatsApp hace más de
  X horas sin que nadie le conteste, o tiene una gestión abierta que nadie tomó, sale un aviso push a la empresa, una vez por
  espera, de 8 a 22 hs (`ALERTAS_DESDE` / `ALERTAS_HASTA`). Las horas se eligen en Administrar (por defecto 2).
  El termómetro es el del último análisis del copiloto: un cliente que nunca se analizó solo cuenta si está en negociación.
- **Parte diario por WhatsApp** (Administrar, solo el administrador general): una vez por día, a la hora elegida, manda al
  número cargado un resumen de cada empresa (vencidos, para hoy, calientes esperando, gestiones sin resolver y embudo) desde el
  WhatsApp del bot que se elija. Arranca apagado. Si falla, reintenta cada 30 minutos ese día.

Se guarda en el SQLite del panel (migración 13: `seguimientos` y `alertas_calientes`; los ajustes van en `ajustes`).
`SEGUIMIENTOS=0` apaga los avisos y el parte sin tocar nada más. `PANEL_URL` es la dirección que va en el parte.

## Reconectar el WhatsApp de un bot

En **Administrar → Conexión de WhatsApp** se ve el estado de cada bot (también Lara y Mateo, que no son de la
fábrica). Si uno se desvinculó, *Reconectar* ofrece dos formas: el **QR** o un **código de vinculación** que se
pide con el número de la propia instancia (`GET /instance/connect/<instancia>?number=...`; uno por minuto).
Lo ven el administrador general y el administrador de la empresa dueña del bot. Nunca desconecta, borra ni
recrea la instancia, y si el WhatsApp está conectado no genera nada.

## Números del equipo

En **Administrar → Números del equipo** cada administrador carga los WhatsApp del dueño, empleados y de prueba
de su empresa (el administrador general puede cargar uno que valga para todas). Esas charlas, y las de los
números de los propios bots (que se leen solos de Evolution), no aparecen en Clientes y el copiloto no las
analiza. También desde la consola: `node src/cli.js equipo-agregar NUMERO "NOMBRE" [EMPRESA]`.

El copiloto trata siempre al contacto como una persona: no dice que es un bot salvo evidencia clara, y con
menos de 3 mensajes del cliente el panel saca cualquier oración que lo afirme.

## Gasto de IA por bot

La pestaña **Gasto IA** (solo el administrador general) muestra, mes por mes, cuánto Gemini gasta cada bot y el panel:
lo gastado, la proyección a fin de mes, el tope, las llamadas a la IA, el costo por llamada y, si se carga lo que paga el
cliente, qué parte se come la IA. Abajo, el detalle por modelo y por día.

- **De dónde salen los tokens**: cada 15 minutos el panel lee de la API de n8n (`N8N_API_KEY`) las ejecuciones nuevas de
  los workflows de cada bot (el propio, `bots.workflow_id`, más los que se le sumen, por ejemplo el del chat web) y suma
  los tokens que n8n anota en cada llamada al modelo. Gemini no le informa el uso real a n8n, así que la mayoría son la
  estimación de n8n (`tokenUsageEstimate`); los nodos HTTP que llaman a Gemini directo (como *Leer con Gemini*) traen el uso
  real (`usageMetadata`). No toca los workflows. La primera vez arranca desde el 1 del mes (n8n guarda unos 14 días).
- **Panel**: el copiloto, el resumen semanal y el informe del mes anotan el uso real de cada respuesta de Gemini.
- **Precios** en dólares por millón de tokens, precargados de la página oficial (https://aistudio.google.com/docs/pricing,
  leída el 25/12/2026) y editables en *Ajustes → Precios*, con fecha "desde" para los que cambian. La plata se calcula al
  mostrar, así un cambio de precio corrige todo el mes. Un modelo sin precio aparece marcado.
- **Clave paga o gratis** por bot (y para el panel): con clave gratis el gasto es 0 y se muestra cuánto costaría.
- **Tope** por bot (USD 15 si no se carga; vacío = sin tope). Si un bot va camino a pasarlo (desde el día 3) o lo pasa,
  sale **un aviso por mes de cada tipo**: push a los administradores generales y WhatsApp al número cargado en *Ajustes →
  Aviso*, desde el bot elegido. Si no sale por ningún lado, reintenta a la media hora.
- Tablas (migración 15): `ia_uso` (cada llamada), `ia_flujos` (workflows extra de cada bot) e `ia_cursor` (hasta dónde se
  leyó cada workflow). Los ajustes van en `ajustes` (`ia_config`, `ia_avisos`). `GASTO_IA=0` apaga la lectura y los avisos.
- Consola: `node src/cli.js ia-lista`, `ia-flujo WF INSTANCIA "nombre"`, `ia-bot INSTANCIA tope=15 cobro=30 paga|gratis`,
  `ia-panel paga|gratis`, `ia-aviso NUMERO INSTANCIA` y `ia-leer` (lee ya de n8n).
