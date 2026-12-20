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

const ALLOWED_OFFICIAL_HOSTS = [
  'jdih.lkpp.go.id',
  'peraturan.bpk.go.id',
  'jdih.kemenkeu.go.id',
  'peraturan.go.id',
  'inkindo.org',
  'www.inkindo.org',
];

const CACHE_TTL_MS = 3 * 60 * 1000;
const GEMINI_TIMEOUT_MS = 14000;

interface CachedVerificationBundle {
  timestamp: number;
  config: RegulationConfigPayload;
  verified: boolean;
  reasonCode: RegulationReasonCode;
  verifiedBy: 'GEMINI_SEARCH_GROUNDING' | 'SERVER_REGISTRY';
  modelUsed?: string;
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

function normalizeStatus(raw?: string): RegulationLegalStatus {
  const upper = (raw || '').toUpperCase().trim();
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
  verified: boolean,
  reasonCode: RegulationReasonCode,
  hasChanges: boolean
): string {
  const shortTime = lastVerifiedAt
    ? new Intl.DateTimeFormat('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(lastVerifiedAt))
    : null;

  const perpresActive = config.regulations.find((r) => r.active && r.category === 'Perpres');
  const perpresTag = perpresActive?.code.includes('46')
    ? 'PERPRES 46/2025'
    : (perpresActive?.code || 'PERPRES PBJ').toUpperCase();
  const sbmLatest = config.regulations.find((r) => r.active && r.id === 'reg-pmk-54-2026')
    ? 'SBM PMK 54/2026'
    : 'SBM PMK 32/2025';

  if (hasChanges) {
    return `PEMBARUAN REGULASI TERDETEKSI | ${perpresTag} | ${sbmLatest}${shortTime ? ` | Cek: ${shortTime}` : ''}`;
  }
  if (verified) {
    return `REGULASI TERVERIFIKASI: ${perpresTag} | ${sbmLatest}${shortTime ? ` | Cek: ${shortTime}` : ''}`;
  }
  return `MODE CACHE — BELUM DIVERIFIKASI ULANG (${reasonCode})${shortTime ? ` | Cek Terakhir: ${shortTime}` : ''}`;
}

export default async function handler(req: Request, res: Response) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        verified: false,
        reason: 'HTTP_405',
        error: 'Metode HTTP tidak diizinkan. Gunakan GET atau POST pada /api/regulations.',
      });
    }

    const query = (req.query || {}) as Record<string, string | string[] | undefined>;
    let body: {
      currentVersion?: string;
      activeCodes?: string[];
      force?: boolean;
    } = {};

    if (req.body && typeof req.body === 'object') {
      body = req.body as typeof body;
    } else if (typeof req.body === 'string' && req.body.trim()) {
      try {
        const parsedBody = JSON.parse(req.body);
        if (parsedBody && typeof parsedBody === 'object') {
          body = parsedBody;
        }
      } catch {
        return res.status(400).json({
          verified: false,
          reason: 'INVALID_JSON',
          error: 'Body JSON permintaan tidak valid.',
        });
      }
    }

    const forceRefresh =
      query.force === '1' || query.force === 'true' || Boolean(body.force);
    const clientVersion =
      typeof query.currentVersion === 'string'
        ? query.currentVersion
        : typeof body.currentVersion === 'string'
        ? body.currentVersion
        : undefined;

    const clientActiveCodes: string[] = Array.isArray(body.activeCodes)
      ? body.activeCodes.filter((c): c is string => typeof c === 'string')
      : typeof query.activeCodes === 'string'
      ? query.activeCodes
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const now = Date.now();
    // Only serve cached bundle when it represents a genuine successful live verification
    let activeBundle: CachedVerificationBundle | null =
      !forceRefresh &&
      cachedBundle &&
      cachedBundle.verified &&
      now - cachedBundle.timestamp < CACHE_TTL_MS
        ? cachedBundle
        : null;

    if (!activeBundle) {
      const baseConfig: RegulationConfigPayload = {
        ...DEFAULT_REGULATION_CONFIG,
        regulations: DEFAULT_REGULATION_CONFIG.regulations.map((r) => ({ ...r })),
      };

      const rawApiKey = process.env.GEMINI_API_KEY;
      const hasValidKey = Boolean(
        rawApiKey && rawApiKey.trim() && rawApiKey.trim() !== 'MY_GEMINI_API_KEY'
      );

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
          reasonCode: 'MISSING_KEY',
          verifiedBy: 'SERVER_REGISTRY',
          groundedSources: [],
          liveAlerts: [],
          warningMessage:
            'Variabel GEMINI_API_KEY belum dikonfigurasi pada server (MISSING_KEY). Menampilkan registri hukum bawaan server tanpa verifikasi web live.',
        };
      } else {
        const abortController = new AbortController();
        const timeoutId = setTimeout(() => {
          abortController.abort(new Error('TIMEOUT'));
        }, GEMINI_TIMEOUT_MS);

        try {
          const ai = new GoogleGenAI({
            apiKey: rawApiKey!.trim(),
            httpOptions: {
              timeout: GEMINI_TIMEOUT_MS,
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });

          const prompt = `Lakukan verifikasi status hukum terbaru peraturan pengadaan barang/jasa pemerintah Indonesia dan Standar Biaya Masukan (SBM) dari sumber resmi pemerintah (jdih.lkpp.go.id, peraturan.bpk.go.id, jdih.kemenkeu.go.id):
Periksa apakah terdapat peraturan yang lebih baru atau mencabut regulasi aktif berikut:
1. Perpres Nomor 46 Tahun 2025 (Perubahan Kedua atas Perpres No. 16 Tahun 2018, LN 2025/67, berlaku 30 April 2025)
2. Peraturan LKPP Nomor 3 Tahun 2026 (Pedoman Persiapan dan Pelaksanaan PBJ Melalui Penyedia, mencabut Perlem LKPP No. 12 Tahun 2021)
3. PMK Nomor 32 Tahun 2025 (SBM TA 2026) dan PMK Nomor 54 Tahun 2026 (SBM berlaku mulai 31 Juli 2026)

Balas HANYA dalam satu blok JSON valid (tanpa mengarang nomor pasal, tarif, atau URL yang tidak ditemukan di hasil pencarian) dengan format:
{
  "checkedItems": [
    {
      "id": "reg-perpres-46-2025 | reg-lkpp-3-2026 | reg-pmk-54-2026 | reg-pmk-32-2025",
      "code": "Nomor peraturan",
      "status": "BERLAKU | DIUBAH | DICABUT",
      "enactedDate": "YYYY-MM-DD",
      "effectiveDate": "YYYY-MM-DD",
      "supersededBy": "Kosongkan jika masih BERLAKU",
      "summary": "Ringkasan faktual singkat berbasis sumber resmi"
    }
  ],
  "newerRegulations": [
    {
      "previousCode": "Regulasi lama yang diubah/dicabut",
      "latestCode": "Nomor regulasi baru",
      "title": "Judul resmi lengkap",
      "status": "BERLAKU",
      "enactedDate": "YYYY-MM-DD",
      "effectiveDate": "YYYY-MM-DD",
      "summary": "Ringkasan perubahan utama"
    }
  ]
}`;

          const activeModelName = 'gemini-2.5-flash';
          const abortPromise = new Promise<never>((_, reject) => {
            abortController.signal.addEventListener(
              'abort',
              () => {
                const abortErr = new Error(
                  `Google Search Grounding timeout (>${GEMINI_TIMEOUT_MS}ms)`
                );
                abortErr.name = 'AbortError';
                reject(abortErr);
              },
              { once: true }
            );
          });

          const interaction = await Promise.race([
            ai.interactions.create({
              model: activeModelName,
              input: prompt,
              tools: [{ type: 'google_search' }],
              store: false,
            }),
            abortPromise,
          ]);

          // Extract real grounded citations ONLY from official domains
          const sourcesMap = new Map<string, GroundedSourceLink>();
          for (const step of interaction.steps ?? []) {
            if (step.type === 'model_output') {
              for (const block of step.content ?? []) {
                if (block.type === 'text') {
                  for (const ann of block.annotations ?? []) {
                    if (ann.type === 'url_citation' && ann.url && !sourcesMap.has(ann.url)) {
                      if (isTrustedOfficialUrl(ann.url)) {
                        sourcesMap.set(ann.url, {
                          title: (ann.title || new URL(ann.url).hostname).trim(),
                          url: ann.url,
                        });
                      }
                    }
                  }
                }
              }
            }
          }
          const groundedSources = Array.from(sourcesMap.values());
          const parsed = extractJsonBlock(interaction.output_text || '');
          const verifiedAtIso = new Date().toISOString();

          const updatedRegulations: RegulationReference[] = baseConfig.regulations.map((reg) => {
            const checkedList = Array.isArray(parsed?.checkedItems)
              ? (parsed!.checkedItems as Array<Record<string, unknown>>)
              : [];
            const match = checkedList.find(
              (item) =>
                item.id === reg.id ||
                (typeof item.code === 'string' &&
                  reg.code.toLowerCase().includes(item.code.toLowerCase().slice(0, 14)))
            );

            // Match a grounded official URL ONLY when its URL or title references this specific regulation (number + year)
            const regNums = reg.code.match(/\d+/g) || [];
            const primaryNumber = regNums[0] || '';
            const regYear = String(reg.year);
            const matchedSource = groundedSources.find((src) => {
              const haystack = `${src.url} ${src.title}`.toLowerCase();
              const domainOk =
                reg.category === 'Perpres'
                  ? haystack.includes('peraturan.bpk.go.id') ||
                    haystack.includes('jdih.lkpp.go.id') ||
                    haystack.includes('peraturan.go.id')
                  : reg.category === 'LKPP'
                  ? haystack.includes('jdih.lkpp.go.id') || haystack.includes('peraturan.bpk.go.id')
                  : reg.category === 'SBM Kemenkeu' || reg.category === 'Perpajakan'
                  ? haystack.includes('jdih.kemenkeu.go.id') || haystack.includes('peraturan.bpk.go.id')
                  : haystack.includes('inkindo.org');
              if (!domainOk || !primaryNumber) return false;
              const hasNum =
                new RegExp(`\\b${primaryNumber}\\b`).test(haystack) ||
                haystack.includes(`-${primaryNumber}-`) ||
                haystack.includes(`no-${primaryNumber}`);
              return hasNum && haystack.includes(regYear);
            });

            if (!match) {
              return matchedSource ? { ...reg, sourceUrl: matchedSource.url } : reg;
            }

            const verifiedStatus = normalizeStatus(
              typeof match.status === 'string' ? match.status : reg.status
            );

            return {
              ...reg,
              status: verifiedStatus,
              active: verifiedStatus === 'BERLAKU' ? reg.active : false,
              enactedDate:
                typeof match.enactedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(match.enactedDate)
                  ? match.enactedDate
                  : reg.enactedDate,
              effectiveDate:
                typeof match.effectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(match.effectiveDate)
                  ? match.effectiveDate
                  : reg.effectiveDate,
              supersededBy:
                typeof match.supersededBy === 'string' && match.supersededBy.trim()
                  ? match.supersededBy.trim()
                  : reg.supersededBy,
              sourceUrl: matchedSource ? matchedSource.url : reg.sourceUrl,
            };
          });

          const liveAlerts: RegulationChangeAlert[] = [];
          if (Array.isArray(parsed?.newerRegulations)) {
            const rawAlerts = parsed!.newerRegulations as Array<Record<string, unknown>>;
            rawAlerts.forEach((item, idx) => {
              const latestCode = typeof item.latestCode === 'string' ? item.latestCode.trim() : '';
              const title = typeof item.title === 'string' ? item.title.trim() : '';
              if (!latestCode || !title) return;
              const alreadyInActive = updatedRegulations.some(
                (r) => r.active && r.code.toLowerCase().includes(latestCode.toLowerCase())
              );
              if (alreadyInActive) return;

              const matchingGrounded = groundedSources[idx] || groundedSources[0];
              if (!matchingGrounded) return;

              liveAlerts.push({
                id: `live-alert-${idx}-${Date.now()}`,
                previousCode:
                  typeof item.previousCode === 'string' ? item.previousCode : 'Regulasi Sebelumnya',
                latestCode,
                title,
                status: normalizeStatus(typeof item.status === 'string' ? item.status : 'BERLAKU'),
                enactedDate:
                  typeof item.enactedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.enactedDate)
                    ? item.enactedDate
                    : '-',
                effectiveDate:
                  typeof item.effectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.effectiveDate)
                    ? item.effectiveDate
                    : '-',
                summary:
                  typeof item.summary === 'string' && item.summary.trim()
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
            reasonCode: 'OK',
            verifiedBy: 'GEMINI_SEARCH_GROUNDING',
            modelUsed: activeModelName,
            groundedSources,
            liveAlerts,
            warningMessage:
              groundedSources.length === 0
                ? 'Verifikasi AI selesai tanpa tautan sitasi tambahan; tautan portal resmi bawaan digunakan.'
                : undefined,
          };
          cachedBundle = activeBundle;
        } catch (err) {
          const isTimeout =
            (err instanceof Error &&
              (err.name === 'AbortError' ||
                err.message.toLowerCase().includes('timeout') ||
                err.message.toLowerCase().includes('abort'))) ||
            abortController.signal.aborted;
          const reasonCode: RegulationReasonCode = isTimeout ? 'TIMEOUT' : 'GROUNDING_ERROR';
          const msg = err instanceof Error ? err.message : 'Verifikasi live gagal';

          activeBundle = {
            timestamp: now,
            config: {
              ...baseConfig,
              lastVerifiedAt: undefined,
              verificationSource: 'SERVER_REGISTRY',
              groundedSources: [],
            },
            verified: false,
            reasonCode,
            verifiedBy: 'SERVER_REGISTRY',
            groundedSources: [],
            liveAlerts: [],
            warningMessage: isTimeout
              ? `Panggilan verifikasi live melewati batas waktu ${GEMINI_TIMEOUT_MS / 1000} detik (TIMEOUT).`
              : `Verifikasi Google Search Grounding gagal (${msg}).`,
          };
        } finally {
          clearTimeout(timeoutId);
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
    const effectiveLastVerifiedAt = activeBundle.verified
      ? activeBundle.config.lastVerifiedAt || null
      : null;

    const verification: RegulationVerificationInfo = {
      state: hasNewerRegulations
        ? 'UPDATE_AVAILABLE'
        : activeBundle.verified
        ? 'VERIFIED_LIVE'
        : 'CACHE_UNVERIFIED',
      verified: activeBundle.verified,
      reasonCode: activeBundle.reasonCode,
      lastVerifiedAt: effectiveLastVerifiedAt,
      verifiedBy: activeBundle.verifiedBy,
      modelUsed: activeBundle.modelUsed,
      headlineBadge: buildHeadlineBadge(
        activeBundle.config,
        effectiveLastVerifiedAt,
        activeBundle.verified,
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

    return res.status(200).json({
      ...activeBundle.config,
      verified: activeBundle.verified,
      reason: activeBundle.reasonCode,
      lastVerifiedAt: effectiveLastVerifiedAt,
      sourceUrl: primarySourceUrl,
      verification,
    });
  } catch (fatalErr) {
    return res.status(500).json({
      verified: false,
      reason: 'INTERNAL_ERR',
      lastVerifiedAt: null,
      error:
        fatalErr instanceof Error
          ? fatalErr.message
          : 'Terjadi kesalahan internal saat memverifikasi regulasi.',
    });
  }
}
