import { parseArgs } from 'node:util';
import { env } from '../config/env.js';
import { loadLlmConfig, loadPrice, loadProfile, loadRules } from '../config/load.js';
import { createDb, migrateDb } from '../db/client.js';
import { createLogger } from '../lib/logger.js';
import { createOpenAiComplete } from '../lib/openai.js';
import { formatFunnel } from '../pipeline/funnel.js';
import type { NotifierDeps, NotifySummary } from '../pipeline/notify.js';
import { applyRules, runScan, type RulesSummary, type RunSummary } from '../pipeline/run.js';
import { scoreQueue, type ScoreQueueSummary, type ScorerDeps } from '../pipeline/score-queue.js';
import { buildSources } from '../sources/registry.js';
import { telegramFromEnv } from './telegram-deps.js';

const log = createLogger('scan');

const TOP_N = 15;

function printRulesReport(r: RulesSummary, title: string) {
  console.log(`\n── Embudo de reglas: ${title} ──────────────────`);
  if (!r.evaluated.length) {
    console.log('  (no hay jobs para evaluar)');
    return;
  }
  console.log(formatFunnel(r.funnel));

  const passed = r.evaluated.filter((e) => e.result.passed).sort((a, b) => b.result.score - a.result.score);
  if (passed.length) {
    console.log(`\n── Top ${Math.min(TOP_N, passed.length)} que pasan (de ${passed.length}) ──────────`);
    for (const { job, result } of passed.slice(0, TOP_N)) {
      console.log(`  [${result.score}] ${job.company} — ${job.title} (${job.source} · ${job.location.slice(0, 50) || '?'})`);
      console.log(`       ${result.reasons.map((x) => x.split(':')[0]).join('  ')}`);
    }
  }
}

function printLlmReport(llm: ScoreQueueSummary | null, reason: string | null) {
  console.log('\n── LLM ─────────────────────────────────────────');
  if (!llm) {
    console.log(`  (sin LLM: ${reason})`);
    return;
  }
  const monthTotal = llm.monthSpendBefore + llm.costUsd;
  console.log(
    `  Puntuados: ${llm.scored.length} · con error: ${llm.failed.length} · siguen en cola: ${llm.remainingQueued}\n` +
      `  Tokens: ${llm.promptTokens} entrada (${llm.cachedTokens} cacheados) + ${llm.completionTokens} salida\n` +
      `  Costo corrida: US$${llm.costUsd.toFixed(4)} · gastado este mes: US$${monthTotal.toFixed(4)} de US$${env.LLM_BUDGET_USD}`,
  );
  if (llm.stoppedReason) console.log(`  ⚠ Se frenó por ${llm.stoppedReason}`);
  for (const f of llm.failed.slice(0, 5)) console.log(`  ✘ ${f.job.company} — ${f.job.title}: ${f.error}`);
  const best = [...llm.scored].sort((a, b) => b.result.finalScore - a.result.finalScore).slice(0, 10);
  if (best.length) {
    console.log(`\n  Mejores de esta corrida (todos: npm run top):`);
    for (const { job, result } of best) {
      console.log(`  [${result.finalScore}] ${job.company} — ${job.title.slice(0, 70)}`);
      console.log(`        ${result.output.summary}`);
    }
  }
}

/** Arma el scorer, o devuelve por qué no se puede usar el LLM en esta corrida. */
function buildScorer(llmLimit: number | undefined): { scorer: ScorerDeps | null; reason: string | null } {
  if (!env.OPENAI_API_KEY) return { scorer: null, reason: 'falta OPENAI_API_KEY en .env' };
  const maxJobs = llmLimit ?? env.MAX_LLM_JOBS;
  if (maxJobs === 0) return { scorer: null, reason: 'tope de jobs en 0' };
  return {
    scorer: {
      complete: createOpenAiComplete(env.OPENAI_API_KEY),
      profile: loadProfile(),
      model: env.OPENAI_MODEL,
      price: loadPrice(env.OPENAI_MODEL),
      cfg: loadLlmConfig(),
      maxJobs,
      monthlyBudgetUsd: env.LLM_BUDGET_USD,
    },
    reason: null,
  };
}

