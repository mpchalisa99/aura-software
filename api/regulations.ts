import { GoogleGenAI } from '@google/genai';
import type { Request, Response } from 'express';
import { DEFAULT_REGULATION_CONFIG } from '../src/data/defaultRegulations';
import {
  GroundedSourceLink,
  RegulationChangeAlert,
  RegulationConfigPayload,
  RegulationLegalStatus,
  RegulationReasonCode,
  RegulationReference,
  RegulationVerificationInfo,
} from '../src/types/aura';
import { getGeminiModelCandidates, isModelNotFoundError } from './_geminiConfig';

const ALLOWED_OFFICIAL_HOSTS = [
  'jdih.lkpp.go.id',
  'peraturan.bpk.go.id',
  'jdih.kemenkeu.go.id',
  'peraturan.go.id',
  'inkindo.org',
  'www.inkindo.org',
];

// Vercel serverless function max execution duration (seconds)
export const maxDuration = 30;

const CACHE_TTL_MS = 3 * 60 * 1000;
const TOTAL_GROUNDING_BUDGET_MS = 15000; // Fast fallback with GROUNDING_SLOW if > 15s
const PER_ATTEMPT_TIMEOUT_MS = 8500; // Cap per model attempt so retries don't stack

interface CachedVerificationBundle {
  timestamp: number;
  config: RegulationConfigPayload;
  verified: boolean;
  liveVerified: boolean;
  reasonCode: RegulationReasonCode;
  verifiedBy: 'GEMINI_SEARCH_GROUNDING' | 'SERVER_REGISTRY';
  modelUsed: string;
  attemptedModels: string[];
  groundedSources: GroundedSourceLink[];
  liveAlerts: RegulationChangeAlert[];
  warningMessage?: string;
}

let cachedBundle: CachedVerificationBundle | null = null;

function isTrustedOfficialUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_OFFICIAL_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || 'sumber-resmi.go.id';
  } catch {
    return 'sumber-resmi.go.id';
  }
}

