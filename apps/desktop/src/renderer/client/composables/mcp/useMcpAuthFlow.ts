import { ref, watch } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { McpAuthorizationTarget, McpAuthorizationViewState, useMcpAuthorization } from './useMcpAuthorization';
import {
  showMcpAuthFailedToast,
  showMcpResetFailedToast,
  type McpAuthErrorKind,
} from './mcpAuthPresentation';
import { showSuccessToast } from '../plugins/retryToast';

export type McpAuthOutcome = 'ok' | 'error' | 'cancelled';

export function classifyMcpAuthOutcome(
  state: McpAuthorizationViewState | undefined,
  requireIdle = true,
): McpAuthOutcome | undefined {
  if (state === undefined) return undefined;
  if (state.status === 'oauth-authorized' && state.phase === 'idle' && state.error === undefined) return 'ok';
  if (state.error !== undefined) return state.phase === 'idle' ? 'error' : undefined;
  if (requireIdle && state.phase !== 'idle') return undefined;
  if (state.cancelled === true) return 'cancelled';
  return undefined;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function notifyMcpAuthOutcome(
  t: Translate,
  outcome: McpAuthOutcome,
  name: string,
  error?: string,
  errorKind?: McpAuthErrorKind,
): void {
  if (outcome === 'ok') {
    showSuccessToast(t('plugins.authorizedToast', { name }));
    return;
  }
  if (outcome === 'error') showMcpAuthFailedToast(t, error, errorKind);
}

export function useMcpAuthFlow(options: {
  authorization: Pick<ReturnType<typeof useMcpAuthorization>, 'states' | 'authorize' | 'cancel' | 'reset'>;
  requireIdle?: boolean;
  onSettled: (result: {
    target: McpAuthorizationTarget;
    outcome: McpAuthOutcome;
    error: string | undefined;
    errorKind: McpAuthErrorKind | undefined;
  }) => void;
}) {
  const { states, authorize, cancel, reset } = options.authorization;
  const requireIdle = options.requireIdle ?? true;
  const { t } = useKimiI18n();
  const pending = ref<McpAuthorizationTarget>();

  function settle(): void {
    const target = pending.value;
    if (target === undefined) return;
    const state = states[target.runtimeName];
    const outcome = classifyMcpAuthOutcome(state, requireIdle);
    if (outcome === undefined) return;
    pending.value = undefined;
    options.onSettled({ target, outcome, error: state?.error, errorKind: state?.errorKind });
  }

  watch(
    () => {
      const key = pending.value?.runtimeName;
      const state = key === undefined ? undefined : states[key];
      return state === undefined
        ? ''
        : `${state.status ?? ''}:${state.phase}:${state.error ?? ''}:${state.errorKind ?? ''}:${state.cancelled === true}`;
    },
    settle,
  );

  async function start(target: McpAuthorizationTarget): Promise<void> {
    const before = states[target.runtimeName];
    if (before?.openBlocked && before.authorizationUrl !== undefined) {
      window.open(before.authorizationUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    if (before?.phase === 'waiting' || before?.phase === 'starting') return;
    pending.value = target;
    await authorize(target);
    settle();
  }

  async function cancelWithToast(runtimeName: string): Promise<void> {
    await cancel(runtimeName);
    const state = states[runtimeName];
    if (state?.phase === 'waiting' && state.error !== undefined) {
      showMcpResetFailedToast(t, state.error);
    }
  }

  async function resetWithToast(target: McpAuthorizationTarget): Promise<void> {
    await reset(target);
    const error = states[target.runtimeName]?.error;
    if (error !== undefined) showMcpResetFailedToast(t, error);
  }

  return { start, cancel: cancelWithToast, resetWithToast };
}
