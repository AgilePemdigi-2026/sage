import type { EvidenceSpan } from "@sage/contracts";
import { emptyFragment, ensureFeatureNode, evidenceSpan, humanLabel, semanticEdgeId, semanticId, semanticNode } from "./builder.ts";
import type { DataOperation, SemanticFragment, SemanticInput, SemanticNode } from "./model.ts";

const EXCLUDED_PATH = /(^|\/)(?:vendor|node_modules|dist|build|coverage|generated|fixtures?|mocks?|tests?|__tests__|specs?|migrations?|features\/steps)(\/|$)/iu;
const MAX_SOURCE_BYTES = 524_288;

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/gu, "");
}

function featureForRoute(routePath: string): { key: string; label: string } {
  const parts = routePath.replace(/^\/(?:api\/)?(?:v\d+\/)?/iu, "").split("/").filter(part => part && !part.startsWith(":") && !part.startsWith("<"));
  const first = parts[0] ?? "application";
  const key = /^(?:auth|login|logout|register|signup|session|csrf)$/iu.test(first) ? "auth" : first.toLowerCase();
  return { key, label: humanLabel(key) };
}

function addRouteAndHandler(
  fragment: SemanticFragment,
  filePath: string,
  bytes: Uint8Array,
  start: number,
  end: number,
  method: string,
  routePath: string,
  handlerLabel: string,
  framework: string,
): { featureId: string; stepId: string; componentId: string; evidence: EvidenceSpan } {
  const normalizedPath = routePath.startsWith("/") ? routePath : `/${routePath}`;
  const ev = evidenceSpan(filePath, bytes, start, Math.max(start + 1, end), "declaration");
  const family = featureForRoute(normalizedPath);
  const featureId = semanticId("feature", filePath, 0, family.key);
  ensureFeatureNode(fragment, featureId, family.label, [ev], "proven", `${framework} feature group derived from literal route declarations.`);
  let feature = fragment.features.find(item => item.id === featureId);
  if (!feature) {
    feature = { id: featureId, label: family.label, entryNodeIds: [], nodeIds: [featureId], edgeIds: [], evidence: [ev] };
    fragment.features.push(feature);
  }
  const stepNode = semanticNode({
    kind: "step",
    filePath,
    startByte: ev.startByte,
    key: `${framework}:route:${method}:${normalizedPath}`,
    label: `${method} ${normalizedPath}`,
    featureId,
    confidence: "proven",
    reason: `${framework} declares literal route ${method} ${normalizedPath}.`,
    evidence: [ev],
  });
  stepNode.label = `${method} ${normalizedPath}`;
  fragment.nodes.push(stepNode);

  const componentNode = semanticNode({
    kind: "component",
    filePath,
    startByte: ev.startByte,
    key: `${framework}:handler:${method}:${normalizedPath}:${handlerLabel}`,
    label: handlerLabel,
    featureId,
    confidence: "proven",
    reason: `${framework} binds route ${method} ${normalizedPath} to handler ${handlerLabel}.`,
    evidence: [ev],
  });
  fragment.nodes.push(componentNode);

  const featureNodeId = featureId;
  const e1 = {
    id: semanticEdgeId(filePath, ev.startByte, `${featureNodeId}\0${stepNode.id}\0entry`),
    source: featureNodeId,
    target: stepNode.id,
    label: "includes entry point",
    confidence: "proven" as const,
    reason: `${framework} route is grouped under feature ${family.label}.`,
    evidence: [ev],
  };
  const e2 = {
    id: semanticEdgeId(filePath, ev.startByte, `${stepNode.id}\0${componentNode.id}\0handled`),
    source: stepNode.id,
    target: componentNode.id,
    label: "ditangani oleh",
    confidence: "proven" as const,
    reason: `${framework} statically maps ${method} ${normalizedPath} to ${handlerLabel}.`,
    evidence: [ev],
  };
  fragment.edges.push(e1, e2);

  feature.entryNodeIds.push(stepNode.id);
  feature.nodeIds.push(stepNode.id, componentNode.id);
  feature.edgeIds.push(e1.id, e2.id);
  feature.evidence.push(ev);
  return { featureId, stepId: stepNode.id, componentId: componentNode.id, evidence: ev };
}

function supabaseOperation(method: string): DataOperation | null {
  switch (method.toLowerCase()) {
    case "select": return "read";
    case "insert": return "create";
    case "update": return "update";
    case "upsert": return "upsert";
    case "delete": return "delete";
    default: return null;
  }
}

