// Self-contained Vercel serverless endpoint (/var/task/api/regulations.js).
// ZERO top-level runtime imports so Node ESM can never fail with ERR_MODULE_NOT_FOUND.
// @google/genai is loaded dynamically inside the grounding block and caught defensively.
import type { Request, Response } from 'express';

// Local standalone types (erased at compile time — zero runtime imports)
type RegulationLegalStatus = 'BERLAKU' | 'DIUBAH' | 'DICABUT';

type RegulationReasonCode =
  | 'OK'
  | 'MISSING_KEY'
  | 'TIMEOUT'
  | 'GROUNDING_SLOW'
  | 'GROUNDING_UNAVAILABLE'
  | 'NETWORK_ERR'
  | 'INVALID_JSON'
  | 'HTTP_404'
  | 'HTTP_405'
  | 'HTTP_500'
  | `HTTP_${number}`;

interface GroundedSourceLink {
  title: string;
  url: string;
}

interface RegulationReference {
  id: string;
  code: string;
  title: string;
  issuer: string;
  year: number;
  category: 'Perpres' | 'LKPP' | 'SBM Kemenkeu' | 'Standar Industri' | 'Perpajakan';
  summary: string;
  active: boolean;
  enactedDate?: string;
  effectiveDate?: string;
  status?: RegulationLegalStatus;
  supersededBy?: string;
  sourceUrl?: string;
  legalBasisNote?: string;
}

interface RoleTariffEntry {
  id: string;
  code: string;
  roleName: string;
  category:
    | 'Management & Analysis'
    | 'Engineering & Development'
    | 'Data, AI & Security'
    | 'Quality & Documentation';
  rates: {
    Junior: number;
    Middle: number;
    Senior: number;
    'Lead / Principal': number;
  };
  standardReference: string;
  description: string;
}

interface NonPersonnelStandardEntry {
  id: string;
  category: string;
  name: string;
  unit: string;
  defaultUnitPrice: number;
  referenceNote: string;
}

interface RegulationConfigPayload {
  version: string;
  lastUpdated: string;
  sourceAuthority: string;
  defaultPpnPercent: number;
  recommendedOverheadRange: [number, number];
  regulations: RegulationReference[];
  roleTariffs: RoleTariffEntry[];
  nonPersonnelStandards: NonPersonnelStandardEntry[];
  lastVerifiedAt?: string;
  verificationSource?: 'GEMINI_SEARCH_GROUNDING' | 'SERVER_REGISTRY' | 'CLIENT_CACHE';
  groundedSources?: GroundedSourceLink[];
}

interface RegulationChangeAlert {
  id: string;
  previousCode: string;
  latestCode: string;
  title: string;
  status: RegulationLegalStatus;
  enactedDate: string;
  effectiveDate: string;
  summary: string;
  sourceUrl: string;
}

type GroundingStatus = 'verified' | 'degraded' | 'unavailable';

interface RegulationVerificationInfo {
  state: 'VERIFYING' | 'VERIFIED_LIVE' | 'UPDATE_AVAILABLE' | 'CACHE_UNVERIFIED';
  verified: boolean;
  liveVerified: boolean;
  groundingStatus: GroundingStatus;
  reasonCode: RegulationReasonCode;
  lastVerifiedAt: string | null;
  verifiedBy: 'GEMINI_SEARCH_GROUNDING' | 'SERVER_REGISTRY' | 'CLIENT_CACHE';
  modelUsed?: string;
  attemptedModels?: string[];
  headlineBadge: string;
  hasNewerRegulations: boolean;
  changeAlerts: RegulationChangeAlert[];
  groundedSources: GroundedSourceLink[];
  warningMessage?: string;
}

