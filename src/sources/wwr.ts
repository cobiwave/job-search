import { XMLParser } from 'fast-xml-parser';
import { inferRemote, JobSchema, type Job } from '../domain/job.js';
import { getText } from '../lib/http.js';
import { decodeEntities, htmlToText } from '../lib/html.js';
import type { SourceAdapter, SourceResult } from './types.js';

const xml = new XMLParser({ ignoreAttributes: true, processEntities: true, htmlEntities: true, trimValues: true });

const str = (v: unknown): string => (v == null ? '' : String(v)).trim();

/** Los títulos de WWR vienen como "Empresa: Puesto". */
export function splitWwrTitle(raw: string): { company: string; title: string } {
  const i = raw.indexOf(':');
  if (i <= 0) return { company: 'Unknown', title: raw.trim() };
  return { company: raw.slice(0, i).trim(), title: raw.slice(i + 1).trim() };
}

export function parseWwr(rss: string): Job[] {
  const doc = xml.parse(rss);
  const rawItems = doc?.rss?.channel?.item ?? [];
  const items: Record<string, unknown>[] = Array.isArray(rawItems) ? rawItems : [rawItems];

  return items.flatMap((it) => {
    const link = str(it.guid) || str(it.link);
    const { company, title } = splitWwrTitle(decodeEntities(str(it.title)));
    if (!link || !title) return [];
    const region = str(it.region);
    const country = str(it.country);
    const location = [region, country].filter(Boolean).join(' / ');
    const pub = str(it.pubDate);
    return [
      JobSchema.parse({
        id: `wwr:${link.replace(/^https?:\/\/(www\.)?weworkremotely\.com\/remote-jobs\//, '').replace(/\?.*$/, '')}`,
        source: 'wwr',
        company,
        title,
        location,
        remote: inferRemote(location) === 'hybrid' ? 'hybrid' : 'remote',
        url: link,
        description: htmlToText(decodeEntities(str(it.description))),
        postedAt: pub ? new Date(pub) : null,
      }),
    ];
  });
}

export function createWwrSource(feeds: string[]): SourceAdapter {
  return {
    name: 'wwr',
    async fetch({ log }): Promise<SourceResult> {
      const byId = new Map<string, Job>();
      const errors: string[] = [];
      for (const feed of feeds) {
        try {
          for (const job of parseWwr(await getText(feed))) byId.set(job.id, job);
        } catch (err) {
          const msg = `${feed}: ${err instanceof Error ? err.message : String(err)}`;
          log.warn(msg);
          errors.push(msg);
        }
      }
      return { jobs: [...byId.values()], errors };
    },
  };
}
