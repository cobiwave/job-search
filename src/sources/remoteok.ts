import { z } from 'zod';
import { inferRemote, JobSchema, type Job } from '../domain/job.js';
import { getJson } from '../lib/http.js';
import { decodeEntities, htmlToText } from '../lib/html.js';
import type { SourceAdapter, SourceResult } from './types.js';

// Términos de RemoteOK: hay que linkear a remoteok.com como fuente. Los links del job apuntan ahí.
const RemoteOkJobSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  company: z.string().nullable().optional(),
  position: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  description: z.string().nullable().optional(),
  url: z.string(),
  date: z.string().nullable().optional(),
});

const BASE = 'https://remoteok.com/api';

/** El primer elemento del array es un aviso legal, no un job: se descarta todo lo que no tenga `position`. */
export function parseRemoteOk(raw: unknown): Job[] {
  if (!Array.isArray(raw)) throw new Error('RemoteOK: se esperaba un array');
  const jobs: Job[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !('position' in item)) continue;
    const j = RemoteOkJobSchema.parse(item);
    if (!j.position || !j.company) continue;
    const location = (j.location ?? '').trim();
    const tags = (j.tags ?? []).join(', ');
    const description = htmlToText(decodeEntities(j.description ?? ''));
    jobs.push(
      JobSchema.parse({
        id: `remoteok:${j.id}`,
        source: 'remoteok',
        company: decodeEntities(j.company).trim(),
        title: decodeEntities(j.position).trim(),
        location,
        // Todo RemoteOK es remoto; la ubicación indica restricciones ("US Only", etc.).
        remote: inferRemote(location) === 'hybrid' ? 'hybrid' : 'remote',
        url: j.url,
        description: tags ? `${description}\n\nTags: ${tags}` : description,
        postedAt: j.date ? new Date(j.date) : null,
      }),
    );
  }
  return jobs;
}

export function createRemoteOkSource(tags: string[]): SourceAdapter {
  return {
    name: 'remoteok',
    async fetch({ log }): Promise<SourceResult> {
      const urls = [BASE, ...tags.map((t) => `${BASE}?tag=${encodeURIComponent(t)}`)];
      const byId = new Map<string, Job>();
      const errors: string[] = [];
      // Secuencial y sin apuro: es una API gratuita con rate limit.
      for (const url of urls) {
        try {
          for (const job of parseRemoteOk(await getJson(url))) byId.set(job.id, job);
        } catch (err) {
          const msg = `${url}: ${err instanceof Error ? err.message : String(err)}`;
          log.warn(msg);
          errors.push(msg);
        }
      }
      return { jobs: [...byId.values()], errors };
    },
  };
}
