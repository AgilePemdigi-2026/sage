import { createHash } from "node:crypto";
import type { SemanticFeature, SemanticInput, SemanticModel } from "./model.ts";
import { extractLaravel } from "./laravel.ts";
import { extractNext } from "./next.ts";
import { extractNodeHttp } from "./node-http.ts";
import { extractPythonFastApi } from "./python-fastapi.ts";
import { extractDataArtifacts } from "./data-artifacts.ts";
import { extractDockerCompose } from "./docker-compose.ts";
import { extractFrameworkExtensions } from "./framework-extensions.ts";
import { extractSqlAccess } from "./sql-access.ts";
import { compactEvidence } from "./builder.ts";
import { analyzeDocumentation } from "./documentation.ts";
import { explainExtractedEdge } from "./explanations.ts";

/** Build deterministic source-grounded semantics; there are no model/network calls. */
export function buildSemanticModel(input: SemanticInput): SemanticModel {
  const dataArtifacts = extractDataArtifacts(input);
  const next = extractNext(input, dataArtifacts.nodes);
  const laravel = extractLaravel(input);
  const nodeHttp = extractNodeHttp(input);
  const pythonFastApi = extractPythonFastApi(input);
  const frameworkNodes = [...next.nodes, ...laravel.nodes, ...nodeHttp.nodes, ...pythonFastApi.nodes];
  const unifiedStores = uniqueById([...dataArtifacts.nodes, ...frameworkNodes.filter(node => node.kind === "store")]);
  const sqlAccess = extractSqlAccess(input, unifiedStores, frameworkNodes);
  const frameworkExtensions = extractFrameworkExtensions(input, unifiedStores);
  const dockerCompose = extractDockerCompose(input);
  const fragments = [next, laravel, nodeHttp, pythonFastApi, dataArtifacts, sqlAccess, frameworkExtensions, dockerCompose];
  fragments.forEach((fragment, index) => {
    const extractor = ["next", "laravel", "node-http", "python-fastapi", "data-artifacts", "sql-access", "framework-extensions", "docker-compose"][index]!;
    fragment.edges = fragment.edges.map(edge => {
      const explanation = edge.explanation ?? explainExtractedEdge(edge);
      return { ...edge, explanation: { ...explanation, rule: `${extractor}:${explanation.kind}` } };
    });
  });
  const clip = (value: string, max: number) => value.length <= max ? value : value.slice(0, max).trimEnd() || value.slice(0, max);
  const nodes = uniqueById(fragments.flatMap(fragment => fragment.nodes)).map(node => ({
    ...node,
    label: clip(node.label, 240),
    reason: clip(node.reason, 1000),
    ...(node.dataIdentity ? {
      dataIdentity: {
        ...node.dataIdentity,
        schema: node.dataIdentity.schema === null ? null : clip(node.dataIdentity.schema, 256),
        name: clip(node.dataIdentity.name, 256),
      },
    } : {}),
  }));
  const edges = uniqueById(fragments.flatMap(fragment => fragment.edges)).map(edge => ({
    ...edge,
    label: clip(edge.label, 240),
    reason: clip(edge.reason, 1000),
    explanation: edge.explanation ?? explainExtractedEdge(edge),
  }));
  const features = mergeFeatures(fragments.flatMap(fragment => fragment.features)).map(feature => ({
    ...feature,
    label: clip(feature.label, 240),
  }));
  // An empty model is not evidence that an application has no flows.
  if (features.length === 0) {
    const firstSource = input.ccm.files.map(file => file.path).filter(path => path in input.sources && /\.[cm]?[jt]sx?$|\.(?:php|py|sql|json|ya?ml)$/u.test(path)).sort()[0];
    if (firstSource) fragments.push({ nodes: [], edges: [], features: [], frameworks: [], limitations: [{ filePath: firstSource, reason: "Tidak ada user flow yang dikenali pada snapshot; pola aplikasi mungkin belum didukung. Ketiadaan hasil bukan bukti bahwa aplikasi tidak memiliki alur." }] });
  }
  const snapshot = JSON.parse(JSON.stringify(input.ccm.snapshot)) as SemanticModel["snapshot"];
  const value: SemanticModel = {
    schemaVersion: "sage-semantic-v2",
    extractorVersion: "0.6.8",
    sourceCkgHash: input.sourceCkgHash,
    snapshot,
    documentation: analyzeDocumentation({ sources: input.documentationSources ?? {}, snapshotPaths: input.snapshotPaths ?? [...new Set([
      ...input.ccm.files.map(file => file.path),
      ...Object.keys(input.sources),
      ...Object.keys(input.documentationSources ?? {}),
    ])].sort() }),
    nodes,
    edges,
    features,
    frameworks: [...new Set(fragments.flatMap(fragment => fragment.frameworks))].sort(),
    limitations: [...new Map(fragments.flatMap(fragment => fragment.limitations)
      .map(item => [`${item.filePath}\0${item.reason}`, item])).values()]
      .sort((a, b) => a.filePath.localeCompare(b.filePath) || a.reason.localeCompare(b.reason)),
  };
  return value;
}

export function semanticModelHash(model: SemanticModel): string {
  return createHash("sha256").update(JSON.stringify(model), "utf8").digest("hex");
}

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) if (!map.has(item.id)) map.set(item.id, item);
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function mergeFeatures(items: SemanticFeature[]): SemanticFeature[] {
  const map = new Map<string, SemanticFeature>();
  for (const item of items) {
    const current = map.get(item.id);
    if (!current) map.set(item.id, structuredClone(item));
    else {
      current.entryNodeIds = [...new Set([...current.entryNodeIds, ...item.entryNodeIds])].sort();
      current.nodeIds = [...new Set([...current.nodeIds, ...item.nodeIds])].sort();
      current.edgeIds = [...new Set([...current.edgeIds, ...item.edgeIds])].sort();
      current.evidence = compactEvidence([...current.evidence, ...item.evidence]);
    }
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}
