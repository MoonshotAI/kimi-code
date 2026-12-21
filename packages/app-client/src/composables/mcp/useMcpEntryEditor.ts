import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import type {
  AppMcpEditTarget,
  AppMcpEntry,
  AppMcpEntryConfig,
  AppMcpParseError,
  AppMcpParsedServer,
  AppMcpServerConflict,
} from '@moonshot-ai/app-core/api';
import { getClientApi } from '../../client/api';
import { mcpConflictDetails, mcpErrorMessage, mcpTargetOf } from './useMcpEntries';

export interface McpEditorSubmitError {
  summary: string;
  detail: string;
  conflicts?: readonly AppMcpServerConflict[];
}

export interface McpEditorFailure {
  readonly detail: string;
  readonly reason: 'invalid_config' | 'other';
  readonly transport?: string;
  readonly error?: unknown;
}

interface PendingSave {
  target: AppMcpEditTarget;
  servers: { name: string; entry: AppMcpEntryConfig }[];
}

const RECOGNIZE_DEBOUNCE_MS = 300;

export function useMcpEntryEditor(options: {
  open: MaybeRefOrGetter<boolean>;
  entry: MaybeRefOrGetter<AppMcpEntry | null>;
  onSaved?: (mode: 'create' | 'update', transport?: string) => void;
  onFailed?: (failure: McpEditorFailure) => void;
}) {
  const text = ref('');
  const originalName = ref('');
  const loadingEntry = ref(false);
  const loadError = ref<string | null>(null);
  const parseErrors = ref<AppMcpParseError[]>([]);
  const parsedServers = ref<AppMcpParsedServer[]>([]);
  const validationFailed = ref(false);
  const submitting = ref(false);
  const submitError = ref<McpEditorSubmitError | null>(null);
  const overwriteConflicts = ref<readonly AppMcpServerConflict[]>([]);
  const recognizedCount = ref<number | null>(null);

  let pendingSave: PendingSave | null = null;
  let pendingTransport: string | undefined;
  let loadGeneration = 0;
  let recognizeGeneration = 0;
  let recognizeTimer: ReturnType<typeof setTimeout> | undefined;
  let activeController: AbortController | undefined;

  const isEdit = computed(() => toValue(options.entry) !== null);

  const editStructureError = computed<'multiple' | 'renamed' | undefined>(() => {
    if (!isEdit.value || parseErrors.value.length > 0 || parsedServers.value.length === 0) return undefined;
    if (parsedServers.value.length !== 1) return 'multiple';
    if (parsedServers.value[0]!.name !== originalName.value) return 'renamed';
    return undefined;
  });

  const canSave = computed(() =>
    !loadingEntry.value && !submitting.value && text.value.trim() !== '' && !validationFailed.value,
  );

  async function parseNow(value: string): Promise<{ servers: AppMcpParsedServer[]; errors: AppMcpParseError[] }> {
    try {
      return await getClientApi().parseMcpEntries(value);
    } catch (error) {
      return { servers: [], errors: [{ code: 'invalid-json', message: mcpErrorMessage(error) }] };
    }
  }

  function clearValidation(): void {
    validationFailed.value = false;
    parseErrors.value = [];
    parsedServers.value = [];
    submitError.value = null;
    overwriteConflicts.value = [];
    pendingSave = null;
  }

  function cancelRecognize(): void {
    recognizeGeneration += 1;
    if (recognizeTimer !== undefined) {
      clearTimeout(recognizeTimer);
      recognizeTimer = undefined;
    }
  }

  function scheduleRecognize(): void {
    cancelRecognize();
    const value = text.value;
    if (isEdit.value || !toValue(options.open) || value.trim() === '') {
      recognizedCount.value = null;
      return;
    }
    const generation = recognizeGeneration;
    recognizeTimer = setTimeout(() => {
      recognizeTimer = undefined;
      void getClientApi()
        .parseMcpEntries(value)
        .then((result) => {
          if (generation !== recognizeGeneration) return;
          recognizedCount.value =
            result.errors.length === 0 && result.servers.length > 0 ? result.servers.length : null;
        })
        .catch(() => {
          if (generation !== recognizeGeneration) return;
          recognizedCount.value = null;
        });
    }, RECOGNIZE_DEBOUNCE_MS);
  }

  watch(text, () => {
    if (loadingEntry.value) return;
    clearValidation();
    scheduleRecognize();
  });

  watch(
    () => toValue(options.open),
    (isOpen) => {
      loadGeneration += 1;
      cancelRecognize();
      recognizedCount.value = null;
      activeController?.abort();
      activeController = undefined;
      if (!isOpen) return;
      const generation = loadGeneration;
      text.value = '';
      loadError.value = null;
      submitting.value = false;
      clearValidation();
      const target = toValue(options.entry);
      originalName.value = target?.name ?? '';
      if (target === null) {
        loadingEntry.value = false;
        return;
      }
      loadingEntry.value = true;
      void getClientApi()
        .readMcpEntry(mcpTargetOf(target), target.name)
        .then((content) => {
          if (generation !== loadGeneration) return;
          loadingEntry.value = false;
          text.value = JSON.stringify({ mcpServers: { [content.name]: content.entry } }, null, 2);
        })
        .catch((error: unknown) => {
          if (generation !== loadGeneration) return;
          loadingEntry.value = false;
          loadError.value = mcpErrorMessage(error);
        });
    },
    { immediate: true },
  );

  onScopeDispose(() => {
    cancelRecognize();
    activeController?.abort();
  });

  function cancel(): void {
    loadGeneration += 1;
    cancelRecognize();
    recognizedCount.value = null;
    activeController?.abort();
    activeController = undefined;
    submitting.value = false;
    overwriteConflicts.value = [];
    pendingSave = null;
  }

  function dismissOverwrite(): void {
    overwriteConflicts.value = [];
    pendingSave = null;
  }

  function fail(
    detail: string,
    failure: Omit<McpEditorFailure, 'detail'>,
    conflicts: readonly AppMcpServerConflict[] = [],
  ): false {
    submitError.value = { summary: detail, detail, ...(conflicts.length > 0 ? { conflicts } : {}) };
    options.onFailed?.({ detail, ...failure });
    return false;
  }

  async function saveNow(
    pending: PendingSave,
    mode: 'create' | 'update',
    overwrite: boolean,
    controller: AbortController,
    transport: string | undefined,
  ): Promise<boolean> {
    try {
      await getClientApi().saveMcpEntries(pending.target, mode, pending.servers, overwrite ? { overwrite: true } : undefined);
      if (controller.signal.aborted) return false;
      overwriteConflicts.value = [];
      pendingSave = null;
      options.onSaved?.(mode, transport);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      const conflicts = mcpConflictDetails(error);
      if (
        mode === 'create' &&
        !overwrite &&
        conflicts.length > 0 &&
        conflicts.every((conflict) => conflict.source === 'custom' && conflict.scope === pending.target.scope)
      ) {
        pendingSave = pending;
        overwriteConflicts.value = conflicts;
        return false;
      }
      return fail(mcpErrorMessage(error), { reason: 'other', transport, error }, conflicts);
    }
  }

  async function confirmOverwrite(): Promise<boolean> {
    const pending = pendingSave;
    if (pending === null || submitting.value) return false;
    const controller = new AbortController();
    activeController = controller;
    submitting.value = true;
    submitError.value = null;
    try {
      return await saveNow(pending, 'create', true, controller, pendingTransport);
    } finally {
      if (activeController === controller) {
        submitting.value = false;
        activeController = undefined;
      }
    }
  }

  async function submit(): Promise<boolean> {
    if (!canSave.value) return false;
    const controller = new AbortController();
    activeController = controller;
    submitting.value = true;
    submitError.value = null;

    try {
      const result = await parseNow(text.value);
      if (controller.signal.aborted) return false;
      parseErrors.value = result.errors;
      parsedServers.value = result.servers;
      if (result.errors.length > 0 || result.servers.length === 0 || editStructureError.value !== undefined) {
        validationFailed.value = true;
        const detail = result.errors[0]?.message ?? 'Invalid MCP configuration';
        options.onFailed?.({ detail, reason: 'invalid_config', transport: result.servers[0]?.transport });
        return false;
      }

      const currentEntry = toValue(options.entry);
      const mode: 'create' | 'update' = currentEntry !== null ? 'update' : 'create';
      const target = currentEntry === null ? { scope: 'global' as const } : mcpTargetOf(currentEntry);
      const servers = result.servers.map((server) => ({ name: server.name, entry: server.entry }));
      const transport = result.servers[0]?.transport;
      pendingTransport = transport;

      return await saveNow({ target, servers }, mode, false, controller, transport);
    } catch (error) {
      if (controller.signal.aborted) return false;
      return fail(mcpErrorMessage(error), { reason: 'other', error });
    } finally {
      if (activeController === controller) {
        submitting.value = false;
        activeController = undefined;
      }
    }
  }

  return {
    text,
    originalName,
    loadingEntry,
    loadError,
    parseErrors,
    submitting,
    submitError,
    editStructureError,
    overwriteConflicts,
    recognizedCount,
    canSave,
    cancel,
    submit,
    confirmOverwrite,
    dismissOverwrite,
  };
}
