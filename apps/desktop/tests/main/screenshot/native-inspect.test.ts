import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseNativeWindowInspection } from '../../../src/main/screenshot/native-inspect';

const windowsDir = fileURLToPath(new URL('../../../native/screenshot-window-list/windows/', import.meta.url));
const mainSource = fs.readFileSync(path.join(windowsDir, 'main.cpp'), 'utf8');

function findCompiler(): string | undefined {
  for (const candidate of ['g++', 'clang++']) {
    const probe = spawnSync(candidate, ['--version'], { windowsHide: true, stdio: 'ignore' });
    if (probe.error === undefined && probe.status === 0) return candidate;
  }
  return undefined;
}

const inputs = [
  'Chrome_WidgetWin_1',
  'a"b',
  'back\\slash',
  'quote"and\\slash',
  'tab\there',
  'carriage\rreturn',
  'control\u0001char',
  'unit\u001fseparator',
];

// Building and running the escaping probe takes seconds, which no per-test
// budget allows, so it happens once while the module loads and the test only
// asserts on the captured output.
const escapingProbe = (() => {
  const compiler = findCompiler();
  if (compiler === undefined) return { compiler, build: undefined, run: undefined };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-json-escape-'));
  const driver = path.join(work, 'driver.cpp');
  const binary = path.join(work, process.platform === 'win32' ? 'driver.exe' : 'driver');
  fs.writeFileSync(driver, [
    '#include <iostream>',
    '#include <string>',
    '#include "json-escape.h"',
    'int main() {',
    '  std::string line;',
    '  while (std::getline(std::cin, line)) std::cout << jsonEscape(line) << "\\n";',
    '  return 0;',
    '}',
    '',
  ].join('\n'));
  const build = spawnSync(compiler, ['-std=c++17', '-I', windowsDir, driver, '-o', binary], { windowsHide: true, encoding: 'utf8' });
  if (build.status !== 0) return { compiler, build, run: undefined };
  const run = spawnSync(binary, [], { windowsHide: true, encoding: 'utf8', input: `${inputs.join('\n')}\n` });
  return { compiler, build, run };
})();

describe('native inspect JSON', () => {
  it('escapes window class names so the emitted JSON always parses', () => {
    expect(escapingProbe.compiler, 'no C++ compiler (g++ or clang++) available to build the escaping probe').toBeDefined();
    const build = escapingProbe.build!;
    expect(build.status, `${build.stdout ?? ''}${build.stderr ?? ''}`).toBe(0);
    const run = escapingProbe.run;
    if (run === undefined) throw new Error('escaping probe did not run');
    expect(run.status, `${run.stdout ?? ''}${run.stderr ?? ''}`).toBe(0);
    const lines = run.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
    expect(lines).toHaveLength(inputs.length);
    for (const [index, line] of lines.entries()) {
      // The unescaped name used to land verbatim in the payload and break JSON.parse.
      expect(JSON.parse(`"${line}"`)).toBe(inputs[index]);
    }
  });

  it('writes the escaped class name into the inspect payload', () => {
    expect(mainSource).toContain('jsonEscape(name)');
    expect(mainSource).not.toContain('\\"topClass\\":\\"" << name');
  });

  it('parses a well-formed inspection', () => {
    const parsed = parseNativeWindowInspection('{"covered":false,"foreground":true,"exStyle":0,"topClass":"a\\"b","style":123}');
    expect(parsed.covered).toBe(false);
    expect(parsed.topClass).toBe('a"b');
  });

  it('rejects a payload that is not valid JSON instead of throwing a raw SyntaxError', () => {
    expect(() => parseNativeWindowInspection('{"covered":true,"topClass":"a"b"}')).toThrow('diagnostics-overlay-inspect-invalid');
    expect(() => parseNativeWindowInspection('')).toThrow('diagnostics-overlay-inspect-invalid');
    expect(() => parseNativeWindowInspection('null')).toThrow('diagnostics-overlay-inspect-invalid');
    expect(() => parseNativeWindowInspection('{"topClass":"x"}')).toThrow('diagnostics-overlay-inspect-invalid');
  });
});
