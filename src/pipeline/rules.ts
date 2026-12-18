import { z } from 'zod';
import { RemoteSchema, type Remote } from '../domain/job.js';

/*
 * Paso 3: filtro por reglas, gratis y determinístico. Decide qué jobs llegan al LLM.
 * Orden: match de título obligatorio → descartes duros (en el orden de rules.json) → puntaje → umbral.
 * Todo vive en config/rules.json; este archivo solo interpreta esa config.
 */

export const RULE_FIELDS = ['title', 'location', 'description', 'company', 'companyCountry'] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

/**
 * En JS `\\b` es solo ASCII: en "Está" hay un límite después de "Est", así que `\\best\\b` matchea.
 * Con texto en español eso da falsos positivos, por eso reemplazamos `\\b` por un límite Unicode.
 */
const W = '[\\p{L}\\p{N}_]';
const UNICODE_BOUNDARY = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;

export function toRegex(pattern: string): RegExp {
  return new RegExp(pattern.replace(/(?<!\\)\\b/g, UNICODE_BOUNDARY), 'iu');
}

const regexString = z.string().refine(
  (p) => {
    try {
      toRegex(p);
      return true;
    } catch {
      return false;
    }
  },
  { error: 'regex inválida' },
);

/** Patrones por campo. La condición se cumple si CUALQUIER patrón de CUALQUIER campo matchea. */
const MatcherSchema = z.partialRecord(z.enum(RULE_FIELDS), z.array(regexString));

const RuleBaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/, 'usar snake_case'),
  label: z.string().min(1),
  /** Solo aplica a jobs con esta modalidad. */
  remote: z.array(RemoteSchema).optional(),
  /** Solo aplica a estas fuentes. */
  sources: z.array(z.string()).optional(),
  /** No aplica a estas fuentes. */
  excludeSources: z.array(z.string()).optional(),
  /** Si se omite, la condición se cumple siempre (útil con `remote` o `sources`). */
  when: MatcherSchema.optional(),
  /** Si matchea, la regla NO aplica. */
  unless: MatcherSchema.optional(),
});

export const RulesConfigSchema = z.object({
  /** Puntaje mínimo para pasar al LLM. */
  threshold: z.number(),
  titleMatch: z.object({
    /** En estas fuentes, `title` incluye además la primera línea de la descripción (HN). */
    headerSources: z.array(z.string()).default([]),
    patterns: z.array(regexString).min(1),
    /**
     * Gate secundario para títulos genéricos ("Senior Software Engineer", "Full-Stack"): pasan el
     * match de título solo si la descripción menciona el stack. No suman el bonus de título frontend
     * (salvo full-stack, que sí lo suma vía la regla title_frontend).
     */
    generic: z
      .object({
        enabled: z.boolean().default(true),
        titlePatterns: z.array(regexString).min(1),
        descriptionPatterns: z.array(regexString).min(1),
      })
      .optional(),
  }),
  hardDiscards: z.array(RuleBaseSchema),
  scoring: z.array(RuleBaseSchema.extend({ weight: z.number() })),
});
export type RulesConfig = z.infer<typeof RulesConfigSchema>;

/** Lo mínimo que necesitan las reglas: lo cumplen tanto `Job` como una fila de la DB. */
export interface RuleInput {
  source: string;
  company: string;
  companyCountry?: string | null;
  title: string;
  location: string;
  remote: Remote;
  description: string;
}

export const TITLE_MISMATCH = 'title_mismatch';
export const BELOW_THRESHOLD = 'below_threshold';

export interface RuleResult {
  score: number;
  passed: boolean;
  /** Puntos que sumó/restó cada regla, legibles: `+2 senior: "Senior" (title)`. */
  reasons: string[];
  /** Id de la regla que lo descartó: `title_mismatch`, un id de hardDiscards o `below_threshold`. */
  discardRule: string | null;
  /** Explicación del descarte con el texto que matcheó. */
  discardReason: string | null;
}

// ── Compilación ─────────────────────────────────────────────────────────────

type CompiledMatcher = [RuleField, RegExp[]][];

interface CompiledRule {
  id: string;
  label: string;
  weight: number;
  remote?: Set<Remote>;
  sources?: Set<string>;
  excludeSources?: Set<string>;
  when?: CompiledMatcher;
  unless?: CompiledMatcher;
}

export interface CompiledRules {
  threshold: number;
  headerSources: Set<string>;
  titlePatterns: RegExp[];
  generic: { title: RegExp[]; description: RegExp[] } | null;
  hardDiscards: CompiledRule[];
  scoring: CompiledRule[];
}

const compileMatcher = (m?: z.infer<typeof MatcherSchema>): CompiledMatcher | undefined =>
  m && Object.entries(m).map(([f, ps]) => [f as RuleField, (ps ?? []).map((p) => toRegex(p))]);

