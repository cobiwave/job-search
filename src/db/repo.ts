import { eq, inArray } from 'drizzle-orm';
import type { Job } from '../domain/job.js';
import { companyTitleKey, normalizeUrl } from '../pipeline/dedup.js';
import type { Db } from './client.js';
import { jobs, runs, type NewJobRow, type SourceRunStats } from './schema.js';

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
  data: { sources: Record<string, SourceRunStats>; newJobs: number },
): Promise<void> {
  await db
    .update(runs)
    .set({ finishedAt: new Date(), sources: data.sources, newJobs: data.newJobs })
    .where(eq(runs.id, id));
}
