import type { Db } from '../db/client.js';
import {
  countByStatus,
  filterNewJobs,
  findJobsByStatus,
  finishRun,
  insertJobs,
  monthSpendUsd,
  saveRuleResults,
  startRun,
} from '../db/repo.js';
import type { JobRow, JobStatus, NewJobRow, SourceRunStats } from '../db/schema.js';
import type { Job } from '../domain/job.js';
import { createLogger } from '../lib/logger.js';
import type { SourceAdapter } from '../sources/types.js';
import { buildFunnel, type Funnel } from './funnel.js';
import { formatRunSummary, notifyQueue, type NotifierDeps, type NotifySummary } from './notify.js';
import { evaluateJob, type CompiledRules, type RuleResult } from './rules.js';
import { scoreQueue, type ScoreQueueSummary, type ScorerDeps } from './score-queue.js';

export interface RunOptions {
  dryRun: boolean;
  sources: SourceAdapter[];
  rules: CompiledRules;
  /** null = no se llama al LLM (dry-run o sin OPENAI_API_KEY). */
  scorer: ScorerDeps | null;
  /** Por qué no corre el LLM (va al resumen de Telegram). */
  llmSkipReason?: string | null;
  /** null = sin Telegram (falta token/chat id). Con `send: null` es dry-run: imprime y no manda. */
  notifier: NotifierDeps | null;
  /** Presupuesto mensual del LLM, para el resumen. */
  monthlyBudgetUsd?: number;
}

export interface RulesSummary {
  funnel: Funnel;
  evaluated: { job: JobRow; result: RuleResult }[];
}

export interface RunSummary {
  runId: number;
  sources: Record<string, SourceRunStats>;
  newJobs: NewJobRow[];
  rules: RulesSummary;
  llm: ScoreQueueSummary | null;
  notify: NotifySummary | null;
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

  // 3. Reglas: evalúa todo lo que está en `new` (lo recién insertado + lo que haya quedado pendiente).
  const rules = await applyRules(db, opts.rules, ['new']);
  const passed = rules.evaluated.filter((e) => e.result.passed).length;

  // 4. LLM: puntúa la cola `queued` (incluye lo que quedó de corridas anteriores por el tope).
  const llm = opts.scorer ? await scoreQueue(db, opts.scorer) : null;

  // 5. Telegram: jobs con ★ no notificados (incluye los que fallaron en corridas anteriores).
  const notify = opts.notifier ? await notifyQueue(db, opts.notifier) : null;

  await finishRun(db, runId, {
    sources: stats,
    newJobs: fresh.length,
    passedRules: passed,
    llmScored: llm?.scored.length ?? 0,
    promptTokens: llm?.promptTokens ?? 0,
    completionTokens: llm?.completionTokens ?? 0,
    costUsd: llm?.costUsd ?? 0,
    notified: notify && !notify.dryRun ? notify.sent.length : 0,
  });

  // 6. Resumen de la corrida en Telegram, siempre (aunque no haya novedades): confirma que el cron corre.
  if (opts.notifier?.send) {
    const text = formatRunSummary({
      runId,
      newJobs: fresh.length,
      passedRules: passed,
      llmScored: llm?.scored.length ?? 0,
      llmSkipped: opts.scorer ? null : (opts.llmSkipReason ?? 'deshabilitado'),
      queued: await countByStatus(db, 'queued'),
      notified: notify?.sent.length ?? 0,
      pendingNotify: notify?.remaining ?? 0,
      costUsd: llm?.costUsd ?? 0,
      monthSpendUsd: await monthSpendUsd(db),
      monthBudgetUsd: opts.monthlyBudgetUsd ?? 0,
      sourceErrors: Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, v.errors.length])),
    });
    try {
      await opts.notifier.send(text);
    } catch (err) {
      log.warn(`No se pudo mandar el resumen a Telegram: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { runId, sources: stats, newJobs: fresh, rules, llm, notify };
}

/**
 * Evalúa las reglas sobre los jobs en `statuses` y guarda el resultado.
 * `scan --rerun-rules` la usa con new/rejected/queued para recalcular sin volver a fetchear
 * (los jobs ya puntuados por el LLM o notificados no se tocan).
 */
export async function applyRules(db: Db, rules: CompiledRules, statuses: JobStatus[]): Promise<RulesSummary> {
  const rows = await findJobsByStatus(db, statuses);
  const evaluated = rows.map((job) => ({ job, result: evaluateJob(job, rules) }));
  await saveRuleResults(
    db,
    evaluated.map((e) => ({ id: e.job.id, result: e.result })),
  );
  const funnel = buildFunnel(
    evaluated.map((e) => ({ source: e.job.source, result: e.result })),
    rules,
  );
  log.info(`Reglas: ${evaluated.filter((e) => e.result.passed).length}/${evaluated.length} pasan`);
  return { funnel, evaluated };
}
