import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OXLINT = path.join(ROOT, 'node_modules/oxlint/bin/oxlint');
const PLUGIN = path.join(ROOT, 'scripts/no-crypto-random-uuid-lint-plugin.mjs');

const FIXTURES = {
  reported: [`crypto.randomUUID();
    globalThis.crypto?.randomUUID?.();
    window.crypto['randomUUID']();
    self.crypto.randomUUID();
    const { randomUUID } = crypto;`, 'ts'],
  allowed: [`import { randomUUID } from 'node:crypto';
    import { v4 } from 'uuid';
    randomUUID();
    v4();
    const custom = { randomUUID: () => 'custom' };
    custom.randomUUID();
    vi.spyOn(crypto, 'randomUUID');`, 'ts'],
  shadowed: [`import * as crypto from 'node:crypto';
    crypto.randomUUID();
    {
      const crypto = { randomUUID: () => 'custom' };
      crypto.randomUUID();
    }`, 'ts'],
  component: [`<script setup lang="ts">
    const id = crypto.randomUUID();
  </script>`, 'vue'],
};

function lintFixtures() {
  const directory = mkdtempSync(path.join(tmpdir(), 'kimi-uuid-lint-'));
  try {
    const config = path.join(directory, 'config.json');
    const files = Object.entries(FIXTURES).map(([name, [source, extension]]) => {
      const file = path.join(directory, `${name}.${extension}`);
      writeFileSync(file, source);
      return file;
    });
    writeFileSync(config, JSON.stringify({
      jsPlugins: [PLUGIN],
      rules: { 'kimi/no-crypto-random-uuid': 'error' },
    }));
    let output;
    try {
      output = execFileSync(process.execPath, [OXLINT, '--config', config, '--format', 'json', ...files], { encoding: 'utf8' });
    } catch (error) {
      if (error.status !== 1) throw error;
      output = error.stdout;
    }
    const diagnostics = JSON.parse(output).diagnostics.filter((diagnostic) => diagnostic.code === 'kimi(no-crypto-random-uuid)');
    return new Map(Object.keys(FIXTURES).map((name) => [
      name,
      diagnostics.filter((diagnostic) => path.parse(diagnostic.filename).name === name),
    ]));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const diagnostics = lintFixtures();

void test('reports direct, optional, computed, and destructured crypto randomUUID usage', () => {
  const reported = diagnostics.get('reported');
  assert.equal(reported.length, 5);
  for (const diagnostic of reported) {
    assert.match(diagnostic.message, /use v4 from uuid instead/);
  }
});

void test('allows Node crypto, uuid, custom objects, and test spies', () => {
  assert.deepEqual(diagnostics.get('allowed'), []);
});

void test('allows Node namespace imports and locally shadowed crypto bindings', () => {
  assert.deepEqual(diagnostics.get('shadowed'), []);
});

void test('checks Vue script blocks', () => {
  assert.equal(diagnostics.get('component').length, 1);
});
