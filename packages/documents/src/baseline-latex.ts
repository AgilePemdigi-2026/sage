import type { EvidenceSpan } from "@sage/contracts";
import { applyAddReviewOverlay, type AddReviewOverlay } from "./add-overlay.ts";
import type { AddBaselineModel, AddElement, AddRelationship } from "./baseline-add.ts";
import { logicalSchemaRows, baselineCatalogMappings, addAnalyzerCoverageNotes, addExportGeneratedDate, addExportModelHash, includedAddSections, PHASE_C_ADD, sourceBackedApplicationPortfolio, type AddExportMetadata } from "./phase-c-add.ts";
import { addViewNarratives, type AddViewKind } from "./baseline-narratives.ts";
import { coreRelationshipLabel, projectCoreBaselineView, type BaselineViewName, type CoreBaselineView } from "./baseline-core-views.ts";

export type LatexEvidenceUrlBuilder = (span: EvidenceSpan, fileOnly?: boolean) => string;

const PDF_EVIDENCE_LINK_LIMIT = 3;

const CONTROL_CHARS = /[\p{Cc}\p{Cf}]/gu;

function tex(value: string): string {
  const replacements: Record<string, string> = {
    "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "$": "\\$", "&": "\\&", "%": "\\%",
    "#": "\\#", "_": "\\_", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}",
  };
  return value.replace(CONTROL_CHARS, " ").replace(/[\\{}$&%#_^~]/gu, character => replacements[character]!);
}

function breakableTex(value: string): string {
  return value.replace(CONTROL_CHARS, " ").split(/(\s+)/u).map(token => {
    if (!token) return "";
    if (/^\s+$/u.test(token)) return " ";
    return token.split(/([\/._-])/u).map(segment => {
      if (!segment) return "";
      if (/^[\/._-]$/u.test(segment)) return tex(segment) + "\\allowbreak{}";
      const characters = Array.from(segment);
      if (characters.length < 18) return tex(segment);
      return characters.map((character, index) => {
        const escaped = tex(character);
        const wordBreak = (index + 1) % 8 === 0 && index < characters.length - 3;
        return escaped + (wordBreak ? "\\allowbreak{}" : "");
      }).join("");
    }).join("");
  }).join("");
}

function proseTex(value: string): string {
  return value.replace(CONTROL_CHARS, " ").split(/(\s+)/u).map(token => {
    if (!token) return "";
    if (/^\s+$/u.test(token)) return " ";
    return token.split(/([\/_])/u).map(segment => {
      if (!segment) return "";
      if (/^[\/_]$/u.test(segment)) return tex(segment) + "\\allowbreak{}";
      return tex(segment);
    }).join("");
  }).join("");
}

function breakableHash(value: string): string {
  return `\\texttt{\\seqsplit{${tex(value)}}}`;
}

function texUrl(value: string): string {
  return value.replaceAll("\\", "%5C").replaceAll("{", "%7B").replaceAll("}", "%7D").replaceAll("%", "\\%").replaceAll("#", "\\#");
}

function evidence(spans: EvidenceSpan[], makeUrl: LatexEvidenceUrlBuilder): string {
  if (!spans.length) return "Not available";
  const files = [...new Map(spans.map(span => [span.filePath, span])).values()];
  const links = files.slice(0, PDF_EVIDENCE_LINK_LIMIT).map(span => {
    const label = breakableTex(span.filePath);
    return `\\href{${texUrl(makeUrl(span, false))}}{\\texttt{\\footnotesize ${label}}}`;
  });
  const omitted = files.length - links.length;
  if (omitted > 0) links.push(`{\\scriptsize + ${omitted} additional evidence files}`);
  return links.join("\\newline ");
}

function table(headers: string[], rows: string[][], widths: string[], alignments?: ("c" | "l")[]): string {
  const weights = widths.map(width => Number.parseFloat(width));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  // Reserve both sides of each cell plus one rule per boundary before distributing the content width.
  const overhead = `${widths.length * 2}\\tabcolsep-${widths.length + 1}\\arrayrulewidth-1pt`;
  const spec = weights.map((weight, index) => {
    const fraction = Math.floor(weight / total * 100_000) / 100_000;
    const align = alignments?.[index] === "l" ? "\\raggedright" : "\\centering";
    return `>{${align}\\arraybackslash}p{${fraction}\\dimexpr\\linewidth-${overhead}\\relax}`;
  }).join("|");
  const renderRow = (row: string[]) => row.join(" & ") + " \\\\ \\hline";
  const renderHeader = (row: string[]) => row.join(" & ") + " \\\\ \\hline";
  return [
    "\\Needspace{4\\baselineskip}",
    "\\begingroup", "\\small", "\\setlength{\\tabcolsep}{3pt}", "\\renewcommand{\\arraystretch}{1.25}", "\\setlength{\\extrarowheight}{4pt}", `\\begin{longtable}{|${spec}|}`, "\\hline", "\\rowcolor{green!12}", renderHeader(headers.map(value => `\\textbf{${breakableTex(value)}}`)), "\\endfirsthead",
    "\\hline", "\\rowcolor{green!12}", renderHeader(headers.map(value => `\\textbf{${breakableTex(value)}}`)), "\\endhead",
    ...rows.map(renderRow), "\\end{longtable}", "\\endgroup",
  ].join("\n");
}

function diagramNodeKind(element: AddElement): "appcomponent" | "appfunction" | "appservice" | "appinterface" | "data" {
  return element.type === "DataObject" ? "data" : element.type === "ApplicationComponent" ? "appcomponent"
    : element.type === "ApplicationFunction" ? "appfunction" : element.type === "ApplicationService" ? "appservice" : "appinterface";
}

function diagramNodeLabel(element: AddElement): string {
  const labels: Record<AddElement["type"], string> = {
    ApplicationComponent: "Application Component", ApplicationFunction: "Application Function",
    ApplicationService: "Application Service", ApplicationInterface: "Application Interface", DataObject: "Data Object",
  };
  return `{\\scriptsize\\color{gray!70}${tex(labels[element.type])}}\\\\{\\normalsize\\bfseries ${breakableTex(element.name)}}`;
}

function relationshipNotation(type: AddRelationship["type"]): string {
  switch (type) {
    case "CompositionRelationship": return "{Diamond[fill=gray!80!black]}-";
    case "AssignmentRelationship": return "{Circle[fill=gray!80!black]}-{Stealth[open]}";
    case "RealizationRelationship": return "dashed,-{Triangle[open]}";
    case "ServingRelationship": return "-{Stealth[open]}";
    case "AccessRelationship": return "densely dotted,-{Stealth[open]}";
    case "AssociationRelationship": return "";
    case "TriggeringRelationship": return "-{Stealth[fill=gray]}";
    case "FlowRelationship": return "dashed,-{Stealth[fill=gray]}";
  }
}

type DiagramPosition = { x: number; y: number };

function coreDiagramPositions(view: CoreBaselineView, viewName: BaselineViewName): Map<string, DiagramPosition> {
  const adjacency = new Map(view.elements.map(element => [element.id, [] as string[]]));
  const outgoing = new Map(view.elements.map(element => [element.id, [] as string[]]));
  for (const edge of view.relationships) {
    adjacency.set(edge.sourceId, [...(adjacency.get(edge.sourceId) ?? []), edge.targetId]);
    adjacency.set(edge.targetId, [...(adjacency.get(edge.targetId) ?? []), edge.sourceId]);
    outgoing.set(edge.sourceId, [...(outgoing.get(edge.sourceId) ?? []), edge.targetId]);
  }
  const names = new Map(view.elements.map(element => [element.id, element.name]));
  const degree = (id: string) => adjacency.get(id)?.length ?? 0;
  const components: Array<{ ids: string[]; depths: Map<string, number> }> = [];
  const visited = new Set<string>();
  for (const start of adjacency.keys()) {
    if (visited.has(start)) continue;
    const ids: string[] = [];
    const queue = [start];
    visited.add(start);
    while (queue.length) {
      const id = queue.shift()!;
      ids.push(id);
      for (const next of adjacency.get(id) ?? []) if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
    const depths = new Map<string, number>();
    if (viewName === "applicationCooperation") {
      const idSet = new Set(ids);
      const indegree = new Map(ids.map(id => [id, 0]));
      for (const id of ids) for (const next of outgoing.get(id) ?? []) if (idSet.has(next)) indegree.set(next, indegree.get(next)! + 1);
      const ready = ids.filter(id => indegree.get(id) === 0).sort((a, b) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b));
      const order: string[] = [];
      for (const id of ready) depths.set(id, 0);
      while (ready.length) {
        const id = ready.shift()!;
        order.push(id);
        for (const next of outgoing.get(id) ?? []) {
          if (!idSet.has(next)) continue;
          depths.set(next, Math.max(depths.get(next) ?? 0, (depths.get(id) ?? 0) + 1));
          indegree.set(next, indegree.get(next)! - 1);
          if (indegree.get(next) === 0) { ready.push(next); ready.sort((a, b) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b)); }
        }
      }
      if (order.length !== ids.length) depths.clear();
    }
    if (depths.size !== ids.length) {
      depths.clear();
      const root = [...ids].sort((a, b) => degree(b) - degree(a) || (names.get(a) ?? a).localeCompare(names.get(b) ?? b))[0]!;
      depths.set(root, 0);
      const levelQueue = [root];
      while (levelQueue.length) {
        const id = levelQueue.shift()!;
        for (const next of adjacency.get(id) ?? []) if (!depths.has(next)) { depths.set(next, depths.get(id)! + 1); levelQueue.push(next); }
      }
    }
    components.push({ ids, depths });
  }

  const positions = new Map<string, DiagramPosition>();
  if (viewName === "applicationCooperation") {
    const layers = new Map<number, string[]>();
    for (const component of components) for (const [id, depth] of component.depths) layers.set(depth, [...(layers.get(depth) ?? []), id]);
    for (const [depth, ids] of layers) {
      ids.sort((a, b) => degree(b) - degree(a) || (names.get(a) ?? a).localeCompare(names.get(b) ?? b));
      ids.forEach((id, index) => positions.set(id, { x: 1.7 + depth * 5.0, y: -((index - (ids.length - 1) / 2) * 1.85) }));
    }
    return positions;
  }

  let laneTop = 0;
  for (const component of components) {
    const layers = new Map<number, string[]>();
    for (const [id, depth] of component.depths) layers.set(depth, [...(layers.get(depth) ?? []), id]);
    const rowCount = Math.max(...[...layers.values()].map(ids => ids.length), 1);
    for (const [depth, ids] of layers) {
      ids.sort((a, b) => degree(b) - degree(a) || (names.get(a) ?? a).localeCompare(names.get(b) ?? b));
      const layerOffset = (rowCount - ids.length) * 0.9;
      ids.forEach((id, index) => positions.set(id, { x: 1.7 + depth * 4.0, y: laneTop - layerOffset - index * 1.8 }));
    }
    laneTop -= rowCount * 1.8 + 0.55;
  }
  return positions;
}

