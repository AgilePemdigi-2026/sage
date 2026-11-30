import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseAddReviewOverlay } from "@sage/documents/add-overlay";
import { isAddBaselineModel } from "@sage/documents/baseline-add-model";
import { createAddLatex } from "@sage/documents/baseline-latex";
import { addHandlers } from "../../../../../../lib/add/server-handlers.ts";
import { addFailure } from "../../../../../../lib/add/handlers.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const compile = promisify(execFile);
let compiling = false;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ analysisId: string }> }) {
  const response = await addHandlers.get(request, (await context.params).analysisId);
  if (!response.ok && response.status !== 409) return response;
  if (!response.ok) {
    const { data } = await response.clone().json();
    return data?.status === "not-generated"
      ? addFailure("ADD_PDF_NOT_GENERATED", "Belum ada baseline ADD yang dapat dikompilasi.", 409, "Generate ADD dari halaman dokumen, lalu unduh PDF.")
      : response;
  }
  const { data } = await response.json();
  if (!isAddBaselineModel(data.model)) {
    return addFailure("ADD_PDF_INVALID_MODEL", "Model ADD yang tersimpan gagal divalidasi untuk PDF.", 409, "Jalankan analisis baru pada commit yang sama, lalu generate ADD kembali.");
  }
  if (compiling) {
    return addFailure("ADD_PDF_BUSY", "Server sedang membuat PDF lain.", 503, "Tunggu beberapa detik lalu coba unduh lagi.", { "Retry-After": "5" });
  }

  compiling = true;
  let directory: string | undefined;
  let stage: "prepare" | "storage" | "compile" = "prepare";
  try {
    const { model } = data;
    const overlay = parseAddReviewOverlay(model, data.overlay, data.revision);
    const repository = model.snapshot.repository.split("/").map(encodeURIComponent).join("/");
    const sha = encodeURIComponent(model.snapshot.commitSha);
    const latex = createAddLatex(model, overlay, (span, fileOnly) => {
      const path = span.filePath.split("/").map(encodeURIComponent).join("/");
      return `https://github.com/${repository}/blob/${sha}/${path}${fileOnly ? "" : `#L${span.startLine}-L${span.endLine}`}`;
    }, { modelHash: data.modelHash, generatedAt: new Date().toISOString() });
    stage = "storage";
    directory = await mkdtemp(join(tmpdir(), "sage-add-"));
    await writeFile(join(directory, "add.tex"), latex);
    stage = "compile";
    await compile("tectonic", ["--untrusted", "--reruns", "2", "add.tex"], {
      cwd: directory, timeout: 105_000, killSignal: "SIGKILL", maxBuffer: 512 * 1024, signal: request.signal,
    });
    stage = "storage";
    const pdf = await readFile(join(directory, "add.pdf"));
    const name = (model.snapshot.repository.split("/").at(-1) || "repository").replace(/[^a-z0-9_-]/gi, "-").slice(0, 100);
    return new Response(new Uint8Array(pdf), { headers: {
      ...headers, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="sage-add-${name}.pdf"`,
    } });
  } catch (cause) {
    const error = cause as { code?: string | number; killed?: boolean; signal?: string } | null;
    const fallback = "Unduh LaTeX atau Markdown. Sertakan ID permintaan jika masalah terulang.";
    if (stage === "prepare") return addFailure("ADD_PDF_PREPARE_FAILED", "Isi baseline atau koreksi gagal disiapkan untuk LaTeX.", 422, fallback);
    if (stage === "storage") return addFailure("ADD_PDF_STORAGE", "Server gagal menulis atau membaca file PDF sementara.", 503, fallback);
    if (request.signal.aborted) return addFailure("ADD_PDF_CANCELLED", "Permintaan PDF terputus sebelum selesai.", 503, "Coba unduh kembali.");
    if (error?.code === "ENOENT") return addFailure("ADD_PDF_ENGINE_UNAVAILABLE", "Compiler LaTeX tidak tersedia di server.", 503, fallback);
    if (error?.killed && error.signal === "SIGKILL") return addFailure("ADD_PDF_TIMEOUT", "Kompilasi PDF melewati batas waktu server.", 504, fallback);
    return addFailure("ADD_PDF_COMPILE_FAILED", "Compiler LaTeX gagal menghasilkan PDF dari dokumen ini.", 502, fallback);
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    } finally {
      compiling = false;
    }
  }
}
