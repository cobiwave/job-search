import { describe, expect, it } from 'vitest';
import { parseAshby } from '../../src/sources/ashby.js';
import { parseLever } from '../../src/sources/lever.js';
import { expectValidJobs, fixtureJson } from '../helpers.js';

describe('parseLever', () => {
  const raw = fixtureJson('lever-despegar.json') as any[];
  const jobs = parseLever(raw, { name: 'Despegar', country: 'Argentina' });

  it('cumple las invariantes de Job', () => expectValidJobs(jobs, 'lever'));

  it('mapea campos', () => {
    const j = jobs[0]!;
    expect(j.id).toBe(`lever:${raw[0].id}`);
    expect(j.title).toBe(raw[0].text.trim());
    expect(j.url).toBe(raw[0].hostedUrl);
    expect(j.location).toContain(raw[0].categories.location);
    expect(j.postedAt?.getTime()).toBe(raw[0].createdAt);
    expect(j.companyCountry).toBe('Argentina');
  });

  it('usa workplaceType de Lever para la modalidad', () => {
    raw.forEach((r, i) => {
      if (['remote', 'hybrid'].includes(r.workplaceType)) expect(jobs[i]!.remote).toBe(r.workplaceType);
      if (r.workplaceType === 'onsite') expect(jobs[i]!.remote).toBe('onsite');
    });
  });

  it('incluye el contenido de las listas en la descripción', () => {
    const withLists = raw.findIndex((r) => r.lists?.length);
    if (withLists >= 0) expect(jobs[withLists]!.description).toContain(raw[withLists].lists[0].text);
  });
});

describe('parseAshby', () => {
  const raw = fixtureJson('ashby-truelogic.json') as { jobs: any[] };
  const jobs = parseAshby(raw, { name: 'Truelogic', country: 'USA' });

  it('cumple las invariantes de Job', () => expectValidJobs(jobs, 'ashby'));

  it('mapea campos y modalidad', () => {
    const j = jobs[0]!;
    expect(j.title).toBe('Senior Front-end Engineer - Open Application');
    expect(j.location).toBe('LatAm');
    expect(j.remote).toBe('remote');
    expect(j.url).toMatch(/^https:\/\/jobs\.ashbyhq\.com\/truelogic\//);
    expect(j.postedAt).toBeInstanceOf(Date);
  });

  it('omite jobs no listados', () => {
    const hidden = { jobs: [{ ...raw.jobs[0], id: 'x', isListed: false }] };
    expect(parseAshby(hidden, { name: 'T', country: 'USA' })).toHaveLength(0);
  });
});