function conciseDiagramLabel(edge: AddRelationship): string | null {
  return edge.type === "FlowRelationship" ? coreRelationshipLabel(edge) : null;
}

function diagramPageCount(view: CoreBaselineView): number {
  return view.relationships.length ? 1 : 0;
}

function renderDiagramPages(viewModel: CoreBaselineView, view: BaselineViewName): string {
  if (!viewModel.relationships.length) return "\\noindent No source-supported relationship was identified for this view.";

  const positions = coreDiagramPositions(viewModel, view);
  const ids = new Map(viewModel.elements.map((element, index) => [element.id, `n${index}`]));
  const nodes = viewModel.elements.map(element => {
    const position = positions.get(element.id)!;
    return `\\node[${diagramNodeKind(element)}node] (${ids.get(element.id)}) at (${position.x.toFixed(2)},${position.y.toFixed(2)}) {${diagramNodeLabel(element)}};`;
  });
  const edges = viewModel.relationships.map(edge => {
    const label = conciseDiagramLabel(edge);
    const labelNode = label ? ` node[midway,fill=white,inner sep=1.5pt,font=\\scriptsize,align=center]{${breakableTex(label)}}` : "";
    const notation = relationshipNotation(edge.type);
    const sourcePosition = positions.get(edge.sourceId)!;
    const targetPosition = positions.get(edge.targetId)!;
    const options = Math.abs(targetPosition.x - sourcePosition.x) > 5.1 ? "[bend left=24]" : sourcePosition.x === targetPosition.x ? "[bend right=18]" : "[]";
    return "\\draw[draw=gray!80!black,thick" + (notation ? "," + notation : "") + "] (" + ids.get(edge.sourceId) + ") to" + options + labelNode + " (" + ids.get(edge.targetId) + ");";
  });
  const viewTitle = view === "dataStructure" ? "ArchiMate Information Structure Viewpoint" : "ArchiMate Application Cooperation Viewpoint";
  return [
    "\\Needspace{12cm}", "\\begin{center}",
    "\\sbox0{\\begin{tikzpicture}[x=1cm,y=1cm," +
      "appcomponentnode/.style={draw=blue!65!black,fill=blue!6,rectangle,align=center,text width=3.15cm,minimum height=1.05cm,inner sep=5pt,font=\\small,append after command={\\pgfextra{\\path[draw=blue!65!black,line width=0.5pt] (\\tikzlastnode.north east) ++(-0.34,-0.12) rectangle ++(0.22,-0.22) (\\tikzlastnode.north east) ++(-0.39,-0.16) rectangle ++(0.08,-0.05) (\\tikzlastnode.north east) ++(-0.39,-0.25) rectangle ++(0.08,-0.05);}}}," +
      "appfunctionnode/.style={draw=blue!65!black,fill=blue!6,rectangle,rounded corners=4pt,align=center,text width=3.15cm,minimum height=1.05cm,inner sep=5pt,font=\\small}," +
      "appservicenode/.style={draw=blue!65!black,fill=blue!6,rectangle,rounded corners=11pt,align=center,text width=3.15cm,minimum height=1.05cm,inner sep=5pt,font=\\small}," +
      "appinterfacenode/.style={draw=blue!65!black,fill=blue!6,rectangle,align=center,text width=3.15cm,minimum height=1.05cm,inner sep=5pt,font=\\small}," +
      "datanode/.style={draw=blue!65!black,fill=blue!6,rectangle,align=center,text width=3.15cm,minimum height=1.05cm,inner sep=5pt,font=\\small,append after command={\\pgfextra{\\path[draw=blue!65!black,line width=0.5pt] ([yshift=-0.16cm]\\tikzlastnode.north west) -- ([yshift=-0.16cm]\\tikzlastnode.north east);}}}," +
      ">=Stealth]",
    ...nodes,
    ...edges,
    "\\end{tikzpicture}}\\ifdim\\wd0>\\linewidth\\sbox0{\\resizebox{\\linewidth}{!}{\\usebox0}}\\fi\\ifdim\\ht0>0.60\\textheight\\sbox0{\\resizebox{!}{0.60\\textheight}{\\usebox0}}\\fi\\usebox0",
    `\\par\\smallskip\\captionof{figure}{${viewTitle}}`,
    `\\label{fig:${view}-1}`,
    "\\end{center}",
  ].join("\n");
}

