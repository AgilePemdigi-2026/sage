# Architecture Definition Document

SAGE generates the **Baseline Data and Application Architecture** for a repository at a pinned commit. TOGAF Phase C guides the scope of the artifacts. The ArchiMate 3.2 profile covers selected information structure and application cooperation relationships.

Open a completed analysis, go to **Code Knowledge**, then choose **Generate ADD baseline** on the document page. Generation works without review or LLM assistance. With explicit consent, the campus LLM can refine the narrative using a bounded summary. The facts, evidence, and diagram relationships come from static analysis.

## What the analyzer puts in each section

Section numbers follow the artifacts supported by the snapshot. A missing artifact can reflect either a source limitation or an extractor gap.

| Section | Source used | Coverage boundary |
| --- | --- | --- |
| Baseline Data Architecture | Summary of the extracted data entity catalog | Shown when at least one data entity is supported. |
| Data Entity Catalog | Prisma, SQL DDL, structured schemas, and recognized Eloquent or SQLAlchemy declarations | Unverified receiver names and enterprise ownership are excluded. Matching Prisma migrations and model declarations can share one entity. |
| Logical Data Model | Prisma fields, recognized SQLAlchemy columns, Laravel migration fields matched to an explicit model table, and supported SQL DDL | Dynamic declarations and unsupported migrations can leave an entity without field details. This section describes the fields and multiplicities established by declarations. |
| ArchiMate Information Structure View | Explicit model associations, selected DDL foreign keys, and supported schema references | The diagram shows a compact connected subset. The entity catalog retains other supported objects. |
| Data Entity/Application Component CRUD Matrix | Backend calls bound to supported Prisma, Eloquent, SQLAlchemy, Django ORM (`Model.objects`), Supabase (`.from`/`.table`), or SQL operations | Only detected operations appear. Dynamic calls and runtime transaction outcomes are outside this projection. |
| Baseline Application Architecture | Source-backed interfaces, application functions, configured components, and ArchiMate 3.2 §5.6 derived component-to-service realizations | A summary can be useful for a single application. The cooperation diagram renders ArchiMate 3.2 standard element icons/shapes and relationship notation when source-backed relationships support it. |
| Application Portfolio Catalog | Applications with a declared Docker Compose build context | Repository metadata alone does not establish a separately deployed application. |
| Functional Decomposition | Recognized routes, resolved backend behavior, CKG exact cross-file `CALLS`, services, and feature groups | Dynamic dispatch and unresolved wrappers can limit traversal. |
| Interface Catalog | Literal routes (Next.js, Laravel, FastAPI, Flask, Django `urls.py`, Express/Fastify/Hono, Node HTTP), supported Laravel resource declarations, and supported OpenAPI declarations | The method and path are source contracts. Dynamic prefixes and inferred Laravel resource parameter names are left out. |
| Application Interaction Matrix | Confirmed communication mechanism between identifiable application components | Service names, shared databases, Compose dependencies, and internal function calls alone do not establish interactions. |

The generated baseline represents what was found in one snapshot and records the underlying **Code Knowledge Graph (CKG) source basis** (files processed, AST nodes, Exact vs. Unresolved edges) alongside commit-pinned evidence. All emitted relationships strictly follow **The Open Group ArchiMate 3.2 Specification (Appendix B Relationship Matrix & Section 5.6 Derivation Rules)**. Enterprise data ownership, deployment location, future architecture, and governance require evidence beyond the repository.

## Exports and recovery

The workspace, Markdown, LaTeX, and PDF use the same canonical baseline and optional corrections. Markdown and LaTeX keep compact file labels in dense tables while preserving line-level GitHub evidence anchors (`#LstartLine-LendLine`) in every link target. The server compiles PDF directly from the same LaTeX renderer via Tectonic (with pre-warmed TeX bundle cache and in-memory PDF caching) using A4 portrait layout, Times New Roman 12pt typography (`newtxtext`/`newtxmath`), first-line paragraph indentation (`1.25cm` with `indentfirst`), repeating multi-page `longtable` headers, clean chapter page breaks, and centered auto-fitted ArchiMate 3.2 vector diagrams.

If the page reports an analysis failure, open **Progres** to see the stage that stopped. A completed analysis with a missing or mismatched snapshot needs a new analysis at the same commit. A PDF compilation or server storage error leaves Markdown and LaTeX available from the generated document. Include the request ID when reporting a recurring error.

To compile a downloaded LaTeX file locally with Tectonic:

```sh
tectonic --untrusted --reruns 2 repository-architecture-definition-document.tex
```

## Architecture references

- [The Open Group · TOGAF Data Architecture](https://www.opengroup.org/architecture/doc-review/protected-d3/htmlclean/chap09.html)
- [The Open Group · TOGAF Application Architecture](https://www.opengroup.org/architecture/doc-review/protected-d3/htmlclean/chap10.html)
- [The Open Group · ArchiMate 3.2 Specification](https://pubs.opengroup.org/architecture/archimate32-doc/)
- [Visual Paradigm · Phase C deliverables](https://www.visual-paradigm.com/guide/deep-dive-mastering-togaf-10-phase-c-deliverables/)
- [Visual Paradigm · Conceptual, logical, and physical data models](https://www.visual-paradigm.com/support/documents/vpuserguide/3563/3564/85378_conceptual,l.html)
