#!/usr/bin/env bun

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

import ts from 'typescript-legacy';
import { parse as parseSfc } from 'vue/compiler-sfc';

const ROOT = resolve(import.meta.dirname, '../..');
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue']);
const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const BASELINE_PATH = resolve(ROOT, 'scripts/checks/anti-shell-baseline.json');
const MARKER = /\b(?:TODO|FIXME|XXX)\b|placeholder|not implemented|其余逻辑类似|以此类推|省略/iu;
const SUPPRESSION =
  /(?:oxlint|eslint)-disable|@ts-(?:ignore|expect-error|nocheck)|#\s*noqa|istanbul\s+ignore|c8\s+ignore|prettier-ignore/i;

function isSourceFile(file) {
  return (
    SOURCE_EXTENSIONS.has(extname(file)) &&
    !file.endsWith('.d.ts') &&
    !file.endsWith('.generated.ts')
  );
}

function git(args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) return null;
  return result.stdout;
}

function unquotePath(value) {
  if (!value.startsWith('"')) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value.slice(1, -1);
  }
}

export function addedLinesFromDiff(diff) {
  const ranges = new Map();
  let file;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).trim();
      file = raw === '/dev/null' ? undefined : unquotePath(raw.replace(/^b\//, ''));
      continue;
    }
    if (file === undefined) continue;
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match === null) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count === 0) continue;
    const list = ranges.get(file) ?? [];
    list.push([start, start + count - 1]);
    ranges.set(file, list);
  }
  return ranges;
}

function isTestFile(file) {
  return TEST_PATH.test(file.replaceAll('\\', '/'));
}

function lineOf(sourceFile, position) {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}

function isLiteralLike(expression) {
  let value = expression;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value)
  ) {
    value = value.expression;
  }
  if (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)) return true;
  if (ts.isBigIntLiteral(value) || ts.isRegularExpressionLiteral(value)) return true;
  if (
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isIdentifier(value) && value.text === 'undefined') return true;
  if (ts.isArrayLiteralExpression(value)) {
    return value.elements.length === 0 || value.elements.every((element) => isLiteralLike(element));
  }
  if (ts.isObjectLiteralExpression(value)) {
    return (
      value.properties.length === 0 ||
      value.properties.every(
        (property) =>
          ts.isPropertyAssignment(property) &&
          !ts.isComputedPropertyName(property.name) &&
          isLiteralLike(property.initializer),
      )
    );
  }
  return false;
}

function constantReturnOf(body) {
  if (!ts.isBlock(body) || body.statements.length !== 1) return null;
  const statement = body.statements[0];
  if (!ts.isReturnStatement(statement)) return null;
  const expression = statement.expression;
  return expression !== undefined && isLiteralLike(expression) ? statement : null;
}

function parameterNames(node) {
  const names = [];
  for (const parameter of node.parameters) {
    if (!ts.isIdentifier(parameter.name)) return null;
    names.push({ name: parameter.name.text, node: parameter });
  }
  return names;
}

function isReferenceIdentifier(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
  return true;
}

function readIdentifiers(node, names) {
  if (ts.isIdentifier(node) && isReferenceIdentifier(node)) names.add(node.text);
  ts.forEachChild(node, (child) => {
    readIdentifiers(child, names);
  });
}

function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node)
  );
}

function hasParameterProperty(node) {
  const parameterPropertyModifiers = new Set([
    ts.SyntaxKind.PublicKeyword,
    ts.SyntaxKind.PrivateKeyword,
    ts.SyntaxKind.ProtectedKeyword,
    ts.SyntaxKind.ReadonlyKeyword,
  ]);
  return node.parameters.some(
    (parameter) => parameter.modifiers?.some((modifier) => parameterPropertyModifiers.has(modifier.kind)) === true,
  );
}

function assignedNameOf(node) {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isPropertyAssignment(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isPropertyDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isFunctionExpression(node) && node.name !== undefined) return node.name.text;
  return null;
}

function isNamedCallable(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    assignedNameOf(node) !== null
  );
}

