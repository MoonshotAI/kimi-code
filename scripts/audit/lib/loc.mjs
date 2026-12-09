import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".vue"];
const DECLARATION_SUFFIX = ".d.ts";
const EXCLUDED_SUFFIXES = [".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx", ".bench.ts", ".bench.tsx"];
const EXCLUDED_SEGMENTS = ["/__tests__/", "/dist/", "/generated/", "/node_modules/", "/.git/"];

export function countLines(text) {
  if (text.length === 0) return 0;
  let lines = 0;
  for (const char of text) {
    if (char === "\n") lines += 1;
  }
  return text.endsWith("\n") ? lines : lines + 1;
}

export function classifyPath(path) {
  const normalized = path.replaceAll("\\", "/");
  if (EXCLUDED_SEGMENTS.some((segment) => normalized.includes(segment))) return "excluded";
  if (EXCLUDED_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return "excluded";
  if (normalized.endsWith(DECLARATION_SUFFIX)) return "declaration";
  if (!SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension))) return "excluded";
  return "source";
}

export function readWorkspacePatterns(rootDir) {
  const manifest = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
  const workspaces = manifest.workspaces;
  if (Array.isArray(workspaces)) return workspaces;
  if (workspaces !== null && typeof workspaces === "object" && Array.isArray(workspaces.packages)) {
    return workspaces.packages;
  }
  return [];
}

export function expandWorkspaces(rootDir, patterns = readWorkspacePatterns(rootDir)) {
  const found = new Set();
  for (const pattern of patterns) {
    const normalized = pattern.replaceAll("\\", "/").replace(/\/$/, "");
    const star = normalized.indexOf("*");
    if (star === -1) {
      if (existsSync(join(rootDir, normalized, "package.json"))) found.add(normalized);
      continue;
    }
    const base = normalized.slice(0, star).replace(/\/$/, "");
    const baseDir = join(rootDir, base);
    if (!existsSync(baseDir)) continue;
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = base.length === 0 ? entry.name : `${base}/${entry.name}`;
      if (existsSync(join(rootDir, candidate, "package.json"))) found.add(candidate);
    }
  }
  return [...found].toSorted((left, right) => left.localeCompare(right));
}

export function gitFileLists(rootDir) {
  const run = (args) => {
    const result = spawnSync("git", ["-C", rootDir, ...args], {
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr?.toString("utf8") ?? ""}`);
    }
    return result.stdout.toString("utf8").split("\0").filter(Boolean);
  };
  return {
    tracked: run(["ls-files", "-z"]),
    untracked: run(["ls-files", "--others", "--exclude-standard", "-z"]),
  };
}

export function workspaceForPath(path, workspaces) {
  const normalized = path.replaceAll("\\", "/");
  let match;
  for (const workspace of workspaces) {
    const prefix = `${workspace}/src/`;
    if (normalized.startsWith(prefix) && (match === undefined || workspace.length > match.length)) {
      match = workspace;
    }
  }
  return match;
}

export function buildInventory(rootDir, options = {}) {
  const workspaces = options.workspaces ?? expandWorkspaces(rootDir);
  const lists = options.fileLists ?? gitFileLists(rootDir);
  const all = [...new Set([...lists.tracked, ...lists.untracked])].toSorted((left, right) =>
    left.localeCompare(right),
  );
  const perWorkspace = new Map(workspaces.map((workspace) => [workspace, { path: workspace, files: 0, lines: 0 }]));
  const declarations = { files: 0, lines: 0 };
  const missing = [];
  let totalFiles = 0;
  let totalLines = 0;
  for (const path of all) {
    const workspace = workspaceForPath(path, workspaces);
    if (workspace === undefined) continue;
    const kind = classifyPath(path);
    if (kind === "excluded") continue;
    const absolute = join(rootDir, path);
    if (!existsSync(absolute)) {
      missing.push(path);
      continue;
    }
    const text = readFileSync(absolute, "utf8");
    const lines = countLines(text);
    if (kind === "declaration") {
      declarations.files += 1;
      declarations.lines += lines;
      continue;
    }
    const bucket = perWorkspace.get(workspace);
    bucket.files += 1;
    bucket.lines += lines;
    totalFiles += 1;
    totalLines += lines;
  }
  const ordered = [...perWorkspace.values()].toSorted((left, right) => left.path.localeCompare(right.path));
  return {
    schemaVersion: 1,
    scope: "workspaces/*/src",
    workspaces: ordered,
    declarations,
    missing: missing.toSorted((left, right) => left.localeCompare(right)),
    totalFiles,
    totalLines,
  };
}

