# PROGRESS — job-radar

Bitácora del proyecto: qué está hecho, qué se decidió y por qué, y qué sigue.
Complementa al README (que explica cómo usarlo).

## Estado

| Paso | Contenido | Estado |
|---|---|---|
| 1 | Estructura, tipo `Job`, DB, Greenhouse, `--dry-run` | ✅ |
| 2 | Lever, Ashby, RemoteOK, WWR, HN, Get on Board | ✅ |
| 3 | Scoring por reglas | ✅ |
| 4 | Scoring OpenAI + control de costo, `npm run top` | ✅ |
| 5 | Telegram | ✅ |
| 6 | Gmail (alertas de LinkedIn / Indeed / Wellfound) | ⏳ |

Verificación actual: 88 tests OK, `npm run typecheck` limpio, scoring real de 44 jobs sin errores.

**Estado de la DB local (2026-12-05):** 3.992 jobs: 15 en `notified` (5 enviados por Telegram + 10 marcados como vistos), 29 en `scored` (< 75), 0 en `queued` y el resto en `rejected`. Gasto de LLM en diciembre: US$0.16 de US$5.

No hay `CLAUDE.md` en el repo: el contexto del proyecto vive en este archivo y en el README. No hay commits desde el de los pasos 1 y 2 (no se pidieron).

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

## Paso 3 — Scoring por reglas

**Hecho**
- `config/rules.json`: todo configurable (patrones, pesos, descartes duros, umbral). Se valida con Zod al arrancar (regex inválida o id repetido → error legible, antes de fetchear).
- `src/pipeline/rules.ts`: función pura `evaluateJob(job, rules) → { score, passed, reasons, discardRule, discardReason }`.
- Orden: **match de título (frontend, o genérico + React en la descripción) → descartes duros (en el orden del JSON, gana el primero) → puntos → umbral**.
- Cada regla: `when` (patrones por campo: title, location, description, company, companyCountry) + filtros opcionales `remote`, `sources`, `excludeSources` y `unless`.
- DB (migración `0001_rules`): por job se guardan `rule_score`, `passed_rules`, `rule_reasons` (JSON, p. ej. `+2 senior: "Senior" (title)`), `discard_rule` (id), `discard_reason` (texto con lo que matcheó) y `rules_evaluated_at`. Status: `queued` si pasa, `rejected` si no.
- `runs.passed_rules` se completa en cada corrida.
- Reporte de embudo por fuente al final de cada `scan` (`src/pipeline/funnel.ts`) + top 15 que pasan con sus razones.
- `npm run scan -- --rerun-rules`: re-evalúa `new` / `rejected` / `queued` sin fetchear. No toca `scored` / `notified`.
- `npm run rules:sample [-- --n=10 --rule=<id> --source=<s> --all]`: 10 que pasan + 10 descartados al azar con su motivo. Por defecto excluye `title_mismatch` de la muestra (son el 97% y casi siempre obvios).

**Reglas actuales**

Descartes duros: `title_mismatch`, `junior`, `not_ic` (manager/director), `onsite`, `hybrid` (salvo que la ubicación diga remote), `us_only`, `region_only`, `gob_remote_local`, `unknown_no_remote`.

Puntos (umbral **6**):

| Regla | Peso | Regla | Peso |
|---|---|---|---|
| title_frontend (incluye full-stack) | +3 | contractor_eor | +1 |
| location_latam (LATAM / Argentina) | +3 | timezone | +1 |
| senior / staff / lead | +2 | company_country | +1 |
| react | +2 | gob_fully_remote | +2 |
| location_global (Americas / worldwide / anywhere / AMER) | +2 | mid_level | −1 |
| typescript, nextjs | +1 c/u | backend_leaning, mobile, other_stack | −2 |
| title_non_frontend_area | −3 | location_restricted (US/EU/… sin LATAM) | −3 |
| location_other_latam_country (remoto atado a MX/BR/CO/…) | −3 | | |

