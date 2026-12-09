import { onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PromptAttachment } from '@moonshot-ai/app-client/client';
import { useCacheHintPreference } from '@moonshot-ai/app-client/composables';
import type { AttachmentEntry } from '@moonshot-ai/app-composer/features/attachment';
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';
import {
  cacheHintConfigSchema,
  evaluateCacheHint,
  type CacheHintConfig,
} from '@moonshot-ai/app-core/lib';

import { getKimiWebApi } from '../api';

export interface CacheHintPayload {
  text: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  editText?: string;
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string }[];
  forceQueue?: boolean;
}

type CacheHintAction = 'compact' | 'new' | 'continue' | 'never' | 'dismiss';
type CompactResult = 'sent' | 'queued' | 'duplicate' | 'compacting' | undefined;

export interface CacheHintDeps {
  sessionId: () => string | undefined;
  sessionLoading: () => boolean;
  working: () => boolean;
  contextTokens: () => number | undefined;
  modelId: () => string | undefined;
  activeWorkspaceId: () => string | undefined;
  updatedAt: () => string | undefined;
  submit: (payload: CacheHintPayload) => void;
  clearComposer: () => void;
  compact: () => Promise<CompactResult>;
  startSessionAndSend: (workspaceId: string, payload: CacheHintPayload) => Promise<boolean>;
  openNewSessionDraft: (workspaceId: string) => boolean;
  notify: (input: { severity: 'info' | 'warning'; title: string }) => void;
}

const CONFIG_CACHE_MS = 5 * 60_000;
const COARSE_IDLE_FLOOR_MS = 60_000;

export function useCacheHint(deps: CacheHintDeps) {
  const { t } = useI18n();
  const { cacheHintEnabled, setCacheHintEnabled } = useCacheHintPreference();
  const open = ref(false);
  const idleSeconds = ref(0);
  const totalTokens = ref(0);

  let settle: ((action: CacheHintAction) => void) | null = null;
  let pending: CacheHintPayload | undefined;
  let lastActivityAt: number | undefined;
  let idlePrompted = false;
  const resumeChecked = new Set<string>();
  let configCache: { at: number; value: CacheHintConfig | null } | null = null;
  let configPromise: Promise<CacheHintConfig | null> | null = null;

  onUnmounted(() => {
    settle?.('dismiss');
    settle = null;
  });

  function resetBaseline(updatedAt: string | undefined): void {
    const parsed = updatedAt === undefined ? Number.NaN : Date.parse(updatedAt);
    lastActivityAt = Number.isFinite(parsed) ? parsed : undefined;
    idlePrompted = false;
  }

  function noteActivity(): void {
    lastActivityAt = Date.now();
    idlePrompted = false;
  }

  async function loadConfig(): Promise<CacheHintConfig | null> {
    if (configCache !== null && Date.now() - configCache.at < CONFIG_CACHE_MS) {
      return configCache.value;
    }
    configPromise ??= getKimiWebApi()
      .getClientConfig('estimated_cache_duration', { background: true })
      .then((raw) => {
        const parsed = cacheHintConfigSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      })
      .catch(() => null)
      .finally(() => {
        configPromise = null;
      });
    const value = await configPromise;
    configCache = { at: Date.now(), value };
    return value;
  }

  async function show(
    idle: number,
    tokens: number,
    payload?: CacheHintPayload,
  ): Promise<void> {
    open.value = true;
    idleSeconds.value = idle;
    totalTokens.value = tokens;
    idlePrompted = true;
    const action = await new Promise<CacheHintAction>((resolve) => {
      settle = resolve;
    });
    open.value = false;
    settle = null;
    await runAction(action, payload);
  }

  function onSelect(action: CacheHintAction): void {
    settle?.(action);
  }

  function onClose(): void {
    settle?.('dismiss');
  }

  async function runAction(
    action: CacheHintAction,
    payload: CacheHintPayload | undefined,
  ): Promise<void> {
    if (action === 'dismiss') {
      pending = undefined;
      return;
    }
    if (action === 'never') setCacheHintEnabled(false);
    if (action === 'compact') {
      let result: CompactResult;
      try {
        result = await deps.compact();
      } catch {
        result = undefined;
      }
      if (result === undefined) {
        pending = undefined;
        deps.notify({ severity: 'warning', title: t('commands.cacheHint.compactFailed') });
        return;
      }
    }
    if (action === 'new') {
      const workspaceId = deps.activeWorkspaceId();
      let sent = false;
      if (payload !== undefined && workspaceId !== undefined) {
        try {
          sent = await deps.startSessionAndSend(workspaceId, payload);
        } catch {
          sent = false;
        }
      }
      pending = undefined;
      if (payload === undefined) {
        if (workspaceId !== undefined) deps.openNewSessionDraft(workspaceId);
      } else if (sent) {
        deps.clearComposer();
      } else {
        deps.notify({ severity: 'warning', title: t('commands.cacheHint.newSessionFailed') });
      }
      return;
    }
    if (payload !== undefined) {
      const next = payload;
      pending = undefined;
      deps.submit(next);
    }
  }

  async function maybeShowOnResume(): Promise<void> {
    const sessionId = deps.sessionId();
    if (sessionId === undefined || deps.sessionLoading() || deps.working()) return;
    if (resumeChecked.has(sessionId)) return;
    if (!cacheHintEnabled.value) {
      resumeChecked.add(sessionId);
      return;
    }
    const updatedAt = deps.updatedAt();
    const parsed = updatedAt === undefined ? Number.NaN : Date.parse(updatedAt);
    if (!Number.isFinite(parsed)) return;
    const totalTokens = deps.contextTokens();
    const modelId = deps.modelId();
    if (totalTokens === undefined || modelId === undefined) return;
    resumeChecked.add(sessionId);
    lastActivityAt = Math.max(lastActivityAt ?? 0, parsed);
    const config = await loadConfig();
    if (deps.sessionId() !== sessionId || deps.sessionLoading() || deps.working()) return;
    const decision = evaluateCacheHint({
      now: Date.now(),
      lastActiveAt: Math.max(parsed, lastActivityAt ?? 0),
      totalTokens,
      modelId,
      config,
      dismissed: !cacheHintEnabled.value,
    });
    if (decision.kind !== 'hint') return;
    await show(decision.idleSeconds, decision.totalTokens);
  }

  async function maybeInterceptSubmit(payload: CacheHintPayload): Promise<boolean> {
    if (pending !== undefined) return true;
    if (open.value) {
      pending = payload;
      return true;
    }
    if (payload.forceQueue || !cacheHintEnabled.value || idlePrompted) return false;
    if (deps.sessionLoading() || deps.working()) return false;
    if (lastActivityAt === undefined) return false;
    if (Date.now() - lastActivityAt < COARSE_IDLE_FLOOR_MS) return false;
    const sessionId = deps.sessionId();
    const config = await loadConfig();
    if (sessionId === undefined || deps.sessionId() !== sessionId) return false;
    const decision = evaluateCacheHint({
      now: Date.now(),
      lastActiveAt: lastActivityAt,
      totalTokens: deps.contextTokens(),
      modelId: deps.modelId(),
      config,
      dismissed: !cacheHintEnabled.value,
    });
    if (decision.kind !== 'hint') return false;
    pending = payload;
    await show(decision.idleSeconds, decision.totalTokens, payload);
    return true;
  }

  return {
    open,
    idleSeconds,
    totalTokens,
    resetBaseline,
    noteActivity,
    maybeShowOnResume,
    maybeInterceptSubmit,
    onSelect,
    onClose,
  };
}
