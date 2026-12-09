import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildInventory,
  classifyPath,
  countLines,
  expandWorkspaces,
} from "../audit/lib/loc.mjs";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "kimi-loc-audit-"));
}

function git(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

describe("countLines", () => {
  it("counts newline-terminated lines", () => {
    expect(countLines("a\nb\n")).toBe(2);
  });

  it("counts a final line without a trailing newline", () => {
    expect(countLines("a\nb")).toBe(2);
  });

  it("counts an empty file as zero", () => {
    expect(countLines("")).toBe(0);
  });

  it("counts CRLF lines", () => {
    expect(countLines("a\r\nb\r\n")).toBe(2);
  });
});

describe("classifyPath", () => {
  it("accepts source extensions", () => {
    expect(classifyPath("packages/a/src/x.ts")).toBe("source");
    expect(classifyPath("packages/a/src/x.tsx")).toBe("source");
    expect(classifyPath("packages/a/src/x.vue")).toBe("source");
  });

  it("separates declarations from source", () => {
    expect(classifyPath("packages/a/src/x.d.ts")).toBe("declaration");
  });

  it("excludes tests, benches and generated directories", () => {
    expect(classifyPath("packages/a/src/x.test.ts")).toBe("excluded");
    expect(classifyPath("packages/a/src/x.spec.tsx")).toBe("excluded");
    expect(classifyPath("packages/a/src/x.bench.ts")).toBe("excluded");
    expect(classifyPath("packages/a/src/__tests__/x.ts")).toBe("excluded");
    expect(classifyPath("packages/a/src/dist/x.ts")).toBe("excluded");
  });
});

describe("expandWorkspaces", () => {
  it("expands wildcard and explicit workspace patterns", () => {
    const root = tempDir();
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ workspaces: ["packages/*", "apps/vis/server"] }),
      );
      mkdirSync(join(root, "packages", "a"), { recursive: true });
      writeFileSync(join(root, "packages", "a", "package.json"), "{}");
      mkdirSync(join(root, "packages", "b"), { recursive: true });
      mkdirSync(join(root, "apps", "vis", "server"), { recursive: true });
      writeFileSync(join(root, "apps", "vis", "server", "package.json"), "{}");
      expect(expandWorkspaces(root)).toEqual(["apps/vis/server", "packages/a"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("buildInventory", () => {
  it("counts tracked and untracked source files, declarations, and deletions", () => {
    const root = tempDir();
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ workspaces: ["packages/*"] }),
      );
      mkdirSync(join(root, "packages", "a", "src", "nested"), { recursive: true });
      writeFileSync(join(root, "packages", "a", "package.json"), "{}");
      writeFileSync(join(root, "packages", "a", "src", "a.ts"), "a\nb\n");
      writeFileSync(join(root, "packages", "a", "src", "nested", "b.tsx"), "x\ny");
      writeFileSync(join(root, "packages", "a", "src", "types.d.ts"), "declare const x: number;\n");
      writeFileSync(join(root, "packages", "a", "src", "a.test.ts"), "ignored\n");
      git(root, ["init", "-q"]);
      git(root, ["add", "-A"]);
      writeFileSync(join(root, "packages", "a", "src", "untracked.vue"), "<template />\n");
      expect(buildInventory(root)).toEqual({
        schemaVersion: 1,
        scope: "workspaces/*/src",
        workspaces: [{ path: "packages/a", files: 3, lines: 5 }],
        declarations: { files: 1, lines: 1 },
        missing: [],
        totalFiles: 3,
        totalLines: 5,
      });
      rmSync(join(root, "packages", "a", "src", "a.ts"));
      expect(buildInventory(root).missing).toEqual(["packages/a/src/a.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