**Decisiones**
- **Modalidad `unknown`**: no se descarta, pero solo pasa si la ubicación o la descripción mencionan remote / LATAM / Latin America / Argentina / Americas / worldwide / anywhere.
- **HN**: en las fuentes de `titleMatch.headerSources` (hoy solo `hn`), el campo `title` incluye la primera línea del post. `junior`, `not_ic`, `mobile` y `title_non_frontend_area` no aplican a HN, porque un post lista varios roles.
- **"US only" en la descripción solo cuenta con contexto de contratación** ("role / hiring / candidates … US only", "must reside in the US", ciudadanía, clearance). Motivo: Upstart lista "(US only)" en sus beneficios, y eso descartaba un aviso "Anywhere in the World".
- **`not_ic` solo con tipos de manager explícitos.** Motivo: "Frontend Engineer, Ads Campaign Manager" (Reddit) es un rol IC.
- **`\b` Unicode**: en JS `\b` es ASCII, así que en "**Está**" había un límite después de "Est" y matcheaba la zona horaria EST. `toRegex()` reemplaza `\b` por un límite Unicode y compila con flag `u`.
- **Get on Board `fully_remote` +2**: la bolsa es LATAM y "fully remote" no restringe país. Sin esto, Zaelot o Smith (React senior, remoto) quedaban bajo el umbral.
- **Remoto atado a otro país de LATAM −3**: Truelogic publica el mismo puesto como "Mexico/Remote", "Brazil/Remote", etc. Esas variantes no son elegibles desde Argentina; la versión "LATAM" sí pasa.

**Gate genérico (`titleMatch.generic`, activado con OK del usuario)**
- Los títulos genéricos ("Senior Software Engineer", "Staff Engineer", "Full-Stack", "Product Engineer", "Desarrollador", "Ingeniero de Software") pasan el match de título si la descripción menciona React (no React Native).
- No suman el +3 de `title_frontend` (excepto Full-Stack / Fullstack / Full Stack, que sí lo suman desde 2026-12-15), así que necesitan señales de seniority y ubicación para llegar al umbral. Queda registrado como `+0 generic_title` en `rule_reasons`.
- El ruido de backend lo frena `title_non_frontend_area` (−3). Ejemplo: Customer.io "Senior SWE, Backend" queda bajo el umbral.
- Recupera los mejores matches de la base: Mural ×4 (**Argentina Remote**), Wagmo LATAM, Hispanos Comunidad LATAM, MetaMask, Mercury Full-Stack.
- Se desactiva con `"enabled": false`.

**Embudo con los datos actuales** (3.992 jobs guardados, `--rerun-rules`, umbral 6)

```
etapa                ashby  getonboard  greenhouse   hn  lever  remoteok  wwr  TOTAL
total                  593         123        2497  157    131       102  389   3992
− title_mismatch       574          29        2420  132    129        96  354   3734
− junior                 ·           3           1    ·      ·         ·    ·      4
− not_ic                 ·           ·           5    ·      ·         ·    ·      5
− onsite                 ·           4           ·    5      ·         ·    ·      9
− hybrid                 2          52           7    5      2         ·    ·     68
− us_only                ·           ·          11    6      ·         ·    5     22
− region_only            1           ·           3    4      ·         ·    4     12
− gob_remote_local       ·          13           ·    ·      ·         ·    ·     13
− unknown_no_remote      ·           ·          24    ·      ·         ·    ·     24
− below_threshold        8           7          20    5      ·         4    9     53
= pasan al LLM           8          15           6    0      0         2   17     48
```

De los 48 que pasan, 25 entraron por el gate genérico.

**Volumen vs. objetivo (~10–30 por corrida)**
- El backlog completo deja **48 en `queued`**. Con `MAX_LLM_JOBS=30`, la cola se vacía en 2 corridas (la cola persiste entre corridas).
- Por corrida diaria, el volumen va a estar por debajo del objetivo: de lo publicado en los últimos 7 días pasan ~6. El cuello de botella son las fuentes, no el umbral.
- Simulación por umbral (`postedAt ≤ 7d` entre paréntesis):

| Umbral | Sin gate genérico | Con gate genérico |
|---|---|---|
| 5 | 32 (2) | 64 (9) |
| **6** | 23 (2) | **48 (6)** |
| 7 | 15 (2) | 33 (4) |

- El umbral queda en 6. Más volumen debería llegar con el paso 6 (alertas de LinkedIn / Indeed / Wellfound).

---

## Paso 4 — Scoring con OpenAI

**Hecho**
- `src/pipeline/llm.ts`: prompt, schema de salida (Structured Outputs, strict), costo, `finalScore`. El cliente se inyecta (`CompleteFn`), así los tests no llaman a la API.
- `src/lib/openai.ts`: adaptador del SDK `openai` (Chat Completions + `json_schema`). El SDK reintenta 429/5xx.
- `src/pipeline/score-queue.ts`: puntúa la cola `queued` (mayor puntaje de reglas primero), concurrencia 4.
  - Si un job falla, queda en `queued` para la próxima corrida.
  - Si el error es fatal (401, 403, 404, sin crédito), frena el scoring.
