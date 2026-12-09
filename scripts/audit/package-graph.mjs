import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { collectModuleSpecifiers } from "./dead-code.mjs";
import { expandWorkspaces, gitFileLists } from "./lib/loc.mjs";

function readManifest(pkgDir) {
  const path = join(pkgDir, "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
}

function workspaceOf(file, workspaces) {
  let match;
  for (const workspace of workspaces) {
    if (!file.startsWith(`${workspace}/`)) continue;
    if (match === undefined || workspace.length > match.length) match = workspace;
  }
  return match;
}

function cycleKey(cycle) {
  return [...cycle].toSorted((left, right) => left.localeCompare(right)).join("\0");
}

function findCycles(edges) {
  const adjacency = new Map();
  for (const edge of edges) {
    if (edge.dependencyKind === "dev" && edge.kind === "package") continue;
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge.to);
  }
  const state = new Map();
  const stack = [];
  const cycles = [];
  const seen = new Set();
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const next of adjacency.get(node) ?? []) {
      if (state.get(next) === 1) {
        const start = stack.indexOf(next);
        const cycle = stack.slice(start);
        const key = cycleKey(cycle);
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (state.get(next) !== 2) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const node of [...adjacency.keys()].toSorted((left, right) => left.localeCompare(right))) {
    if (state.get(node) === undefined) visit(node);
  }
  return cycles.toSorted((left, right) => cycleKey(left).localeCompare(cycleKey(right)));
}

export function buildPackageGraph(rootDir, options = {}) {
  const workspaces = expandWorkspaces(rootDir);
  const packages = [];
  for (const workspace of workspaces) {
    const manifest = readManifest(join(rootDir, workspace));
    if (manifest === undefined) continue;
    packages.push({
      name: manifest.name ?? workspace,
      path: workspace,
      dependencies: { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies },
      runtimeDependencies: manifest.dependencies ?? {},
      peerDependencies: manifest.peerDependencies ?? {},
      devDependencies: manifest.devDependencies ?? {},
    });
  }
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const edges = [];
  const seenEdges = new Set();
  const addEdge = (edge) => {
    const key = `${edge.from}\0${edge.to}\0${edge.kind}\0${edge.source ?? ""}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push(edge);
  };
  for (const pkg of packages) {
    const maps = [
      ["runtime", pkg.runtimeDependencies],
      ["peer", pkg.peerDependencies],
      ["dev", pkg.devDependencies],
    ];
    for (const [dependencyKind, dependencies] of maps) {
      for (const dependency of Object.keys(dependencies)) {
        const target = byName.get(dependency);
        if (target !== undefined && target.path !== pkg.path) {
          addEdge({ from: pkg.path, to: target.path, kind: "package", dependencyKind });
        }
      }
    }
  }
  const lists = options.fileLists ?? gitFileLists(rootDir);
  const files = [...new Set([...lists.tracked, ...lists.untracked])].filter((file) => /\/src\/.*\.(ts|tsx|vue)$/.test(file));
  for (const file of files) {
    const pkg = workspaceOf(file, workspaces);
    if (pkg === undefined) continue;
    if (!existsSync(join(rootDir, file))) continue;
    const text = readFileSync(join(rootDir, file), "utf8");
    for (const specifier of collectModuleSpecifiers(file, text)) {
      const target = [...byName.values()].find(
        (candidate) => specifier === candidate.name || specifier.startsWith(`${candidate.name}/`),
      );
      if (target !== undefined && target.path !== pkg) {
        addEdge({ from: pkg, to: target.path, kind: "source", source: file });
      }
    }
  }
  const sortedEdges = edges.toSorted((left, right) =>
    `${left.from}\0${left.to}\0${left.kind}\0${left.dependencyKind ?? ""}\0${left.source ?? ""}`.localeCompare(
      `${right.from}\0${right.to}\0${right.kind}\0${right.dependencyKind ?? ""}\0${right.source ?? ""}`,
    ),
  );
  return {
    schemaVersion: 1,
    packages: packages.toSorted((left, right) => left.path.localeCompare(right.path)),
    edges: sortedEdges,
    cycles: findCycles(sortedEdges),
    devCycles: findCycles(sortedEdges.filter((edge) => edge.kind === "source" || edge.dependencyKind === "dev")),
  };
}

if (import.meta.main) {
  const { writeFileSync } = await import("node:fs");
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  const rootIndex = args.indexOf("--root");
  const rootDir = rootIndex === -1 ? process.cwd() : args[rootIndex + 1];
  const graph = buildPackageGraph(rootDir);
  const serialized = `${JSON.stringify(graph, null, 2)}\n`;
  if (jsonIndex !== -1) writeFileSync(args[jsonIndex + 1], serialized);
  else process.stdout.write(serialized);
}
