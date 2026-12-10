#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/ui-colors.mjs';
const UI_ROOTS = [
  'packages/app-ui/src/',
  'packages/app-components/src/',
  'packages/app-client/src/',
  'packages/app-composer/src/',
  'packages/app-markdown/src/',
  'apps/desktop/src/renderer/',
];
const UI_FILE = /\.(?:vue|css|tsx?|svg)$/;
const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__|fixtures|__snapshots__)\/|\.(?:test|spec)\./;
const SUPPRESS = /\bui-colors-disable-next-line(?:\s+(\S.*?))?\s*(?:\*\/|-->)?\s*$/;

export const EXCLUDED_PATHS = new Map([
  ['apps/desktop/src/renderer/components/terminal/', 'xterm ANSI 16-color fallback palette renders terminal output, not app chrome'],
  ['packages/app-components/src/settings/TerminalFontPreview.vue', 'preview renders a mock terminal ANSI palette'],
  ['apps/desktop/src/renderer/screenshot/', 'screenshot annotation palette draws user-chosen marker colors onto captured images'],
  ['apps/desktop/src/renderer/onboarding/BrandLogo.vue', 'Kimi and Canary brand mark SVG gradients'],
  ['apps/desktop/src/renderer/components/Sidebar.vue', 'inline Kimi brand mark SVG'],
  ['packages/app-components/src/KimiMascot.vue', 'Kimi mascot brand SVG'],
  ['packages/app-components/src/KimiMascotPeek.vue', 'Kimi mascot brand SVG'],
  ['packages/app-components/src/KimiCodeWordmark.vue', 'Kimi Code wordmark SVG'],
  ['packages/app-components/src/settings/ProviderBrandIcon.vue', 'third-party model provider brand icons'],
  ['packages/app-components/src/settings/WebBridgeGuideDialog.vue', 'third-party browser brand icons'],
  ['packages/app-components/src/settings/FontUiPreview.vue', 'macOS window traffic-light chrome mockup in the font preview'],
]);

const NEON_HEX = new Map([
  ['ff0000', 'red'],
  ['00ff00', 'green'],
  ['0000ff', 'blue'],
  ['ffff00', 'yellow'],
  ['00ffff', 'cyan'],
  ['ff00ff', 'magenta'],
  ['ff3849', 'red'],
  ['ff4756', 'red'],
  ['ff3b30', 'red'],
  ['ef4444', 'red'],
  ['f87171', 'red'],
  ['16c456', 'green'],
  ['22c55e', 'green'],
  ['4ade80', 'green'],
  ['10b981', 'green'],
  ['34d399', 'green'],
  ['eab308', 'yellow'],
  ['facc15', 'yellow'],
  ['fde047', 'yellow'],
  ['3b82f6', 'blue'],
  ['60a5fa', 'blue'],
  ['0ea5e9', 'blue'],
  ['38bdf8', 'blue'],
  ['ff9f0a', 'orange'],
  ['f97316', 'orange'],
]);

