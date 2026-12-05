import pLimit from 'p-limit';
import type { Db } from '../db/client.js';
import { countByStatus, findQueuedForLlm, monthSpendUsd, saveLlmScore } from '../db/repo.js';
import type { JobRow } from '../db/schema.js';
import { createLogger } from '../lib/logger.js';
import {
  buildMessages,
  estimateCostUsd,
  isFatalApiError,
  scoreJob,
  type CompleteFn,
  type LlmConfig,
  type Price,
  type ScoreResult,
} from './llm.js';

const log = createLogger('llm');

export interface ScorerDeps {
  complete: CompleteFn;
  profile: string;
  model: string;
  price: Price;
  cfg: LlmConfig;
  /** Máximo de jobs a puntuar en esta corrida (MAX_LLM_JOBS o --llm-limit). */
  maxJobs: number;
  /** Presupuesto mensual en USD (LLM_BUDGET_USD). */
  monthlyBudgetUsd: number;
}

export interface ScoreQueueSummary {
  scored: { job: JobRow; result: ScoreResult }[];
  failed: { job: JobRow; error: string }[];
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  costUsd: number;
  monthSpendBefore: number;
  /** Cuántos quedan en `queued` al terminar (se puntúan en la próxima corrida). */
  remainingQueued: number;
  stoppedReason: string | null;
}

/**
 * Puntúa la cola `queued` respetando el tope por corrida y el presupuesto mensual.
 * Antes de cada llamada reserva el costo estimado (conservador); si no entra en el presupuesto, frena.
 * Un error en un job no corta la corrida (queda en `queued` para reintentar); un error fatal sí.
 */
export async function scoreQueue(db: Db, deps: ScorerDeps): Promise<ScoreQueueSummary> {
  const monthSpendBefore = await monthSpendUsd(db);
  const queue = await findQueuedForLlm(db, deps.maxJobs);
  const sum: ScoreQueueSummary = {
    scored: [],
    failed: [],
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    costUsd: 0,
    monthSpendBefore,
    remainingQueued: 0,
    stoppedReason: null,
  };

  let reserved = 0;
  const limit = pLimit(deps.cfg.concurrency);

  const scoreOne = async (job: JobRow) => {
    if (sum.stoppedReason) return;
    const messages = buildMessages(deps.profile, job, deps.cfg);
    const estimate = estimateCostUsd(messages, deps.cfg.maxOutputTokens, deps.price);
    const spent = monthSpendBefore + sum.costUsd;
    if (spent + reserved + estimate > deps.monthlyBudgetUsd) {
      sum.stoppedReason = `presupuesto mensual: gastado US$${spent.toFixed(4)} de US$${deps.monthlyBudgetUsd}`;
      return;
    }
    reserved += estimate;
    try {
      const result = await scoreJob(job, deps);
      await saveLlmScore(db, {
        jobId: job.id,
        model: deps.model,
        score: result.output.score,
        finalScore: result.finalScore,
        eligibleFromArgentina: result.output.eligibleFromArgentina,
        employmentType: result.output.employmentType,
        timezoneFit: result.output.timezoneFit,
        seniority: result.output.seniority,
        pros: result.output.pros,
        cons: result.output.cons,
        summary: result.output.summary,
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
        costUsd: result.costUsd,
      });
      sum.scored.push({ job, result });
      sum.promptTokens += result.usage.promptTokens;
      sum.completionTokens += result.usage.completionTokens;
      sum.cachedTokens += result.usage.cachedTokens;
      sum.costUsd += result.costUsd;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sum.failed.push({ job, error: msg });
      if (isFatalApiError(err)) {
        sum.stoppedReason ??= `error de la API de OpenAI: ${msg}`;
        log.error(`Error fatal de OpenAI, se frena el scoring: ${msg}`);
      } else {
        log.warn(`No se pudo puntuar ${job.id}: ${msg}`);
      }
    } finally {
      reserved -= estimate;
    }
  };

  await Promise.all(queue.map((job) => limit(() => scoreOne(job))));

  sum.remainingQueued = await countByStatus(db, 'queued');
  log.info(
    `LLM: ${sum.scored.length} puntuados, ${sum.failed.length} con error, ` +
      `US$${sum.costUsd.toFixed(4)}, ${sum.remainingQueued} siguen en cola`,
  );
  return sum;
}
