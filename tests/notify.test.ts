import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, migrateDb, type Db } from '../src/db/client.js';
import { findNotifiable, insertJobs, saveLlmScore, toRow, type TopRow } from '../src/db/repo.js';
import { jobs, notifications } from '../src/db/schema.js';
import { TelegramError, type SendFn } from '../src/lib/telegram.js';
import {
  escapeHtml,
  formatJobMessage,
  formatRunSummary,
  htmlToPlain,
  markAllSeen,
  notifyQueue,
  type RunReport,
} from '../src/pipeline/notify.js';

const NOW = new Date('2026-12-05T12:00:00Z');

function row(over: { job?: Partial<TopRow['job']>; score?: Partial<TopRow['score']> } = {}): TopRow {
  return {
    job: {
      id: 'ashby:1',
      source: 'ashby',
      company: 'Mural',
      companyCountry: 'USA',
      title: 'Senior Software Engineer, Growth',
      location: 'Argentina Remote',
      remote: 'remote',
      url: 'https://jobs.ashbyhq.com/mural/1?a=1&b=2',
      urlNormalized: 'x',
      companyTitleKey: 'x',
      description: '',
      postedAt: new Date('2026-12-02T12:00:00Z'),
      firstSeenAt: NOW,
      status: 'scored',
      ruleScore: 9,
      passedRules: true,
      ruleReasons: [],
      discardRule: null,
      discardReason: null,
      rulesEvaluatedAt: NOW,
      userStatus: null,
      ...over.job,
    },
    score: {
      id: 1,
      jobId: 'ashby:1',
      model: 'gpt-4.1-mini',
      score: 90,
      finalScore: 90,
      eligibleFromArgentina: true,
      employmentType: 'contractor',
      timezoneFit: 'good',
      seniority: 'senior',
      pros: ['React + TypeScript', 'Remoto desde Argentina'],
      cons: ['Sueldo no informado'],
      summary: 'Rol senior frontend remoto para Argentina.',
      promptTokens: 0,
      completionTokens: 0,
      costUsd: 0,
      createdAt: NOW,
      ...over.score,
    },
  };
}

describe('formato', () => {
  it('escapeHtml escapa &, <, > y comillas', () => {
    expect(escapeHtml(`<b>"A&B"</b>`)).toBe('&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;');
  });

  it('mensaje de un job', () => {
    expect(formatJobMessage(row(), 75, NOW)).toMatchInlineSnapshot(`
      "★ <b>90</b> · <b>Mural</b>
      <a href="https://jobs.ashbyhq.com/mural/1?a=1&amp;b=2">Senior Software Engineer, Growth</a>
      Argentina Remote · AR ✔ · TZ ✔ · senior · contractor

      <i>Rol senior frontend remoto para Argentina.</i>

      ✅ React + TypeScript
      ✅ Remoto desde Argentina
      ⚠️ Sueldo no informado

      <code>ashby · publicado hace 3d</code>"
    `);
  });

  it('escapa HTML en título, empresa y pros (no rompe el parse_mode)', () => {
    const msg = formatJobMessage(
      row({ job: { title: 'Frontend <React> & Next', company: 'A&B' }, score: { pros: ['<script>'] } }),
      75,
      NOW,
    );
    expect(msg).toContain('Frontend &lt;React&gt; &amp; Next');
    expect(msg).toContain('<b>A&amp;B</b>');
    expect(msg).toContain('✅ &lt;script&gt;');
    expect(htmlToPlain(msg)).toContain('Frontend <React> & Next');
  });

  it('sin ★ bajo el umbral, valores desconocidos y sin fecha', () => {
    const msg = formatJobMessage(
      row({
        job: { postedAt: null, location: '' },
        score: { finalScore: 60, eligibleFromArgentina: null, timezoneFit: 'unknown', employmentType: 'unknown', seniority: 'staff_plus' },
      }),
      75,
      NOW,
    );
    expect(msg.startsWith('<b>60</b>')).toBe(true);
    expect(msg).toContain('? · AR ? · TZ ? · staff+ · contratación ?');
    expect(msg).toContain('<code>ashby</code>');
  });

  it('recorta textos largos y queda bajo el límite de Telegram', () => {
    const long = 'x'.repeat(5000);
    const msg = formatJobMessage(row({ job: { title: long }, score: { summary: long, pros: Array(5).fill(long), cons: Array(5).fill(long) } }), 75, NOW);
    expect(msg.length).toBeLessThan(4096);
  });

  it('resumen de corrida sin novedades (se manda igual)', () => {
    const r: RunReport = {
      runId: 7,
      newJobs: 0,
      passedRules: 0,
      llmScored: 0,
      llmSkipped: null,
      queued: 0,
      notified: 0,
      pendingNotify: 0,
      costUsd: 0,
      monthSpendUsd: 0.16,
      monthBudgetUsd: 5,
      sourceErrors: { greenhouse: 0, lever: 2 },
    };
    expect(formatRunSummary(r)).toMatchInlineSnapshot(`
      "📡 <b>job-radar</b> · corrida #7
      Nuevos: 0 · pasan reglas: 0 · puntuados: 0
      ★ Notificados: 0
      LLM: US$0.0000 · mes US$0.16 de US$5
      ⚠️ Fuentes con error: lever (2)
      <i>Sin novedades.</i>"
    `);
  });
});

