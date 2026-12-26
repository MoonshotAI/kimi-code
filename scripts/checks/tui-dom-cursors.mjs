#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseSync } from 'oxc-parser';

import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/tui-dom-cursors.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/tui-dom-cursors.json';
const CHECKED_PREFIX = 'apps/kimi-code/src/tui/';
const SOURCE_FILE = /\.tsx?$/;

const BANNED_DOM_INVERSE_PATTERNS = [
  { id: 'style-inverse-prop', pattern: /(?:\?\.|\.)\s*style\s*(?:\?\.|\.)\s*inverse\b/g },
  { id: 'style-inverse-bracket', pattern: /(?:\?\.|\.)\s*style\s*(?:\?\.)?\s*\[\s*['"`]inverse['"`]\s*\]/g },
  { id: 'style-inverse-literal', pattern: /(?:\binverse|\[\s*['"`]inverse['"`]\s*\])\s*:/g },
  { id: 'cell-attr-inverse', pattern: /\bCellAttr\.Inverse\b/g },
];

export const LEGACY_CURSOR_PATTERNS = [
  {
    id: 'cursor-marker',
    what: 'legacy CURSOR_MARKER in render(width)',
    pattern: /\bCURSOR_MARKER\b/g,
  },
  {
    id: 'fake-cursor-marker',
    what: 'legacy FAKE_CURSOR_START / FAKE_CURSOR_END in render(width)',
    pattern: /\bFAKE_CURSOR_(?:START|END)\b/g,
  },
  {
    id: 'chalk-inverse',
    what: 'legacy chalk.inverse(...) cursor painting in render(width)',
    pattern: /\bchalk(?:\.[A-Za-z_$][\w$]*(?:\([^)]*\))?)*\.inverse\(/g,
  },
  {
    id: 'raw-pi-cursor-escape',
    what: 'raw APC _pi:c or _pi:fc cursor escape sequence in render(width)',
    pattern: /(?:\\u001[bB]|\\x1[bB])?_pi:(?:fc|c)(?:\\u0007|\\x07)/g,
  },
  {
    id: 'raw-ansi-inverse',
    what: 'raw ANSI SGR 7m inverse sequence in render(width)',
    pattern: /(?:\\u001[bB]|\\u\{0*1[bB]\}|\\x1[bB])\\?\[7m/g,
  },
];

export function isCheckedFile(file) {
  return (
    file.startsWith(CHECKED_PREFIX) &&
    SOURCE_FILE.test(file) &&
    !file.includes('node_modules/')
  );
}

function blankRanges(text, ranges) {
  let out = text;
  for (const { start, end } of ranges) {
    out = out.slice(0, start) + out.slice(start, end).replace(/[^\n]/g, ' ') + out.slice(end);
  }
  return out;
}

function stripJsComments(file, text, { stripImports = false } = {}) {
  const { comments, program } = parseSync(file, text);
  const ranges = [...comments];
  if (stripImports) {
    for (const node of program.body) {
      if (node.type === 'ImportDeclaration') {
        ranges.push({ start: node.start, end: node.end });
      }
    }
  }
  return blankRanges(text, ranges);
}

function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

export function findBannedDomInverseCursors(files) {
  const hits = [];
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    const clean = stripJsComments(file, text);
    for (const { id, pattern } of BANNED_DOM_INVERSE_PATTERNS) {
      for (const match of clean.matchAll(pattern)) {
        hits.push({
          file,
          id,
          index: match.index,
          line: lineAt(clean, match.index),
          raw: match[0],
        });
      }
    }
  }
  return hits.toSorted((left, right) => left.file.localeCompare(right.file) || left.index - right.index);
}

export function countLegacyCursors(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    const clean = stripJsComments(file, text, { stripImports: true });
    for (const rule of LEGACY_CURSOR_PATTERNS) {
      const found = [...clean.matchAll(rule.pattern)].length;
      if (found === 0) continue;
      counts[rule.id] ??= {};
      counts[rule.id][file] = found;
    }
  }
  return counts;
}

export function formatBannedInverseReport(hits) {
  if (hits.length === 0) return [];
  return [
    `✗ tui-dom-cursors: ${hits.length} hand-drawn DOM inverse cursor style(s) in ${CHECKED_PREFIX}`,
    ...hits.map((hit) => `  ${hit.file}:${hit.line}  matched \`${hit.raw}\` (${hit.id})`),
    '  Why: 在 TuiDomScreen 下业务组件严禁手画反色假光标，必须使用原生 Input 或 TextArea 上报真实硬件光标坐标以驱动系统 IME 候选窗。',
    '  What to do: 移除 .style.inverse 或 { inverse: ... } 样式，改用 @moonshot-ai/pi-tui/dom 的原生 Input 或 TextArea 承载文本与搜索输入。此规则为 0 容忍硬拦截，不允许通过 --update 放行。',
  ];
}

export function formatRatchetReport(changes) {
  return reportChanges(changes, {
    added: (added) => [
      '✗ tui-dom-cursors: new legacy CURSOR_MARKER or fake-cursor usage in TUI components',
      ...added.map(
        (change) =>
          `  ${change.rule} in ${change.file}: ${change.from} → ${change.to} (${LEGACY_CURSOR_PATTERNS.find((pattern) => pattern.id === change.rule)?.what ?? 'legacy cursor marker'})`,
      ),
      '  Why: TuiDomScreen 文本与搜索输入必须使用原生 Input 或 TextArea 上报硬件光标坐标以驱动系统 IME 候选窗；旧宿主 render(width) 遗留的 CURSOR_MARKER / FAKE_CURSOR / chalk.inverse 已按文件冻结，待下线 TuiAltScreen 时只许降不许升直至清零。',
      '  What to do: 改用原生 Input 或 TextArea，不要新增 CURSOR_MARKER、FAKE_CURSOR_START/END、chalk.inverse 或 _pi:c/_pi:fc 转义。',
    ],
    removed: (removed) => [
      `✗ tui-dom-cursors: ${BASELINE_FILE} allows more legacy cursor markers than the code uses`,
      ...removed.map((change) => `  ${change.rule} in ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down so retired legacy cursor markers cannot come back unnoticed.',
      `  What to do: run \`node ${CHECK_FILE} --update\` and commit the lowered baseline.`,
    ],
  });
}

export function runCheck({
  args,
  files,
  root = ROOT,
  checkFile = CHECK_FILE,
  baselineFile = BASELINE_FILE,
  stderr = (msg) => process.stderr.write(msg),
}) {
  const known = new Set(['--update', '--allow-increase']);
  if (args.some((arg) => !known.has(arg)) || (args.includes('--allow-increase') && !args.includes('--update'))) {
    stderr(
      `✗ tui-dom-cursors: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\` or \`node ${checkFile}\`.\n`,
    );
    return 2;
  }

  const banned = findBannedDomInverseCursors(files);
  if (banned.length > 0) {
    stderr(`${formatBannedInverseReport(banned).join('\n')}\n`);
    return 1;
  }

  return runCountCheck({
    name: 'tui-dom-cursors',
    root,
    checkFile,
    baselineFile,
    args,
    measure: () => countLegacyCursors(files),
    formatReport: formatRatchetReport,
    summary: (counts) => {
      const entries = Object.values(counts).flatMap((byFile) => Object.entries(byFile));
      const total = entries.reduce((sum, [, count]) => sum + count, 0);
      return `0 DOM inverse fake cursors; ${total} legacy render(width) cursor markers frozen in ${new Set(entries.map(([file]) => file)).size} files`;
    },
  });
}

export function main(args) {
  const files = trackedFiles(ROOT, isCheckedFile, [CHECKED_PREFIX]).map((file) => ({
    file,
    text: readFileSync(join(ROOT, file), 'utf8'),
  }));
  return runCheck({ args, files });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
