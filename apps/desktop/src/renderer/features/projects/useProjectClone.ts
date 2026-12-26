import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import type { AppProjectClone, AppProjectCloneCheck, AppProjectCloneFailure } from '../../core/api';
import { getClientApi } from '../../client/client';

const CHECK_PAUSE_MS = 500;
const POLL_MS = 400;

export interface CloneResult {
  readonly path?: string;
  readonly stopped: boolean;
}

export interface ProjectCloneInputs {
  readonly address: Ref<string>;
  readonly parent: Ref<string>;
  readonly knownFolders: Ref<readonly string[]>;
  readonly active: Ref<boolean>;
}

export function useProjectClone(inputs: ProjectCloneInputs) {
  const check = ref<AppProjectCloneCheck | null>(null);
  const checking = ref(false);
  const branch = ref<string | undefined>(undefined);
  const running = ref<AppProjectClone | null>(null);
  const failure = ref<AppProjectCloneFailure | null>(null);
  const stopping = ref(false);
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let checkSeq = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let finish: ((result: CloneResult) => void) | undefined;
  let stopRequested = false;
  let disposed = false;

  function clearCheck(): void {
    if (checkTimer !== undefined) clearTimeout(checkTimer);
    checkTimer = undefined;
    checkSeq += 1;
    checking.value = false;
  }

  async function runCheck(): Promise<void> {
    clearCheck();
    const address = inputs.address.value.trim();
    if (address === '' || !inputs.active.value) {
      check.value = null;
      return;
    }
    const seq = checkSeq;
    checking.value = true;
    try {
      const parent = inputs.parent.value.trim();
      const result = await getClientApi().checkProjectClone({
        address,
        ...(parent === '' ? {} : { parent }),
        knownFolders: [...inputs.knownFolders.value],
      });
      if (seq !== checkSeq || disposed) return;
      const sameRepository = check.value?.repository?.path === result.repository?.path;
      check.value = result;
      if (!sameRepository || branch.value === undefined || !result.branches.includes(branch.value)) {
        branch.value = result.branch;
      }
    } catch (error) {
      if (seq !== checkSeq || disposed) return;
      check.value = {
        status: 'failed',
        branches: [],
        failure: { reason: 'failed', message: error instanceof Error ? error.message : String(error) },
      };
    } finally {
      if (seq === checkSeq) checking.value = false;
    }
  }

  function scheduleCheck(): void {
    clearCheck();
    failure.value = null;
    if (inputs.address.value.trim() === '' || !inputs.active.value) {
      check.value = null;
      return;
    }
    checking.value = true;
    checkTimer = setTimeout(() => {
      void runCheck();
    }, CHECK_PAUSE_MS);
  }

  watch(inputs.address, scheduleCheck);
  watch(inputs.active, (active) => {
    if (active && check.value === null) scheduleCheck();
    if (!active) clearCheck();
  });
  watch(inputs.parent, () => {
    if (check.value !== null || checking.value) void runCheck();
  });

  const ready = computed(
    () => !checking.value && check.value?.status === 'found' && inputs.parent.value.trim() !== '',
  );

  function stopPolling(): void {
    if (pollTimer !== undefined) clearTimeout(pollTimer);
    pollTimer = undefined;
  }

  function settle(state: AppProjectClone): boolean {
    running.value = state.status === 'cloning' ? state : null;
    if (state.status === 'cloning') return false;
    if (state.status === 'failed') failure.value = state.failure ?? { reason: 'failed', message: '' };
    const done = finish;
    finish = undefined;
    done?.({ ...(state.status === 'done' ? { path: state.path } : {}), stopped: stopRequested });
    return true;
  }

  function poll(id: string): void {
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void pollOnce(id);
    }, POLL_MS);
  }

  async function pollOnce(id: string): Promise<void> {
    if (disposed || running.value?.id !== id || stopping.value) return;
    try {
      if (!settle(await getClientApi().getProjectClone(id)) && !stopping.value) poll(id);
    } catch (error) {
      if (stopping.value || running.value?.id !== id) return;
      settle({
        ...running.value,
        status: 'failed',
        failure: { reason: 'failed', message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  async function start(): Promise<CloneResult> {
    if (running.value !== null) return { stopped: false };
    failure.value = null;
    stopRequested = false;
    const state = await getClientApi().startProjectClone({
      address: inputs.address.value.trim(),
      parent: inputs.parent.value.trim(),
      ...(branch.value === undefined ? {} : { branch: branch.value }),
    });
    const finished = new Promise<CloneResult>((resolve) => {
      finish = resolve;
    });
    if (!settle(state)) poll(state.id);
    return finished;
  }

  async function cancel(): Promise<void> {
    const state = running.value;
    if (state === null || stopping.value) return;
    stopping.value = true;
    stopRequested = true;
    stopPolling();
    try {
      settle(await getClientApi().cancelProjectClone(state.id));
    } catch {
      settle({ ...state, status: 'cancelled' });
    } finally {
      stopping.value = false;
    }
  }

  onBeforeUnmount(() => {
    disposed = true;
    clearCheck();
    stopPolling();
    const state = running.value;
    if (state !== null) void getClientApi().cancelProjectClone(state.id).catch(() => {});
  });

  return { check, checking, branch, running, failure, stopping, ready, recheck: runCheck, start, cancel };
}
