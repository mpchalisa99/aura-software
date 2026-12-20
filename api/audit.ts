import { GoogleGenAI, Type } from '@google/genai';
import type { Request, Response } from 'express';
import {
  AuditFindingItem,
  AuditReportResult,
  FinancialParameters,
  NonPersonnelCostItem,
  PersonnelAllocationItem,
  ProjectProfile,
  RegulationConfigPayload,
} from '../src/types/aura';
import { runDeterministicAudit } from '../src/utils/auditEngine';
import { calculateProjectSummary, formatIDR, formatNumberID } from '../src/utils/formatters';
import { getGeminiModelCandidates, isModelNotFoundError } from './_geminiConfig';

interface AuditRequestBody {
  profile?: ProjectProfile;
  personnelItems?: PersonnelAllocationItem[];
  nonPersonnelItems?: NonPersonnelCostItem[];
  financials?: FinancialParameters;
  regulationConfig?: RegulationConfigPayload;
}

const SYSTEM_INSTRUCTION = `Anda adalah Auditor Ahli Pengadaan Barang/Jasa Pemerintah & Arsitek Sistem Militer TNI Angkatan Udara pada sistem AURA-SOFTWARE (Diskomlekau).
Tugas Anda adalah mengevaluasi kewajaran Kertas Kerja Harga Perkiraan Sendiri (HPS) / Rencana Anggaran Biaya (RAB) perangkat lunak dengan fokus khusus pada:
1. Hierarki regulasi resmi mutakhir yang berlaku saat ini:
   - Pengadaan Barang/Jasa Pemerintah: Perpres Nomor 46 Tahun 2025 (Perubahan Kedua atas Perpres No. 16 Tahun 2018, LN 2025/67, berlaku 30 April 2025 — memperbarui Perpres No. 12 Tahun 2021).
   - Pedoman Pelaksanaan Penyedia: Peraturan LKPP Nomor 3 Tahun 2026 (BNRI 2026/663, 22 September 2026 — mencabut Perlem LKPP No. 12 Tahun 2021).
   - Standar Biaya Masukan (SBM): PMK Nomor 32 Tahun 2025 (SBM TA 2026) dan PMK Nomor 54 Tahun 2026 (SBM berlaku mulai 31 Juli 2026).
   - Standar Remunerasi: Pedoman Billing Rate INKINDO 2026.
   - Perpajakan: UU No. 7 Tahun 2021 (UU HPP) & PMK No. 131/2024 (PPN efektif 11%).
   Dilarang mengarang nomor pasal, tarif, atau tautan regulasi yang tidak terverifikasi.
2. Deteksi Duplikasi & Jumlah Berlebih Per Peran (Man-Month / OB):
   - Mengagregasikan seluruh baris peran yang sama/sejenis.
   - Memberikan peringatan anomali kritis apabila peran manajerial/koordinasi (Project Manager, Team Lead) muncul berulang kali atau tidak proporsional terhadap ukuran tim teknis.
3. Analisis Rasio Komposisi Tim Pengembangan Software:
   - Evaluasi proporsi peran manajerial dibanding peran teknis & produksi serta pendukung.
4. Pemahaman Kompleksitas Teknis Mendalam:
   - Modul tinggi, integrasi khusus, dan standar keamanan berlapis tidak boleh ditandai sebagai pemborosan apabila sepadan dengan spesifikasi operasional.

ATURAN PENGUNCIAN KETAT (GUARDRAILS):
- DILARANG BERHALUSINASI ANGKA: Setiap angka Rupiah (Rp), persentase (%), volume Orang-Bulan (OB), dan selisih penghematan WAJIB menggunakan angka deterministik yang sudah dihitung di dalam payload "DATA DETERMINISTIK TERKUNCI". Dilarang mengarang nominal baru atau menebak angka di luar data terverifikasi.
- DILARANG MENYARANKAN PEMOTONGAN AGRESIF / TIDAK REALISTIS: Dilarang menyarankan pemangkasan jumlah personel inti, durasi kontrak utama, atau penghapusan komponen keamanan siber yang dapat mengorbankan kualitas, keamanan, keandalan, dan kelaikan operasional TNI AU.`;

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      error: 'Metode HTTP tidak diizinkan. Gunakan metode POST untuk meminta analisis audit HPS/RAB.',
    });
  }

  const body = (req.body || {}) as AuditRequestBody;
  const { profile, personnelItems, nonPersonnelItems, financials, regulationConfig } = body;

  if (
    !profile ||
    !Array.isArray(personnelItems) ||
    !Array.isArray(nonPersonnelItems) ||
    !financials ||
    !regulationConfig
  ) {
    return res.status(400).json({
      error:
        'Payload permintaan audit tidak lengkap. Wajib menyertakan profile, personnelItems, nonPersonnelItems, financials, dan regulationConfig.',
    });
  }

  const modelCandidates = getGeminiModelCandidates();
  const deterministicBase = runDeterministicAudit(
    profile,
    personnelItems,
    nonPersonnelItems,
    financials,
    regulationConfig,
    'AI_SERVER_AUDIT',
    modelCandidates[0]
  );

  const summary = calculateProjectSummary(
    personnelItems,
    nonPersonnelItems,
    financials,
    profile.locationFactor
  );

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || !apiKey.trim()) {
    return res.status(503).json({
      error:
        'Variabel lingkungan server GEMINI_API_KEY belum dikonfigurasi. Menggunakan mesin audit deterministik terverifikasi.',
      fallbackReport: {
        ...deterministicBase,
        source: 'LOCAL_HEURISTIC_ENGINE',
        modelUsed: 'Deterministic-Rule-Engine-v2.8',
      },
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const lockedPayloadSummary = {
      projectProfile: {
        projectName: profile.projectName,
        proposingUnit: profile.proposingUnit,
        procurementScheme: profile.procurementScheme,
        complexityLevel: profile.complexity,
        durationMonths: profile.durationMonths,
        locationFactor: profile.locationFactor,
      },
      deterministicCalculations: {
        totalManMonths: `${formatNumberID(summary.totalManMonths, 1)} OB`,
        totalPersonnelHeadcount: `${summary.totalPersonnelHeadcount} Orang`,
        totalPersonnelCost: formatIDR(summary.totalPersonnelCost),
        totalNonPersonnelCost: formatIDR(summary.totalNonPersonnelCost),
        directCostSubtotal: formatIDR(summary.directCostSubtotal),
        grandTotalEstimation: formatIDR(summary.grandTotalEstimation),
      },
      lockedStatus: deterministicBase.status,
      activeRegulations: regulationConfig.regulations
        .filter((r) => r.active && r.status !== 'DICABUT' && r.status !== 'DIUBAH')
        .map((r) => `${r.code} (${r.status || 'BERLAKU'})`),
      complexityScore: deterministicBase.technicalComplexityAssessment.complexityScore,
      deterministicFindings: deterministicBase.findings,
      deterministicAdjustments: deterministicBase.solutions.adjustments,
    };

    const userPrompt = `Lakukan audit mendalam atas Kertas Kerja HPS/RAB proyek berikut dengan fokus pada deteksi duplikasi peran manajerial, rasio komposisi tim, kesesuaian ruang lingkup dengan komposisi sumber daya, dan kepatuhan regulasi. Gunakan HANYA angka deterministik yang tertera pada DATA DETERMINISTIK TERKUNCI di bawah ini:

DATA DETERMINISTIK TERKUNCI:
${JSON.stringify(lockedPayloadSummary, null, 2)}

Tuliskan dalam Bahasa Indonesia formal militer/pemerintahan:
1. executiveSummary: Ringkasan eksekutif hasil audit yang mengutip angka Grand Total (${formatIDR(summary.grandTotalEstimation)}), status kepatuhan regulasi (${regulationConfig.version}), dan evaluasi komposisi tim.
2. workloadJustificationSummary: Analisis mengapa beban kerja dan komposisi tim sepadan (atau perlu direviu) terhadap kompleksitas teknis.
3. summaryAdvice: Rekomendasi solusi terukur dan proporsional.
4. refinedFindings: Diperbolehkan memperkaya narasi diagnosis dan technicalContextJustification dari deterministicFindings.
5. scopeMismatchWarning: Opsional (isi string kosong jika wajar). Isi ringkas HANYA jika terdapat ketidaksesuaian kualitatif nyata antara ruang lingkup proyek dan alokasi peran/komponen non-personel.`;

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        executiveSummary: { type: Type.STRING },
        workloadJustificationSummary: { type: Type.STRING },
        summaryAdvice: { type: Type.STRING },
        scopeMismatchWarning: { type: Type.STRING },
        refinedFindings: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              title: { type: Type.STRING },
              diagnosis: { type: Type.STRING },
              technicalContextJustification: { type: Type.STRING },
            },
            required: ['id', 'title', 'diagnosis', 'technicalContextJustification'],
          },
        },
      },
      required: [
        'executiveSummary',
        'workloadJustificationSummary',
        'summaryAdvice',
        'refinedFindings',
      ],
    };

    const attemptedModels: string[] = [];
    let activeModelName = modelCandidates[0];
    let responseText = '';
    let lastError: unknown = null;

    for (const candidateModel of modelCandidates) {
      attemptedModels.push(candidateModel);
      activeModelName = candidateModel;

      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('Gemini audit timeout (>7000ms)')), 7000);
        });

        const geminiRes = await Promise.race([
          ai.models.generateContent({
            model: candidateModel,
            contents: userPrompt,
            config: {
              systemInstruction: SYSTEM_INSTRUCTION,
              responseMimeType: 'application/json',
              responseSchema,
            },
          }),
          timeoutPromise,
        ]);

        responseText = geminiRes.text || '';
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (isModelNotFoundError(err)) {
          continue;
        }
        // Try next candidate if available
        continue;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    }

    if (lastError) {
      throw lastError;
    }

    const parsedAi = JSON.parse(responseText || '{}') as {
      executiveSummary?: string;
      workloadJustificationSummary?: string;
      summaryAdvice?: string;
      scopeMismatchWarning?: string;
      refinedFindings?: Array<{
        id: string;
        title: string;
        diagnosis: string;
        technicalContextJustification: string;
      }>;
    };

    const mergedFindings: AuditFindingItem[] = deterministicBase.findings.map((baseFinding) => {
      const match = parsedAi.refinedFindings?.find((rf) => rf.id === baseFinding.id);
      if (!match) return baseFinding;
      return {
        ...baseFinding,
        title: match.title || baseFinding.title,
        diagnosis: match.diagnosis || baseFinding.diagnosis,
        technicalContextJustification:
          match.technicalContextJustification || baseFinding.technicalContextJustification,
      };
    });

    let finalStatus = deterministicBase.status;
    const mismatchNote = (parsedAi.scopeMismatchWarning || '').trim();
    if (mismatchNote.length > 15 && finalStatus === 'WAJAR / COMPLIANT') {
      finalStatus = 'PERINGATAN / PERLU REVIU';
      mergedFindings.push({
        id: 'finding-ai-scope-review',
        severity: 'WARNING',
        category: 'KOMPLEKSITAS_TEKNIS',
        title: 'Catatan Reviu AI: Verifikasi Kesesuaian Ruang Lingkup & Spesifikasi Teknis',
        diagnosis: mismatchNote,
        regulationCitation: 'Peraturan LKPP No. 3 Tahun 2026 & Perpres No. 46 Tahun 2025 — Kesesuaian KAK & Spesifikasi Teknis',
        technicalContextJustification:
          'Temuan kualitatif dari Audit AI untuk memastikan ruang lingkup operasional selaras dengan komponen anggaran tanpa memotong kebutuhan keamanan.',
        deterministicMetric: `Status Awal: ${deterministicBase.status} -> Reviu AI`,
      });
    }

    const finalReport: AuditReportResult = {
      ...deterministicBase,
      status: finalStatus,
      source: 'AI_SERVER_AUDIT',
      modelUsed: activeModelName,
      auditedAt: new Date().toISOString(),
      executiveSummary: parsedAi.executiveSummary || deterministicBase.executiveSummary,
      technicalComplexityAssessment: {
        ...deterministicBase.technicalComplexityAssessment,
        workloadJustificationSummary:
          parsedAi.workloadJustificationSummary ||
          deterministicBase.technicalComplexityAssessment.workloadJustificationSummary,
      },
      findings: mergedFindings,
      solutions: {
        ...deterministicBase.solutions,
        summaryAdvice: parsedAi.summaryAdvice || deterministicBase.solutions.summaryAdvice,
      },
    };

    return res.status(200).json({
      ...finalReport,
      attemptedModels,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Terjadi kesalahan saat memproses audit AI.';
    return res.status(502).json({
      error: `Layanan AI Server tidak dapat menyelesaikan permintaan (${message}). Menampilkan hasil analisis mesin deterministik terverifikasi.`,
      modelUsed: modelCandidates[0],
      attemptedModels: modelCandidates,
      fallbackReport: {
        ...deterministicBase,
        source: 'LOCAL_HEURISTIC_ENGINE',
        modelUsed: 'Deterministic-Rule-Engine-v2.8',
      },
    });
  }
}
