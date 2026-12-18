import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadRules } from '../src/config/load.js';
import { buildFunnel, formatFunnel } from '../src/pipeline/funnel.js';
import { compileRules, evaluateJob, type RuleInput } from '../src/pipeline/rules.js';
import { parseGetOnBoard } from '../src/sources/getonboard.js';
import { parseHnThread } from '../src/sources/hn.js';

// Se testea contra el config/rules.json real: si alguien lo edita y rompe un caso, falla acá.
const rules = loadRules();
const rawConfig = JSON.parse(readFileSync(new URL('../config/rules.json', import.meta.url), 'utf8'));

const REACT_DESC =
  'We build our product with React, TypeScript and Next.js. You will own the design system and work closely with product.';

function job(o: Partial<RuleInput>): RuleInput {
  return {
    source: 'greenhouse',
    company: 'Acme',
    companyCountry: 'USA',
    title: 'Senior Frontend Engineer',
    location: 'Remote',
    remote: 'remote',
    description: REACT_DESC,
    ...o,
  };
}

const evalJob = (o: Partial<RuleInput>) => evaluateJob(job(o), rules);

describe('descartes duros — ubicación', () => {
  it('"USA Only" en la ubicación (WWR) → us_only', () => {
    const r = evalJob({ source: 'wwr', location: 'USA Only' });
    expect(r.passed).toBe(false);
    expect(r.discardRule).toBe('us_only');
    expect(r.discardReason).toContain('USA Only');
  });

  it('"Remote - USA" (Coinbase) → us_only', () => {
    expect(evalJob({ location: 'Remote - USA' }).discardRule).toBe('us_only');
  });

  it('"REMOTE (US only)" en el encabezado de HN → us_only', () => {
    expect(
      evalJob({ source: 'hn', title: 'Senior Fullstack Software Engineer (React / Node.js)', location: 'REMOTE (US only)' })
        .discardRule,
    ).toBe('us_only');
  });

  it('"must reside in the US" en la descripción → us_only', () => {
    const r = evalJob({ description: `${REACT_DESC} Candidates must reside in the United States.` });
    expect(r.discardRule).toBe('us_only');
  });

  it('"anywhere in the U.S" / "Remote within Canada or United States" → us_only aunque WWR diga "Anywhere in the World"', () => {
    const wwr = { source: 'wwr', location: 'Anywhere in the World' };
    expect(
      evalJob({ ...wwr, description: `${REACT_DESC} The majority of our employees can live and work anywhere in the U.S but...` })
        .discardRule,
    ).toBe('us_only');
    expect(
      evalJob({ ...wwr, description: `Headquarters: San Francisco, CA, or Remote within Canada or United States. ${REACT_DESC}` })
        .discardRule,
    ).toBe('us_only');
  });

  it('"(US only)" dentro de la lista de beneficios NO descarta (caso real Upstart)', () => {
    const r = evalJob({
      source: 'wwr',
      location: 'Anywhere in the World',
      description: `${REACT_DESC} * Employee Stock Purchase Plan (ESPP) for eligible employees (US only) * Health Savings Account (US Only)`,
    });
    expect(r.discardRule).not.toBe('us_only');
    expect(r.passed).toBe(true);
  });

  it('"Remote - LATAM" pasa y suma location_latam', () => {
    const r = evalJob({ location: 'Remote - LATAM' });
    expect(r.passed).toBe(true);
    expect(r.reasons.some((x) => x.startsWith('+3 location_latam'))).toBe(true);
  });

  it('"Remote - Canada" → region_only', () => {
    expect(evalJob({ location: 'Remote - Canada' }).discardRule).toBe('region_only');
  });

  it('"EMEA only" → region_only, pero "AMER or EMEA" no', () => {
    expect(evalJob({ location: 'Remote (EMEA only)' }).discardRule).toBe('region_only');
    expect(evalJob({ location: 'REMOTE (AMER or EMEA time zones)' }).discardRule).not.toBe('region_only');
  });
});

describe('modalidad unknown', () => {
  it('"New York" sin mención de remoto → unknown_no_remote', () => {
    const r = evalJob({ location: 'New York, New York, United States', remote: 'unknown' });
    expect(r.discardRule).toBe('unknown_no_remote');
  });

  it('ubicación unknown pero la descripción dice remote → no se descarta por modalidad', () => {
    const r = evalJob({
      location: 'Brazil',
      remote: 'unknown',
      description: `${REACT_DESC} This is a remote position open across Latin America.`,
    });
    expect(r.discardRule).not.toBe('unknown_no_remote');
    expect(r.passed).toBe(true);
  });

  it('"N/A" sin señales (Stripe) → unknown_no_remote', () => {
    expect(evalJob({ location: 'N/A', remote: 'unknown' }).discardRule).toBe('unknown_no_remote');
  });
});

