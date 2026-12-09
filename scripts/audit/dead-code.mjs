import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import * as ts from "typescript";

import { normalizeExports, resolveExportFiles } from "./export-surface.mjs";
import { expandWorkspaces, gitFileLists } from "./lib/loc.mjs";

const EXCLUDED_ROOTS = [/^specs\//, /^node_modules\//, /(^|\/)dist\//, /(^|\/)dist-web\//, /(^|\/)generated\//, /^\.git\//];
const TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".vue",
  ".json", ".jsonc", ".toml", ".md", ".mdx", ".yml", ".yaml", ".txt",
  ".sh", ".bash", ".bat", ".ps1", ".css", ".html",
]);
const TOOL_DEPENDENCIES = new Set([
  "typescript", "oxlint", "oxlint-tsgolint", "tsdown", "vite", "sherif", "publint",
  "@arethetypeswrong/cli", "@changesets/cli", "@changesets/changelog-github",
  "simple-git-hooks", "lint-staged", "jsdom", "pkg-pr-new", "unplugin-icons",
  "@types/bun", "@types/node",
]);
const LOCAL_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".vue", "/index.ts", "/index.tsx"];
const MAX_PARSE_BYTES = 2_000_000;

export const parseErrors = new Set();

export function isTextFile(path) {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot !== -1 && TEXT_EXTENSIONS.has(lower.slice(dot));
}

export function isTestPath(path) {
  return /(^|\/)test\//.test(path) || /\.(test|spec)\.(ts|tsx|js|mjs)$/.test(path);
}

export function isSourceCandidate(path) {
  if (!/\/src\//.test(path)) return false;
  if (!/\.(ts|tsx|vue)$/.test(path)) return false;
  if (/(\.test\.|\.spec\.|\.bench\.|\.d\.ts$)/.test(path)) return false;
  if (/(^|\/)test\//.test(path)) return false;
  return true;
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return;
  }
}

function scriptKind(file) {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".js") || file.endsWith(".mjs") || file.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

export function isModuleSource(path) {
  return /\.(ts|tsx|mts|cts|js|mjs|cjs|vue)$/.test(path);
}

function hasModifier(node, kind) {
  return "modifiers" in node && Array.isArray(node.modifiers) && node.modifiers.some((modifier) => modifier.kind === kind);
}

export function collectExports(file, text) {
  if (text.length > MAX_PARSE_BYTES) {
    parseErrors.add(file);
    return [];
  }
  let source;
  try {
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  } catch {
    parseErrors.add(file);
    return [];
  }
  const names = new Set();
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) names.add(element.name.text);
      } else {
        names.add("*");
      }
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      names.add(statement.isExportEquals === true ? "export=" : "default");
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
        }
      }
      continue;
    }
    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;
    if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
      names.add("default");
    } else if ("name" in statement && statement.name !== undefined && ts.isIdentifier(statement.name)) {
      names.add(statement.name.text);
    }
  }
  return [...names].toSorted((left, right) => left.localeCompare(right));
}

function stringArgument(node) {
  if (node === undefined) return;
  const argument = ts.isStringLiteralLike(node) ? node.text : undefined;
  if (argument !== undefined) return argument;
}

export function collectModuleSpecifiers(file, text) {
  const specifiers = new Set();
  if (!isModuleSource(file)) return [];
  if (file.endsWith(".vue")) {
    for (const match of text.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const value = match[1] ?? match[2] ?? match[3];
      if (value !== undefined) specifiers.add(value);
    }
    return [...specifiers];
  }
  if (text.length > MAX_PARSE_BYTES) {
    parseErrors.add(file);
    return [];
  }
  let source;
  try {
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  } catch {
    parseErrors.add(file);
    return [];
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      const value = moduleSpecifier !== undefined && ts.isStringLiteralLike(moduleSpecifier) ? moduleSpecifier.text : undefined;
      if (value !== undefined) specifiers.add(value);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequire) {
        const value = stringArgument(node.arguments[0]);
        if (value !== undefined) specifiers.add(value);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...specifiers];
}

export function collectReExportSpecifiers(file, text) {
  if (file.endsWith(".vue")) return [];
  if (text.length > MAX_PARSE_BYTES) {
    parseErrors.add(file);
    return [];
  }
  let source;
  try {
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  } catch {
    parseErrors.add(file);
    return [];
  }
  const specifiers = [];
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    const moduleSpecifier = statement.moduleSpecifier;
    if (moduleSpecifier !== undefined && ts.isStringLiteralLike(moduleSpecifier)) specifiers.push(moduleSpecifier.text);
  }
  return specifiers;
}

