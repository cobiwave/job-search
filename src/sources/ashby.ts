import { z } from 'zod';
import type { Company } from '../config/load.js';
import { inferRemote, JobSchema, type Job, type Remote } from '../domain/job.js';
import { htmlToText } from '../lib/html.js';
import { createAtsSource } from './ats.js';

const AshbyJobSchema = z.object({
  id: z.string(),
  title: z.string(),
  jobUrl: z.string(),
  location: z.string().nullable().optional(),
  secondaryLocations: z
    .array(z.object({ location: z.string().nullable().optional() }).passthrough())
    .nullable()
    .optional(),
  isRemote: z.boolean().nullable().optional(),
  workplaceType: z.string().nullable().optional(), // Remote | Hybrid | OnSite
  isListed: z.boolean().nullable().optional(),
  descriptionHtml: z.string().nullable().optional(),
  descriptionPlain: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
});

const AshbyResponseSchema = z.object({ jobs: z.array(AshbyJobSchema) });

export function ashbyUrl(slug: string): string {
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
}

function mapWorkplace(w: string | null | undefined, isRemote: boolean | null | undefined): Remote | null {
  const t = (w ?? '').toLowerCase();
  if (t === 'remote') return 'remote';
  if (t === 'hybrid') return 'hybrid';
  if (t === 'onsite' || t === 'on-site') return 'onsite';
  if (isRemote) return 'remote';
  return null;
}

export function parseAshby(raw: unknown, company: Pick<Company, 'name' | 'country'>): Job[] {
  const data = AshbyResponseSchema.parse(raw);
  return data.jobs
    .filter((j) => j.isListed !== false)
    .map((j) => {
      const locs = [j.location ?? '', ...(j.secondaryLocations ?? []).map((s) => s.location ?? '')];
      const location = [...new Set(locs.filter(Boolean))].join(' / ');
      return JobSchema.parse({
        id: `ashby:${j.id}`,
        source: 'ashby',
        company: company.name,
        companyCountry: company.country,
        title: j.title.trim(),
        location,
        remote: mapWorkplace(j.workplaceType, j.isRemote) ?? inferRemote(j.title, location),
        url: j.jobUrl,
        description: j.descriptionHtml ? htmlToText(j.descriptionHtml) : (j.descriptionPlain ?? '').trim(),
        postedAt: j.publishedAt ? new Date(j.publishedAt) : null,
      });
    });
}

export const createAshbySource = (companies: Company[], concurrency?: number) =>
  createAtsSource({ ats: 'ashby', url: ashbyUrl, parse: parseAshby }, companies, concurrency);
