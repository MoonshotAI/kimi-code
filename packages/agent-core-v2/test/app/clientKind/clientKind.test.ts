import { beforeEach, describe, expect, it } from 'vitest';

import { ScopeActivation, _clearScopedRegistryForTests, registerScopedService } from '#/_base/di/scope';
import { createScopedTestHost } from '#/_base/di/test';
import { LifecycleScope } from '#/app/scopes';
import { bootstrapSeed, IBootstrapService } from '#/app/bootstrap/bootstrap';
import { BootstrapService } from '#/app/bootstrap/bootstrapService';
import {
  initialVisibility,
  parseClientKind,
  parseVisibility,
  type ClientKind,
} from '#/app/clientKind/clientKind';

describe('initialVisibility', () => {
  it('leaves visibility unrestricted when no client kind is declared', () => {
    expect(initialVisibility(undefined)).toBeUndefined();
  });

  it('leaves visibility unrestricted for desktop', () => {
    expect(initialVisibility('desktop')).toBeUndefined();
  });

  it.each(['cli', 'vscode', 'acp'] as const)('restricts %s to non-desktop clients', (clientKind) => {
    expect(initialVisibility(clientKind)).toEqual(['cli', 'vscode', 'acp']);
  });
});

describe('parseClientKind / parseVisibility', () => {
  it('accepts only known client kinds', () => {
    expect(parseClientKind('cli')).toBe('cli');
    expect(parseClientKind('acp')).toBe('acp');
    expect(parseClientKind('web')).toBeUndefined();
    expect(parseClientKind(1)).toBeUndefined();
    expect(parseClientKind(undefined)).toBeUndefined();
  });

  it('filters and dedupes visibility entries', () => {
    expect(parseVisibility(['cli', 'desktop', 'cli', 'unknown'])).toEqual(['cli', 'desktop']);
  });

  it('falls back to unrestricted visibility for non-arrays and empty results', () => {
    expect(parseVisibility(undefined)).toBeUndefined();
    expect(parseVisibility('cli')).toBeUndefined();
    expect(parseVisibility([])).toBeUndefined();
    expect(parseVisibility(['unknown'])).toBeUndefined();
  });
});

describe('bootstrap clientKind declaration', () => {
  beforeEach(() => {
    _clearScopedRegistryForTests();
    registerScopedService(
      LifecycleScope.App,
      IBootstrapService,
      BootstrapService,
      ScopeActivation.OnScopeCreated,
      'bootstrap',
    );
  });

  function declaredClientKind(platform: string, clientKind?: ClientKind): ClientKind | undefined {
    const host = createScopedTestHost(
      bootstrapSeed({
        homeDir: '/tmp/kimi-home',
        clientIdentity: { productName: 'test', version: '0.0.0', platform },
        args: clientKind === undefined ? {} : { clientKind },
      }),
    );
    try {
      return host.app.accessor.get(IBootstrapService).clientKind;
    } finally {
      host.dispose();
    }
  }

  it('does not infer clientKind from clientIdentity.platform', () => {
    for (const platform of ['kimi_code_cli', 'kimi_code_vscode', 'kimi_code_desktop']) {
      expect(declaredClientKind(platform)).toBeUndefined();
    }
  });

  it('exposes an explicitly declared clientKind', () => {
    expect(declaredClientKind('kimi_code_cli', 'acp')).toBe('acp');
    expect(declaredClientKind('kimi_code_cli', 'cli')).toBe('cli');
  });
});
