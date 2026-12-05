import { z } from 'zod';
import type { Company } from '../config/load.js';
import { inferRemote, JobSchema, type Job } from '../domain/job.js';
import { decodeEntities, htmlToText } from '../lib/html.js';
import { createAtsSource } from './ats.js';

const GreenhouseJobSchema = z.object({
  id: z.number(),
  title: z.string(),
  absolute_url: z.string(),
  location: z.object({ name: z.string().nullable().optional() }).nullable().optional(),
  content: z.string().nullable().optional(),
  first_published: z.string().nullable().optional(),
  updated_at: z.string().nullable().optional(),
});

const GreenhouseResponseSchema = z.object({ jobs: z.array(GreenhouseJobSchema) });

export function greenhouseUrl(slug: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
}

/** Parser puro: respuesta cruda de la API -> Job[]. Testeable con fixtures. */
export function parseGreenhouse(raw: unknown, company: Pick<Company, 'name' | 'country'>): Job[] {
  const data = GreenhouseResponseSchema.parse(raw);
  return data.jobs.map((j) => {
    const location = j.location?.name?.trim() ?? '';
    const posted = j.first_published ?? j.updated_at;
    return JobSchema.parse({
      id: `greenhouse:${j.id}`,
      source: 'greenhouse',
      company: company.name,
      companyCountry: company.country,
      title: j.title.trim(),
      location,
      // Título y ubicación suelen decir "Remote"/"Hybrid"; el cuerpo es menos confiable.
      remote: inferRemote(j.title, location),
      url: j.absolute_url,
      description: htmlToText(decodeEntities(j.content ?? '')),
      postedAt: posted ? new Date(posted) : null,
    });
  });
}

export const createGreenhouseSource = (companies: Company[], concurrency?: number) =>
  createAtsSource({ ats: 'greenhouse', url: greenhouseUrl, parse: parseGreenhouse }, companies, concurrency);
