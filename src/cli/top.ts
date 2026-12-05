import { parseArgs } from 'node:util';
import { env } from '../config/env.js';
import { createDb, migrateDb } from '../db/client.js';
import { monthSpendUsd, topScored } from '../db/repo.js';

/**
 * Los mejores jobs según el LLM.
 *   npm run top [-- --n=15 --min=60 --days=7 --details]
 * --min    puntaje final mínimo (default 0)
 * --days   solo puntuados en los últimos N días
 * --details muestra pros, contras y desglose (score LLM vs final)
 */
async function main() {
  const { values } = parseArgs({
    options: {
      n: { type: 'string', default: '15' },
      min: { type: 'string' },
      days: { type: 'string' },
      details: { type: 'boolean', default: false },
    },
  });

  const db = createDb();
  await migrateDb(db);
  const rows = await topScored(db, {
    limit: Number(values.n) || 15,
    minScore: values.min !== undefined ? Number(values.min) : undefined,
    sinceDays: values.days !== undefined ? Number(values.days) : undefined,
  });

  if (!rows.length) {
    console.log('\nTodavía no hay jobs puntuados. Corré `npm run scan` (o `npm run scan -- --score-only`).\n');
    return;
  }

  const elig = (v: boolean | null) => (v === true ? 'AR ✔' : v === false ? 'AR ✘' : 'AR ?');
  console.log(`\n══ Top ${rows.length} (notificación desde ${env.NOTIFY_MIN_SCORE}) ═══════════════════════════`);
  for (const { job, score: s } of rows) {
    const mark = s.finalScore >= env.NOTIFY_MIN_SCORE ? '★' : ' ';
    console.log(`\n${mark} [${s.finalScore}] ${job.company} — ${job.title.slice(0, 80)}`);
    console.log(
      `     ${elig(s.eligibleFromArgentina)} · TZ ${s.timezoneFit} · ${s.seniority} · ${s.employmentType} · ` +
        `${job.location.slice(0, 40) || '?'} · ${job.source}`,
    );
    console.log(`     ${s.summary}`);
    if (values.details) {
      if (s.score !== s.finalScore) console.log(`     score LLM ${s.score} → final ${s.finalScore}`);
      for (const p of s.pros) console.log(`     + ${p}`);
      for (const c of s.cons) console.log(`     − ${c}`);
    }
    console.log(`     ${job.url}`);
  }
  const spent = await monthSpendUsd(db);
  console.log(`\nGastado en LLM este mes: US$${spent.toFixed(4)} de US$${env.LLM_BUDGET_USD}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
