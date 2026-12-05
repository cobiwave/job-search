# PROGRESS — job-radar

Bitácora del proyecto: qué está hecho, qué se decidió y por qué, y qué sigue.
Complementa al README (que explica cómo usarlo).

## Estado

| Paso | Contenido | Estado |
|---|---|---|
| 1 | Estructura, tipo `Job`, DB, Greenhouse, `--dry-run` | ✅ |
| 2 | Lever, Ashby, RemoteOK, WWR, HN, Get on Board | ✅ |
| 3 | Scoring por reglas | ⏳ propuesta abajo, esperando OK |
| 4 | Scoring OpenAI + control de costo, `npm run top` | ⏳ |
| 5 | Telegram | ⏳ |
| 6 | Gmail (alertas de LinkedIn / Indeed / Wellfound) | ⏳ |

Verificación actual: 30 tests OK, `npm run typecheck` limpio, dry-run completo sin errores.

---

## Paso 1 — Estructura + Greenhouse + dry-run

**Hecho**
- Node 22 + TypeScript (ESM/NodeNext, `strict`, `noUncheckedIndexedAccess`), ejecutado con `tsx` (sin build).
- `src/config/env.ts`: `.env` validado con Zod y con defaults. `src/config/load.ts`: `config/*.json` validado con Zod, con errores legibles (`z.prettifyError`).
- `src/domain/job.ts`: `JobSchema` + `inferRemote()` (remote | hybrid | onsite | unknown a partir del texto).
- DB: Drizzle + `@libsql/client`, migraciones en `drizzle/`, aplicadas solas en cada `scan`.
  - Tablas: `jobs`, `llm_scores`, `notifications`, `runs`, `gmail_processed`.
  - `jobs.status`: `new → rejected | queued → scored → notified`.
  - `jobs.user_status` (applied / discarded / saved) ya existe para el futuro dashboard.
- `src/lib/http.ts`: fetch con timeout de 20s, 2 reintentos con backoff (solo 5xx y 429) y un User-Agent genérico, sin datos personales.
- Dedup (`src/pipeline/dedup.ts` + `src/db/repo.ts`): URL normalizada (sin `utm_*`, `ref`, `trk*`, `gh_src`, `lever-source`, etc.) y, como fallback, `empresa|título` normalizado.
- Adapter de Greenhouse + `createAtsSource` genérico: cada empresa está aislada en su try/catch.
- CLI `npm run scan [--dry-run] [--source=a,b]`. Cada corrida queda registrada en `runs` con stats por fuente.

**Decisiones**
- **libsql en vez de better-sqlite3**: para migrar a Turso (fase futura con GitHub Actions) alcanza con cambiar `DATABASE_URL`.
- **El dry-run guarda los jobs en la DB.** Así se prueba el dedup (la segunda corrida da 0 nuevos) y los jobs quedan en cola para cuando se active el LLM. Dry-run significa sin LLM y sin Telegram, no sin DB.
- **Pipeline por estados.** Cada etapa procesa los jobs que están en su estado de entrada, así la cola sobrevive al tope `MAX_LLM_JOBS` entre corridas.
- **El fallback `empresa|título` solo deduplica entre fuentes distintas.** Una misma fuente publica el mismo título en varias ciudades con IDs distintos, y esos son avisos legítimos. Los IDs y URLs repetidos sí se deduplican siempre.
- La clave `empresa|título` normaliza `sr→senior`, `jr→junior` y `front-end→frontend`, y saca los sufijos societarios (Inc, LLC, SA…). Conserva el seniority y el texto entre paréntesis, porque "Senior" y "Staff" son roles distintos.
- Se guardan también los jobs rechazados, así no se re-evalúan en cada corrida.
- No hay commits de git todavía (no se pidieron).

---

## Paso 2 — Resto de ATS + APIs abiertas

**Hecho**

