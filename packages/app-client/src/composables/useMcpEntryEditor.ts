import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import type { AppMcpEntry, AppMcpParseError, AppMcpParsedServer } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { mcpConflictDetails, mcpErrorMessage, mcpTargetOf } from './useMcpEntries';

const PARSE_DEBOUNCE_MS = 300;

export interface McpEditorSubmitError {
  summary: string;
  detail: string;
  conflicts?: ReturnType<typeof mcpConflictDetails>;
}

export function useMcpEntryEditor(options: {
  open: MaybeRefOrGetter<boolean>;
  entry: MaybeRefOrGetter<AppMcpEntry | null>;
  onSaved?: (mode: 'create' | 'update') => void;
  onFailed?: (detail: string) => void;
}) {
  const text = ref('');
  const configPath = ref('');
  const originalName = ref('');
  const loadingEntry = ref(false);
  const loadError = ref<string | null>(null);
  const parsing = ref(false);
  const parseErrors = ref<AppMcpParseError[]>([]);
  const parsedServers = ref<AppMcpParsedServer[]>([]);
  const submitting = ref(false);
  const submitPhase = ref<'testing' | 'saving'>('testing');
  const submitError = ref<McpEditorSubmitError | null>(null);

  let parseTimer: ReturnType<typeof setTimeout> | undefined;
  let parseGeneration = 0;
  let loadGeneration = 0;
  let activeController: AbortController | undefined;

  const isEdit = computed(() => toValue(options.entry) !== null);

  const editStructureError = computed<'multiple' | 'renamed' | undefined>(() => {
    if (!isEdit.value || parseErrors.value.length > 0 || parsedServers.value.length === 0) return undefined;
    if (parsedServers.value.length !== 1) return 'multiple';
    if (parsedServers.value[0]!.name !== originalName.value) return 'renamed';
    return undefined;
  });

  const isValidInput = computed(() =>
    text.value.trim() !== '' &&
    parseErrors.value.length === 0 &&
    parsedServers.value.length > 0 &&
    editStructureError.value === undefined,
  );

  const canSave = computed(() =>
    !loadingEntry.value && !parsing.value && !submitting.value && isValidInput.value,
  );

  function clearParseTimer(): void {
    if (parseTimer !== undefined) clearTimeout(parseTimer);
    parseTimer = undefined;
  }

  async function validateNow(value: string): Promise<void> {
    const generation = ++parseGeneration;
    if (value.trim() === '') {
      parsing.value = false;
      parseErrors.value = [];
      parsedServers.value = [];
      return;
    }
    parsing.value = true;
    try {
      const result = await getClientApi().parseMcpEntries(value);
      if (generation !== parseGeneration) return;
      parseErrors.value = result.errors;
      parsedServers.value = result.servers;
    } catch (error) {
      if (generation !== parseGeneration) return;
      parseErrors.value = [{ code: 'invalid-json', message: mcpErrorMessage(error) }];
      parsedServers.value = [];
    } finally {
      if (generation === parseGeneration) parsing.value = false;
    }
  }

  watch(text, (value) => {
    submitError.value = null;
    if (loadingEntry.value) return;
    clearParseTimer();
    parseTimer = setTimeout(() => {
      parseTimer = undefined;
      void validateNow(value);
    }, PARSE_DEBOUNCE_MS);
  });

  watch(
    () => toValue(options.open),
    (isOpen) => {
      clearParseTimer();
      if (!isOpen) {
        parseGeneration += 1;
        loadGeneration += 1;
        activeController?.abort();
        activeController = undefined;
        return;
      }
      const generation = ++loadGeneration;
      parseGeneration += 1;
      text.value = '';
      configPath.value = '';
      loadError.value = null;
      submitError.value = null;
      parseErrors.value = [];
      parsedServers.value = [];
      parsing.value = false;
      submitting.value = false;
      const target = toValue(options.entry);
      originalName.value = target?.name ?? '';
      if (target === null) {
        loadingEntry.value = false;
        return;
      }
      loadingEntry.value = true;
      void getClientApi()
        .readMcpEntry(mcpTargetOf(target), target.name)
        .then(async (content) => {
          if (generation !== loadGeneration) return;
          configPath.value = content.configPath;
          const formatted = JSON.stringify({ mcpServers: { [content.name]: content.entry } }, null, 2);
          loadingEntry.value = false;
          text.value = formatted;
          await validateNow(formatted);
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
    clearParseTimer();
    activeController?.abort();
  });

  function cancel(): void {
    clearParseTimer();
    parseGeneration += 1;
    loadGeneration += 1;
    activeController?.abort();
    activeController = undefined;
    submitting.value = false;
  }

  async function submit(): Promise<boolean> {
    if (!canSave.value) return false;
    const controller = new AbortController();
    activeController = controller;
    submitting.value = true;
    submitPhase.value = 'testing';
    submitError.value = null;

    try {
      if (parseTimer !== undefined) {
        clearParseTimer();
        parseTimer = undefined;
        await validateNow(text.value);
      }
      if (controller.signal.aborted || !isValidInput.value) return false;

      const servers = parsedServers.value.map((server) => ({ name: server.name, entry: server.entry }));
      const currentEntry = toValue(options.entry);
      const mode: 'create' | 'update' = currentEntry !== null ? 'update' : 'create';
      const target = currentEntry === null ? { scope: 'global' as const } : mcpTargetOf(currentEntry);
      const projectId = target.scope === 'project' ? target.projectId : undefined;
      const api = getClientApi();
      for (const server of servers) {
        const { enabled: _enabled, ...probeEntry } = server.entry;
        const result = await api.testMcpEntry(
          {
            name: server.name,
            entry: probeEntry,
            ...(projectId === undefined ? {} : { projectId }),
          },
          { signal: controller.signal },
        );
        if (result.status === 'failed') {
          const detail = `${server.name}: ${result.message}`;
          submitError.value = { summary: detail, detail };
          options.onFailed?.(detail);
          return false;
        }
      }
      submitPhase.value = 'saving';
      await api.saveMcpEntries(target, mode, servers);
      if (controller.signal.aborted) return false;
      submitting.value = false;
      activeController = undefined;
      options.onSaved?.(mode);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      const conflicts = mcpConflictDetails(error);
      const detail = mcpErrorMessage(error);
      submitError.value = { summary: detail, detail, ...(conflicts.length > 0 ? { conflicts } : {}) };
      options.onFailed?.(detail);
      return false;
    } finally {
      if (activeController === controller) {
        submitting.value = false;
        activeController = undefined;
      }
    }
  }

  return {
    text,
    configPath,
    originalName,
    loadingEntry,
    loadError,
    parsing,
    parseErrors,
    submitting,
    submitPhase,
    submitError,
    editStructureError,
    canSave,
    cancel,
    submit,
  };
}
