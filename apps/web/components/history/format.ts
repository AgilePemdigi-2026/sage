export type AnalysisStatusView = "QUEUED" | "RUNNING" | "COMPLETED" | "COMPLETED_WITH_LIMITATIONS" | "FAILED";
export type StatusTone = "info" | "success" | "warning" | "error";

const LABELS: Record<AnalysisStatusView, string> = {
  QUEUED: "Menunggu",
  RUNNING: "Berjalan",
  COMPLETED: "Selesai",
  COMPLETED_WITH_LIMITATIONS: "Selesai dengan batasan",
  FAILED: "Gagal",
};
const TONES: Record<AnalysisStatusView, StatusTone> = {
  QUEUED: "info", RUNNING: "info", COMPLETED: "success",
  COMPLETED_WITH_LIMITATIONS: "warning", FAILED: "error",
};

export function statusLabel(status: string): string | null {
  return (LABELS as Record<string, string>)[status] ?? null;
}
export function statusTone(status: string): StatusTone | null {
  return (TONES as Record<string, StatusTone>)[status] ?? null;
}

const formatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatter.format(date);
}

/** Label + tone badge status yang sama untuk Riwayat dan Progres (QUEUED tampil "Antre", netral). */
export function analysisStatusBadge(status: string): { label: string; tone: StatusTone | "neutral" } {
  if (status === "QUEUED") return { label: "Antre", tone: "neutral" };
  return { label: statusLabel(status) ?? status, tone: statusTone(status) ?? "neutral" };
}

export type ErrorGuidance = { title: string; summary: string; nextStep: string };

const ERROR_GUIDANCE: Record<string, ErrorGuidance> = {
  ARCHIVE_TOO_LARGE: {
    title: "Ukuran arsip repository melebihi batas (maks. 50 MiB)",
    summary: "Arsip terkompresi commit ini melebihi batas kapasitas 50 MiB (umumnya karena aset biner, video, dataset besar, atau model ML yang ikut ter-commit di git).",
    nextStep: "Gunakan branch/commit yang lebih ringkas atau pindahkan file biner/dataset besar keluar dari repository sebelum menganalisis ulang.",
  },
  FILE_COUNT_LIMIT: {
    title: "Jumlah file melebihi batas analisis (maks. 2.000 file)",
    summary: "Repository memiliki lebih dari 2.000 file non-biner sehingga melampaui batas kapasitas snapshot.",
    nextStep: "Pastikan folder vendor, node_modules, atau output build tidak ikut ter-commit di git, lalu coba lagi.",
  },
  ENTRY_COUNT_LIMIT: {
    title: "Jumlah entri arsip terlalu banyak",
    summary: "Total file dan direktori dalam arsip melampaui batas keamanan ekstraksi.",
    nextStep: "Periksa apakah direktori dependency atau cache ikut ter-commit, lalu jalankan analisis ulang.",
  },
  EXTRACTED_TOO_LARGE: {
    title: "Ukuran ekstraksi source melebihi batas (maks. 100 MiB)",
    summary: "Total ukuran file teks/kode hasil ekstraksi melebihi batas kapasitas 100 MiB.",
    nextStep: "Kurangi file data teks/SQL/JSON berukuran sangat besar dari commit target.",
  },
  EXPANSION_RATIO_LIMIT: {
    title: "Rasio kompresi arsip tidak aman",
    summary: "Rasio ekspansi arsip melampaui batas perlindungan terhadap archive bomb.",
    nextStep: "Periksa file berulang berukuran sangat besar pada commit target.",
  },
  NO_SUPPORTED_SOURCE: {
    title: "Bahasa repository di luar cakupan SAGE",
    summary: "Tidak ditemukan source code JavaScript/TypeScript, PHP, atau Python yang memenuhi syarat (misalnya repository hanya berisi Dart/Flutter, Go, Java, Kotlin, atau notebook tanpa backend yang didukung).",
    nextStep: "Cakupan analisis statis SAGE saat ini adalah JavaScript/TypeScript, PHP, dan Python. Pastikan repository target memiliki source pada salah satu bahasa tersebut.",
  },
  PARSE_FAILED: {
    title: "Semua file source gagal diparse",
    summary: "Seluruh file yang dikenali mengalami kesalahan sintaks atau encoding sehingga tidak ada model kode yang dapat dibentuk.",
    nextStep: "Perbaiki kesalahan sintaks/UTF-8 pada commit target, lalu jalankan analisis ulang.",
  },
  TIMEOUT: {
    title: "Analisis melewati batas waktu",
    summary: "Proses analisis atau pengunduhan snapshot melebihi batas waktu server.",
    nextStep: "Ulangi analisis dari halaman ini. Jika terus berulang, periksa ukuran repository.",
  },
  WORKER_INTERRUPTED: {
    title: "Proses worker terputus saat analisis berjalan",
    summary: "Worker sempat terhenti (misalnya karena restart deploy, batas memori, atau tahap validasi yang sangat berat).",
    nextStep: "Jalankan ulang analisis pada commit yang sama.",
  },
  SNAPSHOT_INVALID: {
    title: "Snapshot repository tidak valid",
    summary: "Struktur arsip atau verifikasi integritas snapshot gagal divalidasi.",
    nextStep: "Jalankan ulang analisis pada commit yang sama.",
  },
  UNSAFE_PATH: {
    title: "Path file tidak aman terdeteksi",
    summary: "Arsip mengandung karakter atau path yang ditolak oleh aturan keamanan ekstraksi.",
    nextStep: "Periksa nama file tidak standar pada commit target.",
  },
};

export function analysisErrorGuidance(code: string | null | undefined): ErrorGuidance {
  if (code && ERROR_GUIDANCE[code]) return ERROR_GUIDANCE[code]!;
  return {
    title: "Analisis berhenti sebelum selesai",
    summary: "Terjadi kendala saat memproses tahap analisis pada snapshot ini.",
    nextStep: "Ulangi analisis dari snapshot target yang sama atau periksa detail tahap yang gagal.",
  };
}
