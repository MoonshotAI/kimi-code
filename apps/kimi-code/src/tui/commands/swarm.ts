import type { PermissionMode } from '@moonshot-ai/kimi-code-sdk';
import { TuiDomScreen } from '@moonshot-ai/pi-tui';

import { t, type LocalizedText } from '#/tui/i18n';

import {
  SwarmStartPermissionPromptComponent,
  type SwarmStartPermissionChoice,
} from '../components/dialogs/swarm-start-permission-prompt';
import {
  SwarmModeMarkerComponent,
  type SwarmModeMarkerState,
} from '../components/messages/swarm-markers';
import { LLM_NOT_SET_MESSAGE, NO_ACTIVE_SESSION_MESSAGE } from '../constant/kimi-tui';
import { DOCK_APPROVAL_ROWS } from '../constant/rendering';
import { formatErrorMessage } from '../utils/event-payload';
import { PERMISSION_MODE_DESCRIPTIONS, PERMISSION_MODE_DISPLAY_NAMES } from '../utils/permission-mode';
import type { SlashCommandHost } from './dispatch';

const SWARM_USAGE_NOTICE: LocalizedText = {
  en: "High usage: Swarm is built for large parallel jobs and can use many times the tokens of a normal task. Start small, and run /swarm off when you're done.",
  zh: '用量较大：Swarm 适合大型并行任务，消耗的 tokens 可能是普通任务的许多倍。建议从小任务开始，用完后运行 /swarm off 关闭。',
};

export async function handleSwarmCommand(host: SlashCommandHost, args: string): Promise<void> {
  if (host.session === undefined) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }

  const prompt = args.trim();
  const mode = swarmModeSubcommand(prompt);
  if (mode !== undefined) {
    await applySwarmMode(host, mode, `/swarm ${prompt}`);
    return;
  }

  if (prompt.length === 0) {
    await applySwarmMode(host, !host.state.appState.swarmMode, '/swarm');
    return;
  }

  if (host.state.appState.model.trim().length === 0) {
    host.showError(t(LLM_NOT_SET_MESSAGE));
    return;
  }

  if (host.state.appState.permissionMode === 'manual') {
    showSwarmStartPermissionPrompt(
      host,
      `/swarm ${prompt}`,
      t({ en: 'Swarm task not started.', zh: 'Swarm 任务未开始。' }),
      (choice) => startSwarmWithPermission(host, prompt, choice),
    );
    return;
  }

  await startSwarmTask(host, prompt);
}

function showSwarmStartPermissionPrompt(
  host: SlashCommandHost,
  commandText: string,
  cancelStatus: string,
  onSelect: (choice: SwarmStartPermissionChoice) => Promise<void>,
): void {
  const cancelStart = (): void => {
    host.restoreInputText(commandText);
    host.showStatus(cancelStatus);
  };
  host.mountEditorReplacement(
    new SwarmStartPermissionPromptComponent({
      onSelect: (choice) => {
        host.restoreEditor();
        void onSelect(choice);
      },
      onCancel: cancelStart,
      layout: host.state.ui instanceof TuiDomScreen ? { maxBodyRows: DOCK_APPROVAL_ROWS } : undefined,
    }),
  );
}

async function startSwarmWithPermission(
  host: SlashCommandHost,
  prompt: string,
  choice: SwarmStartPermissionChoice,
): Promise<void> {
  if (choice === 'auto' || choice === 'yolo') {
    if (!(await setPermissionForSwarm(host, choice))) return;
  }
  await startSwarmTask(host, prompt);
}

async function setPermissionForSwarm(host: SlashCommandHost, mode: PermissionMode): Promise<boolean> {
  try {
    await host.requireSession().setPermission(mode);
  } catch (error) {
    host.showError(
      t({
        en: `Failed to set permission mode: ${formatErrorMessage(error)}`,
        zh: `设置权限模式失败：${formatErrorMessage(error)}`,
      }),
    );
    return false;
  }
  host.setAppState({ permissionMode: mode });
  host.showNotice(
    t({
      en: `Permission mode: ${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}`,
      zh: `权限模式：${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}`,
    }),
  );
  host.showStatus(t(PERMISSION_MODE_DESCRIPTIONS[mode]), 'warning');
  return true;
}

async function startSwarmTask(host: SlashCommandHost, prompt: string): Promise<void> {
  if (!host.state.appState.swarmMode && !(await setSwarmMode(host, true, 'task'))) {
    return;
  }
  renderSwarmActivated(host);
  host.sendNormalUserInput(prompt);
}

async function applySwarmMode(
  host: SlashCommandHost,
  enabled: boolean,
  commandText: string,
): Promise<void> {
  if (enabled && host.state.appState.swarmMode) {
    host.showStatus(t({ en: 'Swarm mode is already on.', zh: 'Swarm 模式已经是开启状态。' }));
    return;
  }
  if (!enabled && !host.state.appState.swarmMode) {
    host.showStatus(t({ en: 'Swarm mode is already off.', zh: 'Swarm 模式已经是关闭状态。' }));
    return;
  }
  if (enabled && host.state.appState.permissionMode === 'manual') {
    const cancelStatus = t({ en: 'Swarm mode not enabled.', zh: 'Swarm 模式未开启。' });
    showSwarmStartPermissionPrompt(host, commandText, cancelStatus, async (choice) => {
      if ((choice === 'auto' || choice === 'yolo') && !(await setPermissionForSwarm(host, choice))) {
        return;
      }
      if (!(await setSwarmMode(host, true, 'manual'))) return;
      renderSwarmActivated(host);
    });
    return;
  }
  if (!(await setSwarmMode(host, enabled, 'manual'))) return;
  if (enabled) renderSwarmActivated(host);
  else renderSwarmModeMarker(host, 'inactive');
}

async function setSwarmMode(
  host: SlashCommandHost,
  enabled: boolean,
  trigger: 'manual' | 'task',
): Promise<boolean> {
  try {
    await host.requireSession().setSwarmMode(enabled, trigger);
  } catch (error) {
    host.showError(
      t({
        en: `Failed to ${enabled ? 'enable' : 'disable'} swarm mode: ${formatErrorMessage(error)}`,
        zh: enabled
          ? `开启 Swarm 模式失败：${formatErrorMessage(error)}`
          : `关闭 Swarm 模式失败：${formatErrorMessage(error)}`,
      }),
    );
    return false;
  }
  host.setAppState(enabled ? { swarmMode: true, towerMode: false } : { swarmMode: false });
  host.state.swarmModeEntry = enabled ? trigger : undefined;
  return true;
}

function swarmModeSubcommand(input: string): boolean | undefined {
  const command = input.toLowerCase();
  if (command === 'on') return true;
  if (command === 'off') return false;
  return undefined;
}

function renderSwarmActivated(host: SlashCommandHost): void {
  renderSwarmModeMarker(host, 'active');
  host.showStatus(t(SWARM_USAGE_NOTICE), 'warning');
}

function renderSwarmModeMarker(host: SlashCommandHost, state: SwarmModeMarkerState): void {
  host.state.transcriptContainer.addChild(
    new SwarmModeMarkerComponent(state),
  );
  host.state.ui.requestRender();
}
