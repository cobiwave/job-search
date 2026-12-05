const TRACKING_PARAMS = [
  /^utm_/i,
  /^ref$/i,
  /^refid$/i,
  /^trk/i,
  /^trackingid$/i,
  /^source$/i,
  /^src$/i,
  /^lipi$/i,
  /^gh_src$/i,
  /^lever-source/i,
  /^fbclid$/i,
  /^gclid$/i,
];

/**
 * URL canónica para dedup: sin protocolo ni www, host en minúsculas, sin fragmento,
 * sin params de tracking, params restantes ordenados, sin slash final.
 */
export function normalizeUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return raw.trim().toLowerCase();
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING_PARAMS.some((re) => re.test(k)))
    .sort(([a], [b]) => a.localeCompare(b));
  const query = params.length ? '?' + new URLSearchParams(params).toString() : '';
  const path = u.pathname.replace(/\/+$/, '');
  return `${host}${path}${query}`;
}

const COMPANY_SUFFIXES = /\b(inc|llc|ltd|corp|corporation|s\.?a\.?|gmbh|co)\b\.?/g;

/**
 * Clave fallback empresa+título. Normaliza sinónimos de seniority (Sr -> senior) en vez de
 * borrarlos: "Senior" y "Staff" en la misma empresa son puestos distintos. Se usa solo para
 * detectar el mismo puesto que llega por otra fuente (p. ej. Greenhouse + alerta de LinkedIn).
 */
export function companyTitleKey(company: string, title: string): string {
  const base = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '');
  const c = base(company).replace(COMPANY_SUFFIXES, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const t = base(title)
    .replace(/\bsr\b\.?/g, 'senior')
    .replace(/\bjr\b\.?/g, 'junior')
    .replace(/\bfront[- ]end\b/g, 'frontend')
    .replace(/\bengineer(ing)?\b/g, 'engineer')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `${c}|${t}`;
}
