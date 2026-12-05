import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGreenhouse } from '../../src/sources/greenhouse.js';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/greenhouse-wizeline.json', import.meta.url), 'utf8'));

describe('parseGreenhouse', () => {
  const jobs = parseGreenhouse(fixture, { name: 'Wizeline', country: 'Mexico' });

  it('normaliza todos los jobs del fixture', () => {
    expect(jobs).toHaveLength(fixture.jobs.length);
  });

  it('mapea los campos al tipo Job', () => {
    const j = jobs[0]!;
    const raw = fixture.jobs[0];
    expect(j.id).toBe(`greenhouse:${raw.id}`);
    expect(j.source).toBe('greenhouse');
    expect(j.company).toBe('Wizeline');
    expect(j.companyCountry).toBe('Mexico');
    expect(j.title).toBe(raw.title.trim());
    expect(j.location).toBe(raw.location.name);
    expect(j.url).toBe(raw.absolute_url);
    expect(j.postedAt).toBeInstanceOf(Date);
  });

  it('decodifica y limpia el HTML de la descripción', () => {
    for (const j of jobs) {
      expect(j.description).not.toMatch(/&lt;|<\/?[a-z]+>|&amp;|&nbsp;/i);
      expect(j.description.length).toBeGreaterThan(50);
    }
  });

  it('infiere hybrid desde el título', () => {
    const hybrid = jobs.find((j) => /hybrid/i.test(j.title));
    if (hybrid) expect(hybrid.remote).toBe('hybrid');
  });

  it('falla con una respuesta con forma inesperada', () => {
    expect(() => parseGreenhouse({ foo: 1 }, { name: 'X', country: 'USA' })).toThrow();
  });
});
