#!/usr/bin/env bun
/**
 * CI check: validate vue-i18n message syntax in `packages/app-i18n`.
 *
 * The engine-side `{{name}}` checker does not understand vue-i18n messages:
 * app-i18n uses `{name}` interpolation and `|` plural separators. A literal
 * `|` therefore disappears into the plural machinery (the `/plan` help text
 * rendered as "off"), and a malformed `{name}` reaches the user verbatim.
 *
 * Escaped literal pipes (`{'|'}`) are allowed and are unescaped for validation.
 *
 * Usage: bun scripts/check-app-i18n-message-syntax.mjs
 * Exit code: 0 when both trees are well-formed, 1 otherwise.
 */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const LOCALES = [
  { name: 'en', path: 'packages/app-i18n/src/locales/en.ts' },
  { name: 'zh', path: 'packages/app-i18n/src/locales/zh.ts' },
];

const ESCAPED_LITERAL_RE = /\{'[^']*'\}/g;
const PLACEHOLDER_RE = /\{([a-zA-Z_]\w*)\}/g;
const PLURAL_COUNT_RE = /\{(?:count|n|num|total)\}/;

function flatten(obj, prefix = '', out = new Map()) {
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object') {
      flatten(value, fullKey, out);
    } else if (typeof value === 'string') {
      out.set(fullKey, value);
    }
  }
  return out;
}

async function loadLocale(path) {
  const mod = await import(pathToFileURL(resolve(ROOT, path)).href);
  return flatten(mod.default ?? mod);
}

function placeholders(value) {
  const withoutEscapes = value.replace(ESCAPED_LITERAL_RE, '');
  return [...new Set([...withoutEscapes.matchAll(PLACEHOLDER_RE)].map((match) => match[1]))].toSorted(
    (a, b) => a.localeCompare(b),
  );
}

const trees = new Map();
for (const locale of LOCALES) {
  trees.set(locale.name, await loadLocale(locale.path));
}

const issues = [];

for (const locale of LOCALES) {
  const tree = trees.get(locale.name);
  for (const [key, value] of tree) {
    const withoutEscapes = value.replace(ESCAPED_LITERAL_RE, '');
    const withoutPlaceholders = withoutEscapes.replace(PLACEHOLDER_RE, '');

    if (/[{}]/.test(withoutPlaceholders)) {
      issues.push({
        locale: locale.name,
        key,
        kind: 'malformed-brace',
        detail: `unexpected brace outside a placeholder: ${JSON.stringify(value)}`,
      });
    }

    if (withoutEscapes.includes('|') && !PLURAL_COUNT_RE.test(value)) {
      issues.push({
        locale: locale.name,
        key,
        kind: 'raw-pipe',
        detail: `vue-i18n reads | as a plural separator; escape it as {'|'}: ${JSON.stringify(value)}`,
      });
    }
  }
}

const en = trees.get('en');
const zh = trees.get('zh');
for (const key of [...new Set([...en.keys(), ...zh.keys()])].toSorted((a, b) => a.localeCompare(b))) {
  const enValue = en.get(key);
  const zhValue = zh.get(key);
  if (enValue === undefined || zhValue === undefined) continue;

  const enPlaceholders = placeholders(enValue);
  const zhPlaceholders = placeholders(zhValue);
  if (JSON.stringify(enPlaceholders) !== JSON.stringify(zhPlaceholders)) {
    issues.push({
      locale: 'en/zh',
      key,
      kind: 'placeholder-mismatch',
      detail: `en {${enPlaceholders.join('}, {')}} vs zh {${zhPlaceholders.join('}, {')}}`,
    });
  }
}

const totalKeys = new Set([...en.keys(), ...zh.keys()]).size;
if (issues.length === 0) {
  process.stdout.write(
    `✓ app-i18n message syntax: ${en.size} en + ${zh.size} zh keys (${totalKeys} unique)\n`,
  );
  process.exit(0);
}

process.stderr.write(`✗ Found ${issues.length} app-i18n message issue(s):\n\n`);
for (const issue of issues) {
  process.stderr.write(`  [${issue.locale}] ${issue.key} (${issue.kind})\n    ${issue.detail}\n`);
}
process.stderr.write(
  "\nEscape literal pipes as {'|'} and keep {name} placeholders in sync across en/zh.\n",
);
process.exit(1);
