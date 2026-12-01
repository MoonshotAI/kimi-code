import { describe, expect, it } from 'bun:test';

import { BashParserService } from '#/app/bashParser/bashParserService';

import {
  analyzeTowerBashCommand,
  TOWER_BASH_GUARD_PARSE_OPTIONS,
} from '../../../src/features/tower/bashGuard';

const parser = new BashParserService();
const mainCheckout = '/repo';

function analyze(command: string, cwd = '/repo'): string | undefined {
  return analyzeTowerBashCommand({ command, cwd, mainCheckout }, (source) =>
    parser.parse(source, TOWER_BASH_GUARD_PARSE_OPTIONS),
  );
}

function nestedShells(payload: string, levels: number): string {
  let command = payload;
  for (let i = 0; i < levels; i += 1) command = `sh -c ${JSON.stringify(command)}`;
  return command;
}

describe('tower bash guard', () => {
  it('vetoes a plain rm on the comms directory', () => {
    expect(analyze('rm -rf .tower/comms')).toContain('.tower/comms');
  });

  it('allows an unrelated rm', () => {
    expect(analyze('rm -rf build')).toBeUndefined();
  });

  it('analyzes a -c payload', () => {
    expect(analyze(`bash -c 'rm -rf .tower/comms'`)).toContain('.tower/comms');
  });

  it('vetoes a payload behind an unrecognized long option', () => {
    expect(analyze(`bash --rcfile /tmp/rc -c 'rm -rf .tower/comms'`)).toBeDefined();
  });

  it('vetoes a payload behind a short option that takes a value', () => {
    expect(analyze(`bash -o pipefail -c 'rm -rf .tower/comms'`)).toBeDefined();
  });

  it('vetoes an env split string', () => {
    expect(analyze(`env -S 'rm -rf .tower/comms'`)).toBeDefined();
  });

  it('vetoes an env long split string', () => {
    expect(analyze(`env --split-string 'rm -rf .tower/comms'`)).toBeDefined();
  });

  it('vetoes nesting past the parse depth limit', () => {
    expect(analyze(nestedShells('rm -rf .tower/comms', 5))).toBeDefined();
  });

  it('still analyzes nesting under the depth limit', () => {
    expect(analyze(nestedShells('rm -rf .tower/comms', 2))).toContain('.tower/comms');
  });

  it('does not veto an unrecognized option without a later -c', () => {
    expect(analyze('bash --version && rm -rf build')).toBeUndefined();
  });
});
