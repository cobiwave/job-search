import type { Db } from '../db/client.js';
import { findNotifiable, markNotified, type TopRow } from '../db/repo.js';
import { createLogger } from '../lib/logger.js';
import { isFatalTelegramError, type SendFn } from '../lib/telegram.js';

const log = createLogger('notify');

// ── Formato ─────────────────────────────────────────────────────────────────

/** Escape para parse_mode HTML de Telegram (texto y atributos). */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Versión de consola de un mensaje HTML (para dry-run y para mostrar lo enviado). */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, (_, href: string, text: string) => `${text}\n${href}`)
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

const ELIGIBLE = (v: boolean | null) => (v === true ? 'AR ✔' : v === false ? 'AR ✘' : 'AR ?');
const TIMEZONE: Record<string, string> = { good: 'TZ ✔', ok: 'TZ ~', bad: 'TZ ✘', unknown: 'TZ ?' };
const SENIORITY: Record<string, string> = { staff_plus: 'staff+', unknown: 'seniority ?' };
const EMPLOYMENT: Record<string, string> = {
  contractor: 'contractor',
  employee: 'relación de dependencia',
  eor: 'EOR',
  unknown: 'contratación ?',
};

function age(postedAt: Date | null, now: Date): string | null {
  if (!postedAt) return null;
  const days = Math.floor((now.getTime() - postedAt.getTime()) / 86_400_000);
  if (days <= 0) return 'publicado hoy';
  return days === 1 ? 'publicado ayer' : `publicado hace ${days}d`;
}

/**
 * Mensaje de un job. Función pura: mismo input, mismo texto (testeable con snapshot).
 * El largo queda muy por debajo del límite de 4.096 caracteres de Telegram.
 */
export function formatJobMessage({ job, score: s }: TopRow, minScore: number, now = new Date()): string {
  const star = s.finalScore >= minScore ? '★ ' : '';
  const meta = [
    clip(job.location || '?', 60),
    ELIGIBLE(s.eligibleFromArgentina),
    TIMEZONE[s.timezoneFit] ?? s.timezoneFit,
    SENIORITY[s.seniority] ?? s.seniority,
    EMPLOYMENT[s.employmentType] ?? s.employmentType,
  ].map(escapeHtml);

  const lines = [
    `${star}<b>${s.finalScore}</b> · <b>${escapeHtml(clip(job.company, 80))}</b>`,
    `<a href="${escapeHtml(job.url)}">${escapeHtml(clip(job.title, 150))}</a>`,
    meta.join(' · '),
    '',
    `<i>${escapeHtml(clip(s.summary, 600))}</i>`,
  ];
  if (s.pros.length || s.cons.length) lines.push('');
  for (const p of s.pros.slice(0, 5)) lines.push(`✅ ${escapeHtml(clip(p, 200))}`);
  for (const c of s.cons.slice(0, 5)) lines.push(`⚠️ ${escapeHtml(clip(c, 200))}`);

  const footer = [job.source, age(job.postedAt, now)].filter(Boolean).join(' · ');
  lines.push('', `<code>${escapeHtml(footer)}</code>`);
  return lines.join('\n');
}

export interface RunReport {
  runId: number;
  newJobs: number;
  passedRules: number;
  llmScored: number;
  llmSkipped: string | null;
  queued: number;
  notified: number;
  pendingNotify: number;
  costUsd: number;
  monthSpendUsd: number;
  monthBudgetUsd: number;
  sourceErrors: Record<string, number>;
}

/** Resumen de la corrida. Se manda siempre (aunque todo dé 0): confirma que el cron corre. */
export function formatRunSummary(r: RunReport): string {
  const lines = [
    `📡 <b>job-radar</b> · corrida #${r.runId}`,
    `Nuevos: ${r.newJobs} · pasan reglas: ${r.passedRules} · puntuados: ${r.llmScored}`,
    `★ Notificados: ${r.notified}${r.pendingNotify ? ` (+${r.pendingNotify} pendientes)` : ''}`,
  ];
  if (r.llmSkipped) lines.push(`LLM: no corrió (${escapeHtml(r.llmSkipped)})`);
  else lines.push(`LLM: US$${r.costUsd.toFixed(4)} · mes US$${r.monthSpendUsd.toFixed(2)} de US$${r.monthBudgetUsd}`);
  if (r.queued) lines.push(`En cola para el LLM: ${r.queued}`);
  const errs = Object.entries(r.sourceErrors).filter(([, n]) => n > 0);
  if (errs.length) lines.push(`⚠️ Fuentes con error: ${errs.map(([s, n]) => `${escapeHtml(s)} (${n})`).join(', ')}`);
  if (!r.notified && !r.newJobs) lines.push('<i>Sin novedades.</i>');
  return lines.join('\n');
}