- Por job se guarda en `llm_scores`: score, finalScore, elegibilidad desde AR, tipo de contratación, timezone, seniority, pros, contras, resumen, tokens y costo. El job pasa a `scored`. `runs` registra tokens y costo de la corrida.
- CLI:
  - `npm run scan` (incluye el LLM; con `--dry-run` no lo llama)
  - `--score-only`: solo la cola, sin fetch
  - `--llm-limit=N`: tope de jobs para esta corrida
  - `npm run top [-- --details --min --days --n]`
- Config: `config/llm.json` (truncado de descripción, tokens de salida, concurrencia, ajustes) y `config/pricing.json`.
- `profile.md` se valida al arrancar: tiene que existir y no tener placeholders `<...>`. Los comentarios HTML del template no se envían.

**Control de costo**
- `MAX_LLM_JOBS` por corrida (30) y `LLM_BUDGET_USD` **mensual** (5), sumado desde `llm_scores` del mes.
- Antes de cada llamada se reserva un costo estimado conservador (~3.5 caracteres por token y salida al máximo). Si no entra en el presupuesto, frena.
- La descripción se trunca a 6.000 caracteres.
- Sin precio del modelo en `pricing.json` no corre.
- Instrucciones y perfil van primero en el prompt, para aprovechar el cache automático de OpenAI. Hoy ese prefijo tiene menos de 1.024 tokens, así que todavía no se cachea.

**finalScore** = score del LLM con ajustes determinísticos (`config/llm.json`): no elegible desde AR → tope 20, timezone `bad` −15, junior −25, mid −5.

**Decisiones**
- **Modelo por defecto: gpt-4.1-mini, no gpt-4o-mini.** Con los mismos 3 jobs, gpt-4o-mini leyó "a modern framework (React, Vue, Angular)" como "requiere Angular y Vue" y "mobile-first" como "apps móviles". Puso 70 a un Senior Front-end LATAM, incluso con instrucciones explícitas. gpt-4.1-mini lo leyó bien (90) por ~2.7× el costo (~US$0.001 por job).
- **Calibración del prompt** (iterada con jobs reales):
  - Juzgar por el foco principal y los requisitos, no por los nice-to-have.
  - Una lista de alternativas no son requisitos.
  - Un full-stack que **requiere** backend queda en 50–70.
  - La descripción manda sobre el campo Location.
  - Un salario por encima del rango es pro, no contra.
- **WWR etiqueta "Anywhere in the World" avisos que son solo de US.** Upstart ("live and work anywhere in the U.S") y Mercury ("Remote within Canada or United States") pasaban las reglas y el LLM los marcaba elegibles. Se sumaron esas frases a `us_only`, que es gratis y determinístico. Reddit ("Headquarters: Remote - United States" + salario solo US) sigue pasando: no dice "US only" explícitamente y el LLM lo marca elegible. Es un caso para revisar a mano.
- `top` muestra solo jobs en `scored` / `notified`: si una regla nueva rechaza un job ya puntuado, no aparece.

**Perfil (`profile.md`, no versionado)**
- Revisado con el usuario.
- Horario: preferido 9–18 ART, pero puede trabajar 13–22 ART si hace falta. Cualquier ventana dentro de 9–22 ART le sirve, así que cubre US East, Central y Pacific.
- "Qué NO quiero" dice ahora "trabajar fuera de 9:00–22:00 ART". Antes decía "horas de solapamiento", que el LLM podía leer como que no quería coincidir nunca con el equipo.
- Se re-puntuaron los 44 jobs después del cambio: 14 → 15 jobs con ≥75, cambios chicos (±5) en 16 de 44.
- En `.env` del usuario: `OPENAI_MODEL=gpt-4.1-mini`, `MAX_LLM_JOBS=30`, `LLM_BUDGET_USD=5`.

**Resultado con los datos actuales**
- 44 jobs puntuados con gpt-4.1-mini. 15 quedan en ≥75 (★, umbral de notificación).
- Gastado en desarrollo y pruebas: **US$0.16** (incluye re-puntuar varias veces para calibrar y después del cambio de perfil).
- Top: Truelogic Senior Front-end LATAM (90), Truelogic Full-Stack React/Next (95), Addi, Ritual, Mural ×3, MetaMask, Clara Staff, Smith, Lemon.io.
- Al fondo: Brex / VTEX (São Paulo / US, no elegibles) y full-stacks con backend pesado.

**Pendiente / ideas**
- Re-puntuar después de cambiar el prompt o el perfil: hoy se hace a mano (volver los jobs `scored` a `queued`). Si se vuelve frecuente, conviene un flag `--rescore`.

---

## Paso 5 — Telegram