function printNotifyReport(n: NotifySummary | null, reason: string | null) {
  console.log('\n── Telegram ────────────────────────────────────');
  if (!n) {
    console.log(`  (sin Telegram: ${reason})`);
    return;
  }
  const verb = n.dryRun ? 'se mandarían' : 'enviados';
  console.log(`  ${n.sent.length} ${verb} · con error: ${n.failed.length} · pendientes: ${n.remaining}`);
  if (n.stoppedReason) console.log(`  ⚠ Se frenó: ${n.stoppedReason}`);
  for (const f of n.failed.slice(0, 5)) console.log(`  ✘ ${f.row.job.company} — ${f.row.job.title}: ${f.error}`);
  for (const { row } of n.sent) console.log(`  ★ [${row.score.finalScore}] ${row.job.company} — ${row.job.title.slice(0, 70)}`);
}

/** Telegram para esta corrida: en dry-run imprime sin mandar; sin token/chat id no notifica. */
function buildNotifier(dryRun: boolean): { notifier: NotifierDeps | null; reason: string | null } {
  const base = { minScore: env.NOTIFY_MIN_SCORE, maxPerRun: env.MAX_NOTIFICATIONS };
  if (dryRun) return { notifier: { ...base, send: null }, reason: null };
  const { send, reason } = telegramFromEnv();
  return send ? { notifier: { ...base, send }, reason: null } : { notifier: null, reason };
}

function printSummary(summary: RunSummary, llmSkipReason: string | null, notifySkipReason: string | null) {
  console.log('\n── Resumen por fuente ───────────────────────────');
  console.table(
    Object.entries(summary.sources).map(([source, s]) => ({
      source,
      fetched: s.fetched,
      nuevos: s.new,
      errores: s.errors.length,
      segundos: +(s.durationMs / 1000).toFixed(1),
    })),
  );
  const errs = Object.entries(summary.sources).flatMap(([src, s]) => s.errors.map((e) => `  [${src}] ${e}`));
  if (errs.length) console.log(`Errores:\n${errs.join('\n')}`);

  printRulesReport(summary.rules, `${summary.rules.evaluated.length} jobs en estado new`);
  printLlmReport(summary.llm, llmSkipReason);
  printNotifyReport(summary.notify, notifySkipReason);
}

async function main() {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      source: { type: 'string' },
      'rerun-rules': { type: 'boolean', default: false },
      'score-only': { type: 'boolean', default: false },
      'llm-limit': { type: 'string' },
    },
    allowPositionals: false,
  });

  const dryRun = values['dry-run'] ?? false;
  const rules = loadRules(); // falla antes de fetchear si rules.json es inválido

  if (values['rerun-rules']) {
    const db = createDb();
    await migrateDb(db);
    const r = await applyRules(db, rules, ['new', 'rejected', 'queued']);
    printRulesReport(r, `re-evaluación de ${r.evaluated.length} jobs guardados (sin fetch)`);
    return;
  }

  const llmLimit = values['llm-limit'] !== undefined ? Number(values['llm-limit']) : undefined;
  if (llmLimit !== undefined && (!Number.isInteger(llmLimit) || llmLimit < 0)) {
    log.error('--llm-limit tiene que ser un entero >= 0');
    process.exit(1);
  }
  // Perfil, precio y config del LLM se validan antes de fetchear.
  const { scorer, reason } = dryRun ? { scorer: null, reason: 'dry-run' } : buildScorer(llmLimit);
  if (!dryRun && !scorer) log.warn(`No se va a usar el LLM: ${reason}`);

  if (values['score-only']) {
    if (!scorer) {
      log.error(`--score-only necesita el LLM: ${reason}`);
      process.exit(1);
    }
    const db = createDb();
    await migrateDb(db);
    printLlmReport(await scoreQueue(db, scorer), null);
    return;
  }

  const { all, enabled } = buildSources();

  let sources = all.filter((s) => enabled.has(s.name));
  if (values.source) {
    const wanted = values.source.split(',').map((s) => s.trim());
    const unknown = wanted.filter((w) => !all.some((s) => s.name === w));
    if (unknown.length) {
      log.error(`Fuente(s) desconocida(s): ${unknown.join(', ')}. Disponibles: ${all.map((s) => s.name).join(', ')}`);
      process.exit(1);
    }
    sources = all.filter((s) => wanted.includes(s.name));
  }

  const db = createDb();
  await migrateDb(db);
  const { notifier, reason: notifyReason } = buildNotifier(dryRun);
  if (!notifier) log.warn(`No se va a notificar por Telegram: ${notifyReason}`);
  const summary = await runScan(db, {
    dryRun,
    sources,
    rules,
    scorer,
    llmSkipReason: reason,
    notifier,
    monthlyBudgetUsd: env.LLM_BUDGET_USD,
  });
  printSummary(summary, reason, notifyReason);
}

main().catch((err) => {
  log.error('Error fatal', err);
  process.exit(1);
});
