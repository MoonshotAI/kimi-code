import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { buildPackageGraph } from "../audit/package-graph.mjs";

function write(root, path, content) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function git(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

describe("buildPackageGraph", () => {
  it("collects package and source edges and reports cycles", () => {
    const root = mkdtempSync(join(tmpdir(), "kimi-package-graph-"));
    try {
      write(root, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      write(root, "packages/a/package.json", JSON.stringify({ name: "@test/a", dependencies: { "@test/b": "1" } }));
      write(root, "packages/b/package.json", JSON.stringify({ name: "@test/b" }));
      write(root, "packages/b/src/index.ts", "import { c } from '@test/c';\nexport const b = c;\n");
      write(root, "packages/c/package.json", JSON.stringify({ name: "@test/c" }));
      write(root, "packages/c/src/index.ts", "import { a } from '@test/a';\nexport const c = a;\n");
      git(root, ["init", "-q"]);
      git(root, ["add", "-A"]);
      const graph = buildPackageGraph(root);
      expect(graph.packages.map((pkg) => pkg.path)).toEqual([
        "packages/a",
        "packages/b",
        "packages/c",
      ]);
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ from: "packages/a", to: "packages/b", kind: "package" }),
          expect.objectContaining({ from: "packages/b", to: "packages/c", kind: "source", source: "packages/b/src/index.ts" }),
          expect.objectContaining({ from: "packages/c", to: "packages/a", kind: "source", source: "packages/c/src/index.ts" }),
        ]),
      );
      expect(graph.cycles).toHaveLength(1);
      expect([...graph.cycles[0]!].toSorted()).toEqual(["packages/a", "packages/b", "packages/c"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns no cycles for an acyclic graph", () => {
    const root = mkdtempSync(join(tmpdir(), "kimi-package-graph-"));
    try {
      write(root, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      write(root, "packages/a/package.json", JSON.stringify({ name: "@test/a", dependencies: { "@test/b": "1" } }));
      write(root, "packages/b/package.json", JSON.stringify({ name: "@test/b" }));
      git(root, ["init", "-q"]);
      git(root, ["add", "-A"]);
      expect(buildPackageGraph(root).cycles).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("attributes nested workspace sources to the longest workspace prefix", () => {
    const root = mkdtempSync(join(tmpdir(), "kimi-package-graph-"));
    try {
      write(root, "package.json", JSON.stringify({
        workspaces: ["packages/*", "apps/*", "apps/vis/server", "apps/vis/web"],
      }));
      write(root, "packages/lib/package.json", JSON.stringify({ name: "@test/lib" }));
      write(root, "packages/lib/src/index.ts", "export const lib = 1;\n");
      write(root, "apps/vis/package.json", JSON.stringify({ name: "@test/vis" }));
      write(root, "apps/vis/src/index.ts", "export const vis = 1;\n");
      write(root, "apps/vis/server/package.json", JSON.stringify({
        name: "@test/vis-server",
        dependencies: { "@test/lib": "1" },
      }));
      write(root, "apps/vis/server/src/index.ts", "import { lib } from '@test/lib';\nexport const server = lib;\n");
      write(root, "apps/vis/web/package.json", JSON.stringify({ name: "@test/vis-web" }));
      write(root, "apps/vis/web/src/index.ts", "import { server } from '@test/vis-server';\nexport const web = server;\n");
      git(root, ["init", "-q"]);
      git(root, ["add", "-A"]);
      const graph = buildPackageGraph(root);
      expect(graph.packages.map((pkg) => pkg.path)).toEqual([
        "apps/vis",
        "apps/vis/server",
        "apps/vis/web",
        "packages/lib",
      ]);
      expect(graph.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: "apps/vis/server",
            to: "packages/lib",
            kind: "source",
            source: "apps/vis/server/src/index.ts",
          }),
          expect.objectContaining({
            from: "apps/vis/web",
            to: "apps/vis/server",
            kind: "source",
            source: "apps/vis/web/src/index.ts",
          }),
          expect.objectContaining({ from: "apps/vis/server", to: "packages/lib", kind: "package" }),
        ]),
      );
      expect(graph.edges.filter((edge) => edge.from === "apps/vis")).toEqual([]);
      expect(graph.cycles).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