export function scanSource(file, text) {
  if (file.endsWith('.vue')) return scanVue(file, text);
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const findings = [];
  const structural = !isTestFile(file);

  const add = (rule, position, message) => {
    findings.push({ rule, line: lineOf(sourceFile, position), message });
  };

  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) {
      continue;
    }
    const comment = scanner.getTokenText();
    const position = scanner.getTokenStart();
    if (SUPPRESSION.test(comment)) {
      add('suppression', position, `suppression directive is not allowed: ${comment.trim()}`);
    } else if (MARKER.test(comment)) {
      add('marker', position, `incomplete-work marker is not allowed: ${comment.trim()}`);
    }
  }

  const visit = (node) => {
    if (structural && isFunctionLike(node)) {
      const body = node.body;
      const parameterPropertyConstructor =
        ts.isConstructorDeclaration(node) && hasParameterProperty(node);
      if (
        body !== undefined &&
        ts.isBlock(body) &&
        body.statements.length === 0 &&
        !parameterPropertyConstructor
      ) {
        add('empty-function', body.getStart(sourceFile), 'function has an empty body');
      }
      for (const parameter of node.parameters) {
        if (ts.isIdentifier(parameter.name) && parameter.name.text.startsWith('_')) {
          add('underscore-param', parameter.getStart(sourceFile), `parameter '${parameter.name.text}' silences an unused-input check`);
        }
      }
      const named = isNamedCallable(node);
      if (named && body !== undefined) {
        const parameters = parameterNames(node);
        const expressionReturn =
          ts.isArrowFunction(node) && !ts.isBlock(body) && isLiteralLike(body) ? body : null;
        const returnsConstant = expressionReturn ?? constantReturnOf(body);
        if (returnsConstant !== null && node.parameters.length > 0) {
          add(
            'constant-return',
            returnsConstant.getStart(sourceFile),
            `function body is a constant return and does not consume its ${node.parameters.length} parameter(s)`,
          );
        }
        if (parameters !== null) {
          const used = new Set();
          readIdentifiers(body, used);
          for (const parameter of parameters) {
            if (parameter.name.startsWith('_') || used.has(parameter.name)) continue;
            add('unused-param', parameter.node.getStart(sourceFile), `parameter '${parameter.name}' is never read`);
          }
        }
      }
    }
    if (structural && ts.isCatchClause(node) && node.block.statements.length === 0) {
      add('empty-catch', node.block.getStart(sourceFile), 'catch block is empty');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return findings.toSorted((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

function scanVue(file, text) {
  const { descriptor } = parseSfc(text, { filename: file });
  const findings = [];
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (block === null || block.content.trim() === '') continue;
    const offset = Math.max(0, (block.loc.start.line ?? 1) - 1);
    for (const finding of scanSource(`${file}?${block.lang ?? 'ts'}`, block.content)) {
      findings.push({ ...finding, line: finding.line + offset });
    }
  }
  return findings.toSorted((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

export function findingKey(finding, text) {
  const line = text.split('\n')[finding.line - 1] ?? '';
  const normalized = line.trim().replaceAll(/\s+/g, ' ');
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 16);
  return `${finding.file}|${finding.rule}|${hash}`;
}

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
    if (!Array.isArray(parsed.keys)) return new Set();
    return new Set(parsed.keys.filter((key) => typeof key === 'string'));
  } catch {
    return new Set();
  }
}

function writeBaseline(keys) {
  writeFileSync(BASELINE_PATH, `${JSON.stringify({ version: 1, keys: keys.toSorted() }, null, 2)}\n`);
}

function collectFile(absolute, files) {
  const stat = statSync(absolute);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-web') continue;
      if (entry.name === '.git' || entry.name === 'coverage' || entry.name === '参考目录') continue;
      collectFile(join(absolute, entry.name), files);
    }
    return;
  }
  if (isSourceFile(absolute)) {
    files.push(relative(ROOT, absolute).split('\\').join('/'));
  }}

function collectFilesFromArgs(args) {
  const files = [];
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    const absolute = resolve(ROOT, arg);
    if (!existsSync(absolute)) continue;
    collectFile(absolute, files);
  }
  return files;
}

function stagedRanges(file) {
  const staged = git(['diff', '--cached', '--name-only', '--', file]);
  if (staged === null || staged.trim() === '') return null;
  const diff = git(['diff', '--cached', '--unified=0', '--no-color', '--diff-filter=ACMRT', '--', file]);
  if (diff === null) return null;
  return addedLinesFromDiff(diff).get(file) ?? [];
}