function resolveLocalFile(rootDir, importer, specifier, existing) {
  if (!specifier.startsWith(".")) return;
  const base = resolve(importer, "..", specifier);
  const stems = [base];
  const tsStem = specifier.replace(/\.(?:js|jsx|mjs|cjs|mts|cts)$/, "");
  if (tsStem !== specifier) stems.push(resolve(importer, "..", tsStem));
  for (const stem of stems) {
    for (const suffix of ["", ...LOCAL_EXTENSIONS]) {
      const candidate = `${stem}${suffix}`;
      const normalized = relative(rootDir, candidate).replaceAll("\\", "/");
      if (existing.has(normalized)) return normalized;
    }
  }
  return;
}

function workspaceOf(file, workspaces) {
  return workspaces.find((workspace) => file === workspace || file.startsWith(`${workspace}/`)) ?? file.split("/").slice(0, -1).join("/");
}

function wordIndex(texts) {
  const index = new Map();
  for (const [path, text] of texts) {
    for (const match of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) {
      const word = match[0];
      if (!index.has(word)) index.set(word, new Set());
      index.get(word).add(path);
    }
  }
  return index;
}

function countWord(text, word) {
  if (text === undefined) return 0;
  let count = 0;
  for (const match of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) {
    if (match[0] === word) count += 1;
  }
  return count;
}

function readUserState(rootDir) {
  const path = join(rootDir, "specs/miles-morales-animal-man-dove/evidence/baseline/user-state.sha256");
  if (!existsSync(path)) return new Set();
  const paths = new Set();
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^[a-f0-9]{64}\s{2}(.+)$/.exec(line);
    if (match?.[1] !== undefined) paths.add(match[1]);
  }
  return paths;
}

function collectConfigUsage(allFiles, texts) {
  const parts = [];
  for (const file of allFiles) {
    const lower = file.replaceAll("\\", "/");
    const text = texts.get(file);
    if (text === undefined) continue;
    if (lower.endsWith("package.json")) {
      try {
        const manifest = JSON.parse(text);
        parts.push(JSON.stringify(manifest.scripts ?? {}), JSON.stringify(manifest.bin ?? {}), JSON.stringify(manifest.workspaces ?? {}));
      } catch {
        parts.push(text);
      }
      continue;
    }
    if (/tsconfig[^/]*\.json$/.test(lower) || /\.config\.(ts|mts|cts|js|mjs|cjs)$/.test(lower) || lower.endsWith("bunfig.toml") || lower.startsWith(".github/workflows/") || lower.startsWith("scripts/")) {
      parts.push(text);
    }
  }
  return parts.join("\n");
}

