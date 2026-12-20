import type { Session } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';

import { HANDOVER_START_PROMPT, TOWER_TEARDOWN_PROMPT } from '../constant/kimi-tui';
import { formatErrorMessage } from '../utils/event-payload';
import type { SlashCommandHost } from './dispatch';

export async function handleTowerCommand(host: SlashCommandHost, args: string): Promise<void> {
  const input = args.trim();
  const sub = input.toLowerCase();

  if (sub === 'on') {
    await applyTowerMode(host, true);
    return;
  }
  if (sub === 'off') {
    await applyTowerMode(host, false);
    return;
  }
  if (sub === '' || sub === 'status') {
    const session = await requireSessionEnsured(host);
    if (session === undefined) return;
    try {
      const [title, ...rest] = (await session.getTowerStatus()).split('\n');
      host.showNotice(
        title ?? t({ en: 'Tower status', zh: 'Tower 状态' }),
        rest.length > 0 ? rest.join('\n') : undefined,
      );
    } catch (error) {
      host.showError(
        t({
          en: `Failed to read tower status: ${formatErrorMessage(error)}`,
          zh: `读取 Tower 状态失败：${formatErrorMessage(error)}`,
        }),
      );
    }
    return;
  }
  if (sub === 'teardown') {
    host.sendNormalUserInput(TOWER_TEARDOWN_PROMPT);
    return;
  }
  if (sub === 'handover' || sub.startsWith('handover ')) {
    const rest = input.slice('handover'.length).trim();
    if (!(await setTowerMode(host, true))) return;
    host.showNotice(
      'Handover: 收集契约中',
      '将先盘点当前 Tower 板上已有任务、在跑 worker 和既定目标，再给出贴合现场的交接候选；交接开始后你发来的任何一条消息（任何交互）都会立即退出交接并恢复原权限，在跑 worker 不会被杀。',
    );
    host.sendNormalUserInput(
      rest.length === 0 ? HANDOVER_START_PROMPT : `${HANDOVER_START_PROMPT}\n\nThe human's initial notes for this handover:\n${rest}`,
    );
    return;
  }

  await startTowerWithBase(host, input);
}

async function startTowerWithBase(host: SlashCommandHost, base: string): Promise<void> {
  const wasActive = host.state.appState.towerMode;
  if (!(await setTowerMode(host, true, base))) return;
  host.showNotice(
    wasActive
      ? t({ en: `Tower base: ${base}`, zh: `Tower 基准分支：${base}` })
      : t({ en: `Tower mode: ON (base: ${base})`, zh: `Tower 模式：开启（基准分支：${base}）` }),
  );
}

async function applyTowerMode(host: SlashCommandHost, enabled: boolean): Promise<void> {
  const wasActive = host.state.appState.towerMode;
  if (!(await setTowerMode(host, enabled))) return;
  if (wasActive === enabled) {
    host.showStatus(
      t({
        en: `Tower mode is already ${enabled ? 'on' : 'off'}.`,
        zh: enabled ? 'Tower 模式已经是开启状态。' : 'Tower 模式已经是关闭状态。',
      }),
    );
    return;
  }
  host.showNotice(
    enabled
      ? t({ en: 'Tower mode: ON', zh: 'Tower 模式：开启' })
      : t({ en: 'Tower mode: OFF', zh: 'Tower 模式：关闭' }),
  );
}

async function setTowerMode(
  host: SlashCommandHost,
  enabled: boolean,
  base?: string,
): Promise<boolean> {
  const session = await requireSessionEnsured(host);
  if (session === undefined) return false;
  try {
    await session.setTowerMode(enabled, base);
    const status = await session.getStatus();
    const effective = status.towerMode ?? false;
    if (effective !== enabled) {
      host.setAppState({ towerMode: effective });
      host.showError(
        enabled
          ? t({
              en: 'Tower mode could not be enabled — another session owns this workspace tower, or the experiment is off / was just turned on and needs a restart.',
              zh: '无法开启 Tower 模式：可能另一个会话正在使用这个工作区的 Tower，也可能是实验室中的 Tower 没有开启，或刚开启还没有重启。',
            })
          : t({ en: 'Tower mode could not be disabled.', zh: '无法关闭 Tower 模式。' }),
      );
      return false;
    }
    if (enabled) {
      host.setAppState({
        towerMode: true,
        planMode: status.planMode,
        swarmMode: status.swarmMode ?? false,
      });
      if (status.swarmMode !== true) host.state.swarmModeEntry = undefined;
    } else {
      host.setAppState({ towerMode: false });
    }
    return true;
  } catch (error) {
    host.showError(
      t({
        en: `Failed to ${enabled ? 'enable' : 'disable'} tower mode: ${formatErrorMessage(error)}`,
        zh: enabled
          ? `开启 Tower 模式失败：${formatErrorMessage(error)}`
          : `关闭 Tower 模式失败：${formatErrorMessage(error)}`,
      }),
    );
    return false;
  }
}

async function requireSessionEnsured(host: SlashCommandHost): Promise<Session | undefined> {
  if (host.session !== undefined) return host.session;
  return host.ensureSession();
}
