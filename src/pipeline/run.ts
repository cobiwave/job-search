import type { Db } from '../db/client.js';
import { filterNewJobs, finishRun, insertJobs, startRun } from '../db/repo.js';
import type { NewJobRow, SourceRunStats } from '../db/schema.js';
import type { Job } from '../domain/job.js';
import { createLogger } from '../lib/logger.js';
import type { SourceAdapter } from '../sources/types.js';

export interface RunOptions {
  dryRun: boolean;
  sources: SourceAdapter[];
}

export interface RunSummary {
  runId: number;
  sources: Record<string, SourceRunStats>;
  newJobs: NewJobRow[];
}

const log = createLogger('run');

/** Corre cada fuente aislada: un error nunca rompe la corrida. */
async function fetchAll(sources: SourceAdapter[]) {
  const stats: Record<string, SourceRunStats> = {};
  const all: Job[] = [];

  const results = await Promise.allSettled(
    sources.map(async (s) => {
      const t0 = Date.now();
      try {
        const res = await s.fetch({ log: createLogger(s.name) });
        return { name: s.name, res, ms: Date.now() - t0 };
      } catch (err) {
        throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
          sourceName: s.name,
          ms: Date.now() - t0,
        });
      }
    }),
  );

  for (const r of results) {
    if (r.status === 'fulfilled') {
      const { name, res, ms } = r.value;
      stats[name] = { fetched: res.jobs.length, new: 0, errors: res.errors, durationMs: ms };
      all.push(...res.jobs);
    } else {
      const err = r.reason as Error & { sourceName?: string; ms?: number };
      const name = err.sourceName ?? 'unknown';
      log.error(`Fuente ${name} falló`, err);
      stats[name] = { fetched: 0, new: 0, errors: [err.message], durationMs: err.ms ?? 0 };
    }
  }
  return { stats, all };
}

export async function runScan(db: Db, opts: RunOptions): Promise<RunSummary> {
  const runId = await startRun(db, opts.dryRun);
  log.info(`Corrida #${runId}${opts.dryRun ? ' (dry-run)' : ''}: ${opts.sources.map((s) => s.name).join(', ')}`);

  // 1. Fetch
  const { stats, all } = await fetchAll(opts.sources);

  // 2. Dedup + persistir (también en dry-run: así la cola y el dedup quedan consistentes)
  const fresh = await filterNewJobs(db, all);
  await insertJobs(db, fresh);
  for (const j of fresh) stats[j.source]!.new++;

  // 3-5. Reglas, LLM y Telegram: próximos pasos.

  await finishRun(db, runId, { sources: stats, newJobs: fresh.length });
  return { runId, sources: stats, newJobs: fresh };
}