function safeErrorMessage(err: unknown, fallback = 'Grounding regulasi tidak tersedia.'): string {
  try {
    if (err instanceof Error && typeof err.message === 'string' && err.message.trim()) {
      return err.message.trim().slice(0, 180);
    }
    if (typeof err === 'string' && err.trim()) {
      return err.trim().slice(0, 180);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function safeCloneBaseConfig(): RegulationConfigPayload {
  const regulations = Array.isArray(DEFAULT_REGULATION_CONFIG?.regulations)
    ? DEFAULT_REGULATION_CONFIG.regulations.map((r) => ({ ...r }))
    : [];
  return {
    ...DEFAULT_REGULATION_CONFIG,
    regulations,
  };
}

function safeFormatShortDateId(iso: string | null | undefined): string | null {
  if (!iso || typeof iso !== 'string') return null;
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return null;
  }
}

function normalizeStatus(raw?: string): RegulationLegalStatus {
  const upper = (typeof raw === 'string' ? raw : '').toUpperCase().trim();
  if (upper.includes('DICABUT') || upper.includes('REVOK')) return 'DICABUT';
  if (upper.includes('DIUBAH') || upper.includes('AMEND')) return 'DIUBAH';
  return 'BERLAKU';
}

function extractJsonBlock(text: string): Record<string, unknown> | null {
  const trimmed = (text || '').trim();
  if (!trimmed) return null;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const startIdx = candidate.indexOf('{');
  const endIdx = candidate.lastIndexOf('}');
  if (startIdx === -1 || endIdx <= startIdx) return null;

  try {
    const parsed = JSON.parse(candidate.slice(startIdx, endIdx + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function detectStaleClientAlerts(
  clientVersion: string | undefined,
  clientActiveCodes: string[],
  latestConfig: RegulationConfigPayload
): RegulationChangeAlert[] {
  const alerts: RegulationChangeAlert[] = [];
  const lowerCodes = clientActiveCodes.map((c) => c.toLowerCase());

  const hasPerpres12 = lowerCodes.some((c) => c.includes('perpres') && c.includes('12') && c.includes('2021'));
  const hasPerpres46 = lowerCodes.some((c) => c.includes('perpres') && c.includes('46') && c.includes('2025'));
  const hasLkpp12 = lowerCodes.some((c) => c.includes('lkpp') && c.includes('12') && c.includes('2021'));
  const hasLkpp3 = lowerCodes.some((c) => c.includes('lkpp') && c.includes('3') && c.includes('2026'));
  const hasPmk39 = lowerCodes.some((c) => c.includes('pmk') && c.includes('39') && c.includes('2025'));
  const hasPmk54 = lowerCodes.some((c) => c.includes('pmk') && c.includes('54') && c.includes('2026'));

  const findLatest = (id: string) => latestConfig.regulations.find((r) => r.id === id);

  if (
    (hasPerpres12 && !hasPerpres46) ||
    (clientVersion && clientVersion !== latestConfig.version && !hasPerpres46 && clientActiveCodes.length > 0)
  ) {
    const reg = findLatest('reg-perpres-46-2025');
    if (reg) {
      alerts.push({
        id: 'alert-perpres-46-2025',
        previousCode: 'Perpres No. 12 Tahun 2021',
        latestCode: reg.code,
        title: reg.title,
        status: 'BERLAKU',
        enactedDate: reg.enactedDate || '2025-04-30',
        effectiveDate: reg.effectiveDate || '2025-04-30',
        summary: 'Perpres No. 46 Tahun 2025 (LN 2025/67) memperbarui ketentuan pengadaan barang/jasa pemerintah dari Perpres No. 12 Tahun 2021.',
        sourceUrl: reg.sourceUrl || 'https://peraturan.bpk.go.id',
      });
    }
  }

  if (hasLkpp12 && !hasLkpp3) {
    const reg = findLatest('reg-lkpp-3-2026');
    if (reg) {
      alerts.push({
        id: 'alert-lkpp-3-2026',
        previousCode: 'Perlem LKPP No. 12 Tahun 2021',
        latestCode: reg.code,
        title: reg.title,
        status: 'BERLAKU',
        enactedDate: reg.enactedDate || '2026-09-22',
        effectiveDate: reg.effectiveDate || '2026-09-22',
        summary: 'Peraturan LKPP No. 3 Tahun 2026 (BNRI 2026/663) mencabut dan menggantikan Peraturan LKPP No. 12 Tahun 2021.',
        sourceUrl: reg.sourceUrl || 'https://jdih.lkpp.go.id',
      });
    }
  }

  if (hasPmk39 || (clientActiveCodes.length > 0 && !hasPmk54)) {
    const reg = findLatest('reg-pmk-54-2026');
    if (reg) {
      alerts.push({
        id: 'alert-pmk-54-2026',
        previousCode: hasPmk39 ? 'PMK No. 39 Tahun 2025' : 'SBM Lama',
        latestCode: reg.code,
        title: `${reg.title} & PMK No. 32 Tahun 2025 (SBM TA 2026)`,
        status: 'BERLAKU',
        enactedDate: reg.enactedDate || '2026-07-22',
        effectiveDate: reg.effectiveDate || '2026-07-31',
        summary: 'Acuan Standar Biaya Masukan terbaru terdiri atas PMK No. 32 Tahun 2025 (TA 2026) dan PMK No. 54 Tahun 2026 (berlaku 31 Juli 2026).',
        sourceUrl: reg.sourceUrl || 'https://jdih.kemenkeu.go.id',
      });
    }
  }

  return alerts;
}

function buildHeadlineBadge(
  config: RegulationConfigPayload,
  lastVerifiedAt: string | null,
  liveVerified: boolean,
  reasonCode: RegulationReasonCode,
  hasChanges: boolean
): string {
  const shortTime = safeFormatShortDateId(lastVerifiedAt);
  const regs = Array.isArray(config?.regulations) ? config.regulations : [];

  const perpresActive = regs.find((r) => r?.active && r?.category === 'Perpres');
  const perpresTag = perpresActive?.code?.includes('46')
    ? 'PERPRES 46/2025'
    : (perpresActive?.code || 'PERPRES PBJ').toUpperCase();
  const sbmLatest = regs.find((r) => r?.active && r?.id === 'reg-pmk-54-2026')
    ? 'SBM PMK 54/2026'
    : 'SBM PMK 32/2025';

  if (hasChanges) {
    return `PEMBARUAN REGULASI TERDETEKSI | ${perpresTag} | ${sbmLatest}${shortTime ? ` | Cek: ${shortTime}` : ''}`;
  }
  if (liveVerified) {
    return `REGULASI TERVERIFIKASI: ${perpresTag} | ${sbmLatest}${shortTime ? ` | Cek: ${shortTime}` : ''}`;
  }
  return `MODE CACHE — BELUM DIVERIFIKASI ULANG (${reasonCode})${shortTime ? ` | Cek Terakhir: ${shortTime}` : ''}`;
}

/**
 * Safely reads optional regulation metadata params only.
 * Explicitly ignores any user HPS/RAB numeric inputs so regulation checks never depend on them.
 */
function safeExtractRequestParams(req: Request): {
  forceRefresh: boolean;
  clientVersion: string | undefined;
  clientActiveCodes: string[];
} {
  let forceRefresh = false;
  let clientVersion: string | undefined;
  let clientActiveCodes: string[] = [];

  try {
    const query =
      req?.query && typeof req.query === 'object'
        ? (req.query as Record<string, unknown>)
        : {};
    let body: Record<string, unknown> = {};

    // Vercel serverless req.body can be a getter that throws on invalid JSON
    try {
      const rawBody: unknown = req?.body;
      if (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)) {
        body = rawBody as Record<string, unknown>;
      } else if (typeof rawBody === 'string' && rawBody.trim()) {
        const parsed = JSON.parse(rawBody);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        }
      }
    } catch {
      body = {};
    }

    forceRefresh =
      query.force === '1' || query.force === 'true' || body.force === true;
    clientVersion =
      typeof query.currentVersion === 'string' && query.currentVersion.trim()
        ? query.currentVersion.trim()
        : typeof body.currentVersion === 'string' && body.currentVersion.trim()
        ? body.currentVersion.trim()
        : undefined;

    if (Array.isArray(body.activeCodes)) {
      clientActiveCodes = body.activeCodes
        .filter((c): c is string => typeof c === 'string')
        .map((c) => c.trim())
        .filter(Boolean);
    } else if (typeof query.activeCodes === 'string' && query.activeCodes.trim()) {
      clientActiveCodes = query.activeCodes
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } catch {
    return { forceRefresh: false, clientVersion: undefined, clientActiveCodes: [] };
  }

  return { forceRefresh, clientVersion, clientActiveCodes };
}

function setJsonHeaders(res: Response): void {
  try {
    if (typeof res?.setHeader === 'function' && !res?.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    }
  } catch {
    // Ignore header mutation errors if headers are already sent
  }
}

export default async function handler(req: Request, res: Response) {
  let primaryModel = 'gemini-3.5-flash-lite';
  let attemptedModelsForFatal: string[] = [];

  try {
    setJsonHeaders(res);

    const modelCandidates = getGeminiModelCandidates();
    primaryModel = modelCandidates[0] || primaryModel;

    const method = (req?.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'POST' && method !== 'OPTIONS') {
      try {
        if (typeof res?.setHeader === 'function' && !res?.headersSent) {
          res.setHeader('Allow', 'GET, POST');
        }
      } catch {
        // Ignore header errors
      }
      return res.status(405).json({
        verified: false,
        liveVerified: false,
        reason: 'HTTP_405',
        modelUsed: primaryModel,
        attemptedModels: [],
        lastVerifiedAt: null,
        errorMessage: 'Metode HTTP tidak diizinkan. Gunakan GET atau POST pada /api/regulations.',
      });
    }

    if (method === 'OPTIONS') {
      return res.status(200).json({ ok: true });
    }

    const { forceRefresh, clientVersion, clientActiveCodes } = safeExtractRequestParams(req);

    const now = Date.now();
    // Only cache genuine successful live verifications
    let activeBundle: CachedVerificationBundle | null =
      !forceRefresh &&
      cachedBundle &&
      cachedBundle.liveVerified &&
      now - cachedBundle.timestamp < CACHE_TTL_MS
        ? cachedBundle
        : null;

    if (!activeBundle) {
      const baseConfig: RegulationConfigPayload = safeCloneBaseConfig();

      const rawApiKey =
        typeof process !== 'undefined' && process?.env ? process.env.GEMINI_API_KEY : undefined;
      const trimmedApiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
      const hasValidKey = Boolean(trimmedApiKey && trimmedApiKey !== 'MY_GEMINI_API_KEY');

      if (!hasValidKey) {
        activeBundle = {
          timestamp: now,
          config: {
            ...baseConfig,
            lastVerifiedAt: undefined,
            verificationSource: 'SERVER_REGISTRY',
            groundedSources: [],
          },
          verified: false,
          liveVerified: false,
          reasonCode: 'MISSING_KEY',
          verifiedBy: 'SERVER_REGISTRY',
          modelUsed: primaryModel,
          attemptedModels: [],
          groundedSources: [],
          liveAlerts: [],
          warningMessage:
            'GEMINI_API_KEY belum aktif pada server (MISSING_KEY). Snapshot REG-PBJ-2026.09 tetap dipertahankan tanpa verifikasi web live.',
        };
      } else {
        const deadlineMs = Date.now() + TOTAL_GROUNDING_BUDGET_MS;
        const attemptedModels: string[] = [];
        attemptedModelsForFatal = attemptedModels;
        let lastError: unknown = null;
        let lastModelUsed = primaryModel;
        interface GroundedInteractionResult {
          steps?: Array<{
            type?: string;
            content?: Array<{
              type?: string;
              text?: string;
              annotations?: Array<{ type?: string; url?: string; title?: string }>;
            }>;
          }>;
          output_text?: string;
        }
        let succeededInteraction: GroundedInteractionResult | null = null;
        let hitTimeout = false;

        let ai: GoogleGenAI | null = null;
        try {
          ai = new GoogleGenAI({
            apiKey: trimmedApiKey,
            httpOptions: {
              timeout: PER_ATTEMPT_TIMEOUT_MS,
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });
        } catch (initErr) {
          lastError = initErr;
          ai = null;
        }

        // Compact prompt for fast low-token Google Search Grounding responses
        const prompt = `Cek status terbaru dari peraturan.bpk.go.id, jdih.lkpp.go.id, jdih.kemenkeu.go.id untuk:
1. Perpres 46/2025 (id: reg-perpres-46-2025)
2. Perlem LKPP 3/2026 (id: reg-lkpp-3-2026)
3. PMK SBM 54/2026 & 32/2025 (id: reg-pmk-54-2026, reg-pmk-32-2025)

Balas HANYA JSON padat tanpa narasi:
{"checkedItems":[{"id":"","code":"","status":"BERLAKU|DIUBAH|DICABUT","effectiveDate":"YYYY-MM-DD","sourceUrl":""}],"newerRegulations":[{"previousCode":"","latestCode":"","title":"","status":"BERLAKU","effectiveDate":"YYYY-MM-DD","sourceUrl":""}]}`;

        // Try each configured Gemini model candidate; cap each attempt so retries stay within 15s total
        if (ai) {
          for (const candidateModel of modelCandidates) {
            const remainingMs = deadlineMs - Date.now();
            if (remainingMs < 1500) {
              hitTimeout = true;
              break;
            }
            const attemptBudgetMs = Math.min(PER_ATTEMPT_TIMEOUT_MS, remainingMs);

            attemptedModels.push(candidateModel);
            lastModelUsed = candidateModel;

            const abortController = new AbortController();
            const attemptTimer = setTimeout(() => {
              try {
                abortController.abort(new Error('GROUNDING_SLOW'));
              } catch {
                // Ignore abort errors
              }
            }, attemptBudgetMs);

            const isModernGemini4 =
              candidateModel.startsWith('gemini-4-') || candidateModel === 'gemini-helium';
            const generationConfig: {
              max_output_tokens: number;
              temperature?: number;
              thinking_level?: 'minimal' | 'low';
            } = {
              max_output_tokens: 768,
              thinking_level: candidateModel === 'gemini-4-hydrogen' ? 'low' : 'minimal',
            };
            if (!isModernGemini4) {
              generationConfig.temperature = 0;
            }

            try {
              const abortPromise = new Promise<never>((_, reject) => {
                abortController.signal.addEventListener(
                  'abort',
                  () => {
                    const abortErr = new Error(
                      `Google Search Grounding > ${TOTAL_GROUNDING_BUDGET_MS / 1000}s (GROUNDING_SLOW)`
                    );
                    abortErr.name = 'AbortError';
                    reject(abortErr);
                  },
                  { once: true }
                );
              });

              const interaction = await Promise.race([
                ai.interactions.create({
                  model: candidateModel,
                  input: prompt,
                  tools: [{ type: 'google_search' }],
                  generation_config: generationConfig,
                  store: false,
                }),
                abortPromise,
              ]);

              if (interaction && typeof interaction === 'object') {
                succeededInteraction = interaction as unknown as GroundedInteractionResult;
                break;
              }
            } catch (err) {
              lastError = err;
              const lowerMsg = safeErrorMessage(err, '').toLowerCase();
              const isTimeoutErr =
                (err instanceof Error &&
                  (err.name === 'AbortError' ||
                    lowerMsg.includes('timeout') ||
                    lowerMsg.includes('abort') ||
                    lowerMsg.includes('grounding_slow'))) ||
                abortController.signal.aborted;

              if (isTimeoutErr) {
                if (Date.now() >= deadlineMs - 1500) {
                  hitTimeout = true;
                  break;
                }
                // Single attempt timed out, try next candidate only if budget remains
                hitTimeout = true;
                continue;
              }

              if (isModelNotFoundError(err)) {
                continue;
              }
              continue;
            } finally {
              clearTimeout(attemptTimer);
            }
          }
        }

        if (succeededInteraction) {
          try {
            const sourcesMap = new Map<string, GroundedSourceLink>();
            const textChunks: string[] = [];

            for (const step of succeededInteraction?.steps ?? []) {
              if (step?.type === 'model_output') {
                for (const block of step?.content ?? []) {
                  if (block?.type === 'text') {
                    if (typeof block?.text === 'string' && block.text.trim()) {
                      textChunks.push(block.text);
                    }
                    for (const ann of block?.annotations ?? []) {
                      const rawUrl = typeof ann?.url === 'string' ? ann.url.trim() : '';
                      if (ann?.type === 'url_citation' && rawUrl && !sourcesMap.has(rawUrl)) {
                        if (isTrustedOfficialUrl(rawUrl)) {
                          const rawTitle =
                            typeof ann?.title === 'string' && ann.title.trim()
                              ? ann.title.trim()
                              : safeHostname(rawUrl);
                          sourcesMap.set(rawUrl, {
                            title: rawTitle,
                            url: rawUrl,
                          });
                        }
                      }
                    }
                  }
                }
              }
            }

            const groundedSources = Array.from(sourcesMap.values());
            const rawOutputText =
              (typeof succeededInteraction?.output_text === 'string' &&
              succeededInteraction.output_text.trim()
                ? succeededInteraction.output_text
                : textChunks.join('\n')) || '';
            const parsed = extractJsonBlock(rawOutputText);

            // Empty or unparseable Gemini/grounding output => honest degraded mode without throwing
            if (groundedSources.length === 0 && !parsed) {
              activeBundle = {
                timestamp: now,
                config: {
                  ...baseConfig,
                  lastVerifiedAt: undefined,
                  verificationSource: 'SERVER_REGISTRY',
                  groundedSources: [],
                },
                verified: false,
                liveVerified: false,
                reasonCode: 'GROUNDING_UNAVAILABLE',
                verifiedBy: 'SERVER_REGISTRY',
                modelUsed: lastModelUsed,
                attemptedModels,
                groundedSources: [],
                liveAlerts: [],
                warningMessage: `Respons grounding kosong atau tidak terstruktur (${lastModelUsed}). Menampilkan snapshot ${baseConfig.version}.`,
              };
            } else {
              const verifiedAtIso = new Date().toISOString();
              const checkedList = Array.isArray(parsed?.checkedItems)
                ? (parsed!.checkedItems as Array<Record<string, unknown>>)
                : [];

              const updatedRegulations: RegulationReference[] = baseConfig.regulations.map(
                (reg) => {
                  const match = checkedList.find(
                    (item) =>
                      item?.id === reg?.id ||
                      (typeof item?.code === 'string' &&
                        typeof reg?.code === 'string' &&
                        item.code.trim().length >= 4 &&
                        reg.code.toLowerCase().includes(item.code.toLowerCase().slice(0, 14)))
                  );

                  const regNums = reg?.code?.match(/\d+/g) || [];
                  const primaryNumber = regNums[0] || '';
                  const regYear = String(reg?.year || '');
                  const matchedSource = groundedSources.find((src) => {
                    const haystack = `${src?.url || ''} ${src?.title || ''}`.toLowerCase();
                    const domainOk =
                      reg?.category === 'Perpres'
                        ? haystack.includes('peraturan.bpk.go.id') ||
                          haystack.includes('jdih.lkpp.go.id') ||
                          haystack.includes('peraturan.go.id')
                        : reg?.category === 'LKPP'
                        ? haystack.includes('jdih.lkpp.go.id') ||
                          haystack.includes('peraturan.bpk.go.id')
                        : reg?.category === 'SBM Kemenkeu' || reg?.category === 'Perpajakan'
                        ? haystack.includes('jdih.kemenkeu.go.id') ||
                          haystack.includes('peraturan.bpk.go.id')
                        : haystack.includes('inkindo.org');
                    if (!domainOk || !primaryNumber || !regYear) return false;
                    const hasNum =
                      new RegExp(`\\b${primaryNumber}\\b`).test(haystack) ||
                      haystack.includes(`-${primaryNumber}-`) ||
                      haystack.includes(`no-${primaryNumber}`);
                    return hasNum && haystack.includes(regYear);
                  });

                  if (!match) {
                    return matchedSource?.url ? { ...reg, sourceUrl: matchedSource.url } : reg;
                  }

                  const verifiedStatus = normalizeStatus(
                    typeof match?.status === 'string' ? match.status : reg?.status
                  );

                  return {
                    ...reg,
                    status: verifiedStatus,
                    active: verifiedStatus === 'BERLAKU' ? reg.active : false,
                    enactedDate:
                      typeof match?.enactedDate === 'string' &&
                      /^\d{4}-\d{2}-\d{2}$/.test(match.enactedDate)
                        ? match.enactedDate
                        : reg.enactedDate,
                    effectiveDate:
                      typeof match?.effectiveDate === 'string' &&
                      /^\d{4}-\d{2}-\d{2}$/.test(match.effectiveDate)
                        ? match.effectiveDate
                        : reg.effectiveDate,
                    supersededBy:
                      typeof match?.supersededBy === 'string' && match.supersededBy.trim()
                        ? match.supersededBy.trim()
                        : reg.supersededBy,
                    sourceUrl: matchedSource?.url ? matchedSource.url : reg.sourceUrl,
                  };
                }
              );

              const liveAlerts: RegulationChangeAlert[] = [];
              if (Array.isArray(parsed?.newerRegulations)) {
                const rawAlerts = parsed!.newerRegulations as Array<Record<string, unknown>>;
                rawAlerts.forEach((item, idx) => {
                  const latestCode =
                    typeof item?.latestCode === 'string' ? item.latestCode.trim() : '';
                  const title = typeof item?.title === 'string' ? item.title.trim() : '';
                  if (!latestCode || !title) return;
                  const alreadyInActive = updatedRegulations.some(
                    (r) =>
                      r?.active &&
                      typeof r?.code === 'string' &&
                      r.code.toLowerCase().includes(latestCode.toLowerCase())
                  );
                  if (alreadyInActive) return;

                  const matchingGrounded = groundedSources[idx] || groundedSources[0];
                  if (!matchingGrounded?.url) return;

                  liveAlerts.push({
                    id: `live-alert-${idx}-${Date.now()}`,
                    previousCode:
                      typeof item?.previousCode === 'string'
                        ? item.previousCode
                        : 'Regulasi Sebelumnya',
                    latestCode,
                    title,
                    status: normalizeStatus(
                      typeof item?.status === 'string' ? item.status : 'BERLAKU'
                    ),
                    enactedDate:
                      typeof item?.enactedDate === 'string' &&
                      /^\d{4}-\d{2}-\d{2}$/.test(item.enactedDate)
                        ? item.enactedDate
                        : '-',
                    effectiveDate:
                      typeof item?.effectiveDate === 'string' &&
                      /^\d{4}-\d{2}-\d{2}$/.test(item.effectiveDate)
                        ? item.effectiveDate
                        : '-',
                    summary:
                      typeof item?.summary === 'string' && item.summary.trim()
                        ? item.summary.trim()
                        : 'Terdeteksi pembaruan regulasi dari hasil pencarian sumber resmi pemerintah.',
                    sourceUrl: matchingGrounded.url,
                  });
                });
              }

              const mergedConfig: RegulationConfigPayload = {
                ...baseConfig,
                lastUpdated: verifiedAtIso,
                regulations: updatedRegulations,
                lastVerifiedAt: verifiedAtIso,
                verificationSource: 'GEMINI_SEARCH_GROUNDING',
                groundedSources,
              };

              activeBundle = {
                timestamp: now,
                config: mergedConfig,
                verified: true,
                liveVerified: true,
                reasonCode: 'OK',
                verifiedBy: 'GEMINI_SEARCH_GROUNDING',
                modelUsed: lastModelUsed,
                attemptedModels,
                groundedSources,
                liveAlerts,
                warningMessage:
                  groundedSources.length === 0
                    ? 'Verifikasi AI selesai tanpa tautan sitasi tambahan; tautan portal resmi bawaan digunakan.'
                    : undefined,
              };
              cachedBundle = activeBundle;
            }
          } catch (parseErr) {
            const errMsg = safeErrorMessage(parseErr, 'Gagal memproses respons grounding.');
            activeBundle = {
              timestamp: now,
              config: {
                ...baseConfig,
                lastVerifiedAt: undefined,
                verificationSource: 'SERVER_REGISTRY',
                groundedSources: [],
              },
              verified: false,
              liveVerified: false,
              reasonCode: 'GROUNDING_UNAVAILABLE',
              verifiedBy: 'SERVER_REGISTRY',
              modelUsed: lastModelUsed,
              attemptedModels,
              groundedSources: [],
              liveAlerts: [],
              warningMessage: `Grounding tidak dapat diproses (${errMsg}). Menampilkan snapshot ${baseConfig.version}.`,
            };
          }
        } else {
          const reasonCode: RegulationReasonCode = hitTimeout
            ? 'GROUNDING_SLOW'
            : 'GROUNDING_UNAVAILABLE';
          const errMsg = safeErrorMessage(lastError, 'Layanan grounding tidak tersedia.');

          activeBundle = {
            timestamp: now,
            config: {
              ...baseConfig,
              lastVerifiedAt: undefined,
              verificationSource: 'SERVER_REGISTRY',
              groundedSources: [],
            },
            verified: false,
            liveVerified: false,
            reasonCode,
            verifiedBy: 'SERVER_REGISTRY',
            modelUsed: lastModelUsed,
            attemptedModels,
            groundedSources: [],
            liveAlerts: [],
            warningMessage: hitTimeout
              ? `Pencarian web/grounding melebihi ${TOTAL_GROUNDING_BUDGET_MS / 1000} detik (GROUNDING_SLOW) pada [${attemptedModels.join(' → ')}]. Menampilkan snapshot terbaru ${baseConfig.version}.`
              : `Grounding tidak tersedia (${reasonCode}) setelah mencoba [${attemptedModels.join(' → ')}]: ${errMsg.slice(0, 140)}`,
          };
        }
      }
    }

    const staleAlerts = detectStaleClientAlerts(
      clientVersion,
      clientActiveCodes,
      activeBundle.config
    );
    const combinedAlerts = [...staleAlerts, ...activeBundle.liveAlerts];
    const hasNewerRegulations = combinedAlerts.length > 0;
    const effectiveLastVerifiedAt = activeBundle.liveVerified
      ? activeBundle.config.lastVerifiedAt || null
      : null;

    const verification: RegulationVerificationInfo = {
      state: hasNewerRegulations
        ? 'UPDATE_AVAILABLE'
        : activeBundle.liveVerified
        ? 'VERIFIED_LIVE'
        : 'CACHE_UNVERIFIED',
      verified: activeBundle.verified,
      liveVerified: activeBundle.liveVerified,
      reasonCode: activeBundle.reasonCode,
      lastVerifiedAt: effectiveLastVerifiedAt,
      verifiedBy: activeBundle.verifiedBy,
      modelUsed: activeBundle.modelUsed,
      attemptedModels: activeBundle.attemptedModels,
      headlineBadge: buildHeadlineBadge(
        activeBundle.config,
        effectiveLastVerifiedAt,
        activeBundle.liveVerified,
        activeBundle.reasonCode,
        hasNewerRegulations
      ),
      hasNewerRegulations,
      changeAlerts: combinedAlerts,
      groundedSources: activeBundle.groundedSources,
      warningMessage: activeBundle.warningMessage,
    };

    const primarySourceUrl =
      activeBundle.config.regulations.find((r) => r.active && r.sourceUrl)?.sourceUrl ||
      'https://peraturan.bpk.go.id';

    const regulationsMetadata = activeBundle.config.regulations.map((reg) => ({
      id: reg.id,
      code: reg.code,
      title: reg.title,
      status: reg.status || (reg.active ? 'BERLAKU' : 'DICABUT'),
      enactedDate: reg.enactedDate || null,
      effectiveDate: reg.effectiveDate || null,
      sourceUrl: reg.sourceUrl || primarySourceUrl,
      lastVerifiedAt: effectiveLastVerifiedAt,
    }));

    const errorMessage = !activeBundle.liveVerified
      ? activeBundle.warningMessage || `Verifikasi live tidak tersedia (${activeBundle.reasonCode}).`
      : undefined;

    return res.status(200).json({
      ...activeBundle.config,
      verified: activeBundle.verified,
      liveVerified: activeBundle.liveVerified,
      reason: activeBundle.reasonCode,
      modelUsed: activeBundle.modelUsed,
      attemptedModels: activeBundle.attemptedModels,
      lastVerifiedAt: effectiveLastVerifiedAt,
      ...(errorMessage ? { errorMessage } : {}),
      sourceUrl: primarySourceUrl,
      officialSources: [
        'https://peraturan.bpk.go.id',
        'https://jdih.lkpp.go.id',
        'https://jdih.kemenkeu.go.id',
      ],
      regulationsMetadata,
      verification,
    });
  } catch (fatalErr) {
    // Never emit an unhandled HTTP 500 crash — always return valid JSON with errorMessage & modelUsed
    const errorMessage = safeErrorMessage(
      fatalErr,
      'Terjadi kendala internal saat memverifikasi regulasi.'
    );
    const fallbackConfig = safeCloneBaseConfig();
    const fallbackBadge = buildHeadlineBadge(
      fallbackConfig,
      null,
      false,
      'GROUNDING_UNAVAILABLE',
      false
    );
    setJsonHeaders(res);
    return res.status(200).json({
      ...fallbackConfig,
      verified: false,
      liveVerified: false,
      reason: 'GROUNDING_UNAVAILABLE',
      modelUsed: primaryModel,
      attemptedModels: attemptedModelsForFatal,
      lastVerifiedAt: null,
      errorMessage,
      verification: {
        state: 'CACHE_UNVERIFIED',
        verified: false,
        liveVerified: false,
        reasonCode: 'GROUNDING_UNAVAILABLE',
        lastVerifiedAt: null,
        verifiedBy: 'SERVER_REGISTRY',
        modelUsed: primaryModel,
        attemptedModels: attemptedModelsForFatal,
        headlineBadge: fallbackBadge,
        hasNewerRegulations: false,
        changeAlerts: [],
        groundedSources: [],
        warningMessage: `Verifikasi regulasi dialihkan ke snapshot (${errorMessage}).`,
      },
    });
  }
}
