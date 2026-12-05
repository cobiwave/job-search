# job-radar

Agente personal que busca ofertas de **Senior Frontend Engineer** 100% remotas elegibles desde
Argentina, las puntúa contra tu perfil y avisa por Telegram de las mejores.

**Principio:** el código hace el fetching determinístico (APIs públicas de ATS, RSS, Gmail).
El LLM **solo puntúa**, y solo ve jobs que pasaron antes un filtro de reglas que no cuesta nada.

```
fuentes ──► dedup (SQLite) ──► reglas (gratis) ──► LLM mini ──► Telegram
             new        rejected | queued        scored        notified
```

## Estado

| Paso | Contenido | Estado |
|---|---|---|
| 1 | Estructura, tipo `Job`, DB, Greenhouse, `--dry-run` | ✅ |
| 2 | Lever, Ashby, RemoteOK, WWR, HN, Get on Board | ✅ |
| 3 | Scoring por reglas | ✅ |
| 4 | Scoring OpenAI + control de costo, `npm run top` | ✅ |
| 5 | Telegram | ✅ |
| 6 | Gmail (alertas de LinkedIn / Indeed / Wellfound) | ⏳ |

## Requisitos
- Node 20+ (probado con 22).

## Setup

```bash
npm install
cp .env.example .env
cp profile.example.md profile.md   # completalo (lo usa el LLM en el paso 4)
npm run scan -- --dry-run          # la primera corrida crea la DB en ./data
```

Para el scoring con LLM (paso 4): completá `OPENAI_API_KEY` en `.env` y tu `profile.md`.

### Telegram (paso 5)

1. En Telegram, abrí **@BotFather** → `/newbot` → elegí nombre y username (termina en `bot`).
2. Copiá el token a `.env`: `TELEGRAM_BOT_TOKEN=...`
3. Abrí el chat con tu bot y mandale cualquier mensaje.
4. `npm run telegram:setup -- --write`: muestra el bot, encuentra tu chat y guarda `TELEGRAM_CHAT_ID` en `.env`
   (sin `--write` solo lo imprime para copiarlo).
5. `npm run telegram:setup -- --test`: manda un mensaje de prueba.

Desde ahí, cada `npm run scan` manda los jobs con `finalScore ≥ NOTIFY_MIN_SCORE` que todavía no se
notificaron (hasta `MAX_NOTIFICATIONS` por corrida) y al final un resumen de la corrida, **siempre**,
aunque no haya novedades: así sabés que el cron corre. Sin token o chat id, el scan avisa y sigue.

<!-- Gmail se agrega en el paso 6. -->

## Uso

| Comando | Qué hace |
|---|---|
| `npm run scan` | Corrida completa: fetch + dedup + reglas + LLM (hasta `MAX_LLM_JOBS` de la cola) |
| `npm run scan -- --score-only` | Solo puntúa la cola con el LLM, sin buscar jobs nuevos |
| `npm run scan -- --llm-limit=5` | Cambia el tope de jobs a puntuar en esta corrida (sirve para probar barato) |
| `npm run top` | Mejores jobs según el LLM (`-- --details` con pros/contras, `--min=75`, `--days=7`, `--n=30`) |
| `npm run scan -- --dry-run` | Fetch + dedup + reglas, sin LLM. Imprime el embudo por fuente y los mensajes de Telegram que mandaría (sin mandarlos) |
| `npm run notify` | Manda los pendientes con ★ sin correr el scan (`-- --limit=5`, `--dry-run` para verlos en consola) |
| `npm run notify -- --mark-seen` | Marca todos los pendientes como vistos, sin mandarlos |
| `npm run telegram:setup` | Encuentra tu `TELEGRAM_CHAT_ID` (`-- --write` lo guarda en `.env`, `-- --test` manda un mensaje de prueba) |
| `npm run scan -- --rerun-rules` | Re-evalúa las reglas sobre los jobs guardados (sin fetch), para ajustar `rules.json` |
| `npm run rules:sample` | 10 jobs que pasan y 10 descartados al azar, con su motivo (`-- --rule=us_only`, `--source=hn`, `--n=20`, `--all`) |
| `npm run scan -- --source=greenhouse` | Solo una fuente (acepta varias separadas por coma) |
| `npm run verify:companies` | Verifica que cada slug de `companies.json` responda (y cuántos jobs remotos y de frontend tiene) |
| `npm test` | Tests de parsers, dedup, reglas, LLM y notificaciones |
| `npm run typecheck` | Chequeo de tipos |

