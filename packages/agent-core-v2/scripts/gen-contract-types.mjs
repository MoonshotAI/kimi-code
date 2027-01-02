import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { Project, SyntaxKind } from 'ts-morph';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG = join(__dirname, '..');
const SRC = join(PKG, 'src');
const TMP = join(PKG, '.contract-types-tmp');
const TSCONFIG = join(PKG, 'tsconfig.contract.json');

const repoRoot = join(PKG, '..', '..');
const defaultOut = join(repoRoot, '..', 'kimi-code-mini-bench', 'types', 'agent-core-v2');
const OUT = process.argv[2] ? join(process.cwd(), process.argv[2]) : defaultOut;

const require = createRequire(import.meta.url);
const tscBin = require.resolve('typescript/bin/tsc');

function log(msg) {
  console.log(`[gen-contract-types] ${msg}`);
}

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out);
    else out.push(p);
  }
}

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
log(`emitting declarations via tsc -> ${relative(PKG, TMP)}`);
try {
  execFileSync(process.execPath, [tscBin, '-p', TSCONFIG, '--outDir', TMP], {
    cwd: PKG,
    stdio: 'pipe',
  });
} catch (err) {
  const code = err && typeof err === 'object' && 'status' in err ? err.status : 'unknown';
  log(`tsc exited ${String(code)} (non-fatal; declarations are still emitted)`);
}

log('scanning for composition add(...) bindings');
const project = new Project();
const compositionFiles = project.addSourceFilesAtPaths(join(SRC, 'app', 'composition', '**', '*.ts'));

const dropByDts = new Map();
const implFiles = new Set();

for (const sf of compositionFiles) {
  const calls = sf
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((c) => c.getExpression().getText() === 'add');
  for (const call of calls) {
    const bindingArg = call.getArguments()[1];
    if (bindingArg === undefined) continue;
    const ctorArg =
      bindingArg.getKind() === SyntaxKind.NewExpression &&
      bindingArg.getExpression().getText() === 'SyncDescriptor'
        ? bindingArg.getArguments()[0]
        : bindingArg;
    if (ctorArg === undefined || ctorArg.getKind() !== SyntaxKind.Identifier) continue;
    const declarations = ctorArg.getSymbol()?.getDeclarations() ?? [];
    for (const decl of declarations) {
      let declaringFile;
      let className;
      if (decl.getKind() === SyntaxKind.ImportSpecifier) {
        const spec = decl.getImportDeclaration().getModuleSpecifierValue();
        if (!spec.startsWith('#/')) continue;
        declaringFile = join(SRC, `${spec.slice(2)}.ts`);
        className = decl.getName();
      } else if (decl.getKind() === SyntaxKind.ClassDeclaration) {
        declaringFile = decl.getSourceFile().getFilePath();
        className = decl.getName();
      }
      if (declaringFile === undefined || className === undefined) continue;
      implFiles.add(declaringFile);
      const rel = relative(SRC, declaringFile).replace(/\.ts$/, '.d.ts');
      const dtsPath = join(TMP, rel);
      const existing = dropByDts.get(dtsPath) ?? new Set();
      existing.add(className);
      dropByDts.set(dtsPath, existing);
    }
  }
}

log(`found ${implFiles.size} impl files`);

let scrubbedFiles = 0;
let scrubbedClasses = 0;
for (const [dtsPath, names] of dropByDts) {
  if (!existsSync(dtsPath)) continue;
  const dtsProject = new Project();
  const dts = dtsProject.addSourceFileAtPath(dtsPath);
  const dropAll = names.has('*');
  let removed = 0;
  for (const cls of dts.getClasses()) {
    const clsName = cls.getName();
    if (dropAll || (clsName !== undefined && names.has(clsName))) {
      cls.remove();
      removed++;
    }
  }
  if (removed > 0) {
    dts.saveSync();
    scrubbedFiles++;
    scrubbedClasses += removed;
  }
}
log(`scrubbed ${scrubbedClasses} impl class(es) across ${scrubbedFiles} file(s)`);

function resolveReexportTarget(dtsPath, spec) {
  const clean = spec.endsWith('.js') ? spec.slice(0, -'.js'.length) : spec;
  if (clean.startsWith('.')) return join(dirname(dtsPath), `${clean}.d.ts`);
  if (clean.startsWith('#/')) return join(TMP, `${clean.slice(2)}.d.ts`);
  return undefined;
}

let scrubbedReexports = 0;
const emittedDts = [];
walk(TMP, emittedDts);
const reexportProject = new Project();
for (const dtsPath of emittedDts) {
  if (!dtsPath.endsWith('.d.ts')) continue;
  const dts = reexportProject.addSourceFileAtPath(dtsPath);
  let changed = false;
  for (const exp of dts.getExportDeclarations()) {
    const spec = exp.getModuleSpecifierValue();
    if (spec === undefined) continue;
    const target = resolveReexportTarget(dtsPath, spec);
    const names = target === undefined ? undefined : dropByDts.get(target);
    if (names === undefined) continue;
    let removedHere = false;
    for (const specifier of exp.getNamedExports()) {
      const name = specifier.getNameNode().getText();
      if (names.has('*') || names.has(name)) {
        specifier.remove();
        removedHere = true;
        scrubbedReexports++;
      }
    }
    if (removedHere && exp.getNamedExports().length === 0) exp.remove();
    changed = changed || removedHere;
  }
  if (changed) dts.saveSync();
}
log(`scrubbed ${scrubbedReexports} re-export(s) of impl classes from alias modules`);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(dirname(OUT), { recursive: true });
cpSync(TMP, OUT, { recursive: true });

const emitted = [];
walk(OUT, emitted);
const dtsCount = emitted.filter((f) => f.endsWith('.d.ts')).length;
log(`wrote ${dtsCount} declaration file(s) -> ${OUT}`);

const leaks = [];
for (const [dtsPath, names] of dropByDts) {
  const outPath = join(OUT, relative(TMP, dtsPath));
  if (!existsSync(outPath) || names.has('*')) continue;
  const text = readFileSync(outPath, 'utf8');
  for (const n of names) {
    const re = new RegExp(`declare\\s+class\\s+${n}\\b`);
    if (re.test(text)) leaks.push(`${relative(OUT, outPath)} still declares ${n}`);
  }
}
if (leaks.length > 0) {
  log(`WARNING: ${leaks.length} possible leak(s):`);
  for (const l of leaks) log(`  - ${l}`);
} else {
  log('leak check passed: no registered impl class survives in its declaring file');
}
