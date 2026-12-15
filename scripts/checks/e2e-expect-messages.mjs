#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { parseSync } from 'oxc-parser';

const ROOT = resolve(import.meta.dirname, '../..');
const SCENARIOS = 'tests/e2e/scenarios';
const CHINESE = /\p{Script=Han}/u;

function isExpect(node) {
  return node?.type === 'Identifier' && node.name === 'expect';
}

function expectKind(callee) {
  if (isExpect(callee)) return 'expect';
  if (callee?.type !== 'MemberExpression' || callee.computed || !isExpect(callee.object)) return undefined;
  const name = callee.property?.name;
  return name === 'soft' || name === 'poll' ? `expect.${name}` : undefined;
}

function textOf(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('');
  return undefined;
}

function pollMessage(options) {
  if (options?.type !== 'ObjectExpression') return undefined;
  const message = options.properties.find((property) => property.type === 'Property' && !property.computed && (property.key.name ?? property.key.value) === 'message');
  return message === undefined ? undefined : message.value;
}

function problemOf(kind, call) {
  const message = kind === 'expect.poll' ? pollMessage(call.arguments[1]) : call.arguments[1];
  const where = kind === 'expect.poll' ? 'a message option' : 'a second argument';
  if (message === undefined) return `${kind}() has no description; give it ${where} in Chinese that says what the user-visible result is`;
  const text = textOf(message);
  if (text === undefined) return `${kind}() takes its description as a string literal, so a reader sees it without running the scenario`;
  if (!CHINESE.test(text)) return `${kind}() describes the check in Chinese, like the rest of the report, got ${JSON.stringify(text)}`;
  return undefined;
}

function lineOf(text, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) if (text.charCodeAt(index) === 10) line += 1;
  return line;
}

function visit(node, onCall) {
  if (Array.isArray(node)) {
    for (const child of node) visit(child, onCall);
    return;
  }
  if (node === null || typeof node !== 'object') return;
  if (node.type === 'CallExpression') onCall(node);
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'type' && value !== null && typeof value === 'object') visit(value, onCall);
  }
}

export function expectProblems(file, text) {
  const { program, errors } = parseSync(file, text);
  if (errors.length > 0) return [`${file}: cannot parse: ${errors[0].message}`];
  const problems = [];
  visit(program, (call) => {
    const kind = expectKind(call.callee);
    if (kind === undefined) return;
    const problem = problemOf(kind, call);
    if (problem !== undefined) problems.push(`${file}:${lineOf(text, call.start)}: ${problem}`);
  });
  return problems;
}

function scenarioFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return scenarioFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

export function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ e2e-expect-messages: unsupported arguments ${args.join(' ')}\n`);
    return 2;
  }
  const files = scenarioFiles(join(ROOT, SCENARIOS)).toSorted();
  const problems = files.flatMap((path) => expectProblems(relative(ROOT, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')));
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ e2e-expect-messages: ${problems.length} assertion(s) in the E2E scenarios without a Chinese description`,
        '  Why: the description becomes the title of the step in the run record and the report, and the first line of the error when it fails; without it a reader sees only the matcher name, like Expect "toHaveLength", and has to open the code to learn what broke.',
        '  What to do: write what the user-visible result is, like expect(model.requests(\'main\'), \'重启后没有重发：主通道只有一个请求\').toHaveLength(1), not how the code checks it. For expect.poll, put it in the options: expect.poll(read, { message: \'…\' }).',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n') + '\n',
    );
    return 1;
  }
  process.stdout.write(`✓ e2e-expect-messages: every assertion in ${files.length} scenario files has a Chinese description\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