function changedFiles(base) {
  const resolvedBase = [base, 'origin/main', 'origin/master', 'main', 'master'].find(
    (candidate) => git(['rev-parse', '--verify', '--quiet', candidate]) !== null,
  );
  if (resolvedBase === undefined) {
    throw new Error(`cannot resolve the base branch '${base}'; fetch it or pass an existing ref`);
  }
  const mergeBaseOutput = git(['merge-base', resolvedBase, 'HEAD'])?.trim();
  const mergeBase = mergeBaseOutput === undefined || mergeBaseOutput === '' ? resolvedBase : mergeBaseOutput;
  const diff = git([
    'diff',
    '--unified=0',
    '--no-color',
    '--diff-filter=ACMRT',
    mergeBase,
    '--',
  ]);
  if (diff === null) throw new Error(`git diff against ${mergeBase} failed`);
  const ranges = addedLinesFromDiff(diff);
  const files = new Map();
  for (const [file, lines] of ranges) {
    if (isSourceFile(file)) files.set(file, lines);
  }
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--']) ?? '';
  for (const file of untracked.split('\n')) {
    if (file !== '' && isSourceFile(file)) files.set(file, null);
  }
  return files;
}

function filterByRanges(findings, ranges) {
  if (ranges === null) return findings;
  return findings.filter((finding) =>
    ranges.some(([start, end]) => finding.line >= start && finding.line <= end),
  );
}

function report(findings, fileCount) {
  if (findings.length === 0) {
    process.stdout.write(`✓ anti-shell: ${fileCount} changed file(s), no shell patterns\n`);
    return 0;
  }
  process.stderr.write(`✗ anti-shell: ${findings.length} finding(s) on added lines\n`);
  for (const finding of findings) {
    process.stderr.write(`  ${finding.file}:${finding.line}: [${finding.rule}] ${finding.message}\n`);
  }
  process.stderr.write(
    [
      '  Why: a TODO, a suppression directive, an empty function or a constant return can make an unfinished change look complete.',
      '  What to do: implement the behaviour, remove the marker or suppression, or make the function consume its inputs. Do not silence this check.',
    ].join('\n') + '\n',
  );
  return 1;
}

export function main(args) {
  const changedIndex = args.indexOf('--changed');
  const baseIndex = args.indexOf('--base');
  const write = args.includes('--write-baseline');
  const changed = changedIndex !== -1 || baseIndex !== -1 || write;
  const base =
    changedIndex !== -1
      ? (args[changedIndex + 1] ?? 'origin/main')
      : baseIndex !== -1
        ? (args[baseIndex + 1] ?? 'origin/main')
        : 'origin/main';
  if (!changed && args.includes('--help')) {
    process.stdout.write('usage: anti-shell.mjs [--changed [base]] [--base <ref>] [--write-baseline] [file...]\n');
    return 0;
  }
  const allowedOptions = new Set(['--changed', '--base', '--write-baseline', '--help']);
  const unknown = args.filter((arg) => arg.startsWith('--') && !allowedOptions.has(arg));
  if (unknown.length > 0) {
    process.stderr.write(`✗ anti-shell: unknown option ${unknown.join(' ')}\n`);
    return 2;
  }

  let files;
  try {
    files = changed ? changedFiles(base) : new Map(collectFilesFromArgs(args).map((file) => [file, stagedRanges(file)]));
  } catch (error) {
    process.stderr.write(`✗ anti-shell: ${error.message}\n`);
    return 1;
  }

  const findings = [];
  for (const [file, ranges] of files) {
    const absolute = join(ROOT, file);
    if (!existsSync(absolute)) continue;
    const text = readFileSync(absolute, 'utf8');
    for (const finding of filterByRanges(scanSource(file, text), ranges)) {
      findings.push({ ...finding, file, key: findingKey({ ...finding, file }, text) });
    }
  }

  if (write) {
    writeBaseline(findings.map((finding) => finding.key));
    process.stdout.write(`✓ anti-shell: wrote ${String(findings.length)} baseline key(s) from ${base}\n`);
    return 0;
  }

  if (!changed && files.size === 0) {
    process.stdout.write('✓ anti-shell: no changed source files\n');
    return 0;
  }

  const baseline = changed ? loadBaseline() : new Set();
  return report(findings.filter((finding) => !baseline.has(finding.key)), files.size);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
