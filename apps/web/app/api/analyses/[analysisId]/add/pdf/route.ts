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
const PDF_CACHE_MAX = 8;
const PDF_USER_COOLDOWN_MS = 10_000;
const compiledPdfCache = new Map<string, Uint8Array>();
const lastCompileByAccount = new Map<string, number>();

function cachePdf(key: string, bytes: Uint8Array): void {
  if (compiledPdfCache.has(key)) compiledPdfCache.delete(key);
  compiledPdfCache.set(key, bytes);
  if (compiledPdfCache.size > PDF_CACHE_MAX) {
    const oldest = compiledPdfCache.keys().next().value;
    if (oldest !== undefined) compiledPdfCache.delete(oldest);
  }
}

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
  const cacheKey = `${data.modelHash}:${data.revision}`;
  const name = (data.model.snapshot.repository.split("/").at(-1) || "repository").replace(/[^a-z0-9_-]/gi, "-").slice(0, 100);
  const cachedPdf = compiledPdfCache.get(cacheKey);
  if (cachedPdf) {
    return new Response(new Uint8Array(cachedPdf), { headers: {
      ...headers, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="sage-add-${name}.pdf"`,
    } });
  }
  const accountKey = typeof data.accountKey === "string" ? data.accountKey : "";
  const now = Date.now();
  const lastCompile = accountKey ? lastCompileByAccount.get(accountKey) ?? 0 : 0;
  if (accountKey && now - lastCompile < PDF_USER_COOLDOWN_MS) {
    return addFailure("ADD_PDF_RATE_LIMITED", "Permintaan kompilasi PDF terlalu cepat.", 429, "Tunggu beberapa detik sebelum mengunduh ulang PDF.", { "Retry-After": "10" });
  }
  if (compiling) {
    return addFailure("ADD_PDF_BUSY", "Server sedang membuat PDF lain.", 503, "Tunggu beberapa detik lalu coba unduh lagi.", { "Retry-After": "5" });
  }

  compiling = true;
  if (accountKey) lastCompileByAccount.set(accountKey, now);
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
    const onlyCached = process.env.SAGE_TECTONIC_ONLY_CACHED === "1";
    const compileOptions = {
      cwd: directory, timeout: 55_000, killSignal: "SIGKILL" as const, maxBuffer: 2 * 1024 * 1024, signal: request.signal,
    };
    try {
      await compile("tectonic", [
        "--untrusted",
        ...(onlyCached ? ["--only-cached"] : []),
        "--reruns",
        "2",
        "add.tex",
      ], compileOptions);
    } catch (firstError) {
      const err = firstError as { code?: string | number; killed?: boolean; stderr?: string } | null;
      const cacheMiss = onlyCached && !err?.killed && err?.code !== "ENOENT" && !request.signal.aborted
        && typeof err?.stderr === "string" && /only-cached|not cached|network|download|bundle|font|cannot find/iu.test(err.stderr);
      if (!cacheMiss) throw firstError;
      await compile("tectonic", ["--untrusted", "--reruns", "2", "add.tex"], compileOptions);
    }
    stage = "storage";
    const pdf = new Uint8Array(await readFile(join(directory, "add.pdf")));
    cachePdf(cacheKey, pdf);
    return new Response(new Uint8Array(pdf), { headers: {
      ...headers, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="sage-add-${name}.pdf"`,
    } });
  } catch (cause) {
    const error = cause as { code?: string | number; killed?: boolean; signal?: string; stderr?: string } | null;
    const stderrTail = typeof error?.stderr === "string"
      ? error.stderr.split("\n").filter(line => /error:|fatal|! |cannot|missing/iu.test(line)).slice(-4).join(" | ").slice(0, 400)
      : undefined;
    console.error("[sage:add:pdf]", { stage, code: error?.code, killed: error?.killed, signal: error?.signal, stderrTail });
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
