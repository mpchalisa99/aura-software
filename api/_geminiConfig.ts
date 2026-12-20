export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_FALLBACK_MODELS = ['gemini-helium', 'gemini-4-hydrogen'];

function cleanModelToken(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
}

function parseFallbackModels(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(cleanModelToken).filter(Boolean);
  }
  if (typeof raw !== 'string') return [];

  const trimmed = raw.trim();
  if (!trimmed) return [];

  // Handle accidental JSON array string, e.g. '["gemini-helium","gemini-4-hydrogen"]'
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map(cleanModelToken).filter(Boolean);
      }
    } catch {
      // Fall through to delimiter-based parsing
    }
  }

  return trimmed
    .split(/[,;\n\r]+/)
    .map(cleanModelToken)
    .filter(Boolean);
}

/**
 * Returns an ordered, deduplicated list of Gemini model IDs to try.
 * Order:
 * 1. process.env.GEMINI_MODEL (if set)
 * 2. DEFAULT_GEMINI_MODEL ('gemini-3.5-flash-lite')
 * 3. process.env.GEMINI_FALLBACK_MODELS (defensively parsed)
 * 4. DEFAULT_FALLBACK_MODELS ('gemini-helium', 'gemini-4-hydrogen')
 */
export function getGeminiModelCandidates(): string[] {
  try {
    const envObj =
      typeof process !== 'undefined' && process?.env ? process.env : ({} as NodeJS.ProcessEnv);
    const primary = cleanModelToken(envObj.GEMINI_MODEL) || DEFAULT_GEMINI_MODEL;
    const envFallbacks = parseFallbackModels(envObj.GEMINI_FALLBACK_MODELS);

    const unique = Array.from(
      new Set(
        [primary, DEFAULT_GEMINI_MODEL, ...envFallbacks, ...DEFAULT_FALLBACK_MODELS]
          .map(cleanModelToken)
          .filter(Boolean)
      )
    );
    return unique.length > 0 ? unique : [DEFAULT_GEMINI_MODEL, ...DEFAULT_FALLBACK_MODELS];
  } catch {
    return [DEFAULT_GEMINI_MODEL, ...DEFAULT_FALLBACK_MODELS];
  }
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
