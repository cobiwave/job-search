import pLimit from 'p-limit';
import type { Ats, Company } from '../config/load.js';
import type { Job } from '../domain/job.js';
import { getJson } from '../lib/http.js';
import type { SourceAdapter, SourceResult } from './types.js';

interface AtsDefinition {
  ats: Ats;
  url(slug: string): string;
  parse(raw: unknown, company: Pick<Company, 'name' | 'country'>): Job[];
}

/**
 * Adapter genérico para ATS con un endpoint por empresa. Cada empresa falla de forma aislada:
 * un slug roto se reporta en `errors` y el resto sigue.
 */
export function createAtsSource(def: AtsDefinition, companies: Company[], concurrency = 5): SourceAdapter {
  return {
    name: def.ats,
    async fetch({ log }): Promise<SourceResult> {
      const targets = companies.filter((c) => c.ats === def.ats && c.enabled);
      const limit = pLimit(concurrency);
      const result: SourceResult = { jobs: [], errors: [] };

      await Promise.all(
        targets.map((c) =>
          limit(async () => {
            try {
              const jobs = def.parse(await getJson(def.url(c.slug)), c);
              log.debug(`${c.name}: ${jobs.length} jobs`);
              result.jobs.push(...jobs);
            } catch (err) {
              const msg = `${c.name} (${c.slug}): ${err instanceof Error ? err.message : String(err)}`;
              log.warn(msg);
              result.errors.push(msg);
            }
          }),
        ),
      );
      return result;
    },
  };
}