| Fuente | Cómo | Fetched (1ª corrida) | Nuevos |
|---|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true` | 2497 | 1653* |
| Lever | `api.lever.co/v0/postings/<slug>?mode=json` | 131 | 131 |
| Ashby | `api.ashbyhq.com/posting-api/job-board/<slug>` | 593 | 593 |
| RemoteOK | `remoteok.com/api` + `?tag=react,javascript,typescript` | 115 | 102 |
| WWR | RSS front-end + full-stack | 422 | 389 |
| HN | Algolia: último hilo de `whoishiring` + comentarios de primer nivel | 157 | 157 |
| Get on Board | `getonbrd.com/api/v0/search/jobs` (JSON:API, queries frontend/react/front-end, máx 2 páginas) | 123 | 123 |

\* La DB ya tenía jobs de Greenhouse del paso 1.

- Total: 3148 jobs nuevos en ~15s. La segunda corrida da 0 nuevos en todas las fuentes.
- `npm run verify:companies`: prueba cada slug y muestra ok, cantidad de jobs, remotos y frontend. Sale con código 1 si algún slug falla.
- Tests con fixtures reales recortados para las 7 fuentes, más dedup.

**Decisiones por fuente**
- **Lever**: la modalidad sale de `workplaceType`, con `inferRemote` como fallback. La descripción une `description`, `lists` y `additional`, porque los requisitos suelen estar en `lists`.
- **Ashby**: se omiten los avisos con `isListed: false`. La ubicación incluye las secundarias.
- **RemoteOK**: el primer elemento de la API es un aviso legal y se ignora. El feed general trae solo ~100 avisos, por eso se suman los feeds por tag. Sus términos piden linkear a remoteok.com, y los links de los jobs ya apuntan ahí.
- **WWR**: el título viene como `"Empresa: Título"` y se separa con `splitWwrTitle`.
- **HN**: no hay campos estructurados. Se parsea la primera línea del comentario (`Empresa | Rol | Ubicación | …`).
  - El rol se detecta por regex. Si no aparece, el título queda como **"Multiple roles"**.
  - Esto importa para el paso 3: el match de título en HN tiene que mirar también el cuerpo.
- **Get on Board**: la modalidad se mapea así:
  - `fully_remote` → remote
  - `remote_local` → remote, con la ubicación marcada "remote (local only)", que significa solo desde ciertos países
  - `hybrid` → hybrid
  - `no_remote` / `temporarily_remote` → onsite

**companies.json: 30 empresas verificadas**
Se pedían unas 20. Quedaron 30 porque varias LATAM y de Canadá aportan pocos avisos cada una.

- **Greenhouse**: Vercel, GitLab, Grafana Labs, Twilio, Elastic, Stripe, Brex, Coinbase, Turing, Hootsuite (CA), Wizeline (MX), Clara (MX), VTEX (BR), Wellhub/Gympass (BR).
- **Lever**: Toptal, Despegar (AR), Kavak (MX), Fintual (CL).
- **Ashby**: Truelogic, Supabase, PostHog, Webflow, Mural, Hopper (CA), 1Password (CA), Wealthsimple (CA), Cohere (CA), Nubank (BR), Addi (CO), Kueski (MX).

**Slugs que no funcionaron**
Se probaron más de 100 slugs. Los que dan 0 avisos o error en ese ATS:
- **Lever (0 avisos)**: mercadolibre, globant, uala, rappi, bitso, belvo, kushki, pomelo, lemon, nuvemshop/tiendanube, satellogic, workana, platzi, patagonian, ensolvers, sophilabs, arionkoder, avenuecode, encora, gorillalogic, distillery, jobsity, nearsure, scalablepath, howdy, loka, clevertech, x-team, 10up, zapier, shopify, netflix, plaid, close, welcome.
  - También truelogic, mural, nubank y wizeline, que sí funcionan pero en otro ATS.
- **Lever (error)**: jobgether.
- **Ashby (error)**: uala, rappi, bitso, kushki, pomelo, lemon, ontop, remote, sourcegraph, buildkite, calcom.
- **Ashby (0 avisos)**: deel, launchdarkly, mercury, vercel. Vercel funciona en Greenhouse.

Conclusión: gran parte de las empresas argentinas y LATAM (Mercado Libre, Ualá, Globant, BairesDev, Rappi, Bitso…) no publican en estos ATS públicos o usan otro (Workday, SmartRecruiters, sitio propio). Esas van a llegar por Get on Board y por las alertas de LinkedIn, Indeed y Wellfound en Gmail (paso 6).

**Bug corregido: entidades HTML de HN**
- **Síntoma**: el texto de HN tenía entidades numéricas sin decodificar, por ejemplo `CA &#x2F; NYC` o `Hybrid&#x2F;Remote`.
- **Causa**: `decodeEntities` (`src/lib/html.ts`) solo manejaba las entidades con nombre.
- **Fix**: decodifica `&#xHH;` y `&#DD;` con `String.fromCodePoint`, y procesa `&amp;` **al final** para no decodificar dos veces (`&amp;lt;` → `&lt;` y no `<`).
- Se agregó un test, y se borró y re-escaneó la DB local: quedan 0 filas con `&#x`.

