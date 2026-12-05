import { z } from 'zod';
import type { Company } from '../config/load.js';
import { inferRemote, JobSchema, type Job, type Remote } from '../domain/job.js';
import { htmlToText } from '../lib/html.js';
import { createAtsSource } from './ats.js';

const LeverPostingSchema = z.object({
  id: z.string(),
  text: z.string(),
  hostedUrl: z.string(),
  createdAt: z.number().nullable().optional(),
  workplaceType: z.string().nullable().optional(), // remote | hybrid | onsite | unspecified
  country: z.string().nullable().optional(),
  categories: z
    .object({
      location: z.string().nullable().optional(),
      allLocations: z.array(z.string()).nullable().optional(),
      commitment: z.string().nullable().optional(),
    })
    .partial()
    .nullable()
    .optional(),
  description: z.string().nullable().optional(),
  lists: z.array(z.object({ text: z.string(), content: z.string() })).nullable().optional(),
  additional: z.string().nullable().optional(),
});

export function leverUrl(slug: string): string {
  return `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
}

function mapWorkplace(w: string | null | undefined): Remote | null {
  if (w === 'remote' || w === 'hybrid') return w;
  if (w === 'onsite' || w === 'on-site') return 'onsite';
  return null;
}

export function parseLever(raw: unknown, company: Pick<Company, 'name' | 'country'>): Job[] {
  const postings = z.array(LeverPostingSchema).parse(raw);
  return postings.map((p) => {
    const locs = p.categories?.allLocations?.length ? p.categories.allLocations : [p.categories?.location ?? ''];
    const location = [...new Set(locs.filter(Boolean))].join(' / ');
    // El HTML de Lever viene repartido entre description, lists y additional.
    const html = [
      p.description ?? '',
      ...(p.lists ?? []).map((l) => `<h3>${l.text}</h3><ul>${l.content}</ul>`),
      p.additional ?? '',
    ].join('\n');
    return JobSchema.parse({
      id: `lever:${p.id}`,
      source: 'lever',
      company: company.name,
      companyCountry: company.country,
      title: p.text.trim(),
      location,
      remote: mapWorkplace(p.workplaceType) ?? inferRemote(p.text, location),
      url: p.hostedUrl,
      description: htmlToText(html),
      postedAt: p.createdAt ? new Date(p.createdAt) : null,
    });
  });
}

export const createLeverSource = (companies: Company[], concurrency?: number) =>
  createAtsSource({ ats: 'lever', url: leverUrl, parse: parseLever }, companies, concurrency);