**Hecho**
- `src/lib/telegram.ts`: cliente mínimo con `fetch` a la Bot API (`getMe`, `getUpdates`, `sendMessage` con `parse_mode: HTML` y sin preview de links). No suma dependencias.
  - Si Telegram responde 429, espera `retry_after` y reintenta una vez.
  - `isFatalTelegramError`: 401 (token), 403 (bot bloqueado) y 400 "chat not found" frenan el envío de la corrida.
  - El token va en la URL, así que no se incluye en ningún mensaje de error.
- `src/pipeline/notify.ts`:
  - `formatJobMessage()`: función pura con snapshot. Incluye score y ★, empresa, título con link, ubicación · AR ✔/✘/? · TZ ✔/~/✘ · seniority · contratación, resumen, pros (✅), contras (⚠️), fuente y antigüedad del aviso. Escapa HTML y recorta textos largos (siempre < 4.096 caracteres).
  - `formatRunSummary()`: resumen de la corrida (nuevos, pasan reglas, puntuados, notificados y pendientes, costo de la corrida y del mes, cola, fuentes con error).
  - `notifyQueue()`: inyectable (`SendFn`), igual que el LLM. Toma los jobs en `scored` con el último `finalScore ≥ NOTIFY_MIN_SCORE` sin fila en `notifications`, mejor primero. Los envía de a uno, con ~1,1 s entre mensajes. Si sale bien, guarda la fila con el `message_id` y pasa el job a `notified`. Si falla, el job queda en `scored` y se reintenta en la próxima corrida.
  - Tope `MAX_NOTIFICATIONS` (10) por corrida. Si queda alguno afuera, manda "+N más… ver `npm run top`".
  - `markAllSeen()`: marca el backlog como visto (fila con `telegram_message_id` NULL) sin mandarlo.
- `runScan` paso 5: notifica después del LLM. Paso 6: manda el resumen **siempre**. `runs.notified` se completa.
- `scan --dry-run`: imprime en consola los mensajes que mandaría y no manda ni marca nada. Sin token o chat id: warning y la corrida sigue.
- CLI:
  - `npm run telegram:setup`: valida el token (`getMe`), lista los chats de `getUpdates` e imprime `TELEGRAM_CHAT_ID`. `-- --write` lo guarda en `.env` y `-- --test` manda un mensaje de prueba.
  - `npm run notify [-- --limit=N --dry-run --mark-seen]`: notifica sin correr el scan.
- `.env`: nueva variable `MAX_NOTIFICATIONS=10`.
- Tests (`tests/notify.test.ts`, 14): formato (snapshot, escape HTML, valores desconocidos, largo máximo), resumen, umbral y orden, sin repetir, tope y "+N más", fallo que deja el job en `scored`, error fatal que frena, dry-run sin efectos, último puntaje del job y `markAllSeen`.

**Decisiones (con el usuario)**
- **Backlog**: de los 15 con ≥75 se mandan solo los 5 mejores (`npm run notify -- --limit=5`). Los otros 10 se marcan como vistos (`--mark-seen`) y se ven con `npm run top`.
- **Resumen en cada corrida, aunque no haya ★**: confirma que el cron corre. Si no hay novedades, dice "Sin novedades".
- **Umbral 75** (`NOTIFY_MIN_SCORE`), el mismo que la ★ de `npm run top`.
- `npm run notify` no manda el aviso "+N más" (`announceRemaining: false`), porque para el backlog sería engañoso. El scan sí lo manda.
- `scan --score-only` y `--rerun-rules` no notifican. Para eso está `npm run notify`.

**Setup hecho (2026-12-05)**
- Bot creado con @BotFather. `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID` (chat privado, obtenido con `telegram:setup -- --write`) están en el `.env` del usuario.
- Mensaje de prueba enviado y recibido.
- Backlog: se enviaron los 5 mejores (Truelogic Full-Stack React/Next 95, Mural Canvas Core 90, Truelogic Front-end Open Application 90, Reddit 90, Clara Staff 85). Los otros 10 (85–75) quedaron marcados como vistos.
- Revisar a mano: Truelogic "Open Application" es un aviso fijo (publicado hace 689 días) y Reddit es el caso de beneficios solo para EE.UU. (ver paso 4).
- La próxima corrida de `npm run scan` ya notifica solo jobs nuevos y manda el resumen.

---

## Fases futuras (no implementar, solo no bloquear)
- **GitHub Actions cron + Turso**: libsql ya lo soporta, solo hay que cambiar `DATABASE_URL`. `runScan()` es importable sin la CLI.
- **Dashboard Next.js**: `jobs.user_status` y `llm_scores` ya están en el schema.
- **Outreach agéntico**: `llm_scores` está separada y lista para ampliarse.
