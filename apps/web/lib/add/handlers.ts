import { randomUUID } from "node:crypto";
import type { CcmV1 } from "@sage/contracts";
import type { SemanticModel } from "../../../../packages/documents/src/semantic/model.ts";
import { buildAddBaseline } from "../../../../packages/documents/src/baseline-add.ts";
import { emptyAddReviewOverlay, parseAddReviewOverlay } from "../../../../packages/documents/src/add-overlay.ts";
import { enrichAddNarrative } from "../../../../packages/documents/src/baseline-llm.ts";
import type { AnalysisSession } from "../analyses/handlers.ts";
import { isSameOriginPost, parseAuthBaseConfig } from "../auth/config.ts";

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, X-SAGE-Account", "X-Content-Type-Options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
export const addFailure = (code: string, message: string, status: number, nextStep = "Muat ulang halaman dan coba lagi.", extraHeaders?: HeadersInit) => {
  const responseHeaders = new Headers({ ...headers });
  new Headers(extraHeaders).forEach((value, key) => responseHeaders.set(key, value));
  const requestId = randomUUID();
  if (status >= 500) console.error("[sage:add]", { requestId, code, status });
  return Response.json({ error: { code, message, details: { nextStep } }, requestId }, { status, headers: responseHeaders });
};
const failure = addFailure;

const sourceErrors = {
  ADD_ANALYSIS_RUNNING: ["Analisis masih berjalan. Snapshot arsitektur belum disimpan.", "Buka progres analisis dan tunggu sampai selesai."],
  ADD_ANALYSIS_FAILED: ["Analisis berhenti sebelum hasil arsitekturnya siap.", "Buka progres analisis untuk melihat tahap yang gagal dan jalankan ulang dari sana."],
  ADD_SOURCE_MISSING: ["Analisis selesai, tetapi snapshot atau model semantiknya tidak tersedia.", "Jalankan analisis baru untuk repository dan commit yang sama."],
  ADD_SOURCE_MISMATCH: ["Snapshot dan hasil arsitektur gagal diperiksa atau berasal dari commit yang berbeda.", "Jalankan analisis baru untuk commit yang sama. Jika terulang, sertakan ID permintaan saat melaporkan."],
  ADD_NO_EVIDENCE: ["SAGE tidak menemukan entitas data, interface, komponen, atau fungsi arsitektur yang didukung pada snapshot ini.", "Periksa commit dan pola backend yang dipakai repository. Buka Code Knowledge untuk melihat fakta source yang berhasil dibaca."],
  ADD_STORED_MODEL_INVALID: ["Baseline ADD atau koreksi yang tersimpan gagal diperiksa.", "Jalankan analisis baru pada commit yang sama, lalu generate ADD kembali."],
  ADD_DOCUMENT_TOO_LARGE: ["Model ADD melebihi kapasitas penyimpanan dokumen.", "Code Knowledge tetap tersedia. Sertakan ID permintaan saat melaporkan ukuran dokumen ini."],
  ADD_SAVE_CONFLICT: ["Status analisis berubah saat dokumen akan disimpan.", "Buka progres analisis untuk memastikan hasilnya masih tersedia, lalu coba generate kembali."],
} as const;

export class AddSourceError extends Error {
  constructor(readonly code: keyof typeof sourceErrors) { super(code); }
  response(): Response {
    const [message, nextStep] = sourceErrors[this.code];
    return failure(this.code, message, 409, nextStep);
  }
}

export type AddHandlerDependencies = {
  env: Record<string, string | undefined>;
  readSession: (request: Request) => Promise<AnalysisSession | null>;
  readInputs: (ownerUserId: string, analysisId: string) => Promise<{ ckg: CcmV1; ckgHash: string; semantic: SemanticModel } | null>;
  readBaseline: (ownerUserId: string, analysisId: string) => Promise<null | { id: string; modelHash: string; sourceCkgHash: string; model: unknown; revision: number; overlay: unknown }>;
  saveBaseline: (input: { ownerUserId: string; analysisId: string; model: ReturnType<typeof buildAddBaseline> }) => Promise<{ id: string; modelHash: string; created: boolean; model: unknown }>;
  saveRevision: (input: { ownerUserId: string; analysisId: string; expectedRevision: number; overlay: unknown }) => Promise<{ id: string; revision: number; overlay: unknown; contentHash: string }>;
};
type AuthorizationResult = { response: Response; session?: undefined } | { session: AnalysisSession; response?: undefined };

async function parseBoundedJson(request: Request, maxBytes: number): Promise<unknown | null> {
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers.get("content-type") ?? "")) return null;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/u.test(length) || Number(length) > maxBytes)) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch { return null; }
  finally { reader.releaseLock(); }
}

