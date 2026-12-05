import { describe, expect, it } from 'vitest';
import { parseGetOnBoard } from '../../src/sources/getonboard.js';
import { parseHnHeader, parseHnThread } from '../../src/sources/hn.js';
import { parseRemoteOk } from '../../src/sources/remoteok.js';
import { parseWwr, splitWwrTitle } from '../../src/sources/wwr.js';
import { expectValidJobs, fixture, fixtureJson } from '../helpers.js';

describe('parseRemoteOk', () => {
  const raw = fixtureJson('remoteok.json') as any[];
  const jobs = parseRemoteOk(raw);

  it('ignora el aviso legal del primer elemento', () => {
    expect(jobs).toHaveLength(raw.length - 1);
  });

  it('cumple las invariantes de Job', () => expectValidJobs(jobs, 'remoteok'));

  it('marca todo como remoto y agrega los tags a la descripción', () => {
    for (const j of jobs) expect(j.remote).toBe('remote');
    expect(jobs[0]!.description).toMatch(/Tags: /);
  });
});

describe('parseWwr', () => {
  const jobs = parseWwr(fixture('wwr-frontend.rss'));

  it('cumple las invariantes de Job', () => expectValidJobs(jobs, 'wwr'));

  it('separa empresa y título y toma la región', () => {
    expect(jobs[0]!.company).toBe('ZoomInfo Technologies LLC');
    expect(jobs[0]!.title).toBe('Principal Software Engineer (Applied AI)');
    expect(jobs[0]!.location).toContain('Anywhere in the World');
    expect(jobs[0]!.url).not.toContain('utm_');
  });

  it('splitWwrTitle tolera títulos sin empresa', () => {
    expect(splitWwrTitle('Acme Inc: Senior React Dev: Remote')).toEqual({
      company: 'Acme Inc',
      title: 'Senior React Dev: Remote',
    });
    expect(splitWwrTitle('Sin empresa')).toEqual({ company: 'Unknown', title: 'Sin empresa' });
  });
});

describe('parseHnThread', () => {
  const raw = fixtureJson('hn-whoishiring.json') as any;
  const jobs = parseHnThread(raw);

  it('cumple las invariantes de Job', () => expectValidJobs(jobs, 'hn'));

  it('genera un link al comentario', () => {
    expect(jobs[0]!.url).toBe(`https://news.ycombinator.com/item?id=${raw.children[0].id}`);
  });

  it('ignora comentarios borrados', () => {
    const t = { id: 1, children: [{ id: 2, text: null }, ...raw.children.slice(0, 1)] };
    expect(parseHnThread(t)).toHaveLength(1);
  });
});

describe('parseHnHeader', () => {
  it('extrae empresa, rol y ubicación', () => {
    const h = parseHnHeader(
      'Acme (YC W24) | Senior Frontend Engineer | REMOTE (Americas) | Full-time | $150k-$180k<p>We build things.',
    );
    expect(h.company).toBe('Acme');
    expect(h.title).toBe('Senior Frontend Engineer');
    expect(h.location).toBe('REMOTE (Americas)');
  });

  it('decodifica entidades y usa "Multiple roles" si no hay rol', () => {
    const h = parseHnHeader('Shepherd &amp; Co | ONSITE | San Francisco, CA &#x2F; NYC<p>...');
    expect(h.company).toBe('Shepherd & Co');
    expect(h.location).toContain('CA / NYC');
    expect(h.title).toBe('Multiple roles');
    expect(h.location).toContain('ONSITE');
  });
});

describe('parseGetOnBoard', () => {
  const raw = fixtureJson('getonboard-react.json') as any;
  const { jobs, totalPages } = parseGetOnBoard(raw);

  it('cumple las invariantes de Job', () => expectValidJobs(jobs, 'getonboard'));

  it('lee paginación, empresa y modalidad', () => {
    expect(totalPages).toBe(raw.meta.total_pages);
    expect(jobs[0]!.company).toBe(raw.data[0].attributes.company.data.attributes.name);
    raw.data.forEach((d: any, i: number) => {
      const m = d.attributes.remote_modality;
      if (m === 'fully_remote') expect(jobs[i]!.remote).toBe('remote');
      if (m === 'hybrid') expect(jobs[i]!.remote).toBe('hybrid');
    });
    expect(jobs[0]!.url).toMatch(/^https:\/\/www\.getonbrd\.com\/jobs\//);
  });
});
