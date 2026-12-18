import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { cleanProfile, LlmConfigSchema, PricingSchema, type LlmConfig, type Price } from '../pipeline/llm.js';
import { compileRules, type CompiledRules } from '../pipeline/rules.js';

const CONFIG_DIR = resolve(process.cwd(), 'config');

export const AtsSchema = z.enum(['greenhouse', 'lever', 'ashby']);
export type Ats = z.infer<typeof AtsSchema>;

export const CompanySchema = z.object({
  name: z.string().min(1),
  ats: AtsSchema,
  slug: z.string().min(1),
  country: z.string().min(1),
  enabled: z.boolean().default(true),
});
export type Company = z.infer<typeof CompanySchema>;

export const SourcesConfigSchema = z.object({
  /** Fuentes deshabilitadas no corren salvo que se pidan con --source. */
  enabled: z.record(z.string(), z.boolean()).default({}),
  /** Concurrencia de requests a los ATS. */
  atsConcurrency: z.number().int().min(1).default(5),
  remoteok: z
    .object({
      /** Además del feed general (últimos ~100), se consulta un feed por tag. */
      tags: z.array(z.string()).default(['react', 'javascript', 'typescript']),
    })
    .prefault({}),
  wwr: z
    .object({
      feeds: z
        .array(z.url())
        .default([
          'https://weworkremotely.com/categories/remote-front-end-programming-jobs.rss',
          'https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss',
        ]),
    })
    .prefault({}),
  hn: z
    .object({
      /** Solo se toma el hilo "Who is hiring?" si tiene menos de N días. */
      maxThreadAgeDays: z.number().int().min(1).default(40),
    })
    .prefault({}),
  getonboard: z
    .object({
      queries: z.array(z.string()).default(['frontend', 'react', 'front-end', 'fullstack', 'full stack', 'full-stack']),
      perPage: z.number().int().min(1).max(100).default(50),
      maxPages: z.number().int().min(1).default(2),
    })
    .prefault({}),
});
export type SourcesConfig = z.infer<typeof SourcesConfigSchema>;

function readJson<S extends z.ZodType>(file: string, schema: S): z.infer<S> {
  const path = resolve(CONFIG_DIR, file);
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`config/${file} inválido:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function loadCompanies(): Company[] {
  return readJson('companies.json', z.array(CompanySchema));
}

export function loadSourcesConfig(): SourcesConfig {
  return readJson('sources.json', SourcesConfigSchema);
}

/** Lee y compila config/rules.json (regex ya compiladas, ids validados). */
export function loadRules(file = 'rules.json'): CompiledRules {
  const path = resolve(CONFIG_DIR, file);
  return compileRules(JSON.parse(readFileSync(path, 'utf8')));
}

export function loadLlmConfig(): LlmConfig {
  return readJson('llm.json', LlmConfigSchema);
}

/** Precio del modelo configurado. Sin precio no hay control de costo, así que falla. */
export function loadPrice(model: string): Price {
  const pricing = readJson('pricing.json', PricingSchema);
  const price = pricing[model];
  if (!price || typeof price === 'string') {
    const known = Object.keys(pricing).filter((k) => typeof pricing[k] !== 'string');
    throw new Error(`config/pricing.json no tiene precio para "${model}". Modelos con precio: ${known.join(', ')}`);
  }
  return price;
}

/** profile.md sin los comentarios del template. Falla si falta o si quedaron placeholders `<...>`. */
export function loadProfile(path = resolve(process.cwd(), 'profile.md')): string {
  if (!existsSync(path)) throw new Error('Falta profile.md (cp profile.example.md profile.md y completalo).');
  const profile = cleanProfile(readFileSync(path, 'utf8'));
  const placeholder = profile.match(/<[^>\n]{2,40}>/);
  if (placeholder) throw new Error(`profile.md todavía tiene un placeholder sin completar: ${placeholder[0]}`);
  return profile;
}
