import { describe, expect, it } from 'vitest';

import { ScopeActivation } from '#/_base/di/scope';
import { createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { bootstrapSeed, IBootstrapService } from '#/app/bootstrap/bootstrap';
import { BootstrapService } from '#/app/bootstrap/bootstrapService';
import {
    initialVisibility,
    isVisibleToClient,
    parseClientKind,
    parseVisibility,
    resolveKapClientKind,
    VISIBILITY_NONE_SENTINEL,
    visibilityClientKind,
    visibilityFromMask,
    visibilityMask,
    type ClientKind,
} from '#/app/clientKind/clientKind';
const scopedTestServices: ScopedTestServices = {
  app: (add) => add(IBootstrapService, BootstrapService, ScopeActivation.OnScopeCreated, 'bootstrap'),
};

describe('visibilityClientKind', () => {
  it.each([
    [undefined, undefined],
    ['desktop', 'desktop'],
    ['desktop/rc', 'desktop'],
    ['cli', 'cli'],
    ['cli/web', 'cli'],
    ['cli/rc', 'cli'],
    ['vscode', 'vscode'],
    ['acp', 'acp'],
  ] as const)('maps %s to view %s', (clientKind, expected) => {
    expect(visibilityClientKind(clientKind)).toBe(expected);
  });
});

describe('isVisibleToClient', () => {
  it('treats undefined visibility as visible to every client', () => {
    for (const clientKind of ['cli', 'vscode', 'acp', 'desktop', undefined] as const) {
      expect(isVisibleToClient(undefined, clientKind)).toBe(true);
    }
  });

  it('checks membership against the current client kind', () => {
    const visibility = ['cli', 'vscode', 'acp'] as const;
    expect(isVisibleToClient(visibility, 'cli')).toBe(true);
    expect(isVisibleToClient(visibility, 'vscode')).toBe(true);
    expect(isVisibleToClient(visibility, 'acp')).toBe(true);
    expect(isVisibleToClient(visibility, 'desktop')).toBe(false);
    expect(isVisibleToClient([...visibility, 'desktop'], 'desktop')).toBe(true);
  });

  it('does not filter non-empty visibility when the host declares no client kind, while keeping empty-set hidden', () => {
    expect(isVisibleToClient(['cli'], undefined)).toBe(true);
    for (const clientKind of ['cli', 'vscode', 'acp', 'desktop', undefined] as const) {
      expect(isVisibleToClient([], clientKind)).toBe(false);
    }
  });
});

describe('initialVisibility', () => {
  it('leaves visibility unrestricted when no client kind is declared', () => {
    expect(initialVisibility(undefined)).toBeUndefined();
  });

  it.each(['desktop', 'desktop/rc', 'cli/web', 'cli/rc'] as const)(
    'makes %s sessions visible to desktop and cli',
    (clientKind) => {
      expect(initialVisibility(clientKind)).toEqual(['desktop', 'cli']);
    },
  );

  it.each(['cli', 'vscode', 'acp'] as const)('restricts %s sessions to their own view', (clientKind) => {
    expect(initialVisibility(clientKind)).toEqual([clientKind]);
  });
});

describe('resolveKapClientKind', () => {
  it.each([
    ['desktop', undefined, 'desktop'],
    ['desktop', 'rc', 'desktop/rc'],
    ['cli', undefined, 'cli/web'],
    ['cli', 'rc', 'cli/rc'],
    ['vscode', undefined, 'vscode'],
    ['acp', 'rc', 'acp'],
    [undefined, 'rc', undefined],
  ] as const)('resolves host %s with channel %s to %s', (host, channel, expected) => {
    expect(resolveKapClientKind(host, channel)).toBe(expected);
  });
});

describe('parseClientKind / parseVisibility', () => {
  it('accepts only known client kinds', () => {
    expect(parseClientKind('cli')).toBe('cli');
    expect(parseClientKind('cli/web')).toBe('cli/web');
    expect(parseClientKind('cli/rc')).toBe('cli/rc');
    expect(parseClientKind('desktop/rc')).toBe('desktop/rc');
    expect(parseClientKind('acp')).toBe('acp');
    expect(parseClientKind('web')).toBeUndefined();
    expect(parseClientKind(1)).toBeUndefined();
    expect(parseClientKind(undefined)).toBeUndefined();
  });

  it('filters and dedupes visibility entries to view kinds and encodes empty-set sentinel', () => {
    expect(parseVisibility(['cli', 'desktop', 'cli/web', 'cli/rc', 'cli', 'unknown'])).toEqual(['cli', 'desktop']);
    expect(visibilityFromMask(visibilityMask(undefined))).toBeUndefined();
    expect(visibilityMask([])).toBe(VISIBILITY_NONE_SENTINEL);
    expect(visibilityFromMask(VISIBILITY_NONE_SENTINEL)).toEqual([]);
    expect(visibilityFromMask(visibilityMask([]))).toEqual([]);
    expect(visibilityMask(['cli', 'desktop'])).toBe(3);
    expect(visibilityFromMask(3)).toEqual(['desktop', 'cli']);
    expect(visibilityFromMask(visibilityMask(['acp']))).toEqual(['acp']);
  });

  it('falls back to unrestricted visibility for non-arrays while preserving empty arrays', () => {
    expect(parseVisibility(undefined)).toBeUndefined();
    expect(parseVisibility('cli')).toBeUndefined();
    expect(parseVisibility([])).toEqual([]);
    expect(parseVisibility(['unknown'])).toEqual([]);
  });
});

describe('bootstrap clientKind declaration', () => {
  function declaredClientKind(platform: string, clientKind?: ClientKind): ClientKind | undefined {
    const host = createScopedTestHost(
      bootstrapSeed({
        homeDir: '/tmp/kimi-home',
        clientIdentity: { productName: 'test', version: '0.0.0', platform },
        args: clientKind === undefined ? {} : { clientKind },
      }), scopedTestServices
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
