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
| 3 | Scoring por reglas | ⏳ |
| 4 | Scoring OpenAI + control de costo, `npm run top` | ⏳ |
| 5 | Telegram | ⏳ |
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

<!-- Los pasos de OpenAI, Telegram y Gmail se agregan a medida que se implementan. -->

## Uso

| Comando | Qué hace |
|---|---|
| `npm run scan` | Corrida completa |
| `npm run scan -- --dry-run` | Fetch + dedup (+ reglas cuando estén), sin LLM ni Telegram |
| `npm run scan -- --source=greenhouse` | Solo una fuente (acepta varias separadas por coma) |
| `npm run verify:companies` | Verifica que cada slug de `companies.json` responda (y cuántos jobs remotos y de frontend tiene) |
| `npm test` | Tests de parsers y dedup con fixtures |
| `npm run typecheck` | Chequeo de tipos |

El dry-run **sí guarda** los jobs en la DB: por eso una segunda corrida muestra 0 nuevos, y los
jobs quedan en la cola para cuando habilites el LLM.

## Configuración

- `.env`: secretos y límites (ver `.env.example`).
- `config/companies.json`: empresas por ATS, con la forma `{ name, ats: "greenhouse"|"lever"|"ashby", slug, country, enabled? }`.
  El slug es el que aparece en la URL del board, por ejemplo `boards.greenhouse.io/<slug>`.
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
config/          companies, sources (después también rules y pricing)
src/cli/         entrypoints (scan, migrate)
src/sources/     un adapter por fuente → Job[] normalizado
src/pipeline/    run (orquestador), dedup, (rules, llm, notify)
src/db/          schema Drizzle, cliente libsql, queries
tests/           tests con fixtures reales recortados
drizzle/         migraciones SQL
```

### DB
SQLite vía `@libsql/client`. Para pasar a Turso alcanza con apuntar
`DATABASE_URL=libsql://...` y `DATABASE_AUTH_TOKEN`, sin cambios de código. Las migraciones se
aplican solas en cada `scan`. Si cambiás `src/db/schema.ts`, corré `npm run db:generate`.
