import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_INIT_PROMPT } from '@moonshot-ai/kimi-code-sdk/lite';

import { detectInstallSource } from '#/cli/update/source';
import { t } from '#/tui/i18n';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { detectShellEnvironment } from '#/utils/process/shell-env';
import { resumeInDirectoryCommand } from '#/utils/resume-command';
import { LLM_NOT_SET_MESSAGE, NO_ACTIVE_SESSION_MESSAGE } from '../constant/kimi-tui';
import { formatErrorMessage } from '../utils/event-payload';
import { buildExportMarkdown } from '../utils/export-markdown';
import { nextTranscriptId } from '../utils/transcript-id';
import { hasUnavailableSessionModel } from '../utils/model-switch';
import { sessionWorkDir } from '../utils/session-work-dir';
import type { SlashCommandHost } from './dispatch';

export async function handleTitleCommand(host: SlashCommandHost, args: string): Promise<void> {
  const title = args.trim();
  if (title.length === 0) {
    const current = host.state.appState.sessionTitle;
    host.showStatus(
      current !== null && current.length > 0
        ? t({ en: `Session title: ${current}`, zh: `会话标题：${current}` })
        : t({
            en: `Session title: (not set) — id: ${host.state.appState.sessionId}`,
            zh: `还没有设置会话标题，会话 ID：${host.state.appState.sessionId}`,
          }),
    );
    return;
  }

  let session = host.session;
  if (session === undefined) {
    session = await host.ensureSession();
    if (session === undefined) return;
  }

  const newTitle = title.slice(0, 200);
  try {
    await host.harness.renameSession({ id: session.id, title: newTitle });
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t({ en: `Failed to set title: ${msg}`, zh: `设置标题失败：${msg}` }));
    return;
  }
  host.showStatus(
    t({ en: `Session title set to: ${newTitle}`, zh: `会话标题已设为「${newTitle}」` }),
  );
}

export async function handleForkCommand(host: SlashCommandHost, _args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }

  try {
    const forked = await host.harness.forkSession({ id: session.id });
    const forkId = forked.id;
    try {
      await forked.close();
    } catch (error) {
      const msg = formatErrorMessage(error);
      host.showError(
        t({
          en: `Session forked (${forkId}), but failed to release its environment: ${msg}`,
          zh: `已 fork 会话（${forkId}），但释放它的运行环境失败：${msg}`,
        }),
      );
      return;
    }
    const command = resumeInDirectoryCommand(host.state.appState.workDir, forkId);
    let clipboardNote: string;
    try {
      const method = await copyTextToClipboard(command.clipboard);
      clipboardNote =
        method === 'native'
          ? t({ en: 'Command copied to clipboard', zh: '命令已复制到剪贴板' })
          : t({
              en: 'Command copied via terminal escape sequence (unverified)',
              zh: '命令已通过终端转义序列复制（无法确认是否成功）',
            });
    } catch {
      clipboardNote = t({ en: 'Failed to copy command to clipboard', zh: '复制命令到剪贴板失败' });
    }
    host.showStatus(
      t({
        en:
          `Session forked (${forkId}). Still in the original session; switch to the fork via /sessions.\n` +
          `  To enter the fork in a new process, run:${command.shown}\n` +
          `  ${clipboardNote}`,
        zh:
          `已 fork 会话（${forkId}）。当前仍在原会话，运行 /sessions 可以切换过去。\n` +
          `  要在新进程中打开，运行：${command.shown.replace(/^ /, '')}\n` +
          `  ${clipboardNote}`,
      }),
    );
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t({ en: `Failed to fork session: ${msg}`, zh: `fork 会话失败：${msg}` }));
  }
}

export async function handleExportMdCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }

  host.showStatus(t({ en: 'Exporting session as Markdown…', zh: '正在将会话导出为 Markdown…' }));
  try {
    const context = await session.getContext();
    if (context.history.length === 0) {
      host.showError(t({ en: 'No messages to export.', zh: '没有可导出的消息。' }));
      return;
    }

    const now = new Date();
    const shortId = session.id.slice(0, 8);
    const timestamp = now.toISOString().replaceAll(/[-:]/g, '').replace(/T/, '-').slice(0, 15);
    const defaultName = `kimi-export-${shortId}-${timestamp}.md`;

    const trimmedArgs = args.trim();
    const outputPath = trimmedArgs.length > 0
      ? resolve(trimmedArgs)
      : resolve(host.state.appState.workDir, defaultName);

    const md = buildExportMarkdown({
      sessionId: session.id,
      workDir: sessionWorkDir(host.state.appState),
      history: context.history,
      tokenCount: context.tokenCount,
      now,
    });

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, md, 'utf-8');

    host.showNotice(
      t({
        en: `Exported ${String(context.history.length)} messages`,
        zh: `已导出 ${String(context.history.length)} 条消息`,
      }),
      outputPath,
      pathToFileURL(outputPath).href,
    );
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t({ en: `Failed to export session: ${msg}`, zh: `导出会话失败：${msg}` }));
  }
}

export async function handleExportDebugZipCommand(host: SlashCommandHost): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }

  host.showStatus(t({ en: 'Exporting session…', zh: '正在导出会话…' }));
  try {
    const installSource = await detectInstallSource();
    const shellEnv = detectShellEnvironment();
    const result = await host.harness.exportSession({
      id: session.id,
      version: host.state.appState.version,
      installSource,
      shellEnv,
      includeGlobalLog: true,
    });
    host.showNotice(
      t({ en: 'Export complete', zh: '导出完成' }),
      result.zipPath,
      pathToFileURL(result.zipPath).href,
    );
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t({ en: `Failed to export session: ${msg}`, zh: `导出会话失败：${msg}` }));
  }
}

export async function handleInitCommand(host: SlashCommandHost): Promise<void> {
  const session = host.session;
  if (host.state.appState.model.trim().length === 0 || session === undefined) {
    host.showError(t(LLM_NOT_SET_MESSAGE));
    return;
  }
  if (hasUnavailableSessionModel(host)) return;

  host.beginSessionRequest();
  try {
    await session.init();
    host.appendTranscriptEntry({
      id: nextTranscriptId(),
      kind: 'user',
      turnId: undefined,
      renderMode: 'plain',
      content: DEFAULT_INIT_PROMPT,
    });
    host.track('init_complete');
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    host.failSessionRequest(t({ en: `Init failed: ${msg}`, zh: `/init 失败：${msg}` }));
  }
}