El dry-run **sí guarda** los jobs en la DB: por eso una segunda corrida muestra 0 nuevos, y los
jobs quedan en la cola para cuando habilites el LLM.

## Configuración

- `.env`: secretos y límites (ver `.env.example`).
- `config/companies.json`: empresas por ATS, con la forma `{ name, ats: "greenhouse"|"lever"|"ashby", slug, country, enabled? }`.
  El slug es el que aparece en la URL del board, por ejemplo `boards.greenhouse.io/<slug>`.
- `config/rules.json`: filtro por reglas (paso 3). Match de título (frontend, o genérico + React en la descripción vía `titleMatch.generic`), descartes duros (gana el primero, en orden), reglas de puntaje con `weight` y `threshold`. Cada regla tiene `when` / `unless` con regex por campo (`title`, `location`, `description`, `company`, `companyCountry`) y filtros opcionales `remote`, `sources` y `excludeSources`. Después de editarlo: `npm run scan -- --rerun-rules` y `npm run rules:sample`.
- `config/llm.json`: largo máximo de descripción enviada, tokens de salida, concurrencia y ajustes del puntaje final (no elegible desde AR → tope 20, timezone mala −15, junior −25, mid −5).
- `config/pricing.json`: precio por modelo. Si `OPENAI_MODEL` no está ahí, el scoring no corre.
- `profile.md`: tu perfil, lo lee el LLM en cada job. Cuanto más concreto, mejor puntúa.

### Costo del LLM
- Solo se puntúan jobs que pasaron las reglas, hasta `MAX_LLM_JOBS` por corrida (los demás quedan en cola).
- `LLM_BUDGET_USD` es un tope **mensual**: antes de cada llamada se estima el costo y, si no entra, frena.
- Con `gpt-4.1-mini` cuesta ~US$0.001 por job (48 jobs ≈ US$0.05).
- `finalScore` = puntaje del LLM + ajustes determinísticos de `config/llm.json`. `NOTIFY_MIN_SCORE` (75, ★ en `top`) es el umbral de Telegram.

- `config/sources.json`: fuentes habilitadas (`false` = solo corre si la pedís con `--source`),
  concurrencia de los ATS y parámetros de cada fuente abierta.

### Fuentes

| `--source=` | Qué consulta | Notas |
|---|---|---|
| `greenhouse` / `lever` / `ashby` | API pública de cada board en `companies.json` | Un slug roto se loguea y no frena al resto |
| `remoteok` | `remoteok.com/api`: feed general + un feed por cada tag configurado | Los términos de RemoteOK piden linkear a remoteok.com (los links de los jobs ya apuntan ahí) |
| `wwr` | RSS de We Work Remotely (front-end y full-stack) | |
| `hn` | Hilo "Ask HN: Who is hiring?" más reciente, vía la API de Algolia | Un job por comentario de primer nivel. Empresa, rol y ubicación salen de la primera línea del comentario |
| `getonboard` | API pública `getonbrd.com/api/v0/search/jobs` con las queries configuradas | Foco LATAM. `remote_local` = remoto solo desde ciertos países |

Para agregar una empresa, buscá en qué ATS publica (la URL de su página de empleos dice
`boards.greenhouse.io/<slug>`, `jobs.lever.co/<slug>` o `jobs.ashbyhq.com/<slug>`), sumala a
`companies.json` y corré `npm run verify:companies`.

## Estructura

```
config/          companies, sources, rules, llm, pricing
src/cli/         entrypoints (scan, top, notify, telegram-setup, migrate, verify-companies, rules-sample)
src/sources/     un adapter por fuente → Job[] normalizado
src/pipeline/    run (orquestador), dedup, rules, funnel, llm, score-queue, notify
src/lib/         http, html, logger, openai, telegram
src/db/          schema Drizzle, cliente libsql, queries
tests/           tests con fixtures reales recortados
drizzle/         migraciones SQL
```

### DB
SQLite vía `@libsql/client`. Para pasar a Turso alcanza con apuntar
`DATABASE_URL=libsql://...` y `DATABASE_AUTH_TOKEN`, sin cambios de código. Las migraciones se
aplican solas en cada `scan`. Si cambiás `src/db/schema.ts`, corré `npm run db:generate`.
