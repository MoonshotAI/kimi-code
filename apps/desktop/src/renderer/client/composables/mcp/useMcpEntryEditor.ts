import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import type {
  AppMcpEditTarget,
  AppMcpEntry,
  AppMcpEntryConfig,
  AppMcpParseError,
  AppMcpParseResult,
  AppMcpParsedServer,
  AppMcpServerConflict,
} from '../../../core/api';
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

export interface McpTestFailure {
  name: string;
  message: string;
}

export interface McpTestResult {
  failures: McpTestFailure[];
  succeeded: string[];
  successCount: number;
  detail: string;
}

interface PendingSave {
  target: AppMcpEditTarget;
  servers: { name: string; entry: AppMcpEntryConfig }[];
}

const RECOGNIZE_DEBOUNCE_MS = 300;

function sanitizeMcpDetail(value: unknown): string {
  const raw = value instanceof Error ? value.message : String(value);
  return raw
    .replace(/(authorization|api[-_ ]?key|token|password|secret)(\s*[:=]\s*|\s+)[^\s,;]+/gi, '$1$2[redacted]')
    .replace(/\/Users\/[^/\s]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '~')
    .trim();
}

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
  const recognizedServers = ref<AppMcpParsedServer[]>([]);
  const selectedNames = ref<string[]>([]);
  const testing = ref(false);
  const testResult = ref<McpTestResult | null>(null);
  const duplicateNames = ref<string[]>([]);

  let pendingSave: PendingSave | null = null;
  let pendingTransport: string | undefined;
  let loadGeneration = 0;
  let recognizeGeneration = 0;
  let recognizeTimer: ReturnType<typeof setTimeout> | undefined;
  let activeController: AbortController | undefined;
  let testController: AbortController | undefined;

  const isEdit = computed(() => toValue(options.entry) !== null);
  const selectedServers = computed(() => recognizedServers.value.filter((server) => selectedNames.value.includes(server.name)));
  const canTest = computed(() =>
    !loadingEntry.value && !testing.value && text.value.trim() !== '' &&
    (isEdit.value || recognizedServers.value.length === 0 || selectedServers.value.length > 0),
  );

  const editStructureError = computed<'multiple' | 'renamed' | undefined>(() => {
    if (!isEdit.value || parseErrors.value.length > 0 || parsedServers.value.length === 0) return undefined;
    if (parsedServers.value.length !== 1) return 'multiple';
    if (parsedServers.value[0]!.name !== originalName.value) return 'renamed';
    return undefined;
  });

  const canSave = computed(() =>
    !loadingEntry.value && !submitting.value && text.value.trim() !== '' && !validationFailed.value &&
    (isEdit.value || recognizedServers.value.length < 2 || selectedServers.value.length > 0),
  );

  async function parseNow(value: string): Promise<AppMcpParseResult> {
    try {
      const result = await getClientApi().parseMcpEntries(value);
      duplicateNames.value = result.duplicates ?? [];
      return result;
    } catch (error) {
      duplicateNames.value = [];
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
    testResult.value = null;
    duplicateNames.value = [];
  }

  function cancelRecognize(): void {
    recognizeGeneration += 1;
    if (recognizeTimer !== undefined) {
      clearTimeout(recognizeTimer);
      recognizeTimer = undefined;
    }
  }

  function cancelTest(): void {
    testController?.abort();
    testController = undefined;
    testing.value = false;
  }

  function scheduleRecognize(): void {
    cancelRecognize();
    const value = text.value;
    if (isEdit.value || !toValue(options.open) || value.trim() === '') {
      recognizedCount.value = null;
      recognizedServers.value = [];
      selectedNames.value = [];
      duplicateNames.value = [];
      return;
    }
    const generation = recognizeGeneration;
    recognizeTimer = setTimeout(() => {
      recognizeTimer = undefined;
      void getClientApi()
        .parseMcpEntries(value)
        .then((result) => {
          if (generation !== recognizeGeneration) return;
          duplicateNames.value = result.duplicates ?? [];
          const valid = result.errors.length === 0 && result.servers.length > 0;
          recognizedCount.value = valid ? result.servers.length : null;
          recognizedServers.value = valid ? result.servers : [];
          selectedNames.value = valid ? result.servers.map((server) => server.name) : [];
        })
        .catch(() => {
          if (generation !== recognizeGeneration) return;
          recognizedCount.value = null;
          recognizedServers.value = [];
          selectedNames.value = [];
          duplicateNames.value = [];
        });
    }, RECOGNIZE_DEBOUNCE_MS);
  }

  watch(text, () => {
    if (loadingEntry.value) return;
    cancelTest();
    clearValidation();
    scheduleRecognize();
  });

  watch(
    () => toValue(options.open),
    (isOpen) => {
      loadGeneration += 1;
      cancelRecognize();
      cancelTest();
      recognizedCount.value = null;
      recognizedServers.value = [];
      selectedNames.value = [];
      duplicateNames.value = [];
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
    cancelTest();
    activeController?.abort();
  });

  function cancel(): void {
    loadGeneration += 1;
    cancelRecognize();
    cancelTest();
    recognizedCount.value = null;
    recognizedServers.value = [];
    selectedNames.value = [];
    testResult.value = null;
    duplicateNames.value = [];
    activeController?.abort();
    activeController = undefined;
    submitting.value = false;
    overwriteConflicts.value = [];
    pendingSave = null;
  }

  function toggleServer(name: string, checked: boolean): void {
    if (checked) {
      if (!selectedNames.value.includes(name)) selectedNames.value = [...selectedNames.value, name];
    } else {
      selectedNames.value = selectedNames.value.filter((item) => item !== name);
    }
    testResult.value = null;
  }

  function toggleAllServers(checked: boolean): void {
    selectedNames.value = checked ? recognizedServers.value.map((server) => server.name) : [];
    testResult.value = null;
  }

  async function testConnections(): Promise<boolean> {
    if (!canTest.value) return false;
    cancelTest();
    const controller = new AbortController();
    testController = controller;
    testing.value = true;
    testResult.value = null;
    submitError.value = null;
    try {
      const result = await parseNow(text.value);
      if (controller.signal.aborted) return false;
      parseErrors.value = result.errors;
      parsedServers.value = result.servers;
      if (result.errors.length > 0 || result.servers.length === 0 || editStructureError.value !== undefined) {
        validationFailed.value = true;
        return false;
      }
      const currentEntry = toValue(options.entry);
      if (currentEntry === null) {
        recognizedServers.value = result.servers;
        recognizedCount.value = result.servers.length;
        if (selectedNames.value.length === 0) selectedNames.value = result.servers.map((server) => server.name);
      }
      const servers = currentEntry === null
        ? result.servers.filter((server) => selectedNames.value.includes(server.name))
        : result.servers;
      if (servers.length === 0) return false;
      const target = currentEntry === null ? { scope: 'global' as const } : mcpTargetOf(currentEntry);
      const results = await Promise.all(servers.map(async (server) => {
        try {
          const tested = await getClientApi().testMcpEntry(server.name, server.entry, target);
          return {
            name: server.name,
            ok: tested.status === 'connected',
            message: sanitizeMcpDetail(tested.message),
          };
        } catch (error) {
          if (controller.signal.aborted) return { name: server.name, ok: true, message: '' };
          return { name: server.name, ok: false, message: sanitizeMcpDetail(mcpErrorMessage(error)) };
        }
      }));
      if (controller.signal.aborted) return false;
      const failures = results.filter((result) => !result.ok).map(({ name, message }) => ({ name, message }));
      const succeeded = results.filter((result) => result.ok).map((result) => result.name);
      const successCount = succeeded.length;
      testResult.value = {
        failures,
        succeeded,
        successCount,
        detail: failures.map((failure) => `${failure.name}：\n${failure.message}`).join('\n\n'),
      };
      return failures.length === 0;
    } finally {
      if (testController === controller) {
        testing.value = false;
        testController = undefined;
      }
    }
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
      const selected = currentEntry === null
        ? result.servers.filter((server) => selectedNames.value.includes(server.name))
        : result.servers;
      if (selected.length === 0) return false;
      const servers = selected.map((server) => ({ name: server.name, entry: server.entry }));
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
    recognizedServers,
    selectedNames,
    selectedServers,
    testing,
    testResult,
    duplicateNames,
    canTest,
    canSave,
    cancel,
    toggleServer,
    toggleAllServers,
    testConnections,
    submit,
    confirmOverwrite,
    dismissOverwrite,
  };
}
