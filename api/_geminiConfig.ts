export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_FALLBACK_MODELS = ['gemini-helium', 'gemini-4-hydrogen'];

/**
 * Returns an ordered, deduplicated list of Gemini model IDs to try.
 * Order:
 * 1. process.env.GEMINI_MODEL (if set)
 * 2. DEFAULT_GEMINI_MODEL ('gemini-3.5-flash-lite')
 * 3. process.env.GEMINI_FALLBACK_MODELS (comma-separated, if set)
 * 4. DEFAULT_FALLBACK_MODELS ('gemini-helium', 'gemini-4-hydrogen')
 */
export function getGeminiModelCandidates(): string[] {
  const primary = (process.env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;
  const envFallbacks = (process.env.GEMINI_FALLBACK_MODELS || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  return Array.from(
    new Set([primary, DEFAULT_GEMINI_MODEL, ...envFallbacks, ...DEFAULT_FALLBACK_MODELS].filter(Boolean))
  );
}

export function isModelNotFoundError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const obj = err as { status?: number | string; statusCode?: number | string; code?: number | string };
  const status = obj?.status ?? obj?.statusCode ?? obj?.code;

  return (
    status === 404 ||
    status === '404' ||
    status === 'NOT_FOUND' ||
    lower.includes('404') ||
    lower.includes('not_found') ||
    lower.includes('not found') ||
    lower.includes('is not supported') ||
    lower.includes('does not exist') ||
    lower.includes('unknown model')
  );
}
