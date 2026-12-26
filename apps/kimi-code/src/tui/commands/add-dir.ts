import { t } from '#/tui/i18n';
import { NO_ACTIVE_SESSION_MESSAGE } from '../constant/kimi-tui';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import type { SlashCommandHost } from './dispatch';
import { slashBusyMessage, slashCommandBusyReason } from './resolve';

type AddDirChoice = 'session' | 'remember' | 'cancel';

export async function handleAddDirCommand(host: SlashCommandHost, args: string): Promise<void> {
  const input = args.trim();
  let session = host.session;

  if (input.length === 0 || input.toLowerCase() === 'list') {
    const additionalDirs = session?.summary?.additionalDirs ?? host.state.appState.additionalDirs;
    if (additionalDirs.length === 0) {
      host.showStatus(
        t({ en: 'No additional directories configured.', zh: '还没有添加额外的工作目录。' }),
      );
      return;
    }
    host.showStatus(formatAdditionalDirsStatus(additionalDirs));
    return;
  }

  if (session === undefined) {
    session = await host.ensureSession();
    if (session === undefined) return;
    const busyReason = slashCommandBusyReason({
      isStreaming: host.state.appState.streamingPhase !== 'idle',
      isCompacting: host.state.appState.isCompacting,
    });
    if (busyReason !== undefined) {
      host.showError(slashBusyMessage('add-dir', busyReason));
      return;
    }
  }

  host.mountEditorReplacement(
    new ChoicePickerComponent({
      title: t({ en: `Add directory to workspace: ${input}`, zh: `将目录添加到工作空间：${input}` }),
      hint: t({
        en: '↑↓ navigate · Enter confirm · Esc cancel',
        zh: '↑↓ 移动 · Enter 确认 · Esc 取消',
      }),
      options: [
        {
          value: 'session',
          label: t({ en: 'Yes, for this session', zh: '添加，仅用于本次会话' }),
        },
        {
          value: 'remember',
          label: t({ en: 'Yes, and remember this directory', zh: '添加，并记住这个目录' }),
        },
        {
          value: 'cancel',
          label: t({ en: 'No', zh: '不添加' }),
        },
      ],
      onSelect: (value) => {
        void handleAddDirChoice(host, session.id, input, value as AddDirChoice);
      },
      onCancel: () => {
        host.restoreEditor();
        host.showStatus(
          t({
            en: `Did not add ${input} as a working directory.`,
            zh: `没有把 ${input} 添加为工作目录。`,
          }),
        );
      },
    }),
  );
}

function formatAdditionalDirsStatus(additionalDirs: readonly string[]): string {
  return [
    t({ en: 'Additional directories:', zh: '额外的工作目录：' }),
    ...additionalDirs.map((dir) => `  ${dir}`),
  ].join('\n');
}

async function handleAddDirChoice(
  host: SlashCommandHost,
  sessionId: string,
  path: string,
  choice: AddDirChoice,
): Promise<void> {
  host.restoreEditor();

  if (choice === 'cancel') {
    host.showStatus(
      t({ en: `Did not add ${path} as a working directory.`, zh: `没有把 ${path} 添加为工作目录。` }),
    );
    return;
  }

  const session = host.session;
  if (session === undefined || session.id !== sessionId) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }

  try {
    const result = await session.addAdditionalDir(path, { persist: choice === 'remember' });
    host.setAppState({ additionalDirs: result.additionalDirs });
    host.refreshSlashCommandAutocomplete();
    host.showStatus(
      result.persisted
        ? t({
            en: `Added workspace directory:\n  ${path}\n  Remembered in the workspace registry`,
            zh: `已将目录添加到工作空间：\n  ${path}\n  已记入工作空间注册表`,
          })
        : t({
            en: `Added workspace directory:\n  ${path}\n  For this session only`,
            zh: `已将目录添加到工作空间：\n  ${path}\n  仅用于本次会话`,
          }),
      'success',
    );
  } catch (error) {
    host.showError(error instanceof Error ? error.message : String(error));
  }
}
