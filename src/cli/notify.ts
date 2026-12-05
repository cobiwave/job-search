import { parseArgs } from 'node:util';
import { env } from '../config/env.js';
import { createDb, migrateDb } from '../db/client.js';
import { findNotifiable } from '../db/repo.js';
import { markAllSeen, notifyQueue } from '../pipeline/notify.js';
import { telegramFromEnv } from './telegram-deps.js';

/**
 * Notificaciones sin correr el scan completo.
 *   npm run notify                  manda los pendientes con ★ (hasta MAX_NOTIFICATIONS)
 *   npm run notify -- --limit=5     cambia el tope para esta corrida
 *   npm run notify -- --dry-run     imprime lo que mandaría, no manda ni marca nada
 *   npm run notify -- --mark-seen   marca todos los pendientes como vistos, sin mandar (backlog)
 */
async function main() {
  const { values } = parseArgs({
    options: {
      limit: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'mark-seen': { type: 'boolean', default: false },
    },
  });

  const db = createDb();
  await migrateDb(db);
  const minScore = env.NOTIFY_MIN_SCORE;

  if (values['mark-seen']) {
    const rows = await markAllSeen(db, minScore);
    console.log(`\nMarcados como vistos (sin mandar): ${rows.length}`);
    for (const { job, score } of rows) console.log(`  [${score.finalScore}] ${job.company} — ${job.title.slice(0, 70)}`);
    console.log();
    return;
  }

  const limit = values.limit !== undefined ? Number(values.limit) : env.MAX_NOTIFICATIONS;
  if (!Number.isInteger(limit) || limit < 0) {
    console.error('--limit tiene que ser un entero >= 0');
    process.exit(1);
  }

  const dryRun = values['dry-run'] ?? false;
  const { send, reason } = dryRun ? { send: null, reason: null } : telegramFromEnv();
  if (!dryRun && !send) {
    console.error(`No se puede notificar: ${reason}`);
    process.exit(1);
  }

  const pending = await findNotifiable(db, minScore);
  console.log(`\nPendientes con finalScore ≥ ${minScore}: ${pending.length} · tope: ${limit}`);
  const sum = await notifyQueue(db, { send, minScore, maxPerRun: limit, announceRemaining: false });

  console.log(`\n${sum.dryRun ? 'Se mandarían' : 'Enviados'}: ${sum.sent.length} · con error: ${sum.failed.length} · pendientes: ${sum.remaining}`);
  if (sum.stoppedReason) console.log(`⚠ Se frenó: ${sum.stoppedReason}`);
  for (const { row } of sum.sent) console.log(`  ★ [${row.score.finalScore}] ${row.job.company} — ${row.job.title.slice(0, 70)}`);
  for (const f of sum.failed) console.log(`  ✘ ${f.row.job.company} — ${f.row.job.title}: ${f.error}`);
  console.log();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
