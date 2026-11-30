import { beforeEach, describe, expect, it } from 'vitest';

import { ScopeActivation, _clearScopedRegistryForTests, registerScopedService } from '#/_base/di/scope';
import { createScopedTestHost } from '#/_base/di/test';
import { LifecycleScope } from '#/app/scopes';
import { bootstrapSeed, IBootstrapService } from '#/app/bootstrap/bootstrap';
import { BootstrapService } from '#/app/bootstrap/bootstrapService';
import {
  initialVisibility,
  parseSurface,
  parseVisibility,
  type Surface,
} from '#/app/surface/surface';

describe('initialVisibility', () => {
  it('leaves visibility unrestricted when no surface is declared', () => {
    expect(initialVisibility(undefined)).toBeUndefined();
  });

  it('leaves visibility unrestricted for desktop', () => {
    expect(initialVisibility('desktop')).toBeUndefined();
  });

  it.each(['cli', 'vscode', 'acp'] as const)('restricts %s to non-desktop surfaces', (surface) => {
    expect(initialVisibility(surface)).toEqual(['cli', 'vscode', 'acp']);
  });
});

describe('parseSurface / parseVisibility', () => {
  it('accepts only known surfaces', () => {
    expect(parseSurface('cli')).toBe('cli');
    expect(parseSurface('acp')).toBe('acp');
    expect(parseSurface('web')).toBeUndefined();
    expect(parseSurface(1)).toBeUndefined();
    expect(parseSurface(undefined)).toBeUndefined();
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

describe('bootstrap surface declaration', () => {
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

  function surfaceOf(platform: string, surface?: Surface): Surface | undefined {
    const host = createScopedTestHost(
      bootstrapSeed({
        homeDir: '/tmp/kimi-home',
        clientIdentity: { productName: 'test', version: '0.0.0', platform },
        args: surface === undefined ? {} : { originSurface: surface },
      }),
    );
    try {
      return host.app.accessor.get(IBootstrapService).originSurface;
    } finally {
      host.dispose();
    }
  }

  it('does not infer surface from clientIdentity.platform', () => {
    for (const platform of ['kimi_code_cli', 'kimi_code_vscode', 'kimi_code_desktop']) {
      expect(surfaceOf(platform)).toBeUndefined();
    }
  });

  it('exposes an explicitly declared surface', () => {
    expect(surfaceOf('kimi_code_cli', 'acp')).toBe('acp');
    expect(surfaceOf('kimi_code_cli', 'cli')).toBe('cli');
  });
});