describe('modalidad y seniority', () => {
  it('onsite e hybrid se descartan', () => {
    expect(evalJob({ remote: 'onsite', location: 'Santiago' }).discardRule).toBe('onsite');
    expect(evalJob({ remote: 'hybrid', location: 'Chile' }).discardRule).toBe('hybrid');
  });

  it('hybrid con "Remote" en la ubicación no se descarta por hybrid', () => {
    expect(evalJob({ remote: 'hybrid', location: 'Hybrid/Remote · LATAM' }).discardRule).not.toBe('hybrid');
  });

  it('junior / new grad se descartan', () => {
    expect(evalJob({ title: 'Software Engineer, New Grad - Frontend' }).discardRule).toBe('junior');
    expect(evalJob({ title: 'Desarrollador Front-end Junior' }).discardRule).toBe('junior');
  });

  it('Engineering Manager se descarta, pero "Frontend Engineer, Ads Campaign Manager" no', () => {
    expect(evalJob({ title: 'Senior Engineering Manager, Grafana Frontend' }).discardRule).toBe('not_ic');
    expect(evalJob({ title: 'Frontend Engineer, Ads Campaign Manager' }).discardRule).not.toBe('not_ic');
  });
});

describe('match de título', () => {
  it('título sin frontend → title_mismatch', () => {
    const r = evalJob({ title: 'Senior Backend Engineer' });
    expect(r.discardRule).toBe('title_mismatch');
  });

  it('HN "Multiple roles": busca el match en la primera línea del post', () => {
    // Formato real de HN. "React" no está en ROLE_RE del adapter, así que el título queda "Multiple roles".
    const [hn] = parseHnThread({
      id: 1,
      title: 'Ask HN: Who is hiring?',
      children: [
        {
          id: 46000001,
          created_at_i: 1764633600,
          text: 'Acme Health | React + TypeScript | REMOTE (Americas) | Full-time<p>We are a small team building patient tools.<p>Contractors welcome, paid via Deel.',
        },
      ],
    });
    expect(hn!.title).toBe('Multiple roles');
    const r = evaluateJob(hn!, rules);
    expect(r.discardRule).not.toBe('title_mismatch');
    expect(r.reasons.some((x) => x.includes('react') && x.includes('(title)'))).toBe(true);
    expect(r.reasons.some((x) => x.startsWith('+2 location_global'))).toBe(true);
  });

  it('HN "Multiple roles" sin frontend en la primera línea → title_mismatch (aunque el cuerpo lo mencione)', () => {
    const r = evalJob({
      source: 'hn',
      title: 'Multiple roles',
      location: 'NYC',
      description: 'Starbridge | Multiple roles | NYC | Full-time\n\nSenior Product Engineer (Full-stack, React/TypeScript)',
    });
    expect(r.discardRule).toBe('title_mismatch');
  });

  it('en fuentes que no son HN la primera línea de la descripción no cuenta como título', () => {
    const r = evalJob({ source: 'greenhouse', title: 'Senior Data Analyst', description: 'Frontend team\nSQL and dbt.' });
    expect(r.discardRule).toBe('title_mismatch');
  });

  it('gate genérico: "Senior Software Engineer" + React en la descripción pasa (caso real Mural)', () => {
    const mural = job({ source: 'ashby', title: 'Senior Software Engineer, Growth', location: 'Argentina Remote' });
    const r = evaluateJob(mural, rules);
    expect(r.passed).toBe(true);
    expect(r.reasons[0]).toMatch(/^\+0 generic_title/);
    expect(r.reasons.some((x) => x.startsWith('+3 title_frontend'))).toBe(false);
  });

  it('full-stack en el título suma +3 title_frontend (una sola vez aunque diga también Frontend)', () => {
    for (const title of ['Senior Full-Stack Engineer', 'Fullstack Developer', 'Full Stack Engineer (React)']) {
      const r = evalJob({ title, location: 'Remote - LATAM', description: 'React and TypeScript.' });
      expect(r.reasons.some((x) => x.startsWith('+3 title_frontend'))).toBe(true);
    }
    const both = evalJob({ title: 'Frontend / Full-Stack Engineer', location: 'Remote - LATAM', description: 'React.' });
    expect(both.reasons.filter((x) => x.startsWith('+3 title_frontend'))).toHaveLength(1);
  });

  it('full-stack sin React en la descripción sigue sin pasar el gate', () => {
    expect(evalJob({ title: 'Senior Full-Stack Engineer', location: 'Remote - LATAM', description: 'Go and Postgres.' }).discardRule).toBe('title_mismatch');
  });

  it('gate genérico: sin React (o solo React Native) en la descripción → title_mismatch', () => {
    const base = { title: 'Senior Software Engineer', location: 'Remote - LATAM' };
    expect(evalJob({ ...base, description: 'Go, Kubernetes and Postgres.' }).discardRule).toBe('title_mismatch');
    expect(evalJob({ ...base, description: 'We ship our app with React Native.' }).discardRule).toBe('title_mismatch');
  });

  it('gate genérico: backend en el título resta y queda bajo umbral', () => {
    const r = evalJob({ title: 'Senior Software Engineer, Backend', location: 'Anywhere in the World', companyCountry: null });
    expect(r.reasons.some((x) => x.startsWith('-3 title_non_frontend_area'))).toBe(true);
    expect(r.passed).toBe(false);
  });

  it('gate genérico apagado (enabled: false) → vuelve a exigir título frontend', () => {
    const off = compileRules({ ...rawConfig, titleMatch: { ...rawConfig.titleMatch, generic: { ...rawConfig.titleMatch.generic, enabled: false } } });
    expect(evaluateJob(job({ title: 'Senior Software Engineer, Growth' }), off).discardRule).toBe('title_mismatch');
  });
});

