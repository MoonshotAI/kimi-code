import { describe, expect, it, vi } from 'vitest';
import {
  createRuntimeEnvironmentController,
  formatRuntimeEnvironmentOverrides,
  parseDraftOverridesPreview,
  type RuntimeEnvironmentBridge,
  type RuntimeEnvironmentState,
} from '../../src/renderer/composables/useRuntimeEnvironment';

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

describe('useRuntimeEnvironment composable and draft helpers', () => {
  it('formats and parses flat override JSON cleanly', () => {
    expect(formatRuntimeEnvironmentOverrides({})).toBe('');

    const formatted = formatRuntimeEnvironmentOverrides({
      KIMI_CODE_HOME: '~/.kimi-code-test',
      KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
    });
    expect(JSON.parse(formatted)).toEqual({
      KIMI_CODE_HOME: '~/.kimi-code-test',
      KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
    });

    expect(
      parseDraftOverridesPreview(
        JSON.stringify({
          KIMI_CODE_HOME: '$HOME/.kimi-code-test',
          KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
        }),
      ),
    ).toEqual({
      KIMI_CODE_HOME: '~/.kimi-code-test',
      KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
    });

    expect(parseDraftOverridesPreview('{"unknownKey": 123}')).toBeNull();
    expect(parseDraftOverridesPreview('{bad')).toBeNull();
  });

  it('manages enabled flag and saved overrides via bridge', async () => {
    let currentState: RuntimeEnvironmentState = {
      available: true,
      enabled: false,
      overrides: {
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
      },
      appliedEnabled: false,
      appliedOverrides: {},
    };

    const bridge: RuntimeEnvironmentBridge = {
      getRuntimeEnvironmentState: vi.fn(async () => currentState),
      saveRuntimeEnvironment: vi.fn(async ({ enabled, rawJson }) => {
        const parsed = rawJson.trim() === '' ? {} : JSON.parse(rawJson);
        currentState = {
          ...currentState,
          enabled,
          overrides: parsed,
          appliedEnabled: enabled,
          appliedOverrides: enabled ? parsed : {},
        };
        return { status: enabled ? ('relaunching' as const) : ('saved' as const), state: currentState };
      }),
    };

    const controller = createRuntimeEnvironmentController(bridge);
    await flushMicrotasks();

    expect(controller.available.value).toBe(true);
    expect(controller.enabled.value).toBe(false);
    expect(controller.overrides.value.KIMI_CODE_HOME).toBe('~/.kimi-code-test');

    const enableRes = await controller.save(
      true,
      JSON.stringify({
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
      }),
    );
    expect(enableRes.status).toBe('relaunching');
    expect(controller.enabled.value).toBe(true);
    expect(controller.appliedEnabled.value).toBe(true);
  });

  it('gracefully reports unavailable when desktop bridge is absent', async () => {
    const controller = createRuntimeEnvironmentController(undefined);
    expect(controller.available.value).toBe(false);
    await expect(controller.save(false, '{}')).resolves.toEqual({ status: 'unavailable' });
  });
});
