import { describe, expect, it } from 'vitest';
import { companyTitleKey, normalizeUrl } from '../src/pipeline/dedup.js';

describe('normalizeUrl', () => {
  it('saca tracking, www, fragmento y slash final', () => {
    expect(normalizeUrl('https://www.linkedin.com/jobs/view/123/?refId=abc&trackingId=x&trk=y#top')).toBe(
      'linkedin.com/jobs/view/123',
    );
  });

  it('mantiene params relevantes y los ordena', () => {
    expect(normalizeUrl('https://Example.com/careers/job?utm_source=x&gh_jid=6825062')).toBe(
      'example.com/careers/job?gh_jid=6825062',
    );
    expect(normalizeUrl('https://a.com/j?b=2&a=1')).toBe(normalizeUrl('http://a.com/j?a=1&b=2'));
  });

  it('no explota con URLs inválidas', () => {
    expect(normalizeUrl('  not a url ')).toBe('not a url');
  });
});

describe('companyTitleKey', () => {
  it('unifica variantes de escritura del mismo puesto', () => {
    expect(companyTitleKey('Acme, Inc.', 'Sr. Front-End Engineer')).toBe(
      companyTitleKey('acme', 'Senior Frontend Engineer'),
    );
  });

  it('distingue seniority y ubicación', () => {
    expect(companyTitleKey('Acme', 'Senior Frontend Engineer')).not.toBe(
      companyTitleKey('Acme', 'Staff Frontend Engineer'),
    );
    expect(companyTitleKey('Acme', 'Frontend Engineer (LATAM)')).not.toBe(
      companyTitleKey('Acme', 'Frontend Engineer (US)'),
    );
  });
});
