import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { JobSchema, type Job } from '../src/domain/job.js';

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

export const fixtureJson = (name: string): unknown => JSON.parse(fixture(name));

/** Invariantes que todo adapter debe cumplir. */
export function expectValidJobs(jobs: Job[], source: string) {
  expect(jobs.length).toBeGreaterThan(0);
  const ids = new Set<string>();
  for (const j of jobs) {
    expect(() => JobSchema.parse(j)).not.toThrow();
    expect(j.source).toBe(source);
    expect(j.id.startsWith(`${source}:`)).toBe(true);
    expect(j.company.trim()).not.toBe('');
    expect(j.title.trim()).not.toBe('');
    expect(j.description).not.toMatch(/<\/?(p|div|li|ul|br|strong)\b|&lt;|&amp;|&nbsp;/i);
    expect(ids.has(j.id)).toBe(false);
    ids.add(j.id);
  }
}