export function analyze(rootDir, options = {}) {
  parseErrors.clear();
  const workspaces = expandWorkspaces(rootDir);
  const lists = options.fileLists ?? gitFileLists(rootDir);
  const allFiles = [...new Set([...lists.tracked, ...lists.untracked])]
    .filter((file) => !EXCLUDED_ROOTS.some((pattern) => pattern.test(file)))
    .toSorted((left, right) => left.localeCompare(right));
  const texts = new Map();
  for (const file of allFiles) {
    if (!isTextFile(file)) continue;
    const text = readText(join(rootDir, file));
    if (text !== undefined) texts.set(file, text);
  }
  const words = wordIndex(texts);
  const userState = options.userStatePaths ?? readUserState(rootDir);
  const protectedFiles = new Set();
  const workspaceManifests = new Map();
  for (const workspace of workspaces) {
    const pkgDir = join(rootDir, workspace);
    const manifestPath = join(pkgDir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    workspaceManifests.set(workspace, manifest);
    const entries = [...normalizeExports(manifest.exports), ...normalizeExports(manifest.bin)];
    for (const entry of entries) {
      for (const file of resolveExportFiles(pkgDir, entry.target)) {
        protectedFiles.add(`${workspace}/${file.replace(/^\.\//, "")}`);
      }
    }
  }
  for (const [file, text] of texts) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    for (const specifier of collectReExportSpecifiers(file, text)) {
      if (!specifier.startsWith(".")) continue;
      const base = resolve(rootDir, dirname(file), specifier);
      for (const suffix of ["", ...LOCAL_EXTENSIONS]) {
        const candidate = relative(rootDir, `${base}${suffix}`).replaceAll("\\", "/");
        if (texts.has(candidate)) protectedFiles.add(candidate);
      }
    }
  }
  let candidates = [];
  for (const [file, text] of texts) {
    if (!isSourceCandidate(file) || file.endsWith(".vue") || protectedFiles.has(file)) continue;
    for (const name of collectExports(file, text)) {
      if (name === "*" || name === "default" || name === "export=") continue;
      const references = [...(words.get(name) ?? new Set())].filter((reference) => reference !== file).toSorted((left, right) => left.localeCompare(right));
      const ownCount = countWord(text, name);
      const inUserState = references.filter((reference) => userState.has(reference));
      const external = references.filter((reference) => !userState.has(reference) && !isTestPath(reference));
      const tests = references.filter((reference) => !userState.has(reference) && isTestPath(reference));
      let classification;
      if (external.length > 0) {
        continue;
      } else if (inUserState.length > 0) {
        classification = "user-state";
      } else if (tests.length > 0) {
        classification = "test-only";
      } else if (ownCount > 1) {
        classification = "internal-only";
      } else {
        classification = "unreferenced";
      }
      candidates.push({ kind: "export", workspace: workspaceOf(file, workspaces), path: file, name, references, classification });
    }
  }
  const importedFiles = new Set();
  for (const [file, text] of texts) {
    if (!isModuleSource(file)) continue;
    for (const specifier of collectModuleSpecifiers(file, text)) {
      if (specifier.startsWith(".")) {
        const resolved = resolveLocalFile(rootDir, join(rootDir, file), specifier, texts);
        if (resolved !== undefined) importedFiles.add(resolved);
      } else if (specifier.startsWith("#/")) {
        const rest = specifier.slice(2);
        for (const workspace of workspaces) {
          for (const suffix of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
            const candidate = `${workspace}/src/${rest}${suffix}`;
            if (texts.has(candidate)) importedFiles.add(candidate);
          }
        }
      }
    }
  }
  if (parseErrors.size === 0) {
    for (const file of texts.keys()) {
      if (!isSourceCandidate(file) || protectedFiles.has(file) || importedFiles.has(file)) continue;
      candidates.push({ kind: "file", workspace: workspaceOf(file, workspaces), path: file, name: undefined, references: [], classification: "unused-file" });
    }
  }
  const importedModules = new Set();
  for (const [file, text] of texts) {
    if (!isModuleSource(file)) continue;
    for (const specifier of collectModuleSpecifiers(file, text)) importedModules.add(specifier);
  }
  const configUsage = collectConfigUsage(allFiles, texts);
  for (const [workspace, manifest] of workspaceManifests) {
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const dependency of Object.keys(dependencies).toSorted((left, right) => left.localeCompare(right))) {
      if (TOOL_DEPENDENCIES.has(dependency)) continue;
      const imported = [...importedModules].some((specifier) => specifier === dependency || specifier.startsWith(`${dependency}/`));
      if (imported || configUsage.includes(dependency)) continue;
      candidates.push({ kind: "dependency", workspace, path: `${workspace}/package.json`, name: dependency, references: [], classification: "unused-dependency" });
    }
  }
  candidates = candidates.toSorted((left, right) => {
    const leftName = typeof left.name === "string" ? left.name : "";
    const rightName = typeof right.name === "string" ? right.name : "";
    const leftKey = `${left.kind}\0${left.workspace}\0${left.path}\0${leftName}`;
    const rightKey = `${right.kind}\0${right.workspace}\0${right.path}\0${rightName}`;
    return leftKey.localeCompare(rightKey);
  });
  return {
    schemaVersion: 1,
    workspaces: workspaces.length,
    filesScanned: texts.size,
    protectedFiles: protectedFiles.size,
    incomplete: parseErrors.size > 0,
    parseErrors: [...parseErrors].toSorted((left, right) => left.localeCompare(right)),
    candidates,
  };
}

if (import.meta.main) {
  const { writeFileSync } = await import("node:fs");
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  const rootIndex = args.indexOf("--root");
  const rootDir = rootIndex === -1 ? process.cwd() : args[rootIndex + 1];
  const result = analyze(rootDir);
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (jsonIndex !== -1) writeFileSync(args[jsonIndex + 1], serialized);
  else process.stdout.write(serialized);
}