function diagramPages(view: CoreBaselineView, name: BaselineViewName, title: string): string {
  if (!view.relationships.length) return `\\noindent ${tex(title)}: no source-supported relationships were identified.`;
  return renderDiagramPages(view, name);
}

function conciseRelationshipRows(view: CoreBaselineView, elements: ReadonlyMap<string, AddElement>, makeUrl: LatexEvidenceUrlBuilder): string[][] {
  return view.relationships.map(edge => {
    const label = coreRelationshipLabel(edge);
    return [
      breakableTex(elements.get(edge.sourceId)?.name ?? edge.sourceId),
      `\\textbf{${breakableTex(edge.type.replace(/Relationship$/u, ""))}}${label ? `\\newline ${breakableTex(label)}` : ""}\\newline {\\scriptsize ${edge.confidence === "proven" ? "Proven" : "Indicated"}}`,
      breakableTex(elements.get(edge.targetId)?.name ?? edge.targetId), evidence(edge.evidence, makeUrl),
    ];
  });
}

function coreViewNote(): string {
  return "Diagram ini hanya menampilkan relasi inti yang didukung bukti source. Detail relasi lengkap tetap tercatat pada katalog dan daftar relasi terkait.";
}

function compactCoverageNotes(notes: readonly string[]): string[] {
  const pythonBranchPattern = /^Handler (.+?) contains a conditional or error branch; this first Python adapter records the entry and direct data references but does not project decision outcomes\.$/u;
  const pythonHandlers: string[] = [];
  const other: string[] = [];
  for (const note of notes) {
    const match = pythonBranchPattern.exec(note);
    if (match) pythonHandlers.push(match[1]!);
    else other.push(note);
  }
  if (pythonHandlers.length >= 3) {
    const sample = pythonHandlers.slice(0, 4).join(", ");
    const rest = pythonHandlers.length - 4;
    const summary = `Sebanyak ${pythonHandlers.length} handler Python memiliki percabangan kondisional atau error (${sample}${rest > 0 ? `, dan ${rest} lainnya` : ""}); adapter Python saat ini mencatat titik masuk serta referensi data langsung tanpa memproyeksikan hasil cabang keputusan.`;
    return [summary, ...other];
  }
  return [...notes];
}

