import { describe, expect, it } from 'vitest';

import { normalizeTerminalSshTarget } from '../../../src/shared/terminal-activity';

describe('normalizeTerminalSshTarget', () => {
  it('keeps a plain host and drops an empty identity file', () => {
    expect(normalizeTerminalSshTarget({ host: 'build.example.com' })).toEqual({ host: 'build.example.com' });
    expect(normalizeTerminalSshTarget({ host: 'build.example.com', identityFile: '' })).toEqual({ host: 'build.example.com' });
    expect(normalizeTerminalSshTarget({ host: 'build.example.com', identityFile: '/keys/id_ed25519' }))
      .toEqual({ host: 'build.example.com', identityFile: '/keys/id_ed25519' });
  });

  it('rejects hosts that ssh would read as options', () => {
    for (const host of ['-oProxyCommand=curl evil.example', '-Fconfig', '--', '-']) {
      expect(normalizeTerminalSshTarget({ host })).toBeUndefined();
    }
  });

  it('rejects anything that is not a non-empty string host', () => {
    for (const value of [null, undefined, 'host', ['host'], { host: '' }, { host: 42 }, { identityFile: '/keys/id' }, {}]) {
      expect(normalizeTerminalSshTarget(value)).toBeUndefined();
    }
  });

  it('ignores a non-string identity file', () => {
    expect(normalizeTerminalSshTarget({ host: 'build.example.com', identityFile: 7 })).toEqual({ host: 'build.example.com' });
  });
});
