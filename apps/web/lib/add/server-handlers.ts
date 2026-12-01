import { createHash } from "node:crypto";
import { AddBaselineConflictError, AddBaselineIntegrityError, AddBaselineSizeError, database, readAddBaseline, readSemanticForUser, saveAddBaseline, saveAddRevision, SemanticModelIntegrityError } from "@sage/database";
import { readAnalysisSession } from "../analyses/session.ts";
import { AddSourceError, createAddHandlers } from "./handlers.ts";
import type { CcmV1 } from "@sage/contracts";
import type { SemanticModel } from "../../../../packages/documents/src/semantic/model.ts";

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

export const addHandlers = createAddHandlers({
  env: process.env,
  readSession: readAnalysisSession,
  readInputs: async (ownerUserId, analysisId) => {
    const db = database();
    const row = await db.analysis.findFirst({
      where: { id: analysisId, ownerUserId, deletionRequestedAt: null },
      select: { status: true, graphBundle: { select: { canonicalContent: true, contentHash: true } } },
    });
    if (!row) return null;
    if (row.status === "QUEUED" || row.status === "RUNNING") throw new AddSourceError("ADD_ANALYSIS_RUNNING");
    if (row.status !== "COMPLETED" && row.status !== "COMPLETED_WITH_LIMITATIONS") throw new AddSourceError("ADD_ANALYSIS_FAILED");
    const bundle = row.graphBundle;
    if (!bundle?.canonicalContent) throw new AddSourceError("ADD_SOURCE_MISSING");
    if (digest(bundle.canonicalContent) !== bundle.contentHash) throw new AddSourceError("ADD_SOURCE_MISMATCH");
    let semantic: Awaited<ReturnType<typeof readSemanticForUser>>;
    try { semantic = await readSemanticForUser(db, ownerUserId, analysisId); }
    catch (cause) {
      if (cause instanceof SemanticModelIntegrityError) throw new AddSourceError("ADD_SOURCE_MISMATCH");
      throw cause;
    }
    if (!semantic) throw new AddSourceError("ADD_SOURCE_MISSING");
    if (semantic.model.sourceCkgHash !== bundle.contentHash) throw new AddSourceError("ADD_SOURCE_MISMATCH");
    let parsed: unknown;
    try { parsed = JSON.parse(bundle.canonicalContent); } catch { throw new AddSourceError("ADD_SOURCE_MISMATCH"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("ccm" in parsed) || !("schemaVersion" in parsed) || parsed.schemaVersion !== "sage-ckg-v1") throw new AddSourceError("ADD_SOURCE_MISMATCH");
    const ccm = (parsed as { ccm?: unknown }).ccm;
    if (!ccm || typeof ccm !== "object" || Array.isArray(ccm) || !("snapshot" in ccm) || !Array.isArray((ccm as { nodes?: unknown }).nodes) || !Array.isArray((ccm as { files?: unknown }).files)) throw new AddSourceError("ADD_SOURCE_MISMATCH");
    return { ckg: ccm as CcmV1, ckgHash: bundle.contentHash, semantic: semantic.model as SemanticModel };
  },
  readBaseline: async (ownerUserId, analysisId) => {
    try { return await readAddBaseline(database(), ownerUserId, analysisId); }
    catch (cause) {
      if (cause instanceof AddBaselineIntegrityError) throw new AddSourceError("ADD_STORED_MODEL_INVALID");
      throw cause;
    }
  },
  saveBaseline: async input => {
    try { return await saveAddBaseline(database(), input); }
    catch (cause) {
      if (cause instanceof AddBaselineIntegrityError) throw new AddSourceError("ADD_STORED_MODEL_INVALID");
      if (cause instanceof AddBaselineSizeError) throw new AddSourceError("ADD_DOCUMENT_TOO_LARGE");
      if (cause instanceof AddBaselineConflictError) throw new AddSourceError("ADD_SAVE_CONFLICT");
      throw cause;
    }
  },
  saveRevision: input => saveAddRevision(database(), input),
});
