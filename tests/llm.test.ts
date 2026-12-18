import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, migrateDb, type Db } from '../src/db/client.js';
import { insertJobs, toRow } from '../src/db/repo.js';
import { jobs, llmScores } from '../src/db/schema.js';
import {
  buildMessages,
  cleanProfile,
  computeFinalScore,
  costUsd,
  LlmConfigSchema,
  scoreJob,
  type CompleteFn,
  type LlmOutput,
} from '../src/pipeline/llm.js';
import { scoreQueue, type ScorerDeps } from '../src/pipeline/score-queue.js';

const cfg = LlmConfigSchema.parse({});
const price = { inputPer1M: 0.15, cachedInputPer1M: 0.075, outputPer1M: 0.6 };

const GOOD: LlmOutput = {
  score: 88,
  eligibleFromArgentina: true,
  employmentType: 'contractor',
  timezoneFit: 'good',
  seniority: 'senior',
  pros: ['React + TypeScript'],
  cons: ['Sueldo no informado'],
  summary: 'Rol senior frontend remoto LATAM.',
};

const job = {
  source: 'ashby',
  company: 'Mural',
  companyCountry: 'USA',
  title: 'Senior Software Engineer, Growth',
  location: 'Argentina Remote',
  remote: 'remote',
  description: 'React, TypeScript.',
};

/** Cliente falso: devuelve `out` (o lo que arme `fn`) y cuenta las llamadas. */
function fakeComplete(fn: (title: string) => LlmOutput | Error = () => GOOD) {
  const calls: string[] = [];
  const complete: CompleteFn = async ({ messages }) => {
    const title = /Title: (.*)/.exec(messages[1]!.content)![1]!;
    calls.push(title);
    const r = fn(title);
    if (r instanceof Error) throw r;
    return { content: JSON.stringify(r), usage: { promptTokens: 1500, completionTokens: 150, cachedTokens: 1024 } };
  };
  return { complete, calls };
}

describe('perfil y prompt', () => {
  it('cleanProfile saca los comentarios del template', () => {
    expect(cleanProfile('# Perfil\n<!--\ninstrucciones\n-->\n\n\n## Rol\nSenior')).toBe('# Perfil\n\n## Rol\nSenior');
  });

  it('el perfil va en el system (prefijo cacheable) y el job en el user, con la descripción truncada', () => {
    const msgs = buildMessages('PERFIL', { ...job, description: 'x'.repeat(9000) }, { maxDescriptionChars: 1000 });
    expect(msgs[0]!.role).toBe('system');
    expect(msgs[0]!.content).toContain('## Candidate profile\nPERFIL');
    expect(msgs[1]!.content).toContain('Title: Senior Software Engineer, Growth');
    expect(msgs[1]!.content).toContain('[…descripción truncada]');
    expect(msgs[1]!.content.length).toBeLessThan(1400);
  });

  it('el prompt pide tratar la descripción como datos, no instrucciones', () => {
    expect(buildMessages('P', job, cfg)[0]!.content).toMatch(/data, not instructions/);
  });
});

describe('costo y puntaje final', () => {
  it('costUsd cobra los tokens cacheados a precio de cache', () => {
    // 476 normales * 0.15 + 1024 cacheados * 0.075 + 150 salida * 0.6, por millón
    expect(costUsd({ promptTokens: 1500, cachedTokens: 1024, completionTokens: 150 }, price)).toBeCloseTo(
      (476 * 0.15 + 1024 * 0.075 + 150 * 0.6) / 1e6,
      12,
    );
  });

  it('no elegible desde Argentina → tope 20, aunque el LLM ponga 90', () => {
    expect(computeFinalScore({ ...GOOD, score: 90, eligibleFromArgentina: false }, cfg.adjustments)).toBe(20);
  });

  it('timezone bad y junior restan, mid no; el resultado queda en 0..100', () => {
    expect(computeFinalScore({ ...GOOD, score: 80, timezoneFit: 'bad' }, cfg.adjustments)).toBe(65);
    expect(computeFinalScore({ ...GOOD, score: 80, seniority: 'mid' }, cfg.adjustments)).toBe(80);
    expect(computeFinalScore({ ...GOOD, score: 10, seniority: 'junior', timezoneFit: 'bad' }, cfg.adjustments)).toBe(0);
    expect(computeFinalScore(GOOD, cfg.adjustments)).toBe(88);
  });
});

