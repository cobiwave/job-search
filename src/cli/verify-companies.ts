/**
 * Verifica que cada empresa de config/companies.json responda en su ATS.
 * Uso: npm run verify:companies
 */
import pLimit from 'p-limit';
import { loadCompanies, type Ats, type Company } from '../config/load.js';
import type { Job } from '../domain/job.js';
import { getJson } from '../lib/http.js';
import { ashbyUrl, parseAshby } from '../sources/ashby.js';
import { greenhouseUrl, parseGreenhouse } from '../sources/greenhouse.js';
import { leverUrl, parseLever } from '../sources/lever.js';

const ATS: Record<Ats, { url: (s: string) => string; parse: (raw: unknown, c: Company) => Job[] }> = {
  greenhouse: { url: greenhouseUrl, parse: parseGreenhouse },
  lever: { url: leverUrl, parse: parseLever },
  ashby: { url: ashbyUrl, parse: parseAshby },
};

const FRONTEND = /front[- ]?end|react|\bui\b|web (engineer|developer)/i;

const companies = loadCompanies();
const limit = pLimit(6);

const rows = await Promise.all(
  companies.map((c) =>
    limit(async () => {
      try {
        const jobs = ATS[c.ats].parse(await getJson(ATS[c.ats].url(c.slug), { retries: 1 }), c);
        return {
          empresa: c.name,
          ats: c.ats,
          slug: c.slug,
          ok: jobs.length > 0 ? '✅' : '⚠️ 0 jobs',
          jobs: jobs.length,
          remotos: jobs.filter((j) => j.remote === 'remote').length,
          frontend: jobs.filter((j) => FRONTEND.test(j.title)).length,
        };
      } catch (err) {
        return {
          empresa: c.name,
          ats: c.ats,
          slug: c.slug,
          ok: `❌ ${err instanceof Error ? err.message.slice(0, 40) : 'error'}`,
          jobs: 0,
          remotos: 0,
          frontend: 0,
        };
      }
    }),
  ),
);

console.table(rows);
const failed = rows.filter((r) => r.ok.startsWith('❌')).length;
console.log(`${rows.length - failed}/${rows.length} slugs responden.`);
process.exitCode = failed ? 1 : 0;
