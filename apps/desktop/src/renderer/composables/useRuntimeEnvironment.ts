import { ref, shallowRef, type Ref } from 'vue';
import {
  isRuntimeEnvironmentKey,
  normalizePortableHomeSyntax,
  RUNTIME_ENVIRONMENT_KEYS,
  type RuntimeEnvironmentBridge,
  type RuntimeEnvironmentKey,
  type RuntimeEnvironmentOverrides,
  type RuntimeEnvironmentSaveResult,
  type RuntimeEnvironmentState,
  type RuntimeEnvironmentValidationCode,
} from '../../shared/runtime-environment';

export {
  RUNTIME_ENVIRONMENT_KEYS,
  type RuntimeEnvironmentBridge,
  type RuntimeEnvironmentKey,
  type RuntimeEnvironmentOverrides,
  type RuntimeEnvironmentSaveResult,
  type RuntimeEnvironmentState,
  type RuntimeEnvironmentValidationCode,
};

export interface RuntimeEnvironmentController {
  available: Ref<boolean>;
  enabled: Ref<boolean>;
  overrides: Ref<RuntimeEnvironmentOverrides>;
  appliedEnabled: Ref<boolean>;
  appliedOverrides: Ref<RuntimeEnvironmentOverrides>;
  loadError: Ref<string | null>;
  rawJsonOnError: Ref<string | null>;
  busy: Ref<boolean>;
  refreshState: () => Promise<void>;
  save: (enabled: boolean, rawJson: string) => Promise<RuntimeEnvironmentSaveResult>;
  switchToProduction: (draftJson?: string) => Promise<RuntimeEnvironmentSaveResult>;
  dismissLoadError: () => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatRuntimeEnvironmentOverrides(overrides: RuntimeEnvironmentOverrides): string {
  if (Object.keys(overrides).length === 0) return '';
  return `${JSON.stringify(overrides, null, 2)}\n`;
}

export function parseDraftOverridesPreview(rawJson: string): RuntimeEnvironmentOverrides | null {
  const trimmed = rawJson.replace(/^\uFEFF/, '').trim();
  if (trimmed === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const source =
    'overrides' in parsed && Object.keys(parsed).every((key) => key === 'enabled' || key === 'overrides')
      ? parsed['overrides']
      : parsed;
  if (!isPlainObject(source)) return null;
  const result: RuntimeEnvironmentOverrides = {};
  for (const [key, item] of Object.entries(source)) {
    if (!isRuntimeEnvironmentKey(key)) return null;
    if (item === undefined || item === null) continue;
    if (typeof item !== 'string') return null;
    const val = item.trim();
    if (val === '') continue;
    result[key] = key === 'KIMI_CODE_HOME' ? (normalizePortableHomeSyntax(val) ?? val) : val;
  }
  return result;
}

function hasBridge(candidate: Partial<RuntimeEnvironmentBridge> | undefined): candidate is RuntimeEnvironmentBridge {
  return (
    typeof candidate?.getRuntimeEnvironmentState === 'function' &&
    typeof candidate?.saveRuntimeEnvironment === 'function'
  );
}

export function createRuntimeEnvironmentController(
  bridge: RuntimeEnvironmentBridge | undefined,
): RuntimeEnvironmentController {
  const available = ref(false);
  const enabled = ref(false);
  const overrides = shallowRef<RuntimeEnvironmentOverrides>({});
  const appliedEnabled = ref(false);
  const appliedOverrides = shallowRef<RuntimeEnvironmentOverrides>({});
  const loadError = ref<string | null>(null);
  const rawJsonOnError = ref<string | null>(null);
  const busy = ref(false);

  const applyState = (state: RuntimeEnvironmentState): void => {
    available.value = state.available;
    enabled.value = state.enabled;
    overrides.value = state.overrides;
    appliedEnabled.value = state.appliedEnabled;
    appliedOverrides.value = state.appliedOverrides;
    loadError.value = state.loadError ?? null;
    rawJsonOnError.value = state.rawJson ?? null;
  };

  const refreshState = async (): Promise<void> => {
    if (bridge === undefined) return;
    try {
      const state = await bridge.getRuntimeEnvironmentState();
      applyState(state);
    } catch {}
  };

  const save = async (nextEnabled: boolean, rawJson: string): Promise<RuntimeEnvironmentSaveResult> => {
    if (bridge === undefined) return { status: 'unavailable' };
    busy.value = true;
    try {
      const result = await bridge.saveRuntimeEnvironment({ enabled: nextEnabled, rawJson });
      if (result.status === 'saved' || result.status === 'relaunching') {
        applyState(result.state);
      }
      return result;
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    } finally {
      busy.value = false;
    }
  };

  const switchToProduction = async (draftJson?: string): Promise<RuntimeEnvironmentSaveResult> => {
    const parsedDraft = draftJson !== undefined ? parseDraftOverridesPreview(draftJson) : null;
    const preserved =
      parsedDraft !== null && Object.keys(parsedDraft).length > 0
        ? formatRuntimeEnvironmentOverrides(parsedDraft)
        : formatRuntimeEnvironmentOverrides(overrides.value);
    return save(false, preserved);
  };

  if (bridge !== undefined) {
    void refreshState();
  }

  return {
    available,
    enabled,
    overrides,
    appliedEnabled,
    appliedOverrides,
    loadError,
    rawJsonOnError,
    busy,
    refreshState,
    save,
    switchToProduction,
    dismissLoadError: () => {
      loadError.value = null;
    },
  };
}

let singleton: RuntimeEnvironmentController | null = null;

export function useRuntimeEnvironment(): RuntimeEnvironmentController {
  if (singleton === null) {
    const bridge = (globalThis as { kimiDesktop?: Partial<RuntimeEnvironmentBridge> }).kimiDesktop;
    singleton = createRuntimeEnvironmentController(hasBridge(bridge) ? bridge : undefined);
  }
  return singleton;
}
