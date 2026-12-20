import React, { useEffect, useState } from 'react';
import { CheckCircle2, Globe, RefreshCw, RotateCcw, ShieldAlert, Wifi, WifiOff, X } from 'lucide-react';
import { DEFAULT_REGULATION_CONFIG, DEFAULT_REMOTE_ENDPOINT } from '../data/defaultRegulations';
import {
  RegulationConfigPayload,
  RegulationReasonCode,
  RegulationVerificationInfo,
  SyncStatus,
} from '../types/aura';
import { formatTimestampID, validateRegulationPayload } from '../utils/formatters';

interface RadarSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  endpointUrl: string;
  onSaveEndpointUrl: (url: string) => void;
  currentConfig: RegulationConfigPayload;
  syncStatus: SyncStatus;
  onApplySyncedConfig: (
    newConfig: RegulationConfigPayload,
    status: SyncStatus,
    message: string,
    verification?: RegulationVerificationInfo
  ) => void;
  autoStartSync?: boolean;
}

export const RadarSyncModal: React.FC<RadarSyncModalProps> = ({
  isOpen,
  onClose,
  endpointUrl,
  onSaveEndpointUrl,
  currentConfig,
  syncStatus,
  onApplySyncedConfig,
  autoStartSync = false,
}) => {
  const [urlInput, setUrlInput] = useState(endpointUrl);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [scanLog, setScanLog] = useState<string[]>([
    'Sistem siap melakukan verifikasi regulasi resmi & tabel tarif terbaru.',
  ]);
  const [customJsonText, setCustomJsonText] = useState('');
  const [showJsonEditor, setShowJsonEditor] = useState(false);
  const [jsonError, setJsonError] = useState<string | null>(null);

  useEffect(() => {
    setUrlInput(endpointUrl);
  }, [endpointUrl]);

  useEffect(() => {
    if (isOpen && autoStartSync) {
      handleExecuteSync();
    }
  }, [isOpen, autoStartSync]);

  if (!isOpen) return null;

  const handleExecuteSync = async () => {
    setIsScanning(true);
    setScanProgress(15);
    setJsonError(null);
    const activeCodes = currentConfig.regulations
      .filter((r) => r.active)
      .map((r) => r.code);

    setScanLog([
      `Menghubungi endpoint verifikasi regulasi: ${urlInput}`,
      'Memeriksa status hukum resmi (Perpres 46/2025, Perlem LKPP 3/2026, PMK 32/2025 & PMK 54/2026)...',
    ]);

    setScanProgress(45);

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);

      let fetchedData:
        | (Record<string, unknown> & {
            verified?: boolean;
            liveVerified?: boolean;
            reason?: RegulationReasonCode;
            modelUsed?: string;
            attemptedModels?: string[];
            lastVerifiedAt?: string | null;
            verification?: RegulationVerificationInfo;
          })
        | null = null;
      let reasonCode: RegulationReasonCode = 'NETWORK_ERR';
      let failureDetail = 'Endpoint verifikasi tidak terjangkau atau timeout.';
      let attemptedModelsList: string[] = [];
      let lastModelTried: string | undefined;

      try {
        const isApiReg = urlInput.includes('/api/regulations');
        const response = await fetch(
          isApiReg ? `${urlInput}${urlInput.includes('?') ? '&' : '?'}force=1` : urlInput,
          {
            method: isApiReg ? 'POST' : 'GET',
            cache: 'no-store',
            signal: controller.signal,
            headers: isApiReg
              ? { 'Content-Type': 'application/json', Accept: 'application/json' }
              : { Accept: 'application/json' },
            body: isApiReg
              ? JSON.stringify({
                  currentVersion: currentConfig.version,
                  activeCodes,
                  force: true,
                })
              : undefined,
          }
        );
        if (!response.ok) {
          reasonCode = `HTTP_${response.status}` as RegulationReasonCode;
          failureDetail = `Server mengembalikan status HTTP ${response.status}.`;
        } else {
          try {
            fetchedData = await response.json();
          } catch {
            reasonCode = 'INVALID_JSON';
            failureDetail = 'Respons endpoint bukan format JSON valid.';
          }
        }
      } catch (err) {
        if (
          err instanceof Error &&
          (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'))
        ) {
          reasonCode = 'TIMEOUT';
          failureDetail = 'Permintaan verifikasi melewati batas waktu 30 detik (TIMEOUT).';
        } else {
          reasonCode = 'NETWORK_ERR';
          failureDetail = 'Gagal menjangkau jaringan atau endpoint.';
        }
      } finally {
        clearTimeout(timeout);
      }

      setScanProgress(82);

      if (fetchedData) {
        const validation = validateRegulationPayload(fetchedData);
        if (validation.valid && validation.payload) {
          const verification = fetchedData.verification;
          const isVerifiedLive =
            fetchedData.liveVerified === true ||
            fetchedData.verified === true ||
            (verification?.liveVerified === true &&
              verification.verifiedBy === 'GEMINI_SEARCH_GROUNDING');
          const serverReason: RegulationReasonCode =
            fetchedData.reason ||
            verification?.reasonCode ||
            (isVerifiedLive ? 'OK' : 'GROUNDING_UNAVAILABLE');
          attemptedModelsList = fetchedData.attemptedModels || verification?.attemptedModels || [];
          lastModelTried = fetchedData.modelUsed || verification?.modelUsed;

          if (isVerifiedLive) {
            const verifiedAt =
              verification?.lastVerifiedAt || fetchedData.lastVerifiedAt || new Date().toISOString();
            const updatedPayload: RegulationConfigPayload = {
              ...validation.payload,
              lastUpdated: verifiedAt,
              lastVerifiedAt: verifiedAt,
              verificationSource: verification?.verifiedBy || 'GEMINI_SEARCH_GROUNDING',
              groundedSources: verification?.groundedSources || [],
            };
            const remainingAlerts = verification
              ? verification.changeAlerts.filter(
                  (alert) =>
                    !updatedPayload.regulations.some(
                      (r) =>
                        r.active &&
                        r.code.toLowerCase().includes(alert.latestCode.toLowerCase())
                    )
                )
              : [];
            const hasRemaining = remainingAlerts.length > 0;
            const resolvedVerification: RegulationVerificationInfo | undefined = verification
              ? {
                  ...verification,
                  state: hasRemaining ? 'UPDATE_AVAILABLE' : 'VERIFIED_LIVE',
                  verified: true,
                  liveVerified: true,
                  reasonCode: 'OK',
                  modelUsed: lastModelTried,
                  attemptedModels: attemptedModelsList,
                  lastVerifiedAt: verifiedAt,
                  hasNewerRegulations: hasRemaining,
                  changeAlerts: remainingAlerts,
                  headlineBadge: hasRemaining
                    ? verification.headlineBadge
                    : `REGULASI TERVERIFIKASI: PERPRES 46/2025 | SBM PMK 54/2026 | Cek: ${formatTimestampID(verifiedAt)}`,
                }
              : undefined;

            setScanProgress(100);
            setScanLog((prev) => [
              ...prev,
              `Verifikasi live sukses via ${lastModelTried || 'gemini-3.5-flash-lite'}: ${updatedPayload.version} (${updatedPayload.regulations.length} regulasi, ${updatedPayload.roleTariffs.length} tarif peran).`,
              `Google Search Grounding aktif (${verification?.groundedSources.length || 0} sumber resmi terverifikasi).`,
              `Waktu verifikasi: ${formatTimestampID(verifiedAt)}`,
            ]);
            onApplySyncedConfig(
              updatedPayload,
              'SYNCED',
              `Regulasi terverifikasi live (${updatedPayload.version})`,
              resolvedVerification
            );
            setIsScanning(false);
            return;
          }

          reasonCode = serverReason;
          failureDetail =
            verification?.warningMessage ||
            `Verifikasi live belum berhasil (${serverReason}). Timestamp verifikasi tidak diperbarui.`;
        } else {
          reasonCode = 'INVALID_JSON';
          failureDetail = `Validasi JSON gagal: ${validation.error}.`;
        }
      }

      // Honest fallback — never claim latest verified status or bump timestamp on failure
      const cacheInfo: RegulationVerificationInfo = {
        state: 'CACHE_UNVERIFIED',
        verified: false,
        liveVerified: false,
        reasonCode,
        modelUsed: lastModelTried,
        attemptedModels: attemptedModelsList,
        lastVerifiedAt: currentConfig.lastVerifiedAt || null,
        verifiedBy: 'LOCAL_CACHE',
        headlineBadge: `MODE CACHE — BELUM DIVERIFIKASI ULANG (${reasonCode})`,
        hasNewerRegulations: false,
        changeAlerts: [],
        groundedSources: currentConfig.groundedSources || [],
        warningMessage: failureDetail,
      };

      setScanProgress(100);
      setScanLog((prev) => [
        ...prev,
        `Gagal verifikasi live [${reasonCode}]: ${failureDetail}`,
        ...(attemptedModelsList.length > 0
          ? [`Urutan model yang dicoba: ${attemptedModelsList.join(' → ')}`]
          : []),
        'MODE CACHE — BELUM DIVERIFIKASI ULANG (snapshot & timestamp tidak diubah).',
      ]);
      onApplySyncedConfig(
        currentConfig,
        'OFFLINE CACHE',
        `MODE CACHE — BELUM DIVERIFIKASI ULANG (${reasonCode}).`,
        cacheInfo
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleApplyCustomJson = () => {
    setJsonError(null);
    try {
      const parsed = JSON.parse(customJsonText);
      const validation = validateRegulationPayload(parsed);
      if (!validation.valid || !validation.payload) {
        setJsonError(validation.error || 'Struktur JSON tidak sesuai spesifikasi AURA-SOFTWARE.');
        return;
      }
      const nextPayload: RegulationConfigPayload = {
        ...validation.payload,
        lastUpdated: new Date().toISOString(),
      };
      onApplySyncedConfig(nextPayload, 'CUSTOM OVERRIDE', `Konfigurasi JSON kustom (${nextPayload.version}) diterapkan`);
      setShowJsonEditor(false);
    } catch (e) {
      setJsonError(`Kesalahan sintaks JSON: ${(e as Error).message}`);
    }
  };

  const handleResetToFactory = () => {
    const resetPayload: RegulationConfigPayload = {
      ...DEFAULT_REGULATION_CONFIG,
      lastUpdated: new Date().toISOString(),
    };
    onSaveEndpointUrl(DEFAULT_REMOTE_ENDPOINT);
    setUrlInput(DEFAULT_REMOTE_ENDPOINT);
    onApplySyncedConfig(
      resetPayload,
      'SYNCED',
      'Tabel regulasi dikembalikan ke basis Perpres 46/2025, Perlem LKPP 3/2026 & PMK 32/2025–54/2026'
    );
    setScanLog([
      'Data dikembalikan ke basis regulasi terbaru (DEFAULT_REGULATION_CONFIG).',
      `Versi aktif: ${resetPayload.version}`,
    ]);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="radar-sync-title"
    >
      <div className="hud-panel w-full max-w-2xl bg-[#091326] border border-cyan-400/30 p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-cyan-500/20">
          <div>
            <p className="text-xs font-mono text-cyan-400 tracking-wider">
              AURA TELEMETRY · PEMBARUAN REGULASI &amp; TARIF OTOMATIS
            </p>
            <h2 id="radar-sync-title" className="text-lg font-display font-semibold text-white mt-0.5">
              Sinkronisasi Radar Standar Biaya &amp; Regulasi PBJ
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800/70 transition-colors"
            aria-label="Tutup dialog sinkronisasi"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 py-5 items-center">
          {/* Radar Visual Display */}
          <div className="md:col-span-5 flex flex-col items-center justify-center">
            <div className="relative w-44 h-44 rounded-full border border-cyan-400/40 bg-[#050c18] flex items-center justify-center overflow-hidden">
              {/* Concentric radar rings */}
              <div className="absolute inset-4 rounded-full border border-cyan-500/25" />
              <div className="absolute inset-9 rounded-full border border-cyan-500/20" />
              <div className="absolute inset-14 rounded-full border border-cyan-500/15" />
              {/* Crosshairs */}
              <div className="absolute inset-x-0 top-1/2 h-px bg-cyan-500/25" />
              <div className="absolute inset-y-0 left-1/2 w-px bg-cyan-500/25" />

              {/* Sweep Sector */}
              <div
                className={`absolute inset-0 rounded-full ${
                  isScanning ? 'animate-spin' : ''
                }`}
                style={{
                  background:
                    'conic-gradient(from 0deg, rgba(0, 212, 255, 0.38) 0deg, rgba(0, 212, 255, 0.05) 70deg, transparent 90deg)',
                  animationDuration: '1.8s',
                }}
              />

              {/* Radar coordinate blips */}
              <span className="absolute top-10 left-14 w-2 h-2 rounded-full bg-cyan-300 shadow-[0_0_8px_#00d4ff]" />
              <span className="absolute bottom-11 right-12 w-1.5 h-1.5 rounded-full bg-sky-400" />
              <span className="absolute top-16 right-10 w-1.5 h-1.5 rounded-full bg-cyan-400" />

              <div className="relative z-10 text-center px-2">
                <span className="block font-mono text-xs text-cyan-300 font-semibold">
                  {isScanning ? `${scanProgress}%` : syncStatus}
                </span>
                <span className="block font-mono text-[11px] text-slate-400 mt-0.5">
                  {currentConfig.version}
                </span>
              </div>
            </div>

            <div className="mt-3 text-center font-mono text-xs text-slate-400">
              <span>Status: {syncStatus}</span>
              <span aria-hidden="true"> · </span>
              <span>{ currentConfig.roleTariffs.length } Tarif Peran</span>
            </div>
          </div>

          {/* Endpoint Config & Telemetry Log */}
          <div className="md:col-span-7 space-y-4">
            <div>
              <label htmlFor="remote-endpoint-input" className="block text-xs font-medium text-slate-300 mb-1.5">
                URL Endpoint Konfigurasi JSON Jarak Jauh
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Globe className="w-4 h-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="remote-endpoint-input"
                    type="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://.../tarif-regulasi.json"
                    className="w-full pl-9 pr-3 py-2 text-xs font-mono bg-[#050b16] border border-cyan-500/30 text-slate-100 focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => onSaveEndpointUrl(urlInput.trim() || DEFAULT_REMOTE_ENDPOINT)}
                  className="px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-cyan-500/30 transition-colors whitespace-nowrap shrink-0"
                >
                  Simpan URL
                </button>
              </div>
              <p className="text-[11px] text-slate-400 mt-1">
                Mendukung auto-fallback ke seed data lokal tervalidasi apabila jaringan offline.
              </p>
            </div>

            <div className="bg-[#050b16] border border-slate-800 p-3 space-y-1.5 max-h-36 overflow-y-auto font-mono text-xs">
              {scanLog.map((line, index) => (
                <div key={index} className="flex items-start gap-2 text-slate-300">
                  <span className="text-cyan-400 shrink-0">&gt;</span>
                  <span>{line}</span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleExecuteSync}
                disabled={isScanning}
                className="flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Memindai & Validasi...' : 'SYNC REGULASI RESMI SEKARANG'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCustomJsonText(JSON.stringify(currentConfig, null, 2));
                  setShowJsonEditor((v) => !v);
                }}
                className="px-3 py-2 text-xs font-medium bg-[#0d1d3a] hover:bg-[#132952] text-slate-200 border border-cyan-500/25 transition-colors whitespace-nowrap shrink-0"
              >
                {showJsonEditor ? 'Tutup Editor JSON' : 'Impor / Inspect JSON'}
              </button>

              <button
                type="button"
                onClick={handleResetToFactory}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-700 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Seed Bawaan</span>
              </button>
            </div>
            <div className="text-[11px] font-mono text-cyan-300/80 pt-1">
              Sumber Rujukan: {currentConfig.sourceAuthority}
            </div>
          </div>
        </div>

        {showJsonEditor && (
          <div className="pt-4 border-t border-cyan-500/20 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">
                Payload Konfigurasi JSON (Validasi Skema Otomatis Sebelum Simpan ke LocalStorage)
              </span>
              {syncStatus === 'SYNCED' ? (
                <span className="flex items-center gap-1 text-xs font-mono text-emerald-400">
                  <Wifi className="w-3.5 h-3.5" /> Skema Valid
                </span>
              ) : (
                <span className="flex items-center gap-1 text-xs font-mono text-amber-400">
                  <WifiOff className="w-3.5 h-3.5" /> Mode Cache Lokal
                </span>
              )}
            </div>
            <textarea
              value={customJsonText}
              onChange={(e) => setCustomJsonText(e.target.value)}
              rows={7}
              className="w-full p-3 text-xs font-mono bg-[#040912] border border-cyan-500/30 text-cyan-100 focus:outline-none focus:border-cyan-400"
            />
            {jsonError && (
              <div className="flex items-center gap-2 text-xs text-rose-400 bg-rose-950/40 border border-rose-500/30 p-2.5">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{jsonError}</span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={handleApplyCustomJson}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition-colors whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Validasi &amp; Terapkan JSON</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