async function parseBody(request: Request): Promise<{ allowLlm: boolean } | null> {
  const value = await parseBoundedJson(request, 1024);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || typeof record.allowLlm !== "boolean") return null;
  return { allowLlm: record.allowLlm };
}

async function parseReviewBody(request: Request): Promise<{ expectedRevision: number; overlay: unknown } | null> {
  const value = await parseBoundedJson(request, 256_000);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 2 || !Number.isSafeInteger(record.expectedRevision) || Number(record.expectedRevision) < 0 || !record.overlay || typeof record.overlay !== "object" || Array.isArray(record.overlay)) return null;
  return { expectedRevision: Number(record.expectedRevision), overlay: record.overlay };
}

export function createAddHandlers(deps: AddHandlerDependencies) {
  const inFlightGenerate = new Map<string, Promise<void>>();
  async function authorize(request: Request, analysisId: string): Promise<AuthorizationResult> {
    if (!ID.test(analysisId)) return { response: failure("INVALID_INPUT", "ID analisis tidak valid.", 400) };
    const session = await deps.readSession(request);
    if (!session) return { response: failure("AUTH_REQUIRED", "Sesi berakhir. Masuk lagi dengan GitHub.", 401) };
    if (request.headers.has("x-sage-account") && request.headers.get("x-sage-account") !== session.githubUserId) return { response: failure("AUTH_REQUIRED", "Akun GitHub berubah. Muat ulang halaman.", 401) };
    return { session };
  }
  return {
    async get(request: Request, analysisId: string): Promise<Response> {
      if (request.method !== "GET" || new URL(request.url).search !== "") return failure("INVALID_INPUT", "Permintaan ADD tidak valid.", 400);
      try {
        const auth = await authorize(request, analysisId); if (auth.response) return auth.response;
        const baseline = await deps.readBaseline(auth.session.userId, analysisId);
        if (baseline) return json({ data: { ...baseline, analysisId, accountKey: auth.session.githubUserId } });
        const inputs = await deps.readInputs(auth.session.userId, analysisId);
        if (!inputs) return failure("ADD_NOT_READY", "Hasil analisis tidak dapat diakses dari sesi ini.", 409, "Buka progres analisis dari riwayat akun yang aktif.");
        return json({ data: { status: "not-generated", accountKey: auth.session.githubUserId } }, 409);
      } catch (cause) {
        if (cause instanceof AddSourceError) return cause.response();
        return failure("ADD_READ_UNAVAILABLE", "Layanan gagal membaca hasil ADD.", 503, "Coba lagi. Jika terulang, sertakan ID permintaan saat melaporkan.");
      }
    },
    async generate(request: Request, analysisId: string): Promise<Response> {
      if (request.method !== "POST" || new URL(request.url).search !== "") return failure("INVALID_INPUT", "Permintaan Generate ADD tidak valid.", 400);
      try {
        const auth = await authorize(request, analysisId); if (auth.response) return auth.response;
        const config = parseAuthBaseConfig(deps.env);
        if (!config) return failure("ADD_UNAVAILABLE", "Konfigurasi keamanan belum tersedia.", 503);
        if (!isSameOriginPost(request, config)) return failure("FORBIDDEN_ORIGIN", "Asal permintaan tidak diizinkan.", 403);
        const body = await parseBody(request);
        if (!body) return failure("INVALID_INPUT", "Permintaan Generate ADD tidak valid.", 400);
        const existing = await deps.readBaseline(auth.session.userId, analysisId);
        if (existing) return json({ data: { ...existing, analysisId, accountKey: auth.session.githubUserId, created: false } });
        const flightKey = `${auth.session.userId}:${analysisId}`;
        const pending = inFlightGenerate.get(flightKey);
        if (pending) {
          await pending;
          const afterPending = await deps.readBaseline(auth.session.userId, analysisId);
          if (afterPending) return json({ data: { ...afterPending, analysisId, accountKey: auth.session.githubUserId, created: false } });
        }
        let finishFlight: (() => void) | undefined;
        const flight = new Promise<void>(resolve => { finishFlight = resolve; });
        inFlightGenerate.set(flightKey, flight);
        try {
          const inputs = await deps.readInputs(auth.session.userId, analysisId);
          if (!inputs) return failure("ADD_NOT_READY", "Hasil analisis tidak dapat diakses dari sesi ini.", 409, "Buka progres analisis dari riwayat akun yang aktif.");
          if (inputs.semantic.sourceCkgHash !== inputs.ckgHash || inputs.semantic.snapshot.commitSha !== inputs.ckg.snapshot.commitSha) throw new AddSourceError("ADD_SOURCE_MISMATCH");
          let model: ReturnType<typeof buildAddBaseline>;
          try { model = buildAddBaseline({ ccm: inputs.ckg, semantic: inputs.semantic, sourceCkgHash: inputs.ckgHash }); }
          catch { return failure("ADD_PROJECTION_FAILED", "SAGE gagal menyusun bagian ADD dari model yang tersimpan.", 500, "Buka Code Knowledge untuk melihat hasil analisis. Sertakan ID permintaan saat melaporkan."); }
          if (!model.elements.some(element => element.evidence.length)) throw new AddSourceError("ADD_NO_EVIDENCE");
          if (body.allowLlm) {
            const result = await enrichAddNarrative({ model, env: deps.env, signal: request.signal });
            model = { ...result.model, generation: { ...result.model.generation, llmOutcome: result.outcome } };
          } else model = { ...model, generation: { ...model.generation, llmOutcome: "not-requested" } };
          let saved: Awaited<ReturnType<AddHandlerDependencies["saveBaseline"]>>;
          try { saved = await deps.saveBaseline({ ownerUserId: auth.session.userId, analysisId, model }); }
          catch (cause) {
            if (cause instanceof AddSourceError) return cause.response();
            return failure("ADD_SAVE_UNAVAILABLE", "Dokumen berhasil disusun, tetapi penyimpanan hasil gagal.", 503, "Jalankan Generate ADD lagi dari halaman ini.");
          }
          if (!saved.created) {
            const current = await deps.readBaseline(auth.session.userId, analysisId);
            if (!current) return failure("ADD_UNAVAILABLE", "Baseline ADD sementara tidak dapat dibaca.", 503);
            return json({ data: { ...current, analysisId, accountKey: auth.session.githubUserId, created: false } });
          }
          return json({ data: { ...saved, analysisId, revision: 0, overlay: emptyAddReviewOverlay(), accountKey: auth.session.githubUserId, generated: true } }, saved.created ? 201 : 200);
        } finally {
          if (inFlightGenerate.get(flightKey) === flight) inFlightGenerate.delete(flightKey);
          finishFlight?.();
        }
      } catch (cause) {
        if (cause instanceof AddSourceError) return cause.response();
        return failure("ADD_GENERATION_FAILED", "Layanan gagal menyiapkan data untuk membuat ADD.", 503, "Coba generate lagi. Jika terulang, sertakan ID permintaan saat melaporkan.");
      }
    },
    async updateReview(request: Request, analysisId: string): Promise<Response> {
      if (request.method !== "PATCH" || new URL(request.url).search !== "") return failure("INVALID_INPUT", "Permintaan review ADD tidak valid.", 400);
      const config = parseAuthBaseConfig(deps.env);
      if (!config) return failure("ADD_UNAVAILABLE", "Konfigurasi keamanan belum tersedia.", 503);
      if (!isSameOriginPost(request, config)) return failure("FORBIDDEN_ORIGIN", "Asal permintaan tidak diizinkan.", 403);
      try {
        const auth = await authorize(request, analysisId); if (auth.response) return auth.response;
        const body = await parseReviewBody(request);
        if (!body) return failure("INVALID_INPUT", "Permintaan review ADD tidak valid.", 400);
        const baseline = await deps.readBaseline(auth.session.userId, analysisId);
        if (!baseline) return failure("ADD_NOT_READY", "Generate ADD sebelum menyimpan review.", 409);
        const model = baseline.model as ReturnType<typeof buildAddBaseline>;
        const raw = body.overlay as Record<string, unknown>;
        const overlay = parseAddReviewOverlay(model, { ...raw, revision: body.expectedRevision + 1 }, body.expectedRevision + 1);
        const saved = await deps.saveRevision({ ownerUserId: auth.session.userId, analysisId, expectedRevision: body.expectedRevision, overlay });
        return json({ data: { ...saved, analysisId, accountKey: auth.session.githubUserId } }, 201);
      } catch (cause) {
        if (cause instanceof AddSourceError) return cause.response();
        if (cause instanceof Error && cause.name === "AddBaselineConflictError") return failure("ADD_REVISION_CONFLICT", "Review ADD berubah di sesi lain. Muat ulang sebelum menyimpan lagi.", 409);
        if (cause instanceof Error && cause.message === "ADD_REVIEW_INVALID") return failure("INVALID_INPUT", "Koreksi ADD tidak valid atau merujuk elemen di luar source snapshot.", 422);
        return failure("ADD_REVIEW_FAILED", "Review ADD belum dapat disimpan. Coba lagi.", 503);
      }
    },
  };
}