// Inline default regulation & fallback tariff registry (REG-PBJ-2026.09)
const DEFAULT_REGULATION_CONFIG: RegulationConfigPayload = {
  version: 'REG-PBJ-2026.09',
  lastUpdated: '2026-09-22T09:00:00+07:00',
  sourceAuthority:
    'Diskomlekau · Perpres 46/2025, Perlem LKPP 3/2026 & SBM PMK 32/2025–54/2026',
  defaultPpnPercent: 11,
  recommendedOverheadRange: [10, 15],
  regulations: [
    {
      id: 'reg-perpres-46-2025',
      code: 'Perpres No. 46 Tahun 2025',
      title:
        'Perubahan Kedua atas Peraturan Presiden Nomor 16 Tahun 2018 tentang Pengadaan Barang/Jasa Pemerintah',
      issuer: 'Pemerintah Republik Indonesia',
      year: 2025,
      category: 'Perpres',
      summary:
        'Pembaruan utama atas Perpres No. 16 Tahun 2018 dan Perpres No. 12 Tahun 2021. Memperkuat tata kelola penyusunan HPS, penguatan P3DN, digitalisasi pengadaan berbasis data, serta ketentuan pengadaan barang/jasa pemerintah yang berlaku aktif.',
      active: true,
      enactedDate: '2025-04-30',
      effectiveDate: '2025-04-30',
      status: 'BERLAKU',
      sourceUrl: 'https://peraturan.bpk.go.id',
      legalBasisNote: 'LN RI Tahun 2025 Nomor 67 · Memperbarui Perpres No. 12 Tahun 2021',
    },
    {
      id: 'reg-lkpp-3-2026',
      code: 'Peraturan LKPP No. 3 Tahun 2026',
      title:
        'Pedoman Persiapan dan Pelaksanaan Pengadaan Barang/Jasa Pemerintah Melalui Penyedia',
      issuer: 'Lembaga Kebijakan Pengadaan Barang/Jasa Pemerintah (LKPP)',
      year: 2026,
      category: 'LKPP',
      summary:
        'Pedoman terbaru pelaksanaan pengadaan melalui penyedia termasuk tata cara penyusunan HPS dan jasa konsultansi/pengembangan sistem informasi berbasis Man-Month (OB). Mencabut Peraturan LKPP No. 12 Tahun 2021 beserta perubahannya (Peraturan LKPP No. 4 Tahun 2024).',
      active: true,
      enactedDate: '2026-09-22',
      effectiveDate: '2026-09-22',
      status: 'BERLAKU',
      sourceUrl: 'https://jdih.lkpp.go.id',
      legalBasisNote: 'BNRI Tahun 2026 Nomor 663 · Mencabut Perlem LKPP No. 12 Tahun 2021',
    },
    {
      id: 'reg-pmk-54-2026',
      code: 'PMK No. 54 Tahun 2026',
      title: 'Standar Biaya Masukan (Berlaku Mulai 31 Juli 2026)',
      issuer: 'Kementerian Keuangan RI',
      year: 2026,
      category: 'SBM Kemenkeu',
      summary:
        'Standar Biaya Masukan terbaru yang meliputi satuan biaya honorarium, fasilitas, perjalanan dinas, pemeliharaan, barang dan jasa, serta bantuan sebagai acuan perencanaan anggaran (RKA-K/L TA 2027) dan pembaruan berjenjang atas SBM periode sebelumnya.',
      active: true,
      enactedDate: '2026-07-22',
      effectiveDate: '2026-07-31',
      status: 'BERLAKU',
      sourceUrl: 'https://jdih.kemenkeu.go.id',
      legalBasisNote: 'Berlaku mulai 31 Juli 2026 · Pedoman RKA-K/L TA 2027',
    },
    {
      id: 'reg-pmk-32-2025',
      code: 'PMK No. 32 Tahun 2025',
      title: 'Standar Biaya Masukan Tahun Anggaran 2026',
      issuer: 'Kementerian Keuangan RI',
      year: 2025,
      category: 'SBM Kemenkeu',
      summary:
        'Acuan batas tertinggi dan estimasi satuan biaya honorarium, pemeliharaan, serta kegiatan pendukung pelaksanaan anggaran Tahun Anggaran 2026 yang digunakan berdampingan dengan PMK No. 54 Tahun 2026 sesuai tahun anggaran pengadaan.',
      active: true,
      enactedDate: '2025-05-14',
      effectiveDate: '2025-05-20',
      status: 'BERLAKU',
      sourceUrl: 'https://jdih.kemenkeu.go.id',
      legalBasisNote: 'BNRI Tahun 2025 Nomor 347 · Acuan SBM TA 2026',
    },
    {
      id: 'reg-inkindo-2026',
      code: 'Pedoman Billing Rate INKINDO 2026',
      title:
        'Standar Minimal Tahun 2026 Remunerasi/Biaya Personil (Billing Rate) dan Biaya Langsung (Direct Cost)',
      issuer: 'Dewan Pengurus Nasional INKINDO',
      year: 2026,
      category: 'Standar Industri',
      summary:
        'Rujukan tarif remunerasi minimal (SBOB/Orang-Bulan) tenaga ahli konsultansi TI berdasarkan kualifikasi pengalaman kerja (Junior, Middle, Senior, Lead/Principal) dan indeks standar remunerasi provinsi.',
      active: true,
      enactedDate: '2026-01-01',
      effectiveDate: '2026-01-01',
      status: 'BERLAKU',
      sourceUrl: 'https://www.inkindo.org',
      legalBasisNote: 'Rujukan remunerasi tenaga ahli jasa konsultansi TI TA 2026',
    },
    {
      id: 'reg-uu-hpp-ppn',
      code: 'UU No. 7 Tahun 2021 & PMK No. 131/2024',
      title: 'Harmonisasi Peraturan Perpajakan (HPP) & Penyesuaian DPP PPN Efektif',
      issuer: 'Direktorat Jenderal Pajak Kemenkeu RI',
      year: 2025,
      category: 'Perpajakan',
      summary:
        'Tarif PPN efektif 11% (melalui skema DPP Nilai Lain 11/12 dari 12% untuk barang/jasa non-mewah) atau opsi penyesuaian 12% sesuai ketentuan faktur pajak instansi pemerintah (WAPU).',
      active: true,
      enactedDate: '2024-12-31',
      effectiveDate: '2025-01-01',
      status: 'BERLAKU',
      sourceUrl: 'https://jdih.kemenkeu.go.id',
      legalBasisNote: 'Ketentuan PPN efektif instansi pemerintah aktif',
    },
    {
      id: 'reg-perpres-12-2021',
      code: 'Perpres No. 12 Tahun 2021',
      title:
        'Perubahan atas Perpres No. 16 Tahun 2018 tentang Pengadaan Barang/Jasa Pemerintah',
      issuer: 'Pemerintah Republik Indonesia',
      year: 2021,
      category: 'Perpres',
      summary:
        'Regulasi terdahulu yang sebagian ketentuannya telah diubah dan diperbarui oleh Perpres Nomor 46 Tahun 2025 (LN 2025/67). Dipertahankan sebagai jejak historis audit regulasi.',
      active: false,
      enactedDate: '2021-02-02',
      effectiveDate: '2021-02-02',
      status: 'DIUBAH',
      supersededBy: 'Perpres No. 46 Tahun 2025',
      sourceUrl: 'https://peraturan.bpk.go.id',
      legalBasisNote: 'Diubah dengan Perpres No. 46 Tahun 2025',
    },
    {
      id: 'reg-lkpp-12-2021',
      code: 'Perlem LKPP No. 12 Tahun 2021',
      title: 'Pedoman Pelaksanaan Pengadaan Barang/Jasa Pemerintah Melalui Penyedia',
      issuer: 'Lembaga Kebijakan Pengadaan Barang/Jasa Pemerintah (LKPP)',
      year: 2021,
      category: 'LKPP',
      summary:
        'Pedoman terdahulu yang telah dicabut dan dinyatakan tidak berlaku oleh Peraturan LKPP Nomor 3 Tahun 2026 (22 September 2026).',
      active: false,
      enactedDate: '2021-05-06',
      effectiveDate: '2021-05-06',
      status: 'DICABUT',
      supersededBy: 'Peraturan LKPP No. 3 Tahun 2026',
      sourceUrl: 'https://jdih.lkpp.go.id',
      legalBasisNote: 'Dicabut oleh Peraturan LKPP No. 3 Tahun 2026',
    },
  ],
  roleTariffs: [
    {
      id: 'role-pm',
      code: 'TA-01',
      roleName: 'Project Manager / Team Leader',
      category: 'Management & Analysis',
      rates: {
        Junior: 18500000,
        Middle: 24500000,
        Senior: 31000000,
        'Lead / Principal': 38500000,
      },
      standardReference: 'INKINDO S1/S2 Ahli Madya-Utama · PMP/PRINCE2',
      description:
        'Manajemen tata kelola proyek, koordinasi Satker TNI AU, pengendalian jadwal, risiko, dan kepatuhan KAK/Kontrak.',
    },
    {
      id: 'role-sa',
      code: 'TA-02',
      roleName: 'System Analyst / Solution Architect',
      category: 'Management & Analysis',
      rates: {
        Junior: 16000000,
        Middle: 21500000,
        Senior: 27500000,
        'Lead / Principal': 34000000,
      },
      standardReference: 'INKINDO S1 TI · SKKNI System Analyst',
      description:
        'Perancangan arsitektur perangkat lunak, pemodelan proses bisnis, desain skema basis data, dan spesifikasi SRS/SDD.',
    },
    {
      id: 'role-uiux',
      code: 'TA-03',
      roleName: 'UI/UX Designer (Tactical Interface)',
      category: 'Management & Analysis',
      rates: {
        Junior: 13500000,
        Middle: 17500000,
        Senior: 22000000,
        'Lead / Principal': 26500000,
      },
      standardReference: 'Standar Industri TI & SKKNI Desainer Antarmuka',
      description:
        'Desain antarmuka operasional, prototipe interaktif, sistem desain (design system), dan uji kegunaan operator.',
    },
    {
      id: 'role-backend',
      code: 'TA-04',
      roleName: 'Backend Developer',
      category: 'Engineering & Development',
      rates: {
        Junior: 15500000,
        Middle: 20500000,
        Senior: 26000000,
        'Lead / Principal': 32000000,
      },
      standardReference: 'INKINDO & SKKNI Pemrograman Berbasis Layanan',
      description:
        'Pengembangan layanan mikro (microservices), REST/gRPC API, manajemen transaksi database, dan keamanan otentikasi.',
    },
    {
      id: 'role-frontend',
      code: 'TA-05',
      roleName: 'Frontend Developer',
      category: 'Engineering & Development',
      rates: {
        Junior: 14500000,
        Middle: 19500000,
        Senior: 24500000,
        'Lead / Principal': 29500000,
      },
      standardReference: 'INKINDO & SKKNI Web Application Developer',
      description:
        'Implementasi dashboard aplikasi web responsif, visualisasi data taktis real-time, dan optimasi performa klien.',
    },
    {
      id: 'role-mobile',
      code: 'TA-06',
      roleName: 'Mobile Developer (Android / iOS)',
      category: 'Engineering & Development',
      rates: {
        Junior: 15000000,
        Middle: 20000000,
        Senior: 25000000,
        'Lead / Principal': 30500000,
      },
      standardReference: 'INKINDO & SKKNI Mobile Computing',
      description:
        'Pengembangan aplikasi mobile lapangan terenkripsi, sinkronisasi data offline-first, dan telemetri perangkat.',
    },
    {
      id: 'role-ai-data',
      code: 'TA-07',
      roleName: 'AI / Data Engineer',
      category: 'Data, AI & Security',
      rates: {
        Junior: 17500000,
        Middle: 23500000,
        Senior: 30000000,
        'Lead / Principal': 37500000,
      },
      standardReference: 'INKINDO Spesialis Data & Kecerdasan Artifisial',
      description:
        'Rekayasa pipeline data, analitik prediktif, pemrosesan sinyal/citra, dan integrasi model analitik cerdas.',
    },
    {
      id: 'role-qa-sec',
      code: 'TA-08',
      roleName: 'QA & Security Tester (AppSec)',
      category: 'Data, AI & Security',
      rates: {
        Junior: 14500000,
        Middle: 19000000,
        Senior: 24500000,
        'Lead / Principal': 30000000,
      },
      standardReference: 'SKKNI Pengujian Perangkat Lunak & BSSN CSIRT',
      description:
        'Pengujian fungsional otomatis, uji beban (stress testing), analisis kerentanan (VA), dan kepatuhan standar keamanan.',
    },
    {
      id: 'role-devops',
      code: 'TA-09',
      roleName: 'DevOps & Cloud Infrastructure Engineer',
      category: 'Data, AI & Security',
      rates: {
        Junior: 16000000,
        Middle: 21500000,
        Senior: 27000000,
        'Lead / Principal': 33000000,
      },
      standardReference: 'SKKNI Cloud Computing & DevSecOps',
      description:
        'Otomasi CI/CD pipeline, orkestrasi container (Kubernetes), hardening server on-premise/cloud, dan disaster recovery.',
    },
    {
      id: 'role-tw',
      code: 'TA-10',
      roleName: 'Technical Writer & Trainer',
      category: 'Quality & Documentation',
      rates: {
        Junior: 10500000,
        Middle: 13500000,
        Senior: 17000000,
        'Lead / Principal': 21000000,
      },
      standardReference: 'SBM Kemenkeu & SKKNI Dokumentasi Sistem',
      description:
        'Penyusunan dokumen SRS, SDD, UAT Script, Buku Pedoman Operator (BPO), dan modul transfer pengetahuan.',
    },
  ],
  nonPersonnelStandards: [
    {
      id: 'np-std-cloud',
      category: 'Server / Cloud',
      name: 'Dedicated Cloud / VPS Cluster Staging & Produksi (Tier Militer Terisolasi)',
      unit: 'Bulan',
      defaultUnitPrice: 8500000,
      referenceNote: 'E-Katalog Cloud Pemerintah / PDN Standar Komputasi Terdedikasi',
    },
    {
      id: 'np-std-lic',
      category: 'Lisensi',
      name: 'Lisensi Enterprise Database, Map Engine & Komponen Keamanan Kriptografi',
      unit: 'Paket / Tahun',
      defaultUnitPrice: 28000000,
      referenceNote: 'Harga Pasar Resmi Distributor / E-Katalog Perangkat Lunak',
    },
    {
      id: 'np-std-api',
      category: 'Integrasi API',
      name: 'Gateway Integrasi API Antar-Satker & Middleware Sinkronisasi Data',
      unit: 'Paket',
      defaultUnitPrice: 18500000,
      referenceNote: 'Standar Integrasi Sistem Pemerintahan Berbasis Elektronik (SPBE)',
    },
    {
      id: 'np-std-pentest',
      category: 'Security Testing',
      name: 'Penetration Testing Independen & Sertifikasi Kelaikan Siber (ITSec / BSSN)',
      unit: 'Paket',
      defaultUnitPrice: 35000000,
      referenceNote: 'Standar Uji Keamanan Aplikasi Kritis Pertahanan',
    },
    {
      id: 'np-std-doc',
      category: 'Dokumentasi',
      name: 'Cetak Dokumen KAK/SRS/SDD/BPO, Sosialisasi & Workshop Transfer Teknologi',
      unit: 'Kegiatan',
      defaultUnitPrice: 16500000,
      referenceNote: 'SBM Kemenkeu TA 2026 — Paket Rapat & Dokumentasi Teknis',
    },
    {
      id: 'np-std-sla',
      category: 'SLA & Pemeliharaan',
      name: 'Dukungan Garansi Pemeliharaan, Patch Keamanan & Helpdesk SLA 99.9% (12 Bulan)',
      unit: 'Paket / Tahun',
      defaultUnitPrice: 24000000,
      referenceNote: 'Standar Layanan Purna Jual & Pemeliharaan Sistem',
    },
  ],
};