function compileRule(r: z.infer<typeof RuleBaseSchema> & { weight?: number }): CompiledRule {
  return {
    id: r.id,
    label: r.label,
    weight: r.weight ?? 0,
    remote: r.remote && new Set(r.remote),
    sources: r.sources && new Set(r.sources),
    excludeSources: r.excludeSources && new Set(r.excludeSources),
    when: compileMatcher(r.when),
    unless: compileMatcher(r.unless),
  };
}

export function compileRules(raw: unknown): CompiledRules {
  const parsed = RulesConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`config/rules.json inválido:\n${z.prettifyError(parsed.error)}`);
  const cfg = parsed.data;
  const ids = [...cfg.hardDiscards, ...cfg.scoring].map((r) => r.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new Error(`config/rules.json: id de regla repetido "${dup}"`);
  return {
    threshold: cfg.threshold,
    headerSources: new Set(cfg.titleMatch.headerSources),
    titlePatterns: cfg.titleMatch.patterns.map((p) => toRegex(p)),
    generic:
      cfg.titleMatch.generic && cfg.titleMatch.generic.enabled
        ? {
            title: cfg.titleMatch.generic.titlePatterns.map((p) => toRegex(p)),
            description: cfg.titleMatch.generic.descriptionPatterns.map((p) => toRegex(p)),
          }
        : null,
    hardDiscards: cfg.hardDiscards.map(compileRule),
    scoring: cfg.scoring.map(compileRule),
  };
}

// ── Evaluación ──────────────────────────────────────────────────────────────

type Fields = Record<RuleField, string>;

/** Primera línea no vacía de la descripción (en HN es el encabezado "Empresa | Rol | Ubicación"). */
export function firstLine(text: string): string {
  return text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
}

function fieldsOf(job: RuleInput, headerSources: Set<string>): Fields {
  const header = headerSources.has(job.source) ? firstLine(job.description) : '';
  return {
    title: header ? `${job.title}\n${header}` : job.title,
    location: job.location,
    description: job.description,
    company: job.company,
    companyCountry: job.companyCountry ?? '',
  };
}

interface Hit {
  field: RuleField;
  text: string;
}

function snippet(s: string, max = 60): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function firstHit(matcher: CompiledMatcher, f: Fields): Hit | null {
  for (const [field, regexes] of matcher) {
    for (const re of regexes) {
      const m = re.exec(f[field]);
      if (m) return { field, text: snippet(m[0]) };
    }
  }
  return null;
}

/** Devuelve el hit que hace aplicar la regla, o null si no aplica. Sin `when`, el hit es la modalidad/fuente. */
function applies(rule: CompiledRule, job: RuleInput, f: Fields): Hit | null {
  if (rule.remote && !rule.remote.has(job.remote)) return null;
  if (rule.sources && !rule.sources.has(job.source)) return null;
  if (rule.excludeSources?.has(job.source)) return null;
  const hit = rule.when ? firstHit(rule.when, f) : { field: 'remote' as RuleField, text: job.remote };
  if (!hit) return null;
  if (rule.unless && firstHit(rule.unless, f)) return null;
  return hit;
}

const fmtHit = (h: Hit) => `"${h.text}" (${h.field})`;
const fmtWeight = (w: number) => (w > 0 ? `+${w}` : String(w));

export function evaluateJob(job: RuleInput, rules: CompiledRules): RuleResult {
  const f = fieldsOf(job, rules.headerSources);
  const reasons: string[] = [];

  // 1. Match de título obligatorio (o título genérico + stack en la descripción)
  const titleHit = rules.titlePatterns.some((re) => re.test(f.title));
  const genericHit =
    !titleHit &&
    rules.generic &&
    rules.generic.title.some((re) => re.test(f.title)) &&
    rules.generic.description.map((re) => re.exec(f.description)).find(Boolean);
  if (genericHit) reasons.push(`+0 generic_title: título genérico con "${snippet(genericHit[0])}" en la descripción`);
  if (!titleHit && !genericHit) {
    return {
      score: 0,
      passed: false,
      reasons,
      discardRule: TITLE_MISMATCH,
      discardReason: `Título sin match frontend: "${snippet(job.title)}"`,
    };
  }

  // 2. Descartes duros: gana el primero (orden de rules.json)
  for (const rule of rules.hardDiscards) {
    const hit = applies(rule, job, f);
    if (hit) {
      return { score: 0, passed: false, reasons, discardRule: rule.id, discardReason: `${rule.label}: ${fmtHit(hit)}` };
    }
  }

  // 3. Puntaje
  let score = 0;
  for (const rule of rules.scoring) {
    const hit = applies(rule, job, f);
    if (!hit) continue;
    score += rule.weight;
    reasons.push(`${fmtWeight(rule.weight)} ${rule.id}: ${fmtHit(hit)}`);
  }

  // 4. Umbral
  const passed = score >= rules.threshold;
  return {
    score,
    passed,
    reasons,
    discardRule: passed ? null : BELOW_THRESHOLD,
    discardReason: passed ? null : `Puntaje ${score} < umbral ${rules.threshold}`,
  };
}
