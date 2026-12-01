import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { database, resolveSession } from "@sage/database";
import { readAnalysisHead } from "../../../../lib/analyses/analysis-head.ts";
import { getUniqueCookie, isValidOpaqueToken, SESSION_COOKIE } from "../../../../lib/auth/handlers.ts";
import { loginRedirectPath } from "../../../../lib/auth/workspace-context.ts";
import { DesignFrame } from "../../../../components/design-system/ui.tsx";
import { AddWorkspace } from "../../../../components/add-workspace/add-workspace.tsx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Architecture Definition Document",
  robots: { index: false, follow: false },
};

const ANALYSIS_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** The page sends only the SSR session identity; document data is fetched after client identity validation. */
export default async function AnalysisDocumentPage({ params }: { params: Promise<{ analysisId: string }> }) {
  const analysisId = (await params).analysisId;
  if (!ANALYSIS_ID_PATTERN.test(analysisId)) notFound();

  const requestHeaders = await headers();
  const token = getUniqueCookie(requestHeaders.get("cookie"), SESSION_COOKIE);
  // Tanpa cookie sesi → auth-required (from di-allowlist); cookie ada tapi tidak valid lagi → error=session di bawah.
  if (!token || !isValidOpaqueToken(token)) redirect(await loginRedirectPath("analysis"));
  const db = database();
  const session = await resolveSession(db, token, new Date());
  if (!session) redirect("/login?error=session");
  const [user, context] = await Promise.all([
    db.user.findUnique({ where: { id: session.userId }, select: { githubUserId: true } }),
    readAnalysisHead(db, session.userId, analysisId),
  ]);
  if (!user) redirect("/login?error=session");

  return <DesignFrame active="history">
    <AddWorkspace analysisId={analysisId} accountKey={user.githubUserId} context={context ?? undefined} />
  </DesignFrame>;
}