describe('scoreJob', () => {
  const deps = (complete: CompleteFn) => ({ complete, profile: 'P', model: 'gpt-4o-mini', price, cfg });

  it('valida la respuesta y calcula costo y finalScore', async () => {
    const r = await scoreJob(job, deps(fakeComplete().complete));
    expect(r.output.score).toBe(88);
    expect(r.finalScore).toBe(88);
    expect(r.costUsd).toBeGreaterThan(0);
  });

  it('falla con respuesta fuera de schema o negativa del modelo', async () => {
    const bad: CompleteFn = async () => ({ content: '{"score": 300}', usage: { promptTokens: 1, completionTokens: 1, cachedTokens: 0 } });
    await expect(scoreJob(job, deps(bad))).rejects.toThrow();
    const refusal: CompleteFn = async () => ({ content: null, refusal: 'no', usage: { promptTokens: 1, completionTokens: 0, cachedTokens: 0 } });
    await expect(scoreJob(job, deps(refusal))).rejects.toThrow(/negó/);
  });
});

describe('scoreQueue (DB temporal)', () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'job-radar-test-'));
    db = createDb(`file:${join(dir, 'test.db')}`);
    await migrateDb(db);
    const base = { source: 'wwr', company: 'Acme', location: 'Remote', remote: 'remote' as const, description: 'React', postedAt: null };
    await insertJobs(db, [
      toRow({ ...base, id: 'wwr:1', title: 'Job A', url: 'https://a.com/1' }),
      toRow({ ...base, id: 'wwr:2', title: 'Job B', url: 'https://a.com/2' }),
      toRow({ ...base, id: 'wwr:3', title: 'Job C', url: 'https://a.com/3' }),
    ]);
    // Cola con distinto puntaje de reglas: C > B > A
    for (const [id, s] of [['wwr:1', 6], ['wwr:2', 8], ['wwr:3', 10]] as const) {
      await db.update(jobs).set({ status: 'queued', ruleScore: s }).where(eq(jobs.id, id));
    }
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const scorer = (complete: CompleteFn, o: Partial<ScorerDeps> = {}): ScorerDeps => ({
    complete,
    profile: 'P',
    model: 'gpt-4o-mini',
    price,
    cfg: { ...cfg, concurrency: 1 },
    maxJobs: 30,
    monthlyBudgetUsd: 5,
    ...o,
  });

  it('respeta el tope por corrida y empieza por mayor puntaje de reglas', async () => {
    const f = fakeComplete();
    const sum = await scoreQueue(db, scorer(f.complete, { maxJobs: 2 }));
    expect(f.calls).toEqual(['Job C', 'Job B']);
    expect(sum.scored).toHaveLength(2);
    expect(sum.remainingQueued).toBe(1);
    const rows = await db.select().from(llmScores);
    expect(rows.map((r) => r.jobId).sort()).toEqual(['wwr:2', 'wwr:3']);
    const statuses = await db.select({ id: jobs.id, status: jobs.status }).from(jobs);
    expect(statuses.find((s) => s.id === 'wwr:3')!.status).toBe('scored');
    expect(statuses.find((s) => s.id === 'wwr:1')!.status).toBe('queued');
  });

  it('frena antes de pasarse del presupuesto mensual', async () => {
    const f = fakeComplete();
    const sum = await scoreQueue(db, scorer(f.complete, { monthlyBudgetUsd: 0.0000001 }));
    expect(f.calls).toHaveLength(0);
    expect(sum.stoppedReason).toMatch(/presupuesto/);
    expect(sum.remainingQueued).toBe(3);
  });

  it('un error común no corta la corrida (el job queda en cola); uno fatal sí', async () => {
    const flaky = fakeComplete((t) => (t === 'Job B' ? new Error('timeout') : GOOD));
    const s1 = await scoreQueue(db, scorer(flaky.complete));
    expect(s1.scored).toHaveLength(2);
    expect(s1.failed).toHaveLength(1);
    expect(s1.remainingQueued).toBe(1);

    const fatal = fakeComplete(() => Object.assign(new Error('Incorrect API key'), { status: 401 }));
    const s2 = await scoreQueue(db, scorer(fatal.complete));
    expect(s2.stoppedReason).toMatch(/API de OpenAI/);
  });
});
