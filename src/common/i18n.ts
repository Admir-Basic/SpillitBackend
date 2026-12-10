/** Localised JSON value as stored in the DB: { "en": "...", "bs": "..." }. */
export type I18nText = Record<string, string>;

/** For now only English and Bosnian; any other locale (incl. old 'de' clients) falls back to English. */
export const SUPPORTED_LOCALES = ['en', 'bs'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export function normalizeLocale(value: string | null | undefined): Locale {
  const base = (value ?? '').toLowerCase().split(/[-_]/)[0];
  // hr / sr speakers get the bs content (same language family, PLAN §4).
  if (base === 'hr' || base === 'sr') return 'bs';
  return (SUPPORTED_LOCALES as readonly string[]).includes(base) ? (base as Locale) : 'en';
}

/** Picks the best translation: requested locale → fallbacks → English → first available. */
export function pickText(value: unknown, ...locales: (string | null | undefined)[]): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const map = value as I18nText;
  for (const l of [...locales, 'en']) {
    if (l && typeof map[l] === 'string' && map[l]) return map[l];
  }
  return Object.values(map).find((v) => typeof v === 'string' && v) ?? '';
}