const HEX_COLOR = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-z])/gi;
const RGB_COLOR = /\brgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0(?:\.\d+)?|\.\d+|1(?:\.0+)?))?\s*\)/gi;
const TAILWIND_PRIMARY = /\b((?:text|bg|border|ring|fill|stroke|from|via|to)-(?:red|green|blue|yellow|emerald|lime|amber|orange|sky|cyan)-(?:300|400|500))\b/g;
const NAMED_PRIMARY = /\b(?:color|background(?:-color)?|border(?:-[a-z]+-color)?|fill|stroke)\s*:\s*(red|yellow|blue|lime|fuchsia|magenta|aqua|cyan)\b/gi;
const SVG_PRIMARY = /\b(?:fill|stroke)\s*=\s*['"](red|yellow|blue|lime|fuchsia|magenta|aqua|cyan)['"]/gi;

function expandHex(raw) {
  const lower = raw.toLowerCase();
  if (lower.length === 3 || lower.length === 4) {
    return `${lower[0]}${lower[0]}${lower[1]}${lower[1]}${lower[2]}${lower[2]}`;
  }
  return lower.slice(0, 6);
}

export function isCheckedFile(file) {
  return (
    UI_FILE.test(file) &&
    UI_ROOTS.some((root) => file.startsWith(root)) &&
    !TEST_FILE.test(file) &&
    ![...EXCLUDED_PATHS.keys()].some((excluded) => file.startsWith(excluded))
  );
}

function matchesInLine(line) {
  const found = [];
  for (const match of line.matchAll(HEX_COLOR)) {
    const hue = NEON_HEX.get(expandHex(match[1]));
    if (hue !== undefined) found.push({ index: match.index, value: match[0], replacement: semanticHint(hue) });
  }
  for (const match of line.matchAll(RGB_COLOR)) {
    const [, r, g, b, alpha] = match;
    if (alpha !== undefined && Number(alpha) < 0.5) continue;
    const hex = [r, g, b].map((part) => Math.min(255, Number(part)).toString(16).padStart(2, '0')).join('');
    const hue = NEON_HEX.get(hex);
    if (hue !== undefined) found.push({ index: match.index, value: match[0], replacement: semanticHint(hue) });
  }
  for (const match of line.matchAll(TAILWIND_PRIMARY)) {
    const hue = match[1].split('-')[1];
    found.push({ index: match.index, value: match[0], replacement: semanticHint(hue) });
  }
  for (const match of line.matchAll(NAMED_PRIMARY)) {
    found.push({ index: match.index, value: match[1], replacement: semanticHint(match[1].toLowerCase()) });
  }
  for (const match of line.matchAll(SVG_PRIMARY)) {
    found.push({ index: match.index, value: match[1], replacement: semanticHint(match[1].toLowerCase()) });
  }
  return found.toSorted((a, b) => a.index - b.index);
}

function semanticHint(hue) {
  if (hue === 'green') return 'var(--color-success)';
  if (hue === 'yellow' || hue === 'orange' || hue === 'amber') return 'var(--color-warning)';
  if (hue === 'blue' || hue === 'sky') return 'var(--color-accent)';
  if (hue === 'cyan') return 'var(--color-info)';
  return 'var(--color-danger)';
}

export function colorFindings(text) {
  const lines = text.split('\n');
  const found = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const previous = index > 0 ? lines[index - 1].trim() : '';
    const suppressed = SUPPRESS.test(previous) || (line.includes('ui-colors-disable-next-line') && SUPPRESS.test(line));
    if (suppressed) continue;
    for (const match of matchesInLine(line)) {
      found.push({ line: index + 1, source: line.trim(), value: match.value, replacement: match.replacement });
    }
  }
  return found;
}

export function findColorViolations(files) {
  return files
    .filter(({ file }) => isCheckedFile(file))
    .flatMap(({ file, text }) => colorFindings(text).map((finding) => ({ file, ...finding })));
}

export function formatReport(found) {
  if (found.length === 0) return [];
  return [
    `✗ ui-colors: ${found.length} fluorescent primary ${found.length === 1 ? 'color' : 'colors'} in UI sources`,
    ...found.map((item) => `  ${item.file}:${item.line}  ${item.source}  (use ${item.replacement} instead of ${item.value})`),
    '  Why: UI chrome uses the semantic status ramp (--color-danger, --color-warning, --color-accent / --color-info, --color-success), which is tuned for legibility in both light and dark themes. Raw neon red, yellow, blue and green bypass that ramp.',
    '  What to do:',
    '    - Red / deleted / error: var(--color-danger) (soft fill --color-danger-soft, border --color-danger-bd)',
    '    - Yellow / warning / attention: var(--color-warning) (soft fill --color-warning-soft, border --color-warning-bd)',
    '    - Blue / accent / info: var(--color-accent) or var(--color-info) (soft fill --color-accent-soft, border --color-accent-bd)',
    '    - Green / added / success: var(--color-success) (soft fill --color-success-soft, border --color-success-bd)',
    '    - For a deliberate one-off in CSS, Vue or SVG, put /* ui-colors-disable-next-line <reason> */ on the line above.',
    `    - Terminal ANSI themes, syntax themes, brand marks and screenshot annotation palettes belong in EXCLUDED_PATHS in ${CHECK_FILE}, with a reason (JS/TS files cannot carry disable comments because scripts/check-comments.mjs forbids them).`,
  ];
}

export function selectFiles(root, args, listTracked = (keep) => trackedFiles(root, keep), fileExists = (file) => existsSync(join(root, file))) {
  const flags = args.filter((arg) => arg.startsWith('-'));
  if (flags.length > 0) return { error: `unsupported arguments ${flags.join(' ')}` };
  if (args.length === 0) return { files: listTracked(isCheckedFile) };
  return {
    files: args
      .map((arg) => relative(root, resolve(root, arg)).replaceAll('\\', '/'))
      .filter((file) => !file.startsWith('..') && isCheckedFile(file) && fileExists(file)),
  };
}

export function main(args, listTracked, fileExists) {
  const selected = selectFiles(ROOT, args, listTracked, fileExists);
  if (selected.error !== undefined) {
    process.stderr.write(`✗ ui-colors: ${selected.error}. Run \`pnpm lint\` or pass staged files from lint-staged.\n`);
    return 2;
  }
  const files = selected.files.map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }));
  const report = formatReport(findColorViolations(files));
  if (report.length > 0) {
    process.stderr.write(`${report.join('\n')}\n`);
    return 1;
  }
  process.stdout.write(`✓ ui-colors: no fluorescent primary colors in ${files.length} UI source files\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
