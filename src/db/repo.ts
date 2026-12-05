import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { RuleResult } from '../pipeline/rules.js';
import type { Job } from '../domain/job.js';
import { companyTitleKey, normalizeUrl } from '../pipeline/dedup.js';
import type { Db } from './client.js';
import { jobs, llmScores, notifications, runs, type JobRow, type JobStatus, type NewJobRow, type SourceRunStats } from './schema.js';

const CHUNK = 400; // límite de variables por statement en SQLite

function chunks<T>(arr: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export function toRow(job: Job): NewJobRow {
  return {
    id: job.id,
    source: job.source,
    company: job.company,
    companyCountry: job.companyCountry ?? null,
    title: job.title,
    location: job.location,
    remote: job.remote,
    url: job.url,
    urlNormalized: normalizeUrl(job.url),
    companyTitleKey: companyTitleKey(job.company, job.title),
    description: job.description,
    postedAt: job.postedAt,
  };
}

/**
 * Devuelve solo los jobs que no están en la DB. Un job es duplicado si:
 *  - ya existe su id o su URL normalizada, o
 *  - ya existe un job con la misma empresa+título que vino de OTRA fuente.
 * (Dentro de una misma fuente, igual empresa+título con distinta URL suele ser el mismo
 * puesto publicado en varias ubicaciones, y nos interesa evaluar cada una.)
 * También deduplica dentro del mismo batch.
 */
export async function filterNewJobs(db: Db, batch: Job[]): Promise<NewJobRow[]> {
  const rows = batch.map(toRow);

  const existingIds = new Set<string>();
  const existingUrls = new Set<string>();
  const existingKeys = new Map<string, Set<string>>(); // key -> sources

  for (const part of chunks(rows)) {
    const byUrl = await db
      .select({ id: jobs.id, url: jobs.urlNormalized })
      .from(jobs)
      .where(inArray(jobs.urlNormalized, part.map((r) => r.urlNormalized)));
    byUrl.forEach((r) => existingUrls.add(r.url));

    const byId = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(inArray(jobs.id, part.map((r) => r.id)));
    byId.forEach((r) => existingIds.add(r.id));

    const byKey = await db
      .select({ key: jobs.companyTitleKey, source: jobs.source })
      .from(jobs)
      .where(inArray(jobs.companyTitleKey, part.map((r) => r.companyTitleKey)));
    byKey.forEach((r) => {
      if (!existingKeys.has(r.key)) existingKeys.set(r.key, new Set());
      existingKeys.get(r.key)!.add(r.source);
    });
  }

  const fresh: NewJobRow[] = [];
  for (const r of rows) {
    if (existingIds.has(r.id) || existingUrls.has(r.urlNormalized)) continue;
    const keySources = existingKeys.get(r.companyTitleKey);
    if (keySources && [...keySources].some((s) => s !== r.source)) continue;

    fresh.push(r);
    existingIds.add(r.id);
    existingUrls.add(r.urlNormalized);
    if (!existingKeys.has(r.companyTitleKey)) existingKeys.set(r.companyTitleKey, new Set());
    existingKeys.get(r.companyTitleKey)!.add(r.source);
  }
  return fresh;
}

export async function insertJobs(db: Db, rows: NewJobRow[]): Promise<void> {
  for (const part of chunks(rows, 50)) {
    await db.insert(jobs).values(part).onConflictDoNothing();
  }
}

export async function startRun(db: Db, dryRun: boolean): Promise<number> {
  const [row] = await db
    .insert(runs)
    .values({ startedAt: new Date(), dryRun })
    .returning({ id: runs.id });
  return row!.id;
}

export async function finishRun(
  db: Db,
  id: number,
  data: {
    sources: Record<string, SourceRunStats>;
    newJobs: number;
    passedRules: number;
    llmScored?: number;
    notified?: number;
    promptTokens?: number;
    completionTokens?: number;
    costUsd?: number;
  },
): Promise<void> {
  await db
    .update(runs)
    .set({ finishedAt: new Date(), ...data })
    .where(eq(runs.id, id));
}

export async function findJobsByStatus(db: Db, statuses: JobStatus[]): Promise<JobRow[]> {
  return db.select().from(jobs).where(inArray(jobs.status, statuses));
}

/** Persiste el resultado de las reglas y mueve el job a `queued` (pasa) o `rejected`. */
export async function saveRuleResults(db: Db, results: { id: string; result: RuleResult }[]): Promise<void> {
  const at = new Date();
  for (const part of chunks(results, 200)) {
    const stmts = part.map(({ id, result: r }) =>
      db
        .update(jobs)
        .set({
          status: r.passed ? 'queued' : 'rejected',
          ruleScore: r.score,
          passedRules: r.passed,
          ruleReasons: r.reasons,
          discardRule: r.discardRule,
          discardReason: r.discardReason,
          rulesEvaluatedAt: at,
        })
        .where(eq(jobs.id, id)),
    );
    const [first, ...rest] = stmts;
    if (first) await db.batch([first, ...rest]);
  }
}

/** Cola del LLM: los de mayor puntaje de reglas primero, y entre iguales los más nuevos. */
export async function findQueuedForLlm(db: Db, limit: number): Promise<JobRow[]> {
  return db
    .select()
    .from(jobs)
    .where(eq(jobs.status, 'queued'))
    .orderBy(desc(jobs.ruleScore), desc(jobs.firstSeenAt))
    .limit(limit);
}

export async function countByStatus(db: Db, status: JobStatus): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(jobs).where(eq(jobs.status, status));
  return row?.n ?? 0;
}