describe('Get on Board: remote_local vs fully_remote', () => {
  const gob = (modality: string, countries: string[], description: string) =>
    parseGetOnBoard({
      data: [
        {
          id: `job-${modality}`,
          attributes: {
            title: 'Desarrollador/a Front-end Senior (React / Next.JS)',
            description: `<p>${description}</p>`,
            remote: true,
            remote_modality: modality,
            countries,
            published_at: 1764633600,
            company: { data: { id: 'bc', attributes: { name: 'BC Tecnología', country: 'Chile' } } },
          },
          links: { public_url: `https://www.getonbrd.com/jobs/job-${modality}` },
        },
      ],
    }).jobs[0]!;

  it('remote_local sin Argentina/LATAM → gob_remote_local', () => {
    const r = evaluateJob(gob('remote_local', ['Remote'], 'Proyecto para cliente en Chile con React y TypeScript.'), rules);
    expect(r.discardRule).toBe('gob_remote_local');
  });

  it('remote_local que menciona Argentina → pasa el descarte', () => {
    const r = evaluateJob(gob('remote_local', ['Remote'], 'Buscamos talento en Argentina. React y TypeScript.'), rules);
    expect(r.discardRule).not.toBe('gob_remote_local');
    expect(r.passed).toBe(true);
  });

  it('fully_remote suma gob_fully_remote y pasa', () => {
    const r = evaluateJob(gob('fully_remote', ['Remote'], 'Equipo distribuido. React, TypeScript y Next.js.'), rules);
    expect(r.passed).toBe(true);
    expect(r.reasons.some((x) => x.startsWith('+2 gob_fully_remote'))).toBe(true);
  });
});

describe('puntaje', () => {
  it('registra el motivo de cada punto con el texto que matcheó', () => {
    const r = evalJob({ location: 'Remote - LATAM' });
    expect(r.reasons).toContain('+3 title_frontend: "Frontend" (title)');
    expect(r.reasons).toContain('+2 senior: "Senior" (title)');
    expect(r.score).toBe(r.reasons.reduce((s, x) => s + Number(x.split(' ')[0]), 0));
  });

  it('bajo umbral queda descartado con below_threshold', () => {
    const r = evalJob({ title: 'Frontend Developer', location: 'Kelowna, British Columbia, Canada', description: 'HTML and CSS.' });
    expect(r.passed).toBe(false);
    expect(r.discardRule).toBe('below_threshold');
    expect(r.discardReason).toMatch(/< umbral/);
  });

  it('remoto atado a otro país LATAM resta puntos', () => {
    const r = evalJob({ title: 'Senior Full-stack Engineer (React/Node) - Mexico/Remote', location: 'Mexico City' });
    expect(r.reasons.some((x) => x.startsWith('-3 location_other_latam_country'))).toBe(true);
  });
});

describe('regex', () => {
  it('\\b es Unicode: "Está" no matchea la zona horaria EST (caso real Get on Board)', () => {
    const tz = (description: string) => evalJob({ description }).reasons.some((x) => x.includes('timezone'));
    expect(tz('Está en Chile. React y TypeScript.')).toBe(false);
    expect(tz('Overlap until 2pm EST. React.')).toBe(true);
  });
});

describe('config', () => {
  it('rechaza regex inválidas e ids repetidos', () => {
    expect(() => compileRules({ ...rawConfig, titleMatch: { patterns: ['(unclosed'] } })).toThrow(/rules.json inválido/);
    const dup = { ...rawConfig, scoring: [...rawConfig.scoring, rawConfig.scoring[0]] };
    expect(() => compileRules(dup)).toThrow(/repetido/);
  });
});

describe('embudo', () => {
  it('cuenta por fuente y por etapa', () => {
    const items = [
      { source: 'wwr', result: evalJob({ source: 'wwr', location: 'USA Only' }) },
      { source: 'wwr', result: evalJob({ source: 'wwr', location: 'Anywhere in the World' }) },
      { source: 'hn', result: evalJob({ source: 'hn', title: 'Backend Engineer', description: 'Acme | Backend Engineer | Remote\nGo, Postgres.' }) },
    ];
    const f = buildFunnel(items, rules);
    expect(f.bySource.wwr).toEqual({ total: 2, passed: 1, us_only: 1 });
    expect(f.bySource.hn).toEqual({ total: 1, passed: 0, title_mismatch: 1 });
    const txt = formatFunnel(f);
    expect(txt).toContain('− us_only');
    expect(txt).toMatch(/= pasan al LLM\s+0\s+1\s+1/);
  });
});
