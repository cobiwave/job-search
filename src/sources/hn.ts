import { z } from 'zod';
import { inferRemote, JobSchema, type Job } from '../domain/job.js';
import { getJson } from '../lib/http.js';
import { decodeEntities, htmlToText } from '../lib/html.js';
import type { SourceAdapter, SourceResult } from './types.js';

const ALGOLIA = 'https://hn.algolia.com/api/v1';

const SearchSchema = z.object({
  hits: z.array(z.object({ objectID: z.string(), title: z.string().nullable(), created_at_i: z.number() })),
});

const CommentSchema = z.object({
  id: z.number(),
  text: z.string().nullable().optional(),
  created_at_i: z.number().nullable().optional(),
});
const ThreadSchema = z.object({
  id: z.number(),
  title: z.string().nullable().optional(),
  children: z.array(CommentSchema),
});

const ROLE_RE =
  /engineer|developer|dev\b|front[- ]?end|full[- ]?stack|back[- ]?end|designer|architect|\bcto\b|\blead\b|programmer|roles|positions|hiring|swe\b|sre\b/i;
const LOCATION_RE =
  /remote|on-?site|hybrid|in[- ]office|anywhere|worldwide|global|timezone|\b(us|usa|eu|uk|canada|europe|emea|latam|americas|nyc|sf|bay area)\b|,\s*[A-Z]{2}\b/i;

/** Primer párrafo de un post: "Empresa | Rol | Ubicación | REMOTE | ..." */
export function parseHnHeader(html: string) {
  const firstPara = html.split(/<p>/i)[0] ?? '';
  const header = decodeEntities(firstPara.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const parts = header.split(/\s*\|\s*/).filter(Boolean);
  const company = (parts[0] ?? '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const rest = parts.slice(1);
  const roleParts = rest.filter((p) => ROLE_RE.test(p) && !/^\$|salary|equity|visa/i.test(p));
  const locParts = rest.filter((p) => LOCATION_RE.test(p) && !roleParts.includes(p));
  return {
    header,
    company,
    title: roleParts.join(' / ') || 'Multiple roles',
    location: locParts.join(' | '),
  };
}

/** Parser puro: item de Algolia (hilo con sus comentarios) -> Job[] (un job por post de primer nivel). */
export function parseHnThread(raw: unknown): Job[] {
  const thread = ThreadSchema.parse(raw);
  return thread.children.flatMap((c) => {
    if (!c.text) return []; // borrados / flaggeados
    const h = parseHnHeader(c.text);
    // Sin el formato "A | B" no hay de dónde sacar la empresa con confianza.
    if (!h.company || !h.header.includes('|') || h.company.length > 80) return [];
    return [
      JobSchema.parse({
        id: `hn:${c.id}`,
        source: 'hn',
        company: h.company,
        title: h.title.slice(0, 200),
        location: h.location,
        remote: inferRemote(h.header),
        url: `https://news.ycombinator.com/item?id=${c.id}`,
        description: htmlToText(decodeEntities(c.text)),
        postedAt: c.created_at_i ? new Date(c.created_at_i * 1000) : null,
      }),
    ];
  });
}

/** Encuentra el hilo "Ask HN: Who is hiring?" más reciente publicado por la cuenta oficial. */
export async function findLatestHiringThread(maxAgeDays: number): Promise<string | null> {
  const res = SearchSchema.parse(
    await getJson(`${ALGOLIA}/search_by_date?tags=story,author_whoishiring&hitsPerPage=10`),
  );
  const minTs = Date.now() / 1000 - maxAgeDays * 86_400;
  const hit = res.hits.find((h) => /^Ask HN: Who is hiring\?/i.test(h.title ?? '') && h.created_at_i >= minTs);
  return hit?.objectID ?? null;
}

export function createHnSource(maxThreadAgeDays: number): SourceAdapter {
  return {
    name: 'hn',
    async fetch({ log }): Promise<SourceResult> {
      const threadId = await findLatestHiringThread(maxThreadAgeDays);
      if (!threadId) {
        return { jobs: [], errors: [`No hay hilo "Who is hiring?" de los últimos ${maxThreadAgeDays} días`] };
      }
      log.debug(`Hilo ${threadId}`);
      const jobs = parseHnThread(await getJson(`${ALGOLIA}/items/${threadId}`, { timeoutMs: 60_000 }));
      return { jobs, errors: [] };
    },
  };
}
