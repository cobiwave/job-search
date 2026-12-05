import { z } from 'zod';
import { inferRemote, JobSchema, type Job, type Remote } from '../domain/job.js';
import { getJson } from '../lib/http.js';
import { htmlToText } from '../lib/html.js';
import type { SourceAdapter, SourceResult } from './types.js';

// API pública de Get on Board (JSON:API). Docs: https://www.getonbrd.com/api-docs
const BASE = 'https://www.getonbrd.com/api/v0';

const html = z.string().nullable().optional();

const GobJobSchema = z.object({
  id: z.string(),
  attributes: z.object({
    title: z.string(),
    description: html,
    functions: html,
    desirable: html,
    remote: z.boolean().nullable().optional(),
    remote_modality: z.string().nullable().optional(), // fully_remote | remote_local | temporarily_remote | hybrid | no_remote
    remote_zone: z.string().nullable().optional(),
    countries: z.array(z.string()).nullable().optional(),
    published_at: z.number().nullable().optional(),
    company: z
      .object({
        data: z.object({
          id: z.string(),
          attributes: z.object({ name: z.string(), country: z.string().nullable().optional() }).partial().optional(),
        }),
      })
      .optional(),
  }),
  links: z.object({ public_url: z.string() }).optional(),
});

const GobResponseSchema = z.object({
  data: z.array(GobJobSchema),
  meta: z.object({ page: z.number(), total_pages: z.number() }).partial().optional(),
});

function mapModality(m: string | null | undefined, remote: boolean | null | undefined): Remote {
  switch (m) {
    case 'fully_remote':
    case 'remote_local':
      return 'remote';
    case 'hybrid':
      return 'hybrid';
    case 'no_remote':
      return 'onsite';
    case 'temporarily_remote':
      return 'onsite'; // "remoto temporal": a futuro es presencial
    default:
      return remote ? 'remote' : 'unknown';
  }
}

export function searchUrl(query: string, page: number, perPage: number): string {
  const p = new URLSearchParams({ query, page: String(page), per_page: String(perPage), expand: '["company"]' });
  return `${BASE}/search/jobs?${p}`;
}

export function parseGetOnBoard(raw: unknown): { jobs: Job[]; totalPages: number } {
  const data = GobResponseSchema.parse(raw);
  const jobs = data.data.map((j) => {
    const a = j.attributes;
    const company = a.company?.data.attributes?.name ?? a.company?.data.id ?? 'Unknown';
    const countries = (a.countries ?? []).join(', ');
    // "remote_local" = remoto pero solo desde ciertos países: es clave para la elegibilidad.
    const location = [countries, a.remote_modality === 'remote_local' ? 'remote (local only)' : '', a.remote_zone ?? '']
      .filter(Boolean)
      .join(' · ');
    const description = htmlToText([a.description, a.functions, a.desirable].filter(Boolean).join('\n'));
    const remote = mapModality(a.remote_modality, a.remote);
    return JobSchema.parse({
      id: `getonboard:${j.id}`,
      source: 'getonboard',
      company,
      companyCountry: a.company?.data.attributes?.country ?? undefined,
      title: a.title.trim(),
      location,
      remote: remote === 'unknown' ? inferRemote(a.title, location) : remote,
      url: j.links?.public_url ?? `https://www.getonbrd.com/jobs/${j.id}`,
      description,
      postedAt: a.published_at ? new Date(a.published_at * 1000) : null,
    });
  });
  return { jobs, totalPages: data.meta?.total_pages ?? 1 };
}

export function createGetOnBoardSource(opts: { queries: string[]; perPage: number; maxPages: number }): SourceAdapter {
  return {
    name: 'getonboard',
    async fetch({ log }): Promise<SourceResult> {
      const byId = new Map<string, Job>();
      const errors: string[] = [];
      for (const q of opts.queries) {
        for (let page = 1; page <= opts.maxPages; page++) {
          try {
            const { jobs, totalPages } = parseGetOnBoard(await getJson(searchUrl(q, page, opts.perPage)));
            for (const job of jobs) byId.set(job.id, job);
            if (page >= totalPages) break;
          } catch (err) {
            const msg = `query "${q}" p${page}: ${err instanceof Error ? err.message : String(err)}`;
            log.warn(msg);
            errors.push(msg);
            break;
          }
        }
      }
      return { jobs: [...byId.values()], errors };
    },
  };
}
