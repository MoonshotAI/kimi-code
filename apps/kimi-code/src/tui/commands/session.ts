import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { detectInstallSource } from '#/cli/update/source';
import { t } from '#/i18n';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { detectShellEnvironment } from '#/utils/process/shell-env';
import { quoteShellArg } from '#/utils/shell-quote';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

import { getLlmNotSetMessage, getNoActiveSessionMessage } from '../constant/kimi-tui';
import { isAbortError } from '../utils/errors';
import { formatErrorMessage } from '../utils/event-payload';
import { buildExportMarkdown } from '../utils/export-markdown';
import { hasUnavailableSessionModel } from '../utils/model-switch';
import { sessionWorkDir } from '../utils/session-work-dir';
import type { SlashCommandHost } from './dispatch';

// ---------------------------------------------------------------------------
// Session commands
// ---------------------------------------------------------------------------

export async function handleTitleCommand(host: SlashCommandHost, args: string): Promise<void> {
  const title = args.trim();
  if (title.length === 0) {
    const current = host.state.appState.sessionTitle;
    host.showStatus(
      current !== null && current.length > 0
        ? t('tui.statusMessages.sessionTitle', { title: current })
        : t('tui.statusMessages.sessionTitleNotSet', { sessionId: host.state.appState.sessionId }),
    );
    return;
  }

  let session = host.session;
  if (session === undefined) {
    // Setting a title needs a live session; lazy-create it on first use (the
    // bare read-only form above works session-less).
    session = await host.ensureSession();
    if (session === undefined) return;
  }

  const newTitle = title.slice(0, 200);
  try {
    await host.harness.renameSession({ id: session.id, title: newTitle });
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.sessionFailedToSetTitle', { message: msg }));
    return;
  }
  host.showStatus(t('tui.statusMessages.sessionTitleSetTo', { title: newTitle }));
}

export async function handleForkCommand(host: SlashCommandHost, args: string): Promise<void> {
  void args;
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  try {
    const forked = await host.harness.forkSession({ id: session.id });
    const forkId = forked.id;
    try {
      await forked.close();
    } catch (error) {
      const msg = formatErrorMessage(error);
      host.showError(t('tui.messages.sessionForkReleaseFailed', { forkId, message: msg }));
      return;
    }
    // Stay in the source session: switching to the fork would close the
    // source, killing its in-flight turn and background tasks. The fork is
    // an independent copy the user can switch to explicitly via /sessions,
    // or enter from a new CLI process with the printed resume command.
    const command = forkResumeCommand(host.state.appState.workDir, forkId);
    let clipboardNote: string;
    try {
      const method = await copyTextToClipboard(command);
      // OSC 52 delivery is fire-and-forget: terminals without OSC 52 support
      // silently drop the sequence, so only native delivery may claim success
      // (same wording convention as /copy).
      clipboardNote =
        method === 'native'
          ? t('tui.messages.sessionForkCommandCopied')
          : t('tui.messages.sessionForkCommandCopiedUnverified');
    } catch {
      clipboardNote = t('tui.messages.sessionForkCommandCopyFailed');
    }
    host.showStatus(t('tui.messages.sessionForkedNotice', { forkId, command, clipboardNote }));
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.sessionFailedToFork', { message: msg }));
  }
}

function forkResumeCommand(workDir: string, forkId: string): string {
  const dir = quoteShellArg(workDir);
  // cmd.exe's `cd` only updates the given drive's remembered directory — a
  // terminal on a different drive stays put, and the resume then runs in the
  // wrong working directory. `pushd` switches drive + directory in both
  // cmd.exe and PowerShell (`cd /d` would break PowerShell).
  const changeDir = process.platform === 'win32' ? `pushd ${dir}` : `cd ${dir}`;
  return `${changeDir} && kimi --resume ${quoteShellArg(forkId)}`;
}

export async function handleExportMdCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  host.showStatus(t('tui.statusMessages.sessionExportingMarkdown'));
  try {
    const context = await session.getContext();
    if (context.history.length === 0) {
      host.showError(t('tui.statusMessages.sessionNoMessagesToExport'));
      return;
    }

    const now = new Date();
    const shortId = session.id.slice(0, 8);
    const timestamp = now.toISOString().replaceAll(/[-:]/g, '').replace(/T/, '-').slice(0, 15);
    const defaultName = `kimi-export-${shortId}-${timestamp}.md`;

    const trimmedArgs = args.trim();
    const outputPath =
      trimmedArgs.length > 0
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

    const linked = toTerminalHyperlink(outputPath, pathToFileURL(outputPath).href);
    host.showNotice(
      t('tui.statusMessages.sessionExportComplete', { count: context.history.length }),
      linked,
    );
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.sessionFailedToExport', { message: msg }));
  }
}

export async function handleExportDebugZipCommand(host: SlashCommandHost): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  host.showStatus(t('tui.statusMessages.sessionExportingDebug'));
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
    const linked = toTerminalHyperlink(result.zipPath, pathToFileURL(result.zipPath).href);
    host.showNotice(t('tui.statusMessages.sessionExportDebugComplete'), linked);
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.sessionFailedToExport', { message: msg }));
  }
}

export async function handleInitCommand(host: SlashCommandHost): Promise<void> {
  const session = host.session;
  if (host.state.appState.model.trim().length === 0 || session === undefined) {
    host.showError(getLlmNotSetMessage());
    return;
  }
  if (hasUnavailableSessionModel(host)) return;

  host.deferUserMessages = true;
  host.beginSessionRequest();
  try {
    await session.init();
    host.track('init_complete');
    host.streamingUI.timeline.turnEnded('completed');
    host.streamingUI.finalizeTurn((item) => {
      host.sendQueuedMessage(session, item);
    });
  } catch (error) {
    if (isAbortError(error)) {
      host.streamingUI.timeline.turnEnded();
      host.setAppState({ streamingPhase: 'idle' });
      host.resetLivePane();
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    host.failSessionRequest(t('tui.messages.sessionInitFailed', { msg }));
  } finally {
    host.deferUserMessages = false;
  }
}