function djangoOrmOperations(method: string): DataOperation[] {
  switch (method.toLowerCase()) {
    case "all":
    case "filter":
    case "exclude":
    case "get":
    case "first":
    case "last":
    case "count":
    case "exists":
    case "values":
    case "values_list":
      return ["read"];
    case "create":
    case "bulk_create":
      return ["create"];
    case "update":
    case "bulk_update":
      return ["update"];
    case "delete":
      return ["delete"];
    case "get_or_create":
      return ["read", "create"];
    case "update_or_create":
      return ["read", "upsert"];
    default:
      return [];
  }
}

/**
 * Extract evidence-grounded routes and CRUD accesses for Express/Fastify/Hono,
 * Django (urls.py + Model.objects), and Supabase (.from/.table) without executing code.
 */
export function extractFrameworkExtensions(input: SemanticInput, existingStores: readonly SemanticNode[]): SemanticFragment {
  const fragment = emptyFragment();
  const storesByKey = new Map<string, SemanticNode>();
  for (const store of existingStores) {
    if (store.kind !== "store") continue;
    storesByKey.set(normalizeKey(store.label), store);
    if (store.dataIdentity?.name) storesByKey.set(normalizeKey(store.dataIdentity.name), store);
  }

  const ensureStore = (tableName: string, filePath: string, bytes: Uint8Array, start: number, end: number, reason: string): SemanticNode => {
    const key = normalizeKey(tableName);
    const existing = storesByKey.get(key);
    if (existing) return existing;
    const ev = evidenceSpan(filePath, bytes, start, Math.max(start + 1, end), "reference");
    const created = semanticNode({
      kind: "store",
      filePath,
      startByte: ev.startByte,
      key: `table:${key}`,
      label: humanLabel(tableName),
      featureId: null,
      confidence: "proven",
      reason,
      evidence: [ev],
    });
    created.dataIdentity = { schema: null, name: tableName, schemaQuoted: false, nameQuoted: false };
    fragment.nodes.push(created);
    storesByKey.set(key, created);
    return created;
  };

  const entries = Object.entries(input.sources)
    .filter(([path, bytes]) => !EXCLUDED_PATH.test(path) && bytes.byteLength <= MAX_SOURCE_BYTES && /\.(?:[cm]?[jt]sx?|py)$/iu.test(path))
    .sort(([a], [b]) => a.localeCompare(b));

  let hasExpress = false;
  let hasDjango = false;
  let hasSupabase = false;

  for (const [filePath, bytes] of entries) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const isPython = filePath.endsWith(".py");

    // 1. Express / Fastify / Hono literal routes (JS/TS)
    if (!isPython && /\b(?:express|fastify|hono|Router)\b/u.test(text)) {
      const routePattern = /\b(?:app|router|server|api)\.(get|post|put|patch|delete|options|head)\s*\(\s*(["'])(\/[^"']*)\2\s*,/gu;
      for (const match of text.matchAll(routePattern)) {
        hasExpress = true;
        const method = match[1]!.toUpperCase();
        const routePath = match[3]!;
        const start = match.index;
        const end = start + match[0].length;
        const baseName = filePath.split("/").at(-1)?.replace(/\.[^.]+$/u, "") ?? "route";
        addRouteAndHandler(fragment, filePath, bytes, start, end, method, routePath, `${humanLabel(baseName)} ${method} handler`, "Express/Node Router");
      }
    }

    // 2. Django urls.py literal routes
    if (isPython && /(?:^|\/)urls\.py$/u.test(filePath) && /\bdjango\.urls\b|\burlpatterns\b/u.test(text)) {
      const pathPattern = /\b(?:re_)?path\s*\(\s*(?:r?)(["'])([^"']*)\1\s*,\s*([A-Za-z_][\w.]*)/gu;
      for (const match of text.matchAll(pathPattern)) {
        const routePath = match[2]!;
        const target = match[3]!;
        if (target === "include") continue;
        hasDjango = true;
        const start = match.index;
        const end = start + match[0].length;
        const normalized = `/${routePath.replace(/^\^|\$$/gu, "").replace(/^\/+/u, "")}`;
        addRouteAndHandler(fragment, filePath, bytes, start, end, "GET/POST", normalized, humanLabel(target.split(".").at(-1) ?? target), "Django URLs");
      }
    }

    // 3. Django ORM Model.objects.<op>(...) against known data models
    if (isPython && /\.objects\./u.test(text)) {
      const ormPattern = /\b([A-Z][A-Za-z0-9_]*)\.objects\.(all|filter|exclude|get|first|last|count|exists|values|values_list|create|bulk_create|update|bulk_update|delete|get_or_create|update_or_create)\s*\(/gu;
      const fileComponentId = semanticId("component", filePath, 0, `django:${filePath}`);
      let fileComponentAdded = false;
      for (const match of text.matchAll(ormPattern)) {
        const modelName = match[1]!;
        const opName = match[2]!;
        const store = storesByKey.get(normalizeKey(modelName));
        if (!store) continue;
        hasDjango = true;
        const start = match.index;
        const end = start + match[0].length;
        const ev = evidenceSpan(filePath, bytes, start, end, "reference");
        if (!fileComponentAdded) {
          const comp = semanticNode({
            kind: "component",
            filePath,
            startByte: ev.startByte,
            key: `django-module:${filePath}`,
            label: humanLabel(filePath.split("/").at(-1)?.replace(/\.py$/u, "") ?? filePath),
            featureId: null,
            confidence: "proven",
            reason: `Python module accesses Django ORM model ${modelName}.`,
            evidence: [ev],
          });
          comp.id = fileComponentId;
          fragment.nodes.push(comp);
          fileComponentAdded = true;
        }
        for (const op of djangoOrmOperations(opName)) {
          fragment.edges.push({
            id: semanticEdgeId(filePath, ev.startByte, `${fileComponentId}\0${store.id}\0django:${op}:${opName}`),
            source: fileComponentId,
            target: store.id,
            label: `${op}s ${store.label}`,
            confidence: "proven",
            dataOperation: op,
            reason: `Django ORM ${modelName}.objects.${opName}() performs a static ${op} operation on ${store.label}.`,
            evidence: [ev],
          });
        }
      }
    }

    // 4. Supabase literal table CRUD (.from("table").select/insert/update/upsert/delete in JS/TS; .table("table")... in Python)
    const hasSupabaseHint = /supabase/iu.test(text);
    if (hasSupabaseHint) {
      const supaPattern = isPython
        ? /\.table\s*\(\s*(["'])([A-Za-z_][A-Za-z0-9_]*)\1\s*\)\s*\.\s*(select|insert|update|upsert|delete)\s*\(/gu
        : /\.from\s*\(\s*(["'])([A-Za-z_][A-Za-z0-9_]*)\1\s*\)\s*\.\s*(select|insert|update|upsert|delete)\s*\(/gu;
      const fileComponentId = semanticId("component", filePath, 0, `supabase:${filePath}`);
      let fileComponentAdded = false;
      for (const match of text.matchAll(supaPattern)) {
        const tableName = match[2]!;
        const methodName = match[3]!;
        const op = supabaseOperation(methodName);
        if (!op) continue;
        hasSupabase = true;
        const start = match.index;
        const end = start + match[0].length;
        const ev = evidenceSpan(filePath, bytes, start, end, "reference");
        const store = ensureStore(
          tableName,
          filePath,
          bytes,
          start,
          end,
          `Supabase client explicitly references table "${tableName}" in ${filePath}.`,
        );
        if (!fileComponentAdded) {
          const base = filePath.split("/").slice(-2).join(" ").replace(/\.[^.]+$/u, "");
          const comp = semanticNode({
            kind: "component",
            filePath,
            startByte: ev.startByte,
            key: `supabase-module:${filePath}`,
            label: humanLabel(base),
            featureId: null,
            confidence: "proven",
            reason: `Module executes Supabase data operation on table "${tableName}".`,
            evidence: [ev],
          });
          comp.id = fileComponentId;
          fragment.nodes.push(comp);
          fileComponentAdded = true;
        }
        fragment.edges.push({
          id: semanticEdgeId(filePath, ev.startByte, `${fileComponentId}\0${store.id}\0supabase:${op}:${methodName}`),
          source: fileComponentId,
          target: store.id,
          label: `${op}s ${store.label}`,
          confidence: "proven",
          dataOperation: op,
          reason: `Supabase query .${isPython ? "table" : "from"}("${tableName}").${methodName}() performs a static ${op} operation.`,
          evidence: [ev],
        });
      }
    }
  }

  if (hasExpress) fragment.frameworks.push("Express/Node Router");
  if (hasDjango) fragment.frameworks.push("Django");
  if (hasSupabase) fragment.frameworks.push("Supabase client");
  return fragment;
}
