import { parseArgs } from 'node:util';
import { createDb, migrateDb } from '../db/client.js';
import { createLogger } from '../lib/logger.js';
import { runScan, type RunSummary } from '../pipeline/run.js';
import { buildSources } from '../sources/registry.js';

const log = createLogger('scan');

function printSummary(summary: RunSummary) {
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

  if (summary.newJobs.length) {
    console.log(`\n── Jobs nuevos (${summary.newJobs.length}, muestra de 15) ──────────`);
    for (const j of summary.newJobs.slice(0, 15)) {
      console.log(`  • ${j.company} — ${j.title} [${j.location || '?'} · ${j.remote}]`);
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      source: { type: 'string' },
    },
    allowPositionals: false,
  });

  const dryRun = values['dry-run'] ?? false;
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

  if (!dryRun) {
    log.warn('Todavía no hay reglas/LLM/Telegram (pasos 3-5): la corrida completa por ahora equivale a --dry-run.');
  }

  const db = createDb();
  await migrateDb(db);
  const summary = await runScan(db, { dryRun, sources });
  printSummary(summary);
}

main().catch((err) => {
  log.error('Error fatal', err);
  process.exit(1);
});
