import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import type {
  AppMcpEditTarget,
  AppMcpEntry,
  AppMcpEntryConfig,
  AppMcpEntryTransport,
  AppMcpParseError,
  AppMcpParsedServer,
  AppMcpServerConflict,
} from '../../../core/api';
import { getClientApi } from '../../client/api';
import { summarizeMcpConfig, type McpOverwritePair } from './mcpPresentation';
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

export interface McpProjectScopeConflict {
  projectName: string;
  names: readonly string[];
}

interface PendingSave {
  target: AppMcpEditTarget;
  servers: { name: string; transport: AppMcpEntryTransport; entry: AppMcpEntryConfig }[];
}

const RECOGNIZE_DEBOUNCE_MS = 300;

export function useMcpEntryEditor(options: {
  open: MaybeRefOrGetter<boolean>;
  entry: MaybeRefOrGetter<AppMcpEntry | null>;
  globalEntries?: () => readonly AppMcpEntry[];
  projectScope?: () => { name: string; serverNames: ReadonlySet<string> } | null;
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
  const overwritePairs = ref<readonly McpOverwritePair[]>([]);
  const projectConflict = ref<McpProjectScopeConflict | null>(null);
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

  function clearPrompts(): void {
    overwriteConflicts.value = [];
    overwritePairs.value = [];
    projectConflict.value = null;
    pendingSave = null;
  }

  function clearValidation(): void {
    validationFailed.value = false;
    parseErrors.value = [];
    parsedServers.value = [];
    submitError.value = null;
    clearPrompts();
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
    clearPrompts();
  }

  function dismissOverwrite(): void {
    clearPrompts();
  }

  function dismissProjectConflict(): void {
    clearPrompts();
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
      const payload = pending.servers.map((server) => ({ name: server.name, entry: server.entry }));
      await getClientApi().saveMcpEntries(pending.target, mode, payload, overwrite ? { overwrite: true } : undefined);
      if (controller.signal.aborted) return false;
      clearPrompts();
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
        const existing = options.globalEntries?.() ?? [];
        overwritePairs.value = conflicts.flatMap((conflict) => {
          const incoming = pending.servers.find((server) => server.name === conflict.name);
          if (incoming === undefined) return [];
          const match = existing.find((item) => item.name === conflict.name && item.scope === conflict.scope);
          return [{
            incoming: {
              name: incoming.name,
              transport: incoming.transport,
              summary: summarizeMcpConfig(incoming.entry, incoming.transport),
            },
            ...(match === undefined ? {} : { existing: match }),
          }];
        });
        return false;
      }
      return fail(mcpErrorMessage(error), { reason: 'other', transport, error }, conflicts);
    }
  }

  async function confirmProjectConflict(): Promise<boolean> {
    const pending = pendingSave;
    if (pending === null || submitting.value) return false;
    const controller = new AbortController();
    activeController = controller;
    projectConflict.value = null;
    submitting.value = true;
    submitError.value = null;
    try {
      return await saveNow(pending, 'create', false, controller, pendingTransport);
    } finally {
      if (activeController === controller) {
        submitting.value = false;
        activeController = undefined;
      }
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
      const servers = result.servers.map((server) => ({
        name: server.name,
        transport: server.transport,
        entry: server.entry,
      }));
      const transport = result.servers[0]?.transport;
      pendingTransport = transport;

      const pending: PendingSave = { target, servers };
      const project = mode === 'create' && target.scope === 'global' ? options.projectScope?.() ?? null : null;
      if (project !== null) {
        const globalNames = new Set(
          (options.globalEntries?.() ?? [])
            .filter((item) => item.source === 'custom' && item.scope === 'global')
            .map((item) => item.name),
        );
        const names = servers
          .filter((server) => project.serverNames.has(server.name) && !globalNames.has(server.name))
          .map((server) => server.name);
        if (names.length > 0) {
          pendingSave = pending;
          projectConflict.value = { projectName: project.name, names };
          return false;
        }
      }

      return await saveNow(pending, mode, false, controller, transport);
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
    overwritePairs,
    projectConflict,
    recognizedCount,
    canSave,
    cancel,
    submit,
    confirmOverwrite,
    dismissOverwrite,
    confirmProjectConflict,
    dismissProjectConflict,
  };
}
