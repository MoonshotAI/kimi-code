import {
  effectiveModelAlias,
  type KimiConfig,
  type ModelAlias,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { t, type LocalizedText } from '#/tui/i18n';

import type { SlashCommandHost } from '../commands/dispatch';
import { defaultThinkingEffortFor, modelDisplayName } from '../components/dialogs/model-selector';
import type { AppState, ModelSwitchPersistence } from '../types';
import { formatErrorMessage } from './event-payload';
import { thinkingEffortFromConfig, thinkingEffortToConfig } from './thinking-config';

export const MODEL_SWITCH_CACHE_WARNING: LocalizedText = {
  en: 'Note: Switching models invalidates the existing prompt cache. Use /new to avoid extra token costs.',
  zh: '注意：切换模型会让已有的提示词缓存失效。用 /new 新建会话，可以避免额外的 tokens 消耗。',
};

export function thinkingEffortText(effort: ThinkingEffort): string {
  if (effort === 'on') return t({ en: effort, zh: '开启' });
  return effort === 'off' ? t({ en: effort, zh: '关闭' }) : effort;
}

export function hasConversationHistory(host: SlashCommandHost): boolean {
  if (host.state.transcriptEntries.some((entry) => entry.kind === 'user' && entry.bullet !== '')) {
    return true;
  }
  return (host.session?.getResumeState()?.agents['main']?.userTurnCount ?? 0) > 0;
}

export function effectiveModelForHost(host: SlashCommandHost, model: ModelAlias): ModelAlias {
  const providerType = host.state.appState.availableProviders[model.provider]?.type;
  return effectiveModelAlias(model, providerType ?? model.protocol);
}

export function lazyModelSelection(
  config: KimiConfig,
  alias: string | undefined,
): Partial<AppState> {
  const patch: Partial<AppState> =
    alias === undefined ? { model: '', maxContextTokens: 0 } : { model: alias };
  const raw = alias === undefined ? undefined : config.models?.[alias];
  if (raw?.maxContextSize !== undefined) {
    patch.maxContextTokens = raw.maxContextSize;
  }
  const effort = thinkingEffortFromConfig(config.thinking);
  if (effort !== undefined) {
    patch.thinkingEffort = effort;
  } else if (raw !== undefined) {
    const providerType = config.providers?.[raw.provider]?.type;
    patch.thinkingEffort = defaultThinkingEffortFor(
      effectiveModelAlias(raw, providerType ?? raw.protocol),
    );
  }
  return patch;
}

export type { ModelSwitchPersistence } from '../types';

export function hasUnavailableSessionModel(
  host: Pick<SlashCommandHost, 'session' | 'state' | 'showError'>,
): boolean {
  if (host.session === undefined) return false;
  const { model, availableModels } = host.state.appState;
  if (model.trim().length === 0 || availableModels[model] !== undefined) return false;
  host.showError(
    t({
      en: `Model "${model}" is not configured in config.toml. Use /model to select an available model.`,
      zh: `config.toml 中没有配置模型「${model}」。运行 /model 选择可用的模型。`,
    }),
  );
  return true;
}

function currentTurnSentRequest(host: SlashCommandHost): boolean {
  const { turnId, step } = host.streamingUI.getTurnContext();
  return turnId !== undefined && step > 0;
}

export async function performModelSwitch(
  host: SlashCommandHost,
  alias: string,
  effort: ThinkingEffort,
  persist: ModelSwitchPersistence,
  options?: { readonly appliesNextTurn?: boolean },
): Promise<boolean> {
  let session = host.session;
  if (session === undefined) {
    await host.waitForSessionAssembly();
    session = host.session;
  }
  const phase = host.state.appState.streamingPhase;
  const appliesNextTurn =
    options?.appliesNextTurn ??
    (host.state.appState.isCompacting ||
      phase === 'shell' ||
      (phase !== 'idle' && currentTurnSentRequest(host)));
  const prevModel = host.state.appState.model;
  const prevEffort = host.state.appState.thinkingEffort;
  const modelChanged = alias !== prevModel;
  const effortChanged = effort !== prevEffort;
  const runtimeChanged = modelChanged || effortChanged;
  let effectiveAlias = alias;
  let effectiveEffort = effort;

  try {
    if (session === undefined && runtimeChanged) {
      await host.authFlow.activateModelAfterLogin(alias, effort);
    } else if (session !== undefined) {
      if (alias !== prevModel) {
        await session.setModel(alias);
      }
      if (effort !== prevEffort) {
        await session.setThinking(effort);
      }
      const status = await session.getStatus();
      effectiveAlias = status.model ?? alias;
      effectiveEffort = status.thinkingEffort;
    }
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t({ en: `Failed to switch model: ${msg}`, zh: `切换模型失败：${msg}` }));
    return false;
  }

  if (session === undefined) {
    effectiveAlias = host.state.appState.model;
    effectiveEffort = host.state.appState.thinkingEffort;
  }
  const effectiveModelChanged = effectiveAlias !== prevModel;
  const effectiveEffortChanged = effectiveEffort !== prevEffort;
  const displayName = modelDisplayName(
    effectiveAlias,
    host.state.appState.availableModels[effectiveAlias],
  );
  host.setAppState({ model: effectiveAlias, thinkingEffort: effectiveEffort });
  if (session === undefined && runtimeChanged) {
    if (effectiveModelChanged) {
      host.track('model_switch', { model: effectiveAlias });
    }
    if (effectiveEffortChanged) {
      host.track('thinking_toggle', {
        enabled: effectiveEffort !== 'off',
        effort: effectiveEffort,
        from: prevEffort,
      });
    }
  }

  const saveDefault = persist !== 'session';
  let persisted = false;
  if (saveDefault) {
    try {
      persisted = await persistModelSelection(host, effectiveAlias, effectiveEffort);
    } catch (error) {
      const msg = formatErrorMessage(error);
      host.showError(
        t({
          en: `Switched to ${displayName}, but failed to save default: ${msg}`,
          zh: `已切换到 ${displayName}，但保存默认模型失败：${msg}`,
        }),
      );
      return false;
    }
  }

  const shownEffort = thinkingEffortText(effectiveEffort);
  let status: string;
  if (effectiveModelChanged) {
    status = saveDefault
      ? t({
          en: `Switched to ${displayName} with thinking ${shownEffort}.`,
          zh: `已切换到 ${displayName}（思考：${shownEffort}）。`,
        })
      : t({
          en: `Switched to ${displayName} with thinking ${shownEffort} for this session only.`,
          zh: `已切换到 ${displayName}（思考：${shownEffort}），仅本次会话有效。`,
        });
  } else if (effectiveEffortChanged) {
    status = saveDefault
      ? t({ en: `Thinking set to ${shownEffort}.`, zh: `思考强度已设为「${shownEffort}」。` })
      : t({
          en: `Thinking set to ${shownEffort} for this session only.`,
          zh: `思考强度已设为「${shownEffort}」，仅本次会话有效。`,
        });
  } else if (saveDefault && persisted) {
    status = t({
      en: `Saved ${displayName} with thinking ${shownEffort} as default.`,
      zh: `已把 ${displayName}（思考：${shownEffort}）设为默认模型。`,
    });
  } else {
    status = t({
      en: `Already using ${displayName} with thinking ${shownEffort}.`,
      zh: `已经在使用 ${displayName}（思考：${shownEffort}）。`,
    });
  }
  if (appliesNextTurn && (effectiveModelChanged || effectiveEffortChanged)) {
    status += t({ en: ' Takes effect from the next turn.', zh: '下一轮生效。' });
  }
  host.showStatus(status, 'success');
  return true;
}

async function persistModelSelection(
  host: SlashCommandHost,
  alias: string,
  effort: ThinkingEffort,
): Promise<boolean> {
  const config = await host.harness.getConfig({ reload: true });
  const model = host.state.appState.availableModels[alias];
  const thinking = thinkingEffortToConfig(
    effort,
    model === undefined ? undefined : effectiveModelForHost(host, model),
  );
  if (
    config.defaultModel === alias &&
    config.thinking?.enabled === thinking.enabled &&
    (thinking.effort === undefined || config.thinking?.effort === thinking.effort)
  ) {
    return false;
  }
  await host.harness.setConfig({
    defaultModel: alias,
    thinking,
  });
  return true;
}
