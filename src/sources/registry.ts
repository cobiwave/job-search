import { loadCompanies, loadSourcesConfig } from '../config/load.js';
import { createAshbySource } from './ashby.js';
import { createGetOnBoardSource } from './getonboard.js';
import { createGreenhouseSource } from './greenhouse.js';
import { createHnSource } from './hn.js';
import { createLeverSource } from './lever.js';
import { createRemoteOkSource } from './remoteok.js';
import type { SourceAdapter } from './types.js';
import { createWwrSource } from './wwr.js';

/** Todas las fuentes conocidas, habilitadas o no. */
export function buildSources(): { all: SourceAdapter[]; enabled: Set<string> } {
  const companies = loadCompanies();
  const cfg = loadSourcesConfig();

  const all: SourceAdapter[] = [
    createGreenhouseSource(companies, cfg.atsConcurrency),
    createLeverSource(companies, cfg.atsConcurrency),
    createAshbySource(companies, cfg.atsConcurrency),
    createRemoteOkSource(cfg.remoteok.tags),
    createWwrSource(cfg.wwr.feeds),
    createHnSource(cfg.hn.maxThreadAgeDays),
    createGetOnBoardSource(cfg.getonboard),
  ];

  // Habilitada por defecto salvo que sources.json diga `false`.
  const enabled = new Set(all.map((s) => s.name).filter((name) => cfg.enabled[name] !== false));
  return { all, enabled };
}
