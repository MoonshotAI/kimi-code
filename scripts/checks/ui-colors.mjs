#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseSync } from 'oxc-parser';

import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/ui-colors.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/ui-colors.json';

const CHECKED_PREFIXES = [
  'apps/desktop/src/',
  'apps/desktop/tests/',
  'apps/desktop/packages/app-ui/src/',
  'apps/desktop/src/renderer/editor/',
  'apps/desktop/src/renderer/client/',
  'apps/desktop/src/renderer/markdown/',
];
const UNCHECKED_PREFIXES = ['apps/desktop/tests/renderer/features/', 'apps/desktop/tests/renderer/client/', 'apps/desktop/tests/renderer/markdown/', 'apps/desktop/tests/renderer/editor/'];
const CHECKED_FILE = /\.(?:css|vue|tsx?|jsx?|mjs|svg|html)$/;
const TOKEN_SOURCE_FILES = new Set([
  'apps/desktop/packages/app-ui/src/style.css',
  'apps/desktop/packages/app-ui/src/markdown-tokens.css',
]);

export const EXEMPT_FILES = new Map([
  ['apps/desktop/src/renderer/components/terminal/TerminalView.vue', 'xterm ANSI 16-color fallbacks mirror the terminal scheme, not UI status tokens'],
  ['apps/desktop/packages/app-ui/src/lib/terminalTheme.ts', 'terminal ANSI 16-color palette and contrast-adjusted variants'],
  ['apps/desktop/src/renderer/features/settings/TerminalFontPreview.vue', 'terminal settings preview renders ANSI swatches'],
  ['apps/desktop/src/renderer/screenshot/ScreenshotOverlay.vue', 'user-picked annotation brush palette'],
  ['apps/desktop/src/renderer/screenshot/editor.ts', 'contrast-adjusted text variants of the user-picked annotation brush palette'],
  ['apps/desktop/src/renderer/components/onboarding/BrandLogo.vue', 'Kimi brand logo artwork (including canary gradient)'],
  ['apps/desktop/src/renderer/components/Sidebar.vue', 'Kimi brand logo artwork in the sidebar header'],
  ['apps/desktop/src/renderer/features/KimiMascot.vue', 'Kimi mascot illustration'],
  ['apps/desktop/src/renderer/features/KimiMascotPeek.vue', 'Kimi mascot illustration'],
  ['apps/desktop/src/renderer/features/KimiCodeWordmark.vue', 'Kimi Code wordmark artwork'],
  ['apps/desktop/packages/app-ui/src/icons/kimi/kimi.svg', 'Kimi brand mark shown on composer link pills in its original colors'],
  ['apps/desktop/src/renderer/features/settings/ProviderBrandIcon.vue', 'third-party provider brand marks'],
  ['apps/desktop/src/renderer/features/extensions/plugins/WebBridgeGuideDialog.vue', 'Chrome and Edge official browser icons and brand gradient artwork'],
  ['apps/desktop/src/renderer/features/settings/FontUiPreview.vue', 'skeuomorphic macOS traffic-light preview'],
]);