/** Render the same ADD model and section structure as the workspace and Markdown export. */
export function createAddLatex(model: AddBaselineModel, overlay: AddReviewOverlay, makeEvidenceUrl: LatexEvidenceUrlBuilder, metadata?: AddExportMetadata): string {
  model = applyAddReviewOverlay(model, overlay);
  const modelHash = addExportModelHash(metadata);
  const included = includedAddSections(model);
  const section = (id: string, title: string) => `\\section{${tex(title)}}\\label{${id}}`;
  const elements = new Map(model.elements.map(element => [element.id, element]));
  const mapping = baselineCatalogMappings(model);
  const dataView = projectCoreBaselineView(model, "dataStructure");
  const applicationView = projectCoreBaselineView(model, "applicationCooperation");
  const entities = model.catalogs.dataEntities.flatMap(row => {
    const element = elements.get(row.elementId);
    return element ? [[breakableTex(element.name), breakableTex(element.featureGroup ?? ""), breakableTex(mapping("dataAccess", element.id)), proseTex(row.description ?? ""), evidence(element.evidence, makeEvidenceUrl)]] : [];
  });
  const crud = model.matrices.applicationData.map(row => ({
    application: breakableTex(elements.get(row.applicationId)?.name ?? row.applicationId),
    data: breakableTex(elements.get(row.dataId)?.name ?? row.dataId),
    operations: [row.create === "yes" ? "Create" : "", row.read === "yes" ? "Read" : "", row.update === "yes" ? "Update" : "", row.delete === "yes" ? "Delete" : ""].filter(Boolean).join(", "),
    evidence: evidence(row.evidence, makeEvidenceUrl),
  })).filter(row => row.operations).map(row => [row.application, row.data, breakableTex(row.operations), row.evidence]);
  const portfolio = sourceBackedApplicationPortfolio(model).flatMap(row => {
    const element = elements.get(row.elementId);
    return element ? [[breakableTex(element.name), "Baseline", proseTex(row.description ?? ""), evidence(element.evidence, makeEvidenceUrl)]] : [];
  });
  const seenFunctions = new Set<string>();
  const orderedFunctionElements = [
    ...model.elements.filter(element => element.type === "ApplicationFunction"),
    ...model.elements.filter(element => element.type === "ApplicationService"),
  ];
  const functions = orderedFunctionElements.flatMap(element => {
    const appLabel = mapping("application", element.id);
    const dedupeKey = `${(element.featureGroup ?? "").trim().toLowerCase()}::${element.name.trim().toLowerCase()}`;
    if (element.type === "ApplicationService" && seenFunctions.has(dedupeKey) && !appLabel && !element.description) return [];
    seenFunctions.add(dedupeKey);
    return [[
      breakableTex(appLabel), breakableTex(element.featureGroup ?? ""), breakableTex(element.name),
      proseTex(element.description ?? ""), evidence(element.evidence, makeEvidenceUrl),
    ]];
  });
  const interfaces = model.catalogs.interfaces.flatMap(row => {
    const element = elements.get(row.elementId);
    return element ? [[breakableTex(element.name), breakableTex(row.protocol ?? ""), breakableTex(row.contract ?? ""), breakableTex(mapping("provider", element.id)), breakableTex(mapping("consumer", element.id)), evidence(element.evidence, makeEvidenceUrl)]] : [];
  });
  const interactions = model.matrices.applicationInteractions.map(row => [
    breakableTex(elements.get(row.sourceApplicationId)?.name ?? row.sourceApplicationId), breakableTex(elements.get(row.targetApplicationId)?.name ?? row.targetApplicationId),
    proseTex(row.mechanism), evidence(row.evidence, makeEvidenceUrl),
  ]);
  const outline = PHASE_C_ADD;
  const generatedDate = addExportGeneratedDate(metadata);
  const diagramInterpretation = (view: AddViewKind, projection: CoreBaselineView, narrative: string) => {
    const count = diagramPageCount(projection);
    if (!count) return `${tex(narrative)}`;
    const first = `\\ref{fig:${view}-1}`;
    const figureRange = count > 1 ? `Gambar~${first} sampai Gambar~\\ref{fig:${view}-${count}}` : `Gambar~${first}`;
    const lowered = narrative.length > 1 && /^[A-Z][a-z]/u.test(narrative)
      ? narrative.charAt(0).toLowerCase() + narrative.slice(1)
      : narrative;
    return `${figureRange} memperlihatkan bahwa ${tex(lowered)}`;
  };
  const dataSections: string[] = [];
  if (included.has(PHASE_C_ADD.sections.dataBaseline.id)) dataSections.push(
    section(PHASE_C_ADD.sections.dataBaseline.id, PHASE_C_ADD.sections.dataBaseline.title),
    `${tex(model.narratives.dataBaseline)}`,
  );
  if (included.has(PHASE_C_ADD.sections.businessDataModel.id)) dataSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.businessDataModel.id, PHASE_C_ADD.sections.businessDataModel.title),
    table(["Data entity", "Group", "Application access", "Description", "Evidence"], entities, ["2.3cm", "2.0cm", "2.3cm", "4.0cm", "3.9cm"], ["c", "c", "c", "l", "c"]),
  );
  if (included.has(PHASE_C_ADD.sections.logicalSchema.id)) dataSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.logicalSchema.id, PHASE_C_ADD.sections.logicalSchema.title),
    "Atribut dan relasi yang dideklarasikan pada skema atau model backend. Multiplisitas menyatakan kardinalitas field pada entitas terkait.",
    table(["Entity", "Field", "Kind", "Type / target", "Multiplicity", "Evidence"], logicalSchemaRows(model).map(row =>
      [row.entity, row.name, row.kind, row.type, row.multiplicity].map(breakableTex).concat(evidence([row.evidence], makeEvidenceUrl))),
    ["2.2cm", "2.7cm", "1.7cm", "2.4cm", "1.9cm", "2.9cm"]),
  );
  if (included.has(PHASE_C_ADD.sections.logicalDataModel.id)) dataSections.push(
    "\\Needspace{18cm}", section(PHASE_C_ADD.sections.logicalDataModel.id, PHASE_C_ADD.sections.logicalDataModel.title),
    `${tex(addViewNarratives(model, "dataStructure").introduction)}`,
    "\\par\\smallskip{\\footnotesize Tampilan ini menyajikan data object dan relasi asosiasi yang terbukti dari source code.}",
    "\\setcounter{figure}{0}", `{\\footnotesize ${tex(coreViewNote())}}`,
    diagramPages(dataView, "dataStructure", "Information Structure Viewpoint"),
    diagramInterpretation("dataStructure", dataView, addViewNarratives(model, "dataStructure").interpretation),
    "Daftar ringkas di bawah ini hanya memuat relasi yang ditampilkan pada diagram.", "\\Needspace{6cm}",
    table(["Source", "Relationship", "Target", "Evidence"], conciseRelationshipRows(dataView, elements, makeEvidenceUrl), ["2.4cm", "4.7cm", "2.4cm", "3.5cm"]),
  );
  if (crud.length) dataSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.dataCrudMatrix.id, PHASE_C_ADD.sections.dataCrudMatrix.title),
    "Hanya operasi yang terbukti dari source code yang dicantumkan; ketiadaan operasi tidak berarti operasi tersebut tidak ada pada sistem berjalan.",
    table(["Application component", "Data entity", "Detected operations", "Evidence"], crud, ["3.5cm", "3cm", "3.2cm", "4.8cm"]),
  );
  const appSections: string[] = [];
  if (included.has(PHASE_C_ADD.sections.applicationDesign.id)) appSections.push(
    applicationView.relationships.length ? "\\Needspace{18cm}" : "\\Needspace{5\\baselineskip}",
    section(PHASE_C_ADD.sections.applicationDesign.id, PHASE_C_ADD.sections.applicationDesign.title),
    `${tex(model.narratives.applicationBaseline)}`, "\\medskip",
  );
  if (included.has(PHASE_C_ADD.sections.applicationDesign.id) && applicationView.relationships.length) appSections.push(
    `${tex(addViewNarratives(model, "applicationCooperation").introduction)}`,
    "\\par\\smallskip{\\footnotesize Tampilan ini menyajikan komponen aplikasi, layanan, dan relasi yang terbukti dari source code.}",
    "\\setcounter{figure}{0}", `{\\footnotesize ${tex(coreViewNote())}}`,
    diagramPages(applicationView, "applicationCooperation", "Application Cooperation Viewpoint"),
    "\\Needspace{4\\baselineskip}",
    diagramInterpretation("applicationCooperation", applicationView, addViewNarratives(model, "applicationCooperation").interpretation),
    "Daftar ringkas di bawah ini hanya memuat relasi yang ditampilkan pada diagram.", "\\Needspace{6cm}",
    table(["Source", "Relationship", "Target", "Evidence"], conciseRelationshipRows(applicationView, elements, makeEvidenceUrl), ["2.4cm", "4.7cm", "2.4cm", "3.5cm"]),
  );
  if (included.has(PHASE_C_ADD.sections.applicationCatalog.id)) appSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.applicationCatalog.id, PHASE_C_ADD.sections.applicationCatalog.title),
    table(["Application component", "State", "Description", "Evidence"], portfolio, ["2.8cm", "1.7cm", "5.2cm", "4.4cm"], ["c", "c", "l", "c"]),
  );
  if (included.has(PHASE_C_ADD.sections.logicalApplicationComponents.id)) appSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.logicalApplicationComponents.id, PHASE_C_ADD.sections.logicalApplicationComponents.title),
    table(["Application", "Feature group", "Function / service", "Description", "Evidence"], functions, ["2.3cm", "2.6cm", "2.4cm", "3.7cm", "3.2cm"], ["c", "c", "c", "l", "c"]),
  );
  if (included.has(PHASE_C_ADD.sections.interfaceCatalog.id)) appSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.interfaceCatalog.id, PHASE_C_ADD.sections.interfaceCatalog.title),
    table(["Interface", "Protocol", "Contract", "Provider", "Consumer", "Evidence"], interfaces, ["2.8cm", "1.3cm", "2.7cm", "2.5cm", "2.0cm", "2.4cm"]),
  );
  if (included.has(PHASE_C_ADD.sections.applicationInteractions.id)) appSections.push(
    "\\Needspace{9\\baselineskip}",
    section(PHASE_C_ADD.sections.applicationInteractions.id, PHASE_C_ADD.sections.applicationInteractions.title),
    "Komunikasi antar-aplikasi yang teridentifikasi terpisah hanya ditampilkan bila mekanismenya terbukti pada source code.",
    table(["Source application", "Target application", "Mechanism", "Evidence"], interactions, ["3.2cm", "3.2cm", "3.6cm", "4.1cm"], ["c", "c", "l", "c"]),
  );
  const coverageNotes = compactCoverageNotes(addAnalyzerCoverageNotes(model));
  return [
    "\\documentclass[12pt,a4paper,oneside]{report}",
    "\\PassOptionsToPackage{table}{xcolor}",
    "\\usepackage[T1]{fontenc}", "\\usepackage[utf8]{inputenc}", "\\usepackage{newtxtext,newtxmath}",
    "\\usepackage[indonesian]{babel}", "\\addto\\captionsindonesian{\\renewcommand{\\contentsname}{DAFTAR ISI}}", "\\usepackage[a4paper,left=3cm,right=3cm,top=4.1cm,bottom=3cm,headheight=28pt,headsep=0.65cm]{geometry}",
    "\\usepackage{array,longtable,booktabs,tabularx,needspace,seqsplit,tocloft,titlesec,caption,indentfirst}", "\\usepackage{tikz}", "\\usetikzlibrary{arrows.meta,positioning}",
    "\\usepackage[table]{xcolor}", "\\usepackage{fancyhdr}", "\\usepackage{hyperref}", "\\hypersetup{colorlinks=true,linkcolor=black,urlcolor=blue,citecolor=black}", "\\captionsetup{justification=centering}",
    "\\setlength{\\parindent}{1.25cm}", "\\setlength{\\parskip}{0.2em}", "\\linespread{1.15}", "\\renewcommand{\\contentsname}{DAFTAR ISI}", "\\renewcommand{\\thesection}{\\arabic{section}}", "\\renewcommand{\\thefigure}{\\thesection.\\arabic{figure}}", "\\renewcommand{\\theHfigure}{\\thesection.\\arabic{figure}}",
    "\\setlength{\\cftbeforetoctitleskip}{0pt}", "\\setlength{\\cftaftertoctitleskip}{1em}", "\\renewcommand{\\cfttoctitlefont}{\\hfill\\Large\\bfseries}", "\\renewcommand{\\cftaftertoctitle}{\\hfill}",
    "\\titleformat{\\section}[block]{\\normalfont\\Large\\bfseries\\raggedright}{\\thesection.}{0.7em}{}", "\\titleformat{\\subsection}[block]{\\normalfont\\large\\bfseries\\raggedright}{\\thesubsection}{0.7em}{}", "\\titleformat{\\subsubsection}[block]{\\normalfont\\normalsize\\bfseries\\raggedright}{\\thesubsubsection}{0.7em}{}", "\\titlespacing*{\\section}{0pt}{1.5em}{0.75em}", "\\titlespacing*{\\subsection}{0pt}{1.1em}{0.55em}", "\\titlespacing*{\\subsubsection}{0pt}{0.9em}{0.4em}",
    "\\pagestyle{fancy}", "\\fancyhf{}", `\\fancyhead[L]{\\small\\shortstack[l]{SAGE\\\\${tex(outline.document.title)}}}`, `\\fancyhead[R]{\\small ${tex(generatedDate)}}`, "\\fancyfoot[C]{\\thepage}", "\\renewcommand{\\headrulewidth}{0.8pt}",
    "\\begin{document}", "\\begin{titlepage}", "\\thispagestyle{empty}", "\\centering", "\\vspace*{3.2cm}", `{\\parbox{0.92\\textwidth}{\\centering\\fontsize{25}{30}\\selectfont\\bfseries ${tex(outline.document.title)}\\par}}`, "\\vspace{1.4cm}", "{\\Large\\bfseries Baseline Data and Application Architecture\\par}", "\\vfill", `{\\large Repository: ${tex(model.snapshot.repository)}\\par}`, `{\\large Source commit: ${breakableHash(model.snapshot.commitSha)}\\par}`, `{\\large Branch: ${tex(model.snapshot.branch ?? "Not recorded")}\\par}`, `{\\large ArchiMate profile: ${tex(model.archimateVersion)}\\par}`, "\\vspace{1cm}", "{\\large Generated from repository evidence\\par}", "\\phantomsection", `\\label{${outline.document.id}}`, "\\end{titlepage}",
    "\\pagenumbering{roman}", "\\tableofcontents", "\\clearpage", "\\pagenumbering{arabic}", "\\setcounter{section}{0}",
    ...(dataSections.length ? [`\\phantomsection\\section*{${tex(outline.dataArchitecture.title)}}\\addcontentsline{toc}{section}{${tex(outline.dataArchitecture.title)}}\\label{${outline.dataArchitecture.id}}`, ...dataSections] : []),
    ...(appSections.length ? [...(dataSections.length ? ["\\clearpage"] : []), `\\phantomsection\\section*{${tex(outline.applicationArchitecture.title)}}\\addcontentsline{toc}{section}{${tex(outline.applicationArchitecture.title)}}\\label{${outline.applicationArchitecture.id}}`, ...appSections] : []),
    ...((dataSections.length || appSections.length) ? ["\\clearpage"] : []),
    "\\phantomsection\\section*{Source and analysis notes}\\addcontentsline{toc}{section}{Source and analysis notes}",
    table(["Item", "Value"], [
      ["Repository", tex(model.snapshot.repository)], ["Branch", tex(model.snapshot.branch ?? "Not recorded")],
      ["Source commit", breakableHash(model.snapshot.commitSha)], ["Source CKG SHA-256", breakableHash(model.sourceCkgHash)],
      ...(model.ckgMetrics ? [["CKG source basis", tex(`${model.ckgMetrics.filesProcessed} files processed${model.ckgMetrics.filesFailed ? ` (${model.ckgMetrics.filesFailed} failed)` : ""}, ${model.ckgMetrics.nodes} AST nodes, ${model.ckgMetrics.exactEdges} Exact / ${model.ckgMetrics.unresolvedEdges} Unresolved edges`)]] : []),
      ["ADD model SHA-256", breakableHash(modelHash)],
      ["Analyzer version", tex(model.generation.extractorVersion)],
      ["Narrative assistance", tex(model.generation.llmOutcome + (model.generation.llmModel ? " · " + model.generation.llmModel : ""))],
    ], ["3.8cm", "9.7cm"]),
    ...(coverageNotes.length ? ["\\noindent\\textbf{Analyzer coverage}", ...coverageNotes.map(item => `\\par\\noindent\\textbullet\\ ${breakableTex(item)}`)] : []),
    "\\end{document}", "",
  ].join("\n\n");
}