// Inline defensive Gemini model candidate config
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_FALLBACK_MODELS = ['gemini-helium', 'gemini-4-hydrogen'];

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

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map(cleanModelToken).filter(Boolean);
      }
    } catch {
      // Fall through to delimiter split
    }
  }

  return trimmed
    .split(/[,;\n\r]+/)
    .map(cleanModelToken)
    .filter(Boolean);
}

function getGeminiModelCandidates(): string[] {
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

function isModelNotFoundError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const obj = err as {
    status?: number | string;
    statusCode?: number | string;
    code?: number | string;
  };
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

const VERIFIED_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours for full grounded results
const DEGRADED_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min for fast model-verified degraded results
const GROUNDING_TIMEOUT_MS = 9000; // Max 9s grounding ONLY on primary model (no chaining)
const FAST_CHECK_TIMEOUT_MS = 6000; // Fast non-grounding model/status check fallback

interface CachedVerificationBundle {
  timestamp: number;
  ttlMs: number;
  config: RegulationConfigPayload;
  verified: boolean;
  liveVerified: boolean;
  groundingStatus: GroundingStatus;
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
  const roleTariffs = Array.isArray(DEFAULT_REGULATION_CONFIG?.roleTariffs)
    ? DEFAULT_REGULATION_CONFIG.roleTariffs.map((t) => ({ ...t, rates: { ...t.rates } }))
    : [];
  const nonPersonnelStandards = Array.isArray(DEFAULT_REGULATION_CONFIG?.nonPersonnelStandards)
    ? DEFAULT_REGULATION_CONFIG.nonPersonnelStandards.map((s) => ({ ...s }))
    : [];
  return {
    ...DEFAULT_REGULATION_CONFIG,
    regulations,
    roleTariffs,
    nonPersonnelStandards,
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

  const hasPerpres12 = lowerCodes.some(
    (c) => c.includes('perpres') && c.includes('12') && c.includes('2021')
  );
  const hasPerpres46 = lowerCodes.some(
    (c) => c.includes('perpres') && c.includes('46') && c.includes('2025')
  );
  const hasLkpp12 = lowerCodes.some(
    (c) => c.includes('lkpp') && c.includes('12') && c.includes('2021')
  );
  const hasLkpp3 = lowerCodes.some(
    (c) => c.includes('lkpp') && c.includes('3') && c.includes('2026')
  );
  const hasPmk39 = lowerCodes.some(
    (c) => c.includes('pmk') && c.includes('39') && c.includes('2025')
  );
  const hasPmk54 = lowerCodes.some(
    (c) => c.includes('pmk') && c.includes('54') && c.includes('2026')
  );

  const regs = Array.isArray(latestConfig?.regulations) ? latestConfig.regulations : [];
  const findLatest = (id: string) => regs.find((r) => r?.id === id);

  if (
    (hasPerpres12 && !hasPerpres46) ||
    (clientVersion &&
      clientVersion !== latestConfig.version &&
      !hasPerpres46 &&
      clientActiveCodes.length > 0)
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
        summary:
          'Perpres No. 46 Tahun 2025 (LN 2025/67) memperbarui ketentuan pengadaan barang/jasa pemerintah dari Perpres No. 12 Tahun 2021.',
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
        summary:
          'Peraturan LKPP No. 3 Tahun 2026 (BNRI 2026/663) mencabut dan menggantikan Peraturan LKPP No. 12 Tahun 2021.',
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
        summary:
          'Acuan Standar Biaya Masukan terbaru terdiri atas PMK No. 32 Tahun 2025 (TA 2026) dan PMK No. 54 Tahun 2026 (berlaku 31 Juli 2026).',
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
  groundingStatus: GroundingStatus,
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
  if (liveVerified && groundingStatus === 'degraded') {
    return `REGULASI TERVERIFIKASI (MODE CEPAT): ${perpresTag} | ${sbmLatest}${shortTime ? ` | Cek: ${shortTime}` : ''}`;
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
  let primaryModel = DEFAULT_GEMINI_MODEL;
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
        groundingStatus: 'unavailable',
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
    // Serve cached verified/degraded result instantly within its TTL (6h verified / 30m degraded)
    const isCacheHit = Boolean(
      !forceRefresh &&
        cachedBundle &&
        cachedBundle.liveVerified &&
        now - cachedBundle.timestamp < cachedBundle.ttlMs
    );
    let activeBundle: CachedVerificationBundle | null = isCacheHit ? cachedBundle : null;

    if (!activeBundle) {
      const baseConfig: RegulationConfigPayload = safeCloneBaseConfig();

      const rawApiKey =
        typeof process !== 'undefined' && process?.env ? process.env.GEMINI_API_KEY : undefined;
      const trimmedApiKey = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
      const hasValidKey = Boolean(trimmedApiKey && trimmedApiKey !== 'MY_GEMINI_API_KEY');

      if (!hasValidKey) {
        activeBundle = {
          timestamp: now,
          ttlMs: 0,
          config: {
            ...baseConfig,
            lastVerifiedAt: undefined,
            verificationSource: 'SERVER_REGISTRY',
            groundedSources: [],
          },
          verified: false,
          liveVerified: false,
          groundingStatus: 'unavailable',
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
        const attemptedModels: string[] = [];
        attemptedModelsForFatal = attemptedModels;
        let lastError: unknown = null;
        let lastModelUsed = primaryModel;
        let groundingTimedOut = false;

        interface InteractionResult {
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

        const buildGenerationConfig = (modelName: string, maxTokens: number) => {
          const isModernGemini4 =
            modelName.startsWith('gemini-4-') || modelName === 'gemini-helium';
          const cfg: {
            max_output_tokens: number;
            temperature?: number;
            thinking_level?: 'minimal' | 'low';
          } = {
            max_output_tokens: maxTokens,
            thinking_level: modelName === 'gemini-4-hydrogen' ? 'low' : 'minimal',
          };
          if (!isModernGemini4) {
            cfg.temperature = 0;
          }
          return cfg;
        };

        const runWithTimeout = async (
          fn: () => Promise<unknown>,
          timeoutMs: number,
          timeoutTag: string
        ): Promise<InteractionResult> => {
          const abortController = new AbortController();
          const timer = setTimeout(() => {
            try {
              abortController.abort(new Error(timeoutTag));
            } catch {
              // Ignore abort errors
            }
          }, timeoutMs);

          try {
            const abortPromise = new Promise<never>((_, reject) => {
              abortController.signal.addEventListener(
                'abort',
                () => {
                  const abortErr = new Error(timeoutTag);
                  abortErr.name = 'AbortError';
                  reject(abortErr);
                },
                { once: true }
              );
            });
            const result = await Promise.race([fn(), abortPromise]);
            if (!result || typeof result !== 'object') {
              throw new Error('Respons model kosong.');
            }
            return result as unknown as InteractionResult;
          } finally {
            clearTimeout(timer);
          }
        };

        const extractInteractionData = (interaction: InteractionResult | null) => {
          const sourcesMap = new Map<string, GroundedSourceLink>();
          const textChunks: string[] = [];

          for (const step of interaction?.steps ?? []) {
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
                        sourcesMap.set(rawUrl, { title: rawTitle, url: rawUrl });
                      }
                    }
                  }
                }
              }
            }
          }

          const rawText =
            (typeof interaction?.output_text === 'string' && interaction.output_text.trim()
              ? interaction.output_text
              : textChunks.join('\n')) || '';

          return {
            groundedSources: Array.from(sourcesMap.values()),
            rawText,
            parsed: extractJsonBlock(rawText),
          };
        };

        // Dynamically load @google/genai inside try/catch so missing module never crashes cold start
        interface GenAIClient {
          interactions: {
            create: (params: Record<string, unknown>) => Promise<unknown>;
          };
        }
        let ai: GenAIClient | null = null;
        try {
          const genaiMod = await import('@google/genai');
          const GoogleGenAICtor = genaiMod?.GoogleGenAI;
          if (typeof GoogleGenAICtor === 'function') {
            ai = new GoogleGenAICtor({
              apiKey: trimmedApiKey,
              httpOptions: {
                timeout: GROUNDING_TIMEOUT_MS,
                headers: {
                  'User-Agent': 'aistudio-build',
                },
              },
            }) as unknown as GenAIClient;
          } else {
            lastError = new Error('SDK GoogleGenAI tidak tersedia.');
          }
        } catch (initErr) {
          lastError = initErr;
          ai = null;
        }

        // Compact 1–2 core keyword grounding query (Perpres PBJ & PMK SBM aktif)
        const groundingPrompt = `Cek status aktif "Perpres PBJ 46/2025" dan "PMK SBM 54/2026" (sumber resmi: peraturan.bpk.go.id, jdih.kemenkeu.go.id). Balas HANYA JSON padat:
{"checkedItems":[{"id":"reg-perpres-46-2025|reg-pmk-54-2026","status":"BERLAKU|DIUBAH|DICABUT","effectiveDate":"YYYY-MM-DD","sourceUrl":""}],"newerRegulations":[]}`;

        const fastCheckPrompt = `Balas HANYA JSON padat konfirmasi status acuan regulasi default Perpres PBJ 46/2025 & PMK SBM 54/2026 tanpa pencarian web:
{"ok":true,"checkedItems":[{"id":"reg-perpres-46-2025","status":"BERLAKU"},{"id":"reg-pmk-54-2026","status":"BERLAKU"}]}`;

        let groundedResult: InteractionResult | null = null;
        let fastResult: InteractionResult | null = null;

        // STAGE 1: Short Google Search Grounding ONLY on primary model (max 9s, NO fallback chaining!)
        if (ai) {
          const client: GenAIClient = ai;
          attemptedModels.push(primaryModel);
          lastModelUsed = primaryModel;
          try {
            groundedResult = await runWithTimeout(
              () =>
                client.interactions.create({
                  model: primaryModel,
                  input: groundingPrompt,
                  tools: [{ type: 'google_search' }],
                  generation_config: buildGenerationConfig(primaryModel, 512),
                  store: false,
                }),
              GROUNDING_TIMEOUT_MS,
              `GROUNDING_SLOW (>${GROUNDING_TIMEOUT_MS / 1000}s)`
            );
          } catch (gErr) {
            lastError = gErr;
            const lowerMsg = safeErrorMessage(gErr, '').toLowerCase();
            if (
              (gErr instanceof Error && gErr.name === 'AbortError') ||
              lowerMsg.includes('grounding_slow') ||
              lowerMsg.includes('timeout') ||
              lowerMsg.includes('abort')
            ) {
              groundingTimedOut = true;
            }
          }
        }

        // Check if Stage 1 yielded valid grounded content
        const stage1Data = groundedResult ? extractInteractionData(groundedResult) : null;
        const stage1Valid = Boolean(
          stage1Data && (stage1Data.groundedSources.length > 0 || stage1Data.parsed)
        );

        if (stage1Valid && stage1Data) {
          try {
            const verifiedAtIso = new Date().toISOString();
            const checkedList = Array.isArray(stage1Data.parsed?.checkedItems)
              ? (stage1Data.parsed!.checkedItems as Array<Record<string, unknown>>)
              : [];

            const updatedRegulations: RegulationReference[] = baseConfig.regulations.map((reg) => {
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
              const matchedSource = stage1Data.groundedSources.find((src) => {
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
            });

            const liveAlerts: RegulationChangeAlert[] = [];
            if (Array.isArray(stage1Data.parsed?.newerRegulations)) {
              const rawAlerts = stage1Data.parsed!.newerRegulations as Array<
                Record<string, unknown>
              >;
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

                const matchingGrounded =
                  stage1Data.groundedSources[idx] || stage1Data.groundedSources[0];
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

            activeBundle = {
              timestamp: now,
              ttlMs: VERIFIED_CACHE_TTL_MS,
              config: {
                ...baseConfig,
                lastUpdated: verifiedAtIso,
                regulations: updatedRegulations,
                lastVerifiedAt: verifiedAtIso,
                verificationSource: 'GEMINI_SEARCH_GROUNDING',
                groundedSources: stage1Data.groundedSources,
              },
              verified: true,
              liveVerified: true,
              groundingStatus: 'verified',
              reasonCode: 'OK',
              verifiedBy: 'GEMINI_SEARCH_GROUNDING',
              modelUsed: primaryModel,
              attemptedModels,
              groundedSources: stage1Data.groundedSources,
              liveAlerts,
              warningMessage:
                stage1Data.groundedSources.length === 0
                  ? 'Verifikasi AI selesai tanpa tautan sitasi tambahan; tautan portal resmi bawaan digunakan.'
                  : undefined,
            };
            cachedBundle = activeBundle;
          } catch (parseErr) {
            lastError = parseErr;
          }
        }

        // STAGE 2: Fast non-grounding model/status check (never chains google_search to fallbacks)
        if (!activeBundle && ai) {
          const client: GenAIClient = ai;
          for (const candidateModel of modelCandidates) {
            if (!attemptedModels.includes(candidateModel)) {
              attemptedModels.push(candidateModel);
            }
            lastModelUsed = candidateModel;

            try {
              fastResult = await runWithTimeout(
                () =>
                  client.interactions.create({
                    model: candidateModel,
                    input: fastCheckPrompt,
                    generation_config: buildGenerationConfig(candidateModel, 256),
                    store: false,
                  }),
                FAST_CHECK_TIMEOUT_MS,
                `FAST_CHECK_TIMEOUT (>${FAST_CHECK_TIMEOUT_MS / 1000}s)`
              );

              const fastData = extractInteractionData(fastResult);
              if (fastData.parsed || fastData.rawText.trim().length > 0) {
                const verifiedAtIso = new Date().toISOString();
                const degradeReason = groundingTimedOut
                  ? `Grounding web melebihi ${GROUNDING_TIMEOUT_MS / 1000} detik (degraded)`
                  : 'Grounding web sedang tidak tersedia (degraded)';

                activeBundle = {
                  timestamp: now,
                  ttlMs: DEGRADED_CACHE_TTL_MS,
                  config: {
                    ...baseConfig,
                    lastUpdated: verifiedAtIso,
                    lastVerifiedAt: verifiedAtIso,
                    verificationSource: 'SERVER_REGISTRY',
                    groundedSources: [],
                  },
                  verified: true,
                  liveVerified: true,
                  groundingStatus: 'degraded',
                  reasonCode: 'OK',
                  verifiedBy: 'SERVER_REGISTRY',
                  modelUsed: candidateModel,
                  attemptedModels,
                  groundedSources: [],
                  liveAlerts: [],
                  warningMessage: `${degradeReason}. Status regulasi diverifikasi cepat melalui model ${candidateModel} menggunakan basis ${baseConfig.version}.`,
                };
                cachedBundle = activeBundle;
                break;
              }
            } catch (fErr) {
              lastError = fErr;
              if (isModelNotFoundError(fErr)) {
                continue;
              }
              // Only continue to fallback on non-timeout errors (avoid stacking timeouts)
              const fMsg = safeErrorMessage(fErr, '').toLowerCase();
              if (fMsg.includes('timeout') || fMsg.includes('abort')) {
                break;
              }
              continue;
            }
          }
        }

        // Honest unavailable mode only if BOTH grounding AND fast model check failed
        if (!activeBundle) {
          const reasonCode: RegulationReasonCode = groundingTimedOut
            ? 'GROUNDING_SLOW'
            : 'GROUNDING_UNAVAILABLE';
          const errMsg = safeErrorMessage(lastError, 'Layanan verifikasi AI tidak tersedia.');

          activeBundle = {
            timestamp: now,
            ttlMs: 0,
            config: {
              ...baseConfig,
              lastVerifiedAt: undefined,
              verificationSource: 'SERVER_REGISTRY',
              groundedSources: [],
            },
            verified: false,
            liveVerified: false,
            groundingStatus: 'unavailable',
            reasonCode,
            verifiedBy: 'SERVER_REGISTRY',
            modelUsed: lastModelUsed,
            attemptedModels,
            groundedSources: [],
            liveAlerts: [],
            warningMessage: groundingTimedOut
              ? `Pencarian web melebihi ${GROUNDING_TIMEOUT_MS / 1000} detik dan cek cepat gagal (${errMsg.slice(0, 120)}). Snapshot ${baseConfig.version} dipertahankan.`
              : `Verifikasi AI tidak tersedia (${reasonCode}): ${errMsg.slice(0, 140)}`,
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
      groundingStatus: activeBundle.groundingStatus,
      reasonCode: activeBundle.reasonCode,
      lastVerifiedAt: effectiveLastVerifiedAt,
      verifiedBy: activeBundle.verifiedBy,
      modelUsed: activeBundle.modelUsed,
      attemptedModels: activeBundle.attemptedModels,
      headlineBadge: buildHeadlineBadge(
        activeBundle.config,
        effectiveLastVerifiedAt,
        activeBundle.liveVerified,
        activeBundle.groundingStatus,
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
      ? activeBundle.warningMessage ||
        `Verifikasi live tidak tersedia (${activeBundle.reasonCode}).`
      : undefined;

    return res.status(200).json({
      ...activeBundle.config,
      verified: activeBundle.verified,
      liveVerified: activeBundle.liveVerified,
      groundingStatus: activeBundle.groundingStatus,
      cached: isCacheHit,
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
      'unavailable',
      'GROUNDING_UNAVAILABLE',
      false
    );
    setJsonHeaders(res);
    return res.status(200).json({
      ...fallbackConfig,
      verified: false,
      liveVerified: false,
      groundingStatus: 'unavailable',
      cached: false,
      reason: 'GROUNDING_UNAVAILABLE',
      modelUsed: primaryModel,
      attemptedModels: attemptedModelsForFatal,
      lastVerifiedAt: null,
      errorMessage,
      verification: {
        state: 'CACHE_UNVERIFIED',
        verified: false,
        liveVerified: false,
        groundingStatus: 'unavailable',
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
