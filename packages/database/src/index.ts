import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/client.ts";

const state = globalThis as typeof globalThis & { sageDatabase?: PrismaClient };

export function database(): PrismaClient {
  if (!state.sageDatabase) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL wajib diisi.");
    const configuredMax = Number.parseInt(process.env.SAGE_DB_POOL_MAX ?? "", 10);
    const max = Number.isFinite(configuredMax) && configuredMax >= 5 && configuredMax <= 50 ? configuredMax : 12;
    const adapter = new PrismaPg({ connectionString, max, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 });
    state.sageDatabase = new PrismaClient({ adapter });
  }
  return state.sageDatabase;
}

export async function disconnectDatabase() {
  await state.sageDatabase?.$disconnect();
  delete state.sageDatabase;
}

export {
  findAnalysisForUser,
  findArchitectureDocumentForUser,
  findExportForUser,
  findGitHubConnectionForUser,
  findGitHubInstallationForUser,
  findGraphBundleForUser,
  findJobForUser,
  findSourceFileForUser,
  findStorageObjectForUser,
} from "./access.ts";
export { CanonicalGraphIntegrityError, persistCanonicalGraph, readCanonicalGraphForUser } from "./graphs.ts";
export {
  decryptCredential,
  encryptCredential,
  readGitHubCredential,
  replaceGitHubCredential,
  revokeGitHubCredentialForUser,
  storeGitHubCredential,
} from "./credentials.ts";
export { createSession, hashSessionToken, resolveSession, revokeSession } from "./session.ts";
export { completeGitHubLogin, consumeGitHubOAuthAttempt, createGitHubOAuthAttempt } from "./oauth.ts";
export {
  AnalysisIdempotencyConflictError,
  AnalysisRetryConflictError,
  AnalysisQueueInvariantError,
  claimAnalysisJob,
  enqueueAnalysis,
  findEnqueuedAnalysisRequest,
  failAnalysisJob,
  getOwnerAnalysisProgress,
  renewAnalysisLease,
} from "./queue.ts";
export type {
  AnalysisJobClaim,
  ClaimAnalysisJobOptions,
  EnqueuedAnalysis,
  EnqueueAnalysisInput,
  RenewAnalysisLeaseOptions,
} from "./queue.ts";
export {
  completeAnalysisStage,
  failAnalysisStage,
  initializeAnalysisStages,
  readAnalysisStages,
  startAnalysisStage,
} from "./stages.ts";
export type {
  AnalysisStageFailureCode,
  AnalysisStageTargetContext,
  PersistedAnalysisStageInput,
  ReadonlyJsonValue,
} from "./stages.ts";
export type { EncryptedCredential } from "./credentials.ts";
export {
  encodeHistoryCursor,
  getAnalysisDetailForUser,
  HistoryQueryError,
  listAnalysesForUser,
  parseHistoryCursor,
} from "./history.ts";
export type {
  AnalysisDetailRecord,
  AnalysisStageRecord,
  HistoryListItem,
  HistoryListOptions,
  HistoryListResult,
  HistoryStatusFilter,
} from "./history.ts";
export type { ResolvedSession } from "./session.ts";

export { AnalysisRetryNotAllowedError, AnalysisRetryNotFoundError, enqueueAnalysisRetry, getAnalysisRetryTargetForUser } from "./retry.ts";
export type { AnalysisRetryTarget } from "./retry.ts";

export { CanonicalDocumentIntegrityError, persistCanonicalDocument, readCanonicalDocumentForUser } from "./documents.ts";
export {
  appendPresentationRevision,
  canonicalSemanticContent,
  persistAnalysisSemantic,
  readSemanticForUser,
  readSemanticPublicationStateForUser,
  SemanticAnalysisNotFoundError,
  SemanticModelIntegrityError,
  SemanticPresentationConflictError,
  validatePresentationOverlay,
} from "./semantic.ts";
export { readAddBaseline, saveAddBaseline, saveAddRevision, AddBaselineConflictError, AddBaselineIntegrityError, AddBaselineSizeError } from "./add-baseline.ts";
export {
  AnalysisDeletionActiveError,
  AnalysisDeletionNotFoundError,
  CleanupQueueInvariantError,
  claimCleanupJob,
  completeCleanupJob,
  failCleanupJob,
  findCleanupJobForUser,
  markCleanupObjectDeleted,
  renewCleanupLease,
  requestAnalysisDeletion,
  reserveJobStorage,
  snapshotCleanupJobClaim,
} from "./cleanup.ts";
export type { CleanupJobClaim, CleanupManifestItem, CleanupSnapshot, CleanupStatus, JobStorageReservationClaim } from "./cleanup.ts";
export {
  completeExportJob,
  claimExportJob,
  enqueueExport,
  enqueueMarkdownExport,
  findExportSnapshotForUser,
  failExportJob,
  findMarkdownExportForUser,
  renewExportLease,
  retryExport,
  retryMarkdownExport,
  snapshotExportJobClaim,
  ExportAnalysisNotFoundError,
  ExportDocumentChangedError,
  ExportQueueInvariantError,
  ExportResultNotReadyError,
  ExportRetryConflictError,
} from "./exports.ts";
export type { EnqueueExportInput, ExportFormat, ExportJobClaim, ExportLeaseOptions, ExportSnapshot } from "./exports.ts";
export { ANALYSIS_RUNTIME_LEASE_DURATION_MS } from "./analysis-timing.ts";
export { compactAnalysisStorage, inspectCanonicalStorage } from "./storage-compaction.ts";
export type { StorageCompactionResult } from "./storage-compaction.ts";
