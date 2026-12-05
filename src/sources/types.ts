import type { Job } from '../domain/job.js';
import type { Logger } from '../lib/logger.js';

export interface SourceContext {
  log: Logger;
}

/** Resultado de una fuente. Las fuentes que agrupan varios targets (ATS) reportan errores parciales. */
export interface SourceResult {
  jobs: Job[];
  /** Errores no fatales (p. ej. una empresa cuyo slug falló). */
  errors: string[];
}

export interface SourceAdapter {
  /** Nombre usado en --source=<name> y en config/sources.json */
  name: string;
  fetch(ctx: SourceContext): Promise<SourceResult>;
}
