import { z } from 'zod';

/** Modalidad de trabajo tal como la informa (o se infiere de) la fuente. */
export const RemoteSchema = z.enum(['remote', 'hybrid', 'onsite', 'unknown']);
export type Remote = z.infer<typeof RemoteSchema>;

/** Tipo normalizado que devuelve cada adapter. */
export const JobSchema = z.object({
  /** `${source}:${externalId}` */
  id: z.string().min(1),
  /** Adapter de origen: greenhouse, lever, ashby, remoteok, wwr, hn, getonboard, gmail-linkedin, ... */
  source: z.string().min(1),
  company: z.string().min(1),
  title: z.string().min(1),
  location: z.string().default(''),
  remote: RemoteSchema,
  url: z.url(),
  /** Texto plano (ya sin HTML). Puede venir vacío (p. ej. alertas por email). */
  description: z.string().default(''),
  postedAt: z.date().nullable(),
  /** País de la empresa si se conoce (de companies.json). Opcional. */
  companyCountry: z.string().optional(),
});

export type Job = z.infer<typeof JobSchema>;
export type JobInput = z.input<typeof JobSchema>;

/** Heurística compartida por los adapters para inferir modalidad a partir de texto libre. */
export function inferRemote(...texts: (string | undefined | null)[]): Remote {
  const t = texts.filter(Boolean).join(' ').toLowerCase();
  if (/\bhybrid\b|\bh[ií]brido\b/.test(t)) return 'hybrid';
  if (/\bremote\b|\bremoto\b|\banywhere\b|\bworldwide\b|\bdistributed\b/.test(t)) return 'remote';
  if (/\bon[- ]?site\b|\bin[- ]office\b|\bpresencial\b/.test(t)) return 'onsite';
  return 'unknown';
}
