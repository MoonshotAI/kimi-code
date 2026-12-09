import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { analyze } from "../audit/dead-code.mjs";

function write(root, path, content) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function git(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "kimi-dead-code-"));
  write(root, "package.json", JSON.stringify({ name: "root", workspaces: ["packages/*"] }));
  write(
    root,
    "packages/a/package.json",
    JSON.stringify({
      name: "a",
      exports: { ".": "./src/index.ts" },
      scripts: { lint: "publint" },
      devDependencies: { publint: "1.0.0", "unused-dep": "1.0.0" },
    }),
  );
  write(
    root,
    "packages/a/src/index.ts",
    [
      'import { used } from "./internal";',
      'import * as ns from "./ns";',
      'import type { TypeOnly } from "./types";',
      'import "./side-effect";',
      "export const entry = 1;",
      "export const usedHere = used + ns.value + (0 as unknown as TypeOnly);",
      'export * from "./barrel";',
      'void import("./dynamic");',
      "",
    ].join("\n"),
  );
  write(
    root,
    "packages/a/src/internal.ts",
    [
      "export const used = 1;",
      "export const dead = 2;",
      "export const testOnly = 3;",
      "export const internalOnly = 4;",
      "export const configNamed = 5;",
      "export const userOnly = 6;",
      "export function internal() {",
      "  return internalOnly;",
      "}",
      "export { internal };",
      "",
    ].join("\n"),
  );
  write(root, "packages/a/src/ns.ts", "export const value = 1;\n");
  write(root, "packages/a/src/types.ts", "export type TypeOnly = string;\n");
  write(root, "packages/a/src/side-effect.ts", "export const side = 1;\n");
  write(root, "packages/a/src/barrel.ts", "export const reexported = 1;\n");
  write(root, "packages/a/src/unused.ts", "export const nothing = 1;\n");
  write(root, "packages/a/src/dynamic.ts", "export const dynamic = 1;\n");
  write(root, "packages/a/src/registry.json", JSON.stringify({ name: "configNamed" }));
  write(root, "packages/a/src/Comp.vue", "<template><div /></template>\n");
  write(root, "packages/a/test/use.test.ts", 'import { testOnly } from "../src/internal";\nconsole.log(testOnly);\n');
  write(root, "packages/b/package.json", JSON.stringify({ name: "b", exports: { "./*": "./src/*.ts" } }));
  write(root, "packages/b/src/wildcardDead.ts", "export const wildcardDead = 1;\n");
  write(root, "specs/evidence/analysis.json", JSON.stringify({ dead: true, unused: "unused-dep" }));
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  write(root, "packages/a/notes.txt", "userOnly\n");
  return root;
}

function findCandidate(result, kind, key) {
  return result.candidates.find(
    (candidate) => candidate.kind === kind && (candidate.name === key || candidate.path === key),
  );
}

describe("dead-code analyzer", () => {
  it("classifies exports, files and dependencies with the conservative rules", () => {
    const root = fixture();
    try {
      const result = analyze(root, { userStatePaths: new Set(["packages/a/notes.txt"]) });
      expect(findCandidate(result, "export", "dead")?.classification).toBe("unreferenced");
      expect(findCandidate(result, "export", "used")).toBeUndefined();
      expect(findCandidate(result, "export", "testOnly")?.classification).toBe("test-only");
      expect(findCandidate(result, "export", "internalOnly")?.classification).toBe("internal-only");
      expect(findCandidate(result, "export", "configNamed")).toBeUndefined();
      expect(findCandidate(result, "export", "userOnly")?.classification).toBe("user-state");
      expect(findCandidate(result, "export", "wildcardDead")).toBeUndefined();
      expect(findCandidate(result, "export", "reexported")).toBeUndefined();
      expect(findCandidate(result, "file", "packages/a/src/unused.ts")?.classification).toBe("unused-file");
      expect(findCandidate(result, "file", "packages/a/src/dynamic.ts")).toBeUndefined();
      expect(findCandidate(result, "file", "packages/a/src/Comp.vue")?.classification).toBe("unused-file");
      expect(findCandidate(result, "dependency", "unused-dep")?.classification).toBe("unused-dependency");
      expect(findCandidate(result, "dependency", "publint")).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("excludes specs and its own output from string references", () => {
    const root = fixture();
    try {
      const result = analyze(root, { userStatePaths: new Set(["packages/a/notes.txt"]) });
      const dead = findCandidate(result, "export", "dead");
      expect(dead?.references).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