/** Gasto en LLM desde el día 1 del mes actual (hora local). */
export async function monthSpendUsd(db: Db, now = new Date()): Promise<number> {
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${llmScores.costUsd}), 0)` })
    .from(llmScores)
    .where(gte(llmScores.createdAt, start));
  return row?.total ?? 0;
}

export async function saveLlmScore(db: Db, row: typeof llmScores.$inferInsert): Promise<void> {
  await db.batch([
    db.insert(llmScores).values(row),
    db.update(jobs).set({ status: 'scored' }).where(and(eq(jobs.id, row.jobId), eq(jobs.status, 'queued'))),
  ]);
}

export interface TopRow {
  job: JobRow;
  score: typeof llmScores.$inferSelect;
}

/** Jobs puntuados, mejor primero. Si un job se puntuó más de una vez, toma el último puntaje. */
export async function topScored(
  db: Db,
  opts: { limit: number; sinceDays?: number; minScore?: number },
): Promise<TopRow[]> {
  const latest = latestScores(db);
  // Solo jobs que siguen puntuados: si una regla nueva los rechazó, su puntaje viejo no cuenta.
  const conds = [eq(llmScores.id, latest.maxId), inArray(jobs.status, ['scored', 'notified'])];
  if (opts.minScore !== undefined) conds.push(gte(llmScores.finalScore, opts.minScore));
  if (opts.sinceDays !== undefined) {
    conds.push(gte(llmScores.createdAt, new Date(Date.now() - opts.sinceDays * 86_400_000)));
  }
  return db
    .select({ job: jobs, score: llmScores })
    .from(llmScores)
    .innerJoin(latest, eq(latest.jobId, llmScores.jobId))
    .innerJoin(jobs, eq(jobs.id, llmScores.jobId))
    .where(and(...conds))
    .orderBy(desc(llmScores.finalScore), desc(llmScores.createdAt))
    .limit(opts.limit);
}

/** Último puntaje de cada job (subquery reutilizable). */
function latestScores(db: Db) {
  return db
    .select({ jobId: llmScores.jobId, maxId: sql<number>`max(${llmScores.id})`.as('max_id') })
    .from(llmScores)
    .groupBy(llmScores.jobId)
    .as('latest');
}

/**
 * Jobs para notificar: en `scored`, con último finalScore >= minScore y sin fila en
 * `notifications`. Mejor puntaje primero. `limit` undefined = todos.
 */
export async function findNotifiable(db: Db, minScore: number, limit?: number): Promise<TopRow[]> {
  const latest = latestScores(db);
  const q = db
    .select({ job: jobs, score: llmScores })
    .from(llmScores)
    .innerJoin(latest, eq(latest.jobId, llmScores.jobId))
    .innerJoin(jobs, eq(jobs.id, llmScores.jobId))
    .leftJoin(notifications, eq(notifications.jobId, jobs.id))
    .where(
      and(
        eq(llmScores.id, latest.maxId),
        eq(jobs.status, 'scored'),
        gte(llmScores.finalScore, minScore),
        isNull(notifications.id),
      ),
    )
    .orderBy(desc(llmScores.finalScore), desc(llmScores.createdAt));
  return limit === undefined ? q : q.limit(limit);
}

/**
 * Registra el job como notificado y lo pasa a `notified`.
 * `telegramMessageId` null = marcado como visto sin mandar (`notify --mark-seen`).
 */
export async function markNotified(db: Db, jobId: string, telegramMessageId: number | null): Promise<void> {
  await db.batch([
    db.insert(notifications).values({ jobId, telegramMessageId }).onConflictDoNothing(),
    db.update(jobs).set({ status: 'notified' }).where(eq(jobs.id, jobId)),
  ]);
}
