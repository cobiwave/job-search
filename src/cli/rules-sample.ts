import { parseArgs } from 'node:util';
import { and, eq, isNotNull, sql, type SQL } from 'drizzle-orm';
import { createDb, migrateDb } from '../db/client.js';
import { jobs, type JobRow } from '../db/schema.js';

/**
 * Muestra jobs al azar que pasaron y que se descartaron, con su motivo, para validar a ojo
 * que las reglas no pierden jobs buenos.
 *   npm run rules:sample [-- --n=10 --rule=us_only --source=greenhouse --all]
 * Por defecto excluye los `title_mismatch` de la muestra de descartados (son la mayoría y casi
 * siempre obvios); --all los incluye y --rule=<id> filtra por una regla.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      n: { type: 'string', default: '10' },
      rule: { type: 'string' },
      source: { type: 'string' },
      all: { type: 'boolean', default: false },
    },
  });
  const n = Number(values.n) || 10;

  const db = createDb();
  await migrateDb(db);

  const base: SQL[] = [isNotNull(jobs.passedRules)];
  if (values.source) base.push(eq(jobs.source, values.source));

  const sample = (where: SQL[]) =>
    db.select().from(jobs).where(and(...where)).orderBy(sql`random()`).limit(n);

  const discardFilter: SQL[] = [eq(jobs.passedRules, false)];
  if (values.rule) discardFilter.push(eq(jobs.discardRule, values.rule));
  else if (!values.all) discardFilter.push(sql`${jobs.discardRule} <> 'title_mismatch'`);

  const [passed, discarded] = await Promise.all([
    values.rule ? Promise.resolve([]) : sample([...base, eq(jobs.passedRules, true)]),
    sample([...base, ...discardFilter]),
  ]);

  const head = (j: JobRow) =>
    `${j.company} — ${j.title.slice(0, 90)}\n     ${j.source} · ${j.remote} · ${j.location.slice(0, 70) || '?'}\n     ${j.url}`;

  if (!values.rule) {
    console.log(`\n══ ${passed.length} que PASAN (al azar) ═══════════════════════════`);
    for (const j of passed) {
      console.log(`\n  ✔ [${j.ruleScore}] ${head(j)}`);
      console.log(`     ${(j.ruleReasons ?? []).join(' · ')}`);
    }
  }

  const which = values.rule ? `por ${values.rule}` : values.all ? '' : '(sin title_mismatch)';
  console.log(`\n══ ${discarded.length} DESCARTADOS ${which} (al azar) ═══════════════════════════`);
  for (const j of discarded) {
    console.log(`\n  ✘ ${head(j)}`);
    console.log(`     ${j.discardRule} → ${j.discardReason}`);
    if (j.discardRule === 'below_threshold') console.log(`     ${(j.ruleReasons ?? []).join(' · ') || '(sin puntos)'}`);
  }
  console.log();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