**Observaciones de los datos (insumo para el paso 3)**

| Fuente | remote | hybrid | onsite | unknown |
|---|---|---|---|---|
| greenhouse | 868 | 243 | — | **1386** |
| ashby | 417 | 136 | 17 | 23 |
| lever | 28 | 81 | 22 | — |
| getonboard | 50 | 63 | 10 | — |
| hn | 77 | 32 | 40 | 8 |
| remoteok | 102 | — | — | — |
| wwr | 389 | — | — | — |

- De ~3150 jobs, solo unos cientos son de frontend. Las reglas tienen que recortar fuerte: el objetivo es que al LLM lleguen ~10–30 por corrida.
- Greenhouse tiene muchos `unknown`, porque la ubicación es solo una ciudad ("New York") sin decir si es remoto.

---

## Paso 3 — Propuesta (pendiente de OK)

**Archivos**: `config/rules.json` (todo configurable) y `src/pipeline/rules.ts`, una función pura
`(job, rules) => { score, passed, reasons[], discardReason }`.

**Orden de evaluación**
1. **Descartes duros** (regex sobre título, ubicación y descripción):
   - junior, intern/trainee
   - onsite, hybrid
   - "US only" / "must reside in the US" / "US citizens"
   - "EMEA only" / "Europe only"
   - Se rechaza con un `discardReason` legible.
2. **Match de título obligatorio**: frontend | front-end | react | ui engineer | web engineer (+ variantes).
   - En HN, si el título es "Multiple roles", el match se busca en la primera línea y el cuerpo del post.
3. **Puntos** (con pesos en `rules.json`):
   - Seniority: senior / staff / lead.
   - Stack: React, TypeScript, Next.js, etc.
   - Señales de ubicación: LATAM, Americas, Argentina, worldwide, anywhere.
   - EOR/contractor: Deel, Remote.com, Ontop, "contractor".
   - Zona horaria compatible: EST/ET overlap, "Americas timezones".
   - Empresa de AR/LATAM/USA/Canadá.
4. **Umbral**: si `score ≥ threshold`, el job pasa a `queued`; si no, a `rejected`.

**Criterios específicos**
- **Modalidad `unknown`**: no se descarta, pero solo pasa si la ubicación o la descripción mencionan remoto, LATAM o Americas. Esto filtra el grueso de los 1386 de Greenhouse sin perder los remotos mal etiquetados.
- **`remote_local` de Get on Board**: pasa solo si la ubicación incluye Argentina o LATAM.
- **Jobs sin descripción** (alertas de email, paso 6): no se penalizan por falta de texto.

**CLI**
- El dry-run muestra cuántos pasaron, los top N con score y razones, y un conteo de motivos de descarte.
- Flag nuevo `--rerun-rules`: re-evalúa los jobs guardados (`new` / `rejected` / `queued`) con el `rules.json` actual, para ajustar pesos sin volver a fetchear.

**Tests**: casos US only, EMEA only, hybrid, onsite, junior, LATAM remoto, contractor via EOR, HN "Multiple roles", `unknown` con y sin señal remota, y GoB `remote_local`.

---

## Fases futuras (no implementar, solo no bloquear)
- **GitHub Actions cron + Turso**: libsql ya lo soporta, solo hay que cambiar `DATABASE_URL`. `runScan()` es importable sin la CLI.
- **Dashboard Next.js**: `jobs.user_status` y `llm_scores` ya están en el schema.
- **Outreach agéntico**: `llm_scores` está separada y lista para ampliarse.
