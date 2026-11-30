# SAGE repository guide for agents

Use the [knowledge graph report](graphify-out/GRAPH_REPORT.md) to locate modules,
entry points, and relationships. The [graph JSON](graphify-out/graph.json)
contains individual nodes and edges, with `source_file` and `source_location`
where available. Read the report's source commit and verify findings against the
current checkout before changing code or making claims.

When Graphify is available, run this from the repository root:

```sh
graphify query "How does the analysis worker create an architecture document?" --seed apps/worker/src/document-handlers.ts --budget 1200
```

Without Graphify, inspect `nodes` and `links` in the JSON. Match a node by
`id`, `label`, or `source_file`, then look up links whose `source` or
`target` matches the node ID. Start with a targeted query or a small slice
of the JSON instead of loading the full graph into context.

The checked-in graph is a snapshot. When updating it, generate it from a clean
checkout of a public commit and update the JSON, HTML, and report together.
