import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import * as ts from "typescript";

import { expandWorkspaces } from "./lib/loc.mjs";

function pickTarget(value) {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return;
  for (const key of ["types", "import", "require", "default"]) {
    const candidate = value[key];
    if (typeof candidate === "string") return candidate;
  }
  for (const candidate of Object.values(value)) {
    if (typeof candidate === "string") return candidate;
  }
  return;
}

function isConditionObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    ["types", "import", "require", "default", "node", "browser"].some((key) => key in value)
  );
}

export function normalizeExports(exportsValue) {
  if (typeof exportsValue === "string") return [{ subpath: ".", target: exportsValue }];
  if (exportsValue === null || typeof exportsValue !== "object") return [];
  if (isConditionObject(exportsValue)) {
    const target = pickTarget(exportsValue);
    return target === undefined ? [] : [{ subpath: ".", target }];
  }
  const entries = [];
  for (const [subpath, value] of Object.entries(exportsValue)) {
    const target = pickTarget(value);
    if (target !== undefined) entries.push({ subpath, target });
  }
  return entries.toSorted((left, right) => left.subpath.localeCompare(right.subpath));
}

export function normalizeBin(binValue) {
  if (typeof binValue === "string") return [{ name: "default", target: binValue }];
  if (binValue === null || typeof binValue !== "object") return [];
  return Object.entries(binValue)
    .filter(([, target]) => typeof target === "string")
    .map(([name, target]) => ({ name, target }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

function walkFiles(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(path, out);
    else if (entry.isFile()) out.push(path);
  }
}

function wildcardToRegExp(pattern) {
  const normalized = pattern.replaceAll("\\", "/");
  const escaped = normalized.replaceAll(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "(.*)");
  return new RegExp(`^${escaped}$`);
}

export function resolveExportFiles(pkgDir, target) {
  const normalized = target.replaceAll("\\", "/");
  if (normalized.includes("*")) {
    const base = normalized.slice(0, normalized.indexOf("*"));
    const baseDir = resolve(pkgDir, base.slice(0, base.lastIndexOf("/") + 1));
    const files = [];
    walkFiles(baseDir, files);
    const pattern = wildcardToRegExp(normalized);
    return files
      .map((file) => `./${relative(pkgDir, file).replaceAll("\\", "/")}`)
      .filter((file) => pattern.test(file))
      .toSorted();
  }
  return existsSync(resolve(pkgDir, normalized)) ? [normalized] : [];
}

function resolveRelativeModule(file, specifier) {
  if (!specifier.startsWith(".")) return;
  const base = resolve(file, "..", specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return;
}

export function collectFileExports(file, seen = new Set()) {
  const absolute = resolve(file);
  if (seen.has(absolute)) return [];
  seen.add(absolute);
  if (!/\.(ts|tsx|mts|cts)$/.test(absolute)) return ["<non-ts>"];
  const text = readFileSync(absolute, "utf8");
  const source = ts.createSourceFile(
    absolute,
    text,
    ts.ScriptTarget.Latest,
    true,
    absolute.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const names = new Set();
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) names.add(element.name.text);
      } else {
        const specifier = statement.moduleSpecifier;
        const moduleName = specifier !== undefined && ts.isStringLiteral(specifier) ? specifier.text : "?";
        names.add(`* from ${moduleName}`);
        const resolved = resolveRelativeModule(absolute, moduleName);
        if (resolved !== undefined) {
          for (const name of collectFileExports(resolved, seen)) names.add(name);
        }
      }
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      names.add(statement.isExportEquals === true ? "export=" : "default");
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      const exported = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
      if (exported === true) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
        }
      }
      continue;
    }
    const modifiers =
      "modifiers" in statement && Array.isArray(statement.modifiers) ? statement.modifiers : [];
    const exported = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    if (exported) {
      if (isDefault) {
        names.add("default");
      } else if ("name" in statement && statement.name !== undefined && ts.isIdentifier(statement.name)) {
        names.add(statement.name.text);
      }
    }
  }
  return [...names].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export function collectPackageSurface(pkgDir, name = pkgDir) {
  const manifestPath = join(pkgDir, "package.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
  const entries = normalizeExports(manifest.exports).map((entry) => ({
    subpath: entry.subpath,
    pattern: entry.target,
    targets: resolveExportFiles(pkgDir, entry.target).map((file) => ({
      file,
      symbols: collectFileExports(join(pkgDir, file)),
    })),
  }));
  const bin = normalizeBin(manifest.bin).map((entry) => ({
    name: entry.name,
    target: entry.target,
    symbols: existsSync(join(pkgDir, entry.target)) ? collectFileExports(join(pkgDir, entry.target)) : [],
  }));
  return {
    name: manifest.name ?? name,
    dir: name,
    exports: entries,
    bin,
  };
}

export function collectWorkspaceSurfaces(rootDir) {
  const packages = [];
  for (const workspace of expandWorkspaces(rootDir)) {
    const pkgDir = join(rootDir, workspace);
    if (!existsSync(join(pkgDir, "package.json"))) continue;
    packages.push(collectPackageSurface(pkgDir, workspace));
  }
  const ordered = packages.toSorted((left, right) => left.dir.localeCompare(right.dir));
  return { schemaVersion: 1, packages: ordered };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  const rootIndex = args.indexOf("--root");
  const rootDir = rootIndex === -1 ? process.cwd() : args[rootIndex + 1];
  const surface = collectWorkspaceSurfaces(rootDir);
  const serialized = `${JSON.stringify(surface, null, 2)}\n`;
  if (jsonIndex !== -1) {
    writeFileSync(args[jsonIndex + 1], serialized);
  } else {
    process.stdout.write(serialized);
  }
}