describe('notifyQueue', () => {
  let dir: string;
  let db: Db;

  /** Inserta jobs con su puntaje y los deja en `scored`. */
  async function seed(scores: Record<string, number>) {
    const base = { source: 'wwr', company: 'Acme', location: 'Remote', remote: 'remote' as const, description: 'React', postedAt: null };
    for (const [id, finalScore] of Object.entries(scores)) {
      await insertJobs(db, [toRow({ ...base, id, title: `Job ${id}`, url: `https://a.com/${id}` })]);
      await db.update(jobs).set({ status: 'queued' }).where(eq(jobs.id, id));
      await saveLlmScore(db, {
        jobId: id,
        model: 'm',
        score: finalScore,
        finalScore,
        eligibleFromArgentina: true,
        employmentType: 'contractor',
        timezoneFit: 'good',
        seniority: 'senior',
        pros: [],
        cons: [],
        summary: 's',
        promptTokens: 0,
        completionTokens: 0,
        costUsd: 0,
      });
    }
  }

  const status = async (id: string) => (await db.select().from(jobs).where(eq(jobs.id, id)))[0]!.status;

  function fakeSend(fail: (html: string) => Error | null = () => null) {
    const sent: string[] = [];
    let n = 100;
    const send: SendFn = async (html) => {
      const err = fail(html);
      if (err) throw err;
      sent.push(html);
      return { messageId: n++ };
    };
    return { send, sent };
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'job-radar-notify-'));
    db = createDb(`file:${join(dir, 'test.db')}`);
    await migrateDb(db);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('manda solo ≥ umbral, mejor primero, y los pasa a notified con el message_id', async () => {
    await seed({ 'wwr:a': 80, 'wwr:b': 95, 'wwr:c': 60 });
    const { send, sent } = fakeSend();
    const sum = await notifyQueue(db, { send, minScore: 75, maxPerRun: 10, delayMs: 0 });

    expect(sum.sent.map((s) => s.row.job.id)).toEqual(['wwr:b', 'wwr:a']);
    expect(sent).toHaveLength(2);
    expect(await status('wwr:b')).toBe('notified');
    expect(await status('wwr:c')).toBe('scored');
    const notif = await db.select().from(notifications);
    expect(notif.map((n) => [n.jobId, n.telegramMessageId])).toEqual([
      ['wwr:b', 100],
      ['wwr:a', 101],
    ]);

    // Segunda corrida: no repite.
    const again = await notifyQueue(db, { send, minScore: 75, maxPerRun: 10, delayMs: 0 });
    expect(again.sent).toHaveLength(0);
  });

  it('respeta el tope y avisa "+N más"', async () => {
    await seed({ 'wwr:a': 80, 'wwr:b': 90, 'wwr:c': 85 });
    const { send, sent } = fakeSend();
    const sum = await notifyQueue(db, { send, minScore: 75, maxPerRun: 2, delayMs: 0 });
    expect(sum.sent).toHaveLength(2);
    expect(sum.remaining).toBe(1);
    expect(sent.at(-1)).toMatch(/^\+1 más/);
  });

  it('sin aviso de pendientes con announceRemaining: false', async () => {
    await seed({ 'wwr:a': 80, 'wwr:b': 90 });
    const { send, sent } = fakeSend();
    await notifyQueue(db, { send, minScore: 75, maxPerRun: 1, delayMs: 0, announceRemaining: false });
    expect(sent).toHaveLength(1);
  });

  it('si un envío falla queda en scored y se reintenta; los demás siguen', async () => {
    await seed({ 'wwr:a': 80, 'wwr:b': 90 });
    const { send } = fakeSend((html) => (html.includes('Job wwr:b') ? new TelegramError('Bad Gateway', 502) : null));
    const sum = await notifyQueue(db, { send, minScore: 75, maxPerRun: 10, delayMs: 0 });
    expect(sum.sent.map((s) => s.row.job.id)).toEqual(['wwr:a']);
    expect(sum.failed).toHaveLength(1);
    expect(sum.remaining).toBe(1);
    expect(await status('wwr:b')).toBe('scored');
    expect((await findNotifiable(db, 75)).map((r) => r.job.id)).toEqual(['wwr:b']);
  });

  it('un error fatal (token inválido) frena el resto', async () => {
    await seed({ 'wwr:a': 80, 'wwr:b': 90 });
    const send = vi.fn<SendFn>().mockRejectedValue(new TelegramError('Unauthorized', 401));
    const sum = await notifyQueue(db, { send, minScore: 75, maxPerRun: 10, delayMs: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(sum.stoppedReason).toBe('Unauthorized');
    expect(sum.remaining).toBe(2);
  });

  it('dry-run imprime y no marca nada', async () => {
    await seed({ 'wwr:a': 80 });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const sum = await notifyQueue(db, { send: null, minScore: 75, maxPerRun: 10, delayMs: 0 });
    spy.mockRestore();
    expect(sum.dryRun).toBe(true);
    expect(sum.sent).toHaveLength(1);
    expect(await status('wwr:a')).toBe('scored');
    expect(await db.select().from(notifications)).toHaveLength(0);
  });

  it('usa el último puntaje del job', async () => {
    await seed({ 'wwr:a': 90 });
    // Re-puntuado más bajo: ya no califica.
    await db.update(jobs).set({ status: 'queued' }).where(eq(jobs.id, 'wwr:a'));
    await saveLlmScore(db, {
      jobId: 'wwr:a', model: 'm', score: 50, finalScore: 50, eligibleFromArgentina: true, employmentType: 'contractor',
      timezoneFit: 'good', seniority: 'senior', pros: [], cons: [], summary: 's', promptTokens: 0, completionTokens: 0, costUsd: 0,
    });
    expect(await findNotifiable(db, 75)).toHaveLength(0);
  });

  it('markAllSeen marca el backlog sin mandar (message_id null)', async () => {
    await seed({ 'wwr:a': 80, 'wwr:b': 60 });
    const rows = await markAllSeen(db, 75);
    expect(rows.map((r) => r.job.id)).toEqual(['wwr:a']);
    expect(await status('wwr:a')).toBe('notified');
    expect((await db.select().from(notifications))[0]!.telegramMessageId).toBeNull();
    expect(await status('wwr:b')).toBe('scored');
  });
});
