import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  collectFileExports,
  collectPackageSurface,
  collectWorkspaceSurfaces,
  normalizeBin,
  normalizeExports,
} from "../audit/export-surface.mjs";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "kimi-export-surface-"));
}

function write(root, path, content) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
}

describe("normalizeExports", () => {
  it("normalizes string, condition and subpath maps", () => {
    expect(normalizeExports("./src/index.ts")).toEqual([{ subpath: ".", target: "./src/index.ts" }]);
    expect(normalizeExports({ types: "./src/index.ts", default: "./src/index.js" })).toEqual([
      { subpath: ".", target: "./src/index.ts" },
    ]);
    expect(normalizeExports({ ".": "./a.ts", "./sub": { default: "./b.ts" } })).toEqual([
      { subpath: ".", target: "./a.ts" },
      { subpath: "./sub", target: "./b.ts" },
    ]);
  });
});

describe("normalizeBin", () => {
  it("normalizes string and object bins", () => {
    expect(normalizeBin("./cli.ts")).toEqual([{ name: "default", target: "./cli.ts" }]);
    expect(normalizeBin({ tool: "./cli.ts" })).toEqual([{ name: "tool", target: "./cli.ts" }]);
  });
});

describe("collectFileExports", () => {
  it("collects declarations, named re-exports and default", () => {
    const root = tempDir();
    try {
      write(root, "index.ts", "export const a = 1;\nexport default function f() {}\n");
      expect(collectFileExports(join(root, "index.ts"))).toEqual(["a", "default"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("follows relative export * and named re-exports", () => {
    const root = tempDir();
    try {
      write(root, "index.ts", "export * from './c';\nexport { b } from './b';\nexport type { T } from './t';\n");
      write(root, "b.ts", "export const b = 1;\n");
      write(root, "c.ts", "export const c = 1;\n");
      write(root, "t.ts", "export type T = string;\n");
      expect(collectFileExports(join(root, "index.ts"))).toEqual(["* from ./c", "T", "b", "c"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("records non-relative re-exports without resolving them", () => {
    const root = tempDir();
    try {
      write(root, "index.ts", "export * from 'external-package';\n");
      expect(collectFileExports(join(root, "index.ts"))).toEqual(["* from external-package"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("collectPackageSurface", () => {
  it("covers normal, subpath, wildcard exports and bin", () => {
    const root = tempDir();
    try {
      write(
        root,
        "package.json",
        JSON.stringify({
          name: "fixture",
          exports: { ".": "./src/index.ts", "./sub": "./src/sub.ts", "./*": "./src/*.ts" },
          bin: { tool: "./src/cli.ts" },
        }),
      );
      write(root, "src/index.ts", "export const a = 1;\n");
      write(root, "src/sub.ts", "export type Sub = string;\n");
      write(root, "src/cli.ts", "export {};\n");
      write(root, "src/nested/extra.ts", "export const extra = 1;\n");
      const surface = collectPackageSurface(root, "packages/fixture");
      expect(surface.name).toBe("fixture");
      expect(surface.exports.map((entry) => entry.subpath)).toEqual([".", "./*", "./sub"]);
      const wildcard = surface.exports.find((entry) => entry.subpath === "./*");
      expect(wildcard.targets.map((target) => target.file)).toEqual([
        "./src/cli.ts",
        "./src/index.ts",
        "./src/nested/extra.ts",
        "./src/sub.ts",
      ]);
      expect(surface.bin).toEqual([{ name: "tool", target: "./src/cli.ts", symbols: [] }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("collectWorkspaceSurfaces", () => {
  it("covers every workspace with a package.json", () => {
    const root = tempDir();
    try {
      write(root, "package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      write(root, "packages/a/package.json", JSON.stringify({ name: "a", exports: "./src/index.ts" }));
      write(root, "packages/a/src/index.ts", "export const a = 1;\n");
      write(root, "packages/b/package.json", JSON.stringify({ name: "b" }));
      expect(collectWorkspaceSurfaces(root).packages.map((pkg) => pkg.dir)).toEqual([
        "packages/a",
        "packages/b",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