export const BANNED_COLORS = [
  { hex: '#FF3849', replacement: 'var(--color-danger)', patterns: [/#ff3849(?:[0-9a-f]{2})?\b/gi, /rgba?\(\s*255[\s,]+56[\s,]+73(?:[\s,/]+[\d.]+%?)?\s*\)/gi] },
  { hex: '#FF9500', replacement: '#D97706 (or var(--color-orange) for UI)', patterns: [/#ff9500(?:[0-9a-f]{2})?\b/gi, /rgba?\(\s*255[\s,]+149[\s,]+0(?:[\s,/]+[\d.]+%?)?\s*\)/gi] },
  { hex: '#16C456', replacement: 'var(--color-success)', patterns: [/#16c456(?:[0-9a-f]{2})?\b/gi, /rgba?\(\s*22[\s,]+196[\s,]+86(?:[\s,/]+[\d.]+%?)?\s*\)/gi] },
];

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)|lch\([^)]*\)/g;
const TOKEN_REF = /var\(\s*(--color-[\w-]+|--star)\b/g;
const DYNAMIC_TOKEN_REF = /var\(\s*--color-\$\{|\*\s*['"`]var\(--color-['"`]\s*\+/g;
const CUSTOM_PROP_DEF = /(^|[;{]\s*|\s)(--[\w-]+)\s*:\s*([^;{}]+);/g;
const COLOR_PROP_NAME = /(?:color|red|blue|green|yellow|orange|purple|pink|wash|tint|accent|bg|fill|stroke)/i;
const PASSTHROUGH_VALUE = /^(?:var\([^()]+\)|currentColor|transparent|none|inherit|initial|unset)$/i;
const NEUTRAL_KEYWORDS = new Set(['transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'none', 'white', 'black']);

export function isCheckedFile(file) {
  return (
    CHECKED_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    !UNCHECKED_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    CHECKED_FILE.test(file) &&
    !file.includes('node_modules/')
  );
}

function blankRange(text, start, end) {
  return text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);
}

function blankRanges(text, ranges) {
  let out = text;
  for (const { start, end } of ranges.toReversed()) out = blankRange(out, start, end);
  return out;
}

function stripJsComments(file, text) {
  const { comments } = parseSync(file, text);
  return blankRanges(text, comments);
}

function stripCssComments(text) {
  const ranges = [];
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      ranges.push({ start: i, end: stop });
      i = stop - 1;
    }
  }
  return blankRanges(text, ranges);
}

export function stripComments(text, file) {
  if (/\.(?:[cm]?[jt]sx?|mjs)$/.test(file)) return stripJsComments(file, text);
  if (file.endsWith('.css')) return stripCssComments(text);
  if (/\.(?:svg|html)$/.test(file)) {
    const ranges = [...text.matchAll(/<!--[\s\S]*?-->/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
    return blankRanges(text, ranges);
  }
  if (file.endsWith('.vue')) {
    let out = text;
    const mapBlocks = (source, pattern, transform) => {
      const matches = [...source.matchAll(pattern)].map((m) => ({
        start: m.index + m[0].indexOf(m[1]),
        end: m.index + m[0].indexOf(m[1]) + m[1].length,
      }));
      let next = source;
      for (const { start, end } of matches.toReversed()) {
        next = next.slice(0, start) + transform(next.slice(start, end)) + next.slice(end);
      }
      return next;
    };
    out = mapBlocks(out, /<script\b[^>]*>([\s\S]*?)<\/script>/g, (block) => stripJsComments('script.ts', block));
    out = mapBlocks(out, /<style\b[^>]*>([\s\S]*?)<\/style>/g, stripCssComments);
    const htmlRanges = [...out.matchAll(/<!--[\s\S]*?-->/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
    return blankRanges(out, htmlRanges);
  }
  return text;
}

function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

function normalizeHex(raw) {
  let h = raw.slice(1).toLowerCase();
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return null;
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

function isChromaticLiteral(raw) {
  const token = raw.trim().toLowerCase();
  if (NEUTRAL_KEYWORDS.has(token)) return false;
  if (token.startsWith('#')) {
    const rgb = normalizeHex(token);
    return rgb !== null && !(rgb.r === rgb.g && rgb.g === rgb.b);
  }
  const fn = token.match(/^(rgba?|hsla?|oklch|lch)\(([^)]*)\)$/);
  if (!fn) return false;
  if (fn[1] === 'rgba' || fn[1] === 'rgb') {
    const parts = fn[2].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) return false;
    const nums = parts.slice(0, 3).map((p) => parseFloat(p));
    if (nums.some(Number.isNaN)) return false;
    return !(nums[0] === nums[1] && nums[1] === nums[2]);
  }
  if (fn[1] === 'hsl' || fn[1] === 'hsla') {
    const parts = fn[2].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
    return parseFloat(parts[1]) > 0;
  }
  const lightness = parseFloat(fn[2]);
  return !(fn[1] === 'oklch' && parseFloat(fn[2].split(/[\s,]+/)[1]) === 0) && !Number.isNaN(lightness);
}

export function findBannedColors(text, file) {
  const clean = stripComments(text, file);
  const found = [];
  for (const banned of BANNED_COLORS) {
    for (const pattern of banned.patterns) {
      for (const match of clean.matchAll(pattern)) {
        found.push({ index: match.index, line: lineAt(clean, match.index), hex: banned.hex, replacement: banned.replacement, raw: match[0] });
      }
    }
  }
  return found.toSorted((a, b) => a.index - b.index);
}

export function collectDefinedTokens(files) {
  const defined = new Set();
  for (const { file, text } of files) {
    if (!TOKEN_SOURCE_FILES.has(file)) continue;
    for (const match of stripComments(text, file).matchAll(/(--[\w-]+)\s*:/g)) defined.add(match[1]);
  }
  return defined;
}

export function findTokenReferenceViolations(text, file, definedTokens) {
  if (TOKEN_SOURCE_FILES.has(file)) return [];
  const clean = stripComments(text, file);
  const found = [];
  for (const match of clean.matchAll(TOKEN_REF)) {
    if (!definedTokens.has(match[1])) {
      found.push({ kind: 'undefined-token', index: match.index, line: lineAt(clean, match.index), token: match[1] });
    }
  }
  for (const match of clean.matchAll(DYNAMIC_TOKEN_REF)) {
    found.push({ kind: 'dynamic-token', index: match.index, line: lineAt(clean, match.index), token: match[0] });
  }
  return found;
}

export function countSemanticTokenViolations(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file) || TOKEN_SOURCE_FILES.has(file) || EXEMPT_FILES.has(file)) continue;
    const clean = stripComments(text, file);
    const withoutCustomProps = /\.(?:css|vue)$/.test(file) ? clean.replace(/--[\w-]+\s*:\s*[^;{}]+;/g, '') : clean;
    let rawCount = 0;
    for (const match of withoutCustomProps.matchAll(COLOR_LITERAL)) {
      if (isChromaticLiteral(match[0])) rawCount += 1;
    }
    if (rawCount > 0) {
      counts['raw-chromatic-color'] ??= {};
      counts['raw-chromatic-color'][file] = rawCount;
    }
    let privateCount = 0;
    for (const match of clean.matchAll(CUSTOM_PROP_DEF)) {
      const [, , name, value] = match;
      if (!name.startsWith('--') || !COLOR_PROP_NAME.test(name)) continue;
      const trimmed = value.trim();
      if (PASSTHROUGH_VALUE.test(trimmed)) continue;
      if (/^color-mix\([^()]*var\(--color-[^()]+\)[^()]*\)$/i.test(trimmed)) continue;
      if (/^light-dark\(\s*var\([^()]+\)\s*,\s*var\([^()]+\)\s*\)$/i.test(trimmed)) continue;
      privateCount += 1;
    }
    if (privateCount > 0) {
      counts['private-color-token'] ??= {};
      counts['private-color-token'][file] = privateCount;
    }
  }
  return counts;
}

export function formatBannedReport(found) {
  if (found.length === 0) return [];
  return [
    `✗ ui-colors: ${found.length} banned high-saturation ${found.length === 1 ? 'color' : 'colors'} (#FF3849 / #FF9500 / #16C456)`,
    ...found.map((hit) => `  ${hit.file}:${hit.line}  严禁使用 ${hit.hex}（匹配到 ${hit.raw}）→ 建议改用 ${hit.replacement}`),
    '  Why: #FF3849、#FF9500、#16C456 属于团队严禁使用的高饱和色（含 RGB 等价写法与同值透明变体），在亮色界面上过亮且对比度不达标。',
    '  What to do: 改用 apps/desktop/packages/app-ui/src/style.css 中已有的语义变量（--color-danger / --color-success / --color-warning / --color-orange）。如确有特殊场景必须使用，请和 maintainer 联系。',
  ];
}

export function formatTokenRefReport(found) {
  if (found.length === 0) return [];
  return [
    `✗ ui-colors: ${found.length} invalid color token ${found.length === 1 ? 'reference' : 'references'}`,
    ...found.map((hit) => `  ${hit.file}:${hit.line}  ${hit.kind === 'undefined-token' ? `未定义的变量 ${hit.token}` : `禁止动态拼接颜色变量 ${hit.token}`}`),
    '  Why: 未定义的 --color-* 会静默回退为继承色或透明；动态拼接绕过了静态检查，容易拼出不存在的变量。',
    `  What to do: 在 ${[...TOKEN_SOURCE_FILES].join(' 或 ')} 中使用已定义的变量；动态色调请改成显式的 Record<tone, string> 映射表。`,
  ];
}

export function formatRatchetReport(changes) {
  return reportChanges(changes, {
    added: (added) => [
      '✗ ui-colors: new hardcoded chromatic colors or private color tokens',
      ...added.map((change) => `  ${change.rule} in ${change.file}: ${change.from} → ${change.to}`),
      '  Why: 新增颜色应复用 apps/desktop/packages/app-ui/src/style.css 中的语义变量，而不是手写 hex/rgb(a) 或在业务组件里新建私有颜色变量，否则明暗主题与对比度无法统一维护。',
      '  What to do: 改用现有的 --color-* 语义变量（彩色状态按 fg / -soft / -bd 三件套使用）。终端、截图画笔、品牌插画、第三方图标等功能色可登记到 EXEMPT_FILES 并写明原因。',
    ],
    removed: (removed) => [
      `✗ ui-colors: ${BASELINE_FILE} allows more hardcoded colors than the code uses`,
      ...removed.map((change) => `  ${change.rule} in ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down, so a removed hardcoded color cannot come back unnoticed.',
      `  What to do: run \`node ${CHECK_FILE} --update\` and commit the baseline.`,
    ],
  });
}

export function main(args) {
  const files = trackedFiles(ROOT, isCheckedFile).map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }));
  if (args.length > 0 && !(args.length === 1 && args[0] === '--update') && !(args.length === 2 && args.includes('--update') && args.includes('--allow-increase'))) {
    process.stderr.write(`✗ ui-colors: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\` or \`node ${CHECK_FILE}\`.\n`);
    return 2;
  }

  const banned = files.flatMap(({ file, text }) => findBannedColors(text, file).map((hit) => ({ file, ...hit })));
  const definedTokens = collectDefinedTokens(files);
  const refViolations = files.flatMap(({ file, text }) => findTokenReferenceViolations(text, file, definedTokens).map((hit) => ({ file, ...hit })));
  const hardReport = [...formatBannedReport(banned), ...formatTokenRefReport(refViolations)];
  if (hardReport.length > 0) {
    process.stderr.write(`${hardReport.join('\n')}\n`);
    return 1;
  }

  return runCountCheck({
    name: 'ui-colors',
    root: ROOT,
    checkFile: CHECK_FILE,
    baselineFile: BASELINE_FILE,
    args,
    measure: () => countSemanticTokenViolations(files),
    formatReport: formatRatchetReport,
    summary: (counts) => {
      const entries = Object.values(counts).flatMap((byFile) => Object.entries(byFile));
      const total = entries.reduce((sum, [, count]) => sum + count, 0);
      return `0 banned colors, 0 invalid token refs; ${total} legacy hardcoded colors frozen in ${new Set(entries.map(([file]) => file)).size} files`;
    },
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
