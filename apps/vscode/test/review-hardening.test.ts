/**
 * Scenario: small host-side hardening fixes found in review.
 * Responsibilities: CSP nonce entropy, the single tsdown alias map, and input-history write serialization.
 * Wiring: real modules; no stubbed collaborators.
 * Run: cd apps/vscode && bun test --isolate test/review-hardening.test.ts
 */

import { describe, expect, it } from 'bun:test';

import { Methods } from '../shared/bridge';
import { provideBaselineContent } from '../src/extension';
import { workspaceHandlers } from '../src/handlers/workspace.handler';
import { getNonce } from '../src/KimiWebviewProvider';

// A non-literal specifier keeps the untyped build plugin out of the type
// program; the config itself is plain data at runtime.
const { default: tsdownConfig } = (await import('../tsdown.config' as string)) as {
  default: { alias?: Record<string, string> };
};

describe('webview CSP nonce', () => {
  it('does not derive the nonce from Math.random', () => {
    const original = Math.random;
    Math.random = () => 0;
    try {
      const nonce = getNonce();
      expect(nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(nonce).not.toBe('A'.repeat(32));
    } finally {
      Math.random = original;
    }
  });

  it('returns a different nonce on every call', () => {
    expect(getNonce()).not.toBe(getNonce());
  });
});

describe('tsdown alias map', () => {
  it('keeps the canvas shim and the workspace aliases in one object', () => {
    const alias = tsdownConfig.alias ?? {};

    expect(Object.keys(alias)).toContain('canvas');
    expect(Object.keys(alias)).toContain('@moonshot-ai/kimi-code-sdk');
    expect(Object.keys(alias)).toContain('@moonshot-ai/kimi-telemetry');
    expect(Object.keys(alias)).toContain('@moonshot-ai/migration-legacy');
    expect(Object.keys(alias)).toContain('@moonshot-ai/kimi-code-oauth');
    expect(Object.keys(alias)).toContain('@moonshot-ai/kimi-code-oauth/provider-credential');
  });
});

function baselineReader(
  baselines: Record<string, string>,
  seen: string[],
): (sessionId: string, relativePath: string) => Promise<string> {
  return (_sessionId, relativePath) => {
    seen.push(relativePath);
    const hit = baselines[relativePath];
    return hit === undefined ? Promise.reject(new Error('no baseline')) : Promise.resolve(hit);
  };
}

describe('baseline content provider', () => {
  const uri = (path: string): { path: string; query: string } => ({
    path,
    query: 'sessionId=session-1',
  });

  it('reads a path that contains a stray percent sign', async () => {
    const seen: string[] = [];
    const content = await provideBaselineContent(
      uri('/shots/50%-done.png'),
      baselineReader({ 'shots/50%-done.png': 'baseline' }, seen),
      () => undefined,
    );

    expect(content).toBe('baseline');
    expect(seen).toEqual(['shots/50%-done.png']);
  });

  it('never percent-decodes the path into another file', async () => {
    const seen: string[] = [];
    const logged: unknown[] = [];
    const content = await provideBaselineContent(
      uri('/a%20b.png'),
      baselineReader({ 'a b.png': 'the other file' }, seen),
      (_message, error) => logged.push(error),
    );

    expect(content).toBe('');
    expect(seen).toEqual(['a%20b.png']);
    expect(logged).toEqual([expect.any(Error)]);
  });

  it('reports and returns nothing when the path has no baseline', async () => {
    const logged: unknown[] = [];
    const content = await provideBaselineContent(
      uri('/missing.ts'),
      baselineReader({}, []),
      (_message, error) => logged.push(error),
    );

    expect(content).toBe('');
    expect(logged).toEqual([expect.any(Error)]);
  });
});

describe('input history', () => {
  it('keeps both entries when two writes interleave', async () => {
    const store = new Map<string, unknown>();
    const workspaceState = {
      get: <T>(key: string, fallback: T): T => (store.has(key) ? (store.get(key) as T) : fallback),
      update: async (key: string, value: unknown): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        store.set(key, value);
      },
    };
    const ctx = { workspaceState } as never;
    const add = workspaceHandlers[Methods.AddInputHistory]!;

    await Promise.all([add({ text: 'first' }, ctx), add({ text: 'second' }, ctx)]);

    expect(store.get('kimi.inputHistory')).toEqual(['first', 'second']);
  });
});
