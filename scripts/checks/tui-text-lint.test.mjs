import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OXLINT = path.join(ROOT, 'node_modules/oxlint/bin/oxlint');
const PLUGIN = path.join(ROOT, 'scripts/tui-text-lint-plugin.mjs');

function reportedLines(rule, source) {
  const directory = mkdtempSync(path.join(tmpdir(), 'kimi-text-lint-'));
  try {
    const file = path.join(directory, 'fixture.ts');
    const config = path.join(directory, 'config.json');
    writeFileSync(file, source);
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [PLUGIN],
        rules: { [`kimi-tui/${rule}`]: 'error' },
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
      .diagnostics.filter((diagnostic) => diagnostic.code === `kimi-tui(${rule})`)
      .map((diagnostic) => lines[diagnostic.labels[0].span.line - 1].trim())
      .toSorted();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

void test('reports t() in constants, static fields, static blocks, and functions called at once', () => {
  const reported = reportedLines('no-module-level-t', `
    import { t } from '#/tui/i18n';
    const LABEL = t(TEXT);
    const LABELS = TEXTS.map(t);
    const OPTIONS = MODES.map((mode) => ({ value: mode, label: t(MODE_LABEL[mode]) }));
    const TITLE = (() => t(TEXT))();
    class Panel {
      static title = t(TEXT);
      static { register(t(TEXT)); }
    }
  `);
  assert.deepEqual(reported, [
    'const LABEL = t(TEXT);',
    'const LABELS = TEXTS.map(t);',
    'const OPTIONS = MODES.map((mode) => ({ value: mode, label: t(MODE_LABEL[mode]) }));',
    'const TITLE = (() => t(TEXT))();',
    'static title = t(TEXT);',
    'static { register(t(TEXT)); }',
  ]);
});

void test('follows renamed and relative imports', () => {
  const renamed = reportedLines('no-module-level-t', `
    import { t as translate } from '#/tui/i18n';
    const LABEL = translate(TEXT);
  `);
  const relative = reportedLines('no-module-level-t', `
    import { t } from '../../i18n';
    const LABEL = t(TEXT);
  `);
  assert.deepEqual(renamed, ['const LABEL = translate(TEXT);']);
  assert.deepEqual(relative, ['const LABEL = t(TEXT);']);
});

void test('allows t() in functions and instance fields', () => {
  const reported = reportedLines('no-module-level-t', `
    import { t, type LocalizedText } from '#/tui/i18n';
    const TEXT: LocalizedText = { en: 'Theme', zh: '主题' };
    const options = () => [{ label: t(TEXT) }];
    const labels = () => TEXTS.map((text) => t(text));
    onSwitch(() => t(TEXT));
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
  const reported = reportedLines('no-module-level-t', `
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

void test('reports English phrases handed to the screen', () => {
  const reported = reportedLines('no-untranslated-text', `
    host.showStatus('Session deleted.', 'success');
    host.showError(\`Failed to delete session \${id}\`);
    const block = new TextBlock(empty ? 'No sessions yet' : title);
    const option = { value: 'new', label: 'Start new' };
    const mode = { value: 'manual', label: 'Always Ask' };
    const warning = { notice: 'It runs code. ' + 'Install it only if you trust it.' };
    const input = { placeholder: hint ?? \`Search in \${count} sessions\` };
  `);
  assert.deepEqual(reported, [
    "const block = new TextBlock(empty ? 'No sessions yet' : title);",
    'const input = { placeholder: hint ?? `Search in ${count} sessions` };',
    "const mode = { value: 'manual', label: 'Always Ask' };",
    "const option = { value: 'new', label: 'Start new' };",
    "const warning = { notice: 'It runs code. ' + 'Install it only if you trust it.' };",
    'host.showError(`Failed to delete session ${id}`);',
    "host.showStatus('Session deleted.', 'success');",
  ]);
});

void test('allows translated text, names, and text that is not shown', () => {
  const reported = reportedLines('no-untranslated-text', `
    host.showStatus(t({ en: 'Session deleted.', zh: '会话已删除。' }));
    const option = { value: 'new', label: { en: 'Start new', zh: '新建会话' } };
    const servers = { title: 'MCP', text: \`\${name} · \${count}\` };
    const editor = { value: 'code --wait', label: 'VS Code (code --wait)' };
    log.warn('failed to fetch sessions');
    const { title = 'Imported session' } = session;
  `);
  assert.deepEqual(reported, []);
});
