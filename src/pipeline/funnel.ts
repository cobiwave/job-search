import { BELOW_THRESHOLD, TITLE_MISMATCH, type CompiledRules, type RuleResult } from './rules.js';

/** Conteos por etapa del embudo: total → cada descarte → bajo umbral → pasan. */
export interface Funnel {
  /** Etapas en orden: title_mismatch, cada hardDiscard, below_threshold. */
  stages: string[];
  /** source -> etapa -> cantidad (incluye `total` y `passed`). */
  bySource: Record<string, Record<string, number>>;
}

export function buildFunnel(
  items: { source: string; result: RuleResult }[],
  rules: CompiledRules,
): Funnel {
  const stages = [TITLE_MISMATCH, ...rules.hardDiscards.map((r) => r.id), BELOW_THRESHOLD];
  const bySource: Funnel['bySource'] = {};
  for (const { source, result } of items) {
    const row = (bySource[source] ??= { total: 0, passed: 0 });
    row.total!++;
    const key = result.passed ? 'passed' : (result.discardRule ?? 'unknown');
    row[key] = (row[key] ?? 0) + 1;
  }
  return { stages, bySource };
}

/** Tabla de texto: una fila por etapa, una columna por fuente + TOTAL. */
export function formatFunnel(funnel: Funnel): string {
  const sources = Object.keys(funnel.bySource).sort();
  const get = (s: string, k: string) => funnel.bySource[s]?.[k] ?? 0;
  const sum = (k: string) => sources.reduce((acc, s) => acc + get(s, k), 0);

  const rows: [string, ...(string | number)[]][] = [];
  rows.push(['total', ...sources.map((s) => get(s, 'total')), sum('total')]);
  for (const st of funnel.stages) {
    if (sum(st) === 0) continue;
    rows.push([`− ${st}`, ...sources.map((s) => get(s, st) || '·'), sum(st)]);
  }
  rows.push(['= pasan al LLM', ...sources.map((s) => get(s, 'passed')), sum('passed')]);

  const header = ['etapa', ...sources, 'TOTAL'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells: (string | number)[]) =>
    cells.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]!) : String(c).padStart(widths[i]!))).join('  ');
  const sep = widths.map((w) => '─'.repeat(w)).join('──');
  return [line(header), sep, line(rows[0]!), ...rows.slice(1, -1).map(line), sep, line(rows.at(-1)!)].join('\n');
}
