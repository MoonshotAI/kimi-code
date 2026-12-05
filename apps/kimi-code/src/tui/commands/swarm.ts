import type { PermissionMode } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';

import {
  SwarmStartPermissionPromptComponent,
  type SwarmStartPermissionChoice,
} from '../components/dialogs/swarm-start-permission-prompt';
import {
  SwarmModeMarkerComponent,
  type SwarmModeMarkerState,
} from '../components/messages/swarm-markers';
import { getLlmNotSetMessage, getNoActiveSessionMessage } from '../constant/kimi-tui';
import { formatErrorMessage } from '../utils/event-payload';
import { permissionModeDescription, permissionModeDisplayName } from '../utils/permission-mode';
import { nextTranscriptId } from '../utils/transcript-id';
import type { SlashCommandHost } from './dispatch';

export async function handleSwarmCommand(host: SlashCommandHost, args: string): Promise<void> {
  if (host.session === undefined) {
    host.showError(getNoActiveSessionMessage());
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
    host.showError(getLlmNotSetMessage());
    return;
  }

  if (host.state.appState.permissionMode === 'manual') {
    showSwarmStartPermissionPrompt(
      host,
      `/swarm ${prompt}`,
      t('tui.statusMessages.swarmTaskNotStarted'),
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
    }),
  );
}

async function startSwarmWithPermission(
  host: SlashCommandHost,
  prompt: string,
  choice: SwarmStartPermissionChoice,
): Promise<void> {
  const previousMode = host.state.appState.permissionMode;
  const switched = choice !== previousMode && (choice === 'auto' || choice === 'yolo');
  if (switched) {
    if (!(await setPermissionForSwarm(host, choice))) return;
  }
  const started = await startSwarmTask(host, prompt);
  // The permission switch only exists to run this swarm task. If the task
  // never starts (e.g. setSwarmMode failed), restore the previous mode so
  // the session is not left more permissive than before.
  if (!started && switched) {
    await setPermissionForSwarm(host, previousMode);
  }
}

async function setPermissionForSwarm(
  host: SlashCommandHost,
  mode: PermissionMode,
): Promise<boolean> {
  try {
    await host.requireSession().setPermission(mode);
  } catch (error) {
    host.showError(t('tui.messages.swarmPermissionFailed', { error: formatErrorMessage(error) }));
    return false;
  }
  host.setAppState({ permissionMode: mode });
  host.showNotice(
    t('tui.statusMessages.permissionModeChanged', { mode: permissionModeDisplayName(mode) }),
  );
  host.showStatus(permissionModeDescription(mode), 'warning');
  return true;
}

async function startSwarmTask(host: SlashCommandHost, prompt: string): Promise<boolean> {
  if (!host.state.appState.swarmMode && !(await setSwarmMode(host, true, 'task'))) {
    return false;
  }
  renderSwarmModeMarker(host, 'active');
  host.sendNormalUserInput(prompt);
  return true;
}

async function applySwarmMode(
  host: SlashCommandHost,
  enabled: boolean,
  commandText: string,
): Promise<void> {
  if (enabled && host.state.appState.swarmMode) {
    host.showStatus(t('tui.statusMessages.swarmModeAlreadyOn'));
    return;
  }
  if (!enabled && !host.state.appState.swarmMode) {
    host.showStatus(t('tui.statusMessages.swarmModeAlreadyOff'));
    return;
  }
  if (enabled && host.state.appState.permissionMode === 'manual') {
    showSwarmStartPermissionPrompt(
      host,
      commandText,
      t('tui.statusMessages.swarmModeNotEnabled'),
      async (choice) => {
        if (
          (choice === 'auto' || choice === 'yolo') &&
          !(await setPermissionForSwarm(host, choice))
        ) {
          return;
        }
        if (!(await setSwarmMode(host, true, 'manual'))) return;
        renderSwarmModeMarker(host, 'active');
      },
    );
    return;
  }
  if (!(await setSwarmMode(host, enabled, 'manual'))) return;
  renderSwarmModeMarker(host, enabled ? 'active' : 'inactive');
}

async function setSwarmMode(
  host: SlashCommandHost,
  enabled: boolean,
  trigger: 'manual' | 'task',
): Promise<boolean> {
  const session = host.requireSession();
  try {
    await session.setSwarmMode(enabled, trigger);
    // The engine may refuse (a conflicting mode it cannot leave), so confirm
    // the mode actually took before reporting success, like `/tower` does. The
    // read must not *gate* the state write: a failed read is not evidence of
    // success, and reconciling to a value we could not read would strand the
    // UI on a mode the engine may already have left.
    const status = await session.getStatus().catch(() => null);
    // Only a *reported* disagreement is evidence the engine refused. A missing
    // field means this view does not carry the flag, not that the mode is off.
    const reported = status?.swarmMode;
    if (reported !== undefined && reported !== enabled) {
      host.setAppState({ swarmMode: reported });
      host.state.swarmModeEntry = reported ? trigger : undefined;
      host.showError(
        t('tui.messages.swarmToggleFailed', {
          action: enabled ? t('tui.messages.swarmEnable') : t('tui.messages.swarmDisable'),
          error: t('tui.messages.swarmModeDidNotChange'),
        }),
      );
      return false;
    }
  } catch (error) {
    host.showError(
      t('tui.messages.swarmToggleFailed', {
        action: enabled ? t('tui.messages.swarmEnable') : t('tui.messages.swarmDisable'),
        error: formatErrorMessage(error),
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

function renderSwarmModeMarker(host: SlashCommandHost, state: SwarmModeMarkerState): void {
  host.appendTranscriptEntry(
    {
      id: nextTranscriptId(),
      kind: 'status',
      turnId: undefined,
      renderMode: 'plain',
      content: state,
    },
    new SwarmModeMarkerComponent(state),
  );
}
