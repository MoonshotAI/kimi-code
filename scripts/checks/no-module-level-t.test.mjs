import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OXLINT = path.join(ROOT, 'node_modules/oxlint/bin/oxlint');
const PLUGIN = path.join(ROOT, 'scripts/no-module-level-t-lint-plugin.mjs');

function reportedLines(source) {
  const directory = mkdtempSync(path.join(tmpdir(), 'kimi-t-lint-'));
  try {
    const file = path.join(directory, 'fixture.ts');
    const config = path.join(directory, 'config.json');
    writeFileSync(file, source);
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [PLUGIN],
        rules: { 'kimi-tui/no-module-level-t': 'error' },
      }),
    );
    let output;
    try {
      output = execFileSync(
        process.execPath,
        [OXLINT, '--config', config, '--format', 'json', file],
        { encoding: 'utf8' },
      );
    } catch (error) {
      if (error.status !== 1) throw error;
      output = error.stdout;
    }
    const lines = source.split('\n');
    return JSON.parse(output)
      .diagnostics.filter((diagnostic) => diagnostic.code === 'kimi-tui(no-module-level-t)')
      .map((diagnostic) => lines[diagnostic.labels[0].span.line - 1].trim())
      .toSorted();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

void test('reports t() in constants, static fields, and static blocks', () => {
  const reported = reportedLines(`
    import { t } from '#/tui/i18n';
    const LABEL = t(TEXT);
    const LABELS = TEXTS.map(t);
    class Panel {
      static title = t(TEXT);
      static { register(t(TEXT)); }
    }
  `);
  assert.deepEqual(reported, [
    'const LABEL = t(TEXT);',
    'const LABELS = TEXTS.map(t);',
    'static title = t(TEXT);',
    'static { register(t(TEXT)); }',
  ]);
});

void test('follows renamed and relative imports', () => {
  const renamed = reportedLines(`
    import { t as translate } from '#/tui/i18n';
    const LABEL = translate(TEXT);
  `);
  const relative = reportedLines(`
    import { t } from '../../i18n';
    const LABEL = t(TEXT);
  `);
  assert.deepEqual(renamed, ['const LABEL = translate(TEXT);']);
  assert.deepEqual(relative, ['const LABEL = t(TEXT);']);
});

void test('allows t() in functions and instance fields', () => {
  const reported = reportedLines(`
    import { t, type LocalizedText } from '#/tui/i18n';
    const TEXT: LocalizedText = { en: 'Theme', zh: '主题' };
    const options = () => [{ label: t(TEXT) }];
    function show(text = t(TEXT)) { return text; }
    class Panel {
      private label = t(TEXT);
      static titles() { return [TEXT].map(t); }
      get title() { return t(TEXT); }
    }
  `);
  assert.deepEqual(reported, []);
});

void test('ignores any other t', () => {
  const reported = reportedLines(`
    import { t } from 'i18next';
    import { t as text } from '#/tui/i18n';
    t('title');
    {
      const text = (value) => value;
      text('title');
    }
  `);
  assert.deepEqual(reported, []);
});
