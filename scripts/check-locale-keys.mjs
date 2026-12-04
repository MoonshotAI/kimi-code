/**
 * CI check: verify en/zh locale key consistency across all apps.
 *
 * For each locale source, collects all leaf keys from the English and Chinese
 * message trees and reports any keys that exist in one but not the other.
 *
 * Usage: bun scripts/check-locale-keys.mjs
 * Exit code: 0 if all keys match, 1 if any mismatch is found.
 */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const ROOT = resolve(__dirname, '..');

// ── Locale source definitions ────────────────────────────────────────────────

const LOCALE_SOURCES = [
  {
    name: 'i18n (main)',
    en: 'packages/i18n/src/locales/en.ts',
    zh: 'packages/i18n/src/locales/zh.ts',
  },
  {
    name: 'app-i18n',
    en: 'packages/app-i18n/src/locales/en.ts',
    zh: 'packages/app-i18n/src/locales/zh.ts',
  },
  {
    name: 'kimi-code',
    en: 'apps/kimi-code/src/i18n/locales/en.ts',
    zh: 'apps/kimi-code/src/i18n/locales/zh.ts',
  },
  {
    name: 'vis-web',
    en: 'apps/vis/web/src/i18n/locales/en.ts',
    zh: 'apps/vis/web/src/i18n/locales/zh.ts',
  },
  {
    name: 'vscode-webview',
    en: 'apps/vscode/webview-ui/src/i18n/locales/en.ts',
    zh: 'apps/vscode/webview-ui/src/i18n/locales/zh.ts',
  },
];

// ── Key collection ───────────────────────────────────────────────────────────

function collectLeafKeys(obj, prefix = '') {
  const keys = [];
  if (obj === null || typeof obj !== 'object') return keys;
  for (const key of Object.keys(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const value = obj[key];
    if (value !== null && typeof value === 'object') {
      keys.push(...collectLeafKeys(value, fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys.toSorted((a, b) => a.localeCompare(b));
}

// ── Dynamic locale loader ────────────────────────────────────────────────────

async function loadModule(p) {
  const fullPath = resolve(ROOT, p);
  const fileUrl = pathToFileURL(fullPath).href;
  try {
    const mod = await import(fileUrl);
    return mod.default || mod;
  } catch (error) {
    // The file does not load at all, so there is nothing to retry.
    throw new Error(`Cannot load ${p}: ${error.message}`);
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

let hasErrors = false;

for (const source of LOCALE_SOURCES) {
  try {
    let enData, zhData;

    if (source.extract) {
      // Single-file locale module for sources that export their messages from
      // one file instead of separate en/zh modules.
      const mod = await loadModule(source.src);
      const m = mod.default || mod;
      if (m.messages) {
        enData = m.messages.en;
        zhData = m.messages.zh;
      } else if (m.en && m.zh) {
        enData = m.en;
        zhData = m.zh;
      } else {
        throw new Error('Cannot extract en/zh from module');
      }
    } else {
      enData = await loadModule(source.en);
      zhData = await loadModule(source.zh);
    }

    const enKeys = new Set(collectLeafKeys(enData));
    const zhKeys = new Set(collectLeafKeys(zhData));

    const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k));
    const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k));

    if (missingInZh.length === 0 && missingInEn.length === 0) {
      console.log(`✓ ${source.name}: ${enKeys.size} keys match`);
    } else {
      hasErrors = true;
      console.error(`✗ ${source.name}: key mismatch`);
      if (missingInZh.length > 0) {
        console.error(`  Missing in zh (${missingInZh.length}):`);
        for (const k of missingInZh.slice(0, 20)) {
          console.error(`    - ${String(k)}`);
        }
        if (missingInZh.length > 20) {
          console.error(`    ... and ${missingInZh.length - 20} more`);
        }
      }
      if (missingInEn.length > 0) {
        console.error(`  Missing in en (${missingInEn.length}):`);
        for (const k of missingInEn.slice(0, 20)) {
          console.error(`    - ${String(k)}`);
        }
        if (missingInEn.length > 20) {
          console.error(`    ... and ${missingInEn.length - 20} more`);
        }
      }
    }
  } catch (error) {
    hasErrors = true;
    console.error(`✗ ${source.name}: ${error.message}`);
  }
}

console.log('');
if (hasErrors) {
  console.error('❌ Locale key check failed — fix the mismatches above.');
  process.exit(1);
} else {
  console.log('✅ All locale keys are consistent.');
  process.exit(0);
}