// ── Envío ───────────────────────────────────────────────────────────────────

export interface NotifierDeps {
  /** null = dry-run: imprime los mensajes en consola, no manda ni marca nada. */
  send: SendFn | null;
  minScore: number;
  /** Tope de mensajes de jobs por corrida (MAX_NOTIFICATIONS). */
  maxPerRun: number;
  /** Pausa entre mensajes (Telegram: ~1 por segundo por chat). */
  delayMs?: number;
  /** Al final, mandar "+N más" si quedaron jobs fuera del tope (default true). */
  announceRemaining?: boolean;
  now?: Date;
}

export interface NotifySummary {
  sent: { row: TopRow; messageId: number | null }[];
  failed: { row: TopRow; error: string }[];
  /** Jobs que superan el umbral y quedaron sin mandar por el tope. */
  remaining: number;
  stoppedReason: string | null;
  dryRun: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Manda los jobs `scored` con finalScore >= minScore que no se notificaron, mejor primero.
 * Si un envío sale bien: fila en `notifications` + job en `notified`. Si falla: queda en `scored`
 * y se reintenta en la próxima corrida. Un error fatal (token, chat) frena el resto.
 */
export async function notifyQueue(db: Db, deps: NotifierDeps): Promise<NotifySummary> {
  const all = await findNotifiable(db, deps.minScore);
  const batch = all.slice(0, deps.maxPerRun);
  const sum: NotifySummary = {
    sent: [],
    failed: [],
    remaining: all.length - batch.length,
    stoppedReason: null,
    dryRun: deps.send === null,
  };
  const delay = deps.delayMs ?? 1100;

  for (const [i, row] of batch.entries()) {
    const html = formatJobMessage(row, deps.minScore, deps.now);
    if (!deps.send) {
      console.log(`\n── [dry-run] mensaje ${i + 1}/${batch.length} ──\n${htmlToPlain(html)}`);
      sum.sent.push({ row, messageId: null });
      continue;
    }
    if (i > 0 && delay) await sleep(delay);
    try {
      const { messageId } = await deps.send(html);
      await markNotified(db, row.job.id, messageId);
      sum.sent.push({ row, messageId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sum.failed.push({ row, error: msg });
      if (isFatalTelegramError(err)) {
        sum.stoppedReason = msg;
        log.error(`Error fatal de Telegram, se frena el envío: ${msg}`);
        break;
      }
      log.warn(`No se pudo notificar ${row.job.id}: ${msg}`);
    }
  }

  if (sum.remaining > 0 && deps.send && !sum.stoppedReason && deps.announceRemaining !== false) {
    try {
      if (delay) await sleep(delay);
      await deps.send(`+${sum.remaining} más con ★ que no entraron en esta corrida. Ver <code>npm run top</code>.`);
    } catch (err) {
      log.warn(`No se pudo mandar el aviso de pendientes: ${err instanceof Error ? err.message : err}`);
    }
  }

  // Pendientes reales al terminar: fuera del tope, fallidos y los que no se intentaron por un error fatal.
  if (!sum.dryRun) sum.remaining = (await findNotifiable(db, deps.minScore)).length;
  log.info(
    `Telegram${sum.dryRun ? ' (dry-run)' : ''}: ${sum.sent.length} enviados, ${sum.failed.length} con error, ` +
      `${sum.remaining} pendientes`,
  );
  return sum;
}

/** Marca como vistos (sin mandar) todos los que hoy se notificarían. Para el backlog. */
export async function markAllSeen(db: Db, minScore: number): Promise<TopRow[]> {
  const rows = await findNotifiable(db, minScore);
  for (const r of rows) await markNotified(db, r.job.id, null);
  return rows;
}
