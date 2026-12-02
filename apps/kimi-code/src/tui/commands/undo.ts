import type { ContextMessage } from '@moonshot-ai/kimi-code-sdk';
import { isKimiError } from '@moonshot-ai/kimi-code-sdk';
import type { Component } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';

import { WelcomeComponent } from '../components/chrome/welcome';
import { CompactionComponent } from '../components/dialogs/compaction';
import { UndoSelectorComponent, type UndoChoice } from '../components/dialogs/undo-selector';
import { DOCK_UNDO_ROWS } from '../constant/rendering';
import { AgentGroupComponent } from '../components/messages/agent-group';
import { AgentSwarmProgressComponent } from '../components/messages/agent-swarm-progress';
import { AssistantMessageComponent } from '../components/messages/assistant-message';
import { BackgroundAgentStatusComponent } from '../components/messages/background-agent-status';
import { CronMessageComponent } from '../components/messages/cron-message';
import { PluginCommandComponent } from '../components/messages/plugin-command';
import { ReadGroupComponent } from '../components/messages/read-group';
import { SkillActivationComponent } from '../components/messages/skill-activation';
import { ThinkingComponent } from '../components/messages/thinking';
import { ToolCallComponent } from '../components/messages/tool-call';
import { UserMessageComponent } from '../components/messages/user-message';
import { getNoActiveSessionMessage, UNDO_LIMIT_STATUS_TURN_ID } from '../constant/kimi-tui';
import type { TranscriptEntry } from '../types';
import { hasDispose } from '../utils/component-capabilities';
import { formatErrorMessage } from '../utils/event-payload';
import { isSessionOccupiedError, isSessionStaleError } from '../utils/session-lock-errors';
import { getTranscriptComponentEntry } from '../utils/transcript-component-metadata';
import { nextTranscriptId } from '../utils/transcript-id';
import type { SlashCommandHost } from './dispatch';

// ---------------------------------------------------------------------------
// Undo command
// ---------------------------------------------------------------------------

interface UndoAvailability {
  readonly maxCount: number;
  readonly stoppedAtCompaction: boolean;
}

type UndoSessionContext = Awaited<
  ReturnType<NonNullable<SlashCommandHost['session']>['getContext']>
>;

export async function handleUndoCommand(host: SlashCommandHost, args: string = ''): Promise<void> {
  if (host.state.appState.streamingPhase !== 'idle') {
    host.showError(t('tui.statusMessages.undoCannotWhileStreaming'));
    return;
  }

  const trimmed = args.trim();
  if (trimmed.length === 0) {
    await showUndoSelector(host);
    return;
  }

  const count = parseUndoCount(trimmed);
  if (count === undefined) {
    host.showError(t('tui.statusMessages.undoUsage'));
    return;
  }

  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  const availability = await resolveUndoAvailability(host);
  if (count > availability.maxCount) {
    showUndoLimitStatus(host, formatUndoLimitMessage(count, availability));
    return;
  }

  await undoByCount(host, count);
}

async function undoByCount(host: SlashCommandHost, count: number): Promise<boolean> {
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return false;
  }

  const entries = host.state.transcriptEntries;
  const lastUserIndex = findUndoAnchorEntryIndex(entries, count);
  if (lastUserIndex === undefined) {
    showUndoLimitStatus(host, t('tui.statusMessages.undoNothingToUndo'));
    return false;
  }
  // When the anchor is a bundled prompt, its skill activation cards sit
  // before it (contiguous, marked at submission/replay time) and are removed
  // together with it.

  try {
    await session.undoHistory(count);
  } catch (error) {
    const limit = undoLimitFromError(error);
    if (limit !== undefined) {
      showUndoLimitStatus(host, formatUndoLimitMessage(limit.requestedCount, limit));
      return false;
    }
    if (isSessionOccupiedError(error)) {
      host.showError(formatErrorMessage(error));
      return false;
    }
    if (isSessionStaleError(error)) {
      host.showStatus(t('tui.statusMessages.loadedUpdatesFromAnotherClientUndo'), 'warning');
      return false;
    }
    const message = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.undoFailed', { message }));
    return false;
  }
  host.noteContextCut?.();

  const children = host.state.transcriptContainer.children;
  const lastUserComponentIndex = findUndoAnchorComponentIndex(children, count);
  if (lastUserComponentIndex !== undefined) {
    // A hook result may interleave between the bundle's cards and its prompt
    // and survives undo in the engine, so it is skipped (kept) while the
    // cards around it are removed. Only the contiguous marked run belongs to
    // this submission: a standalone `/skill` card is unmarked and never
    // swept. Structural removal only: the container's ref-checked render
    // cache detects the child-list change; no tree-wide invalidate needed.
    const groupChildIndices = new Set<number>();
    for (let i = lastUserComponentIndex - 1; i >= 0; i--) {
      const entry = getTranscriptComponentEntry(children[i]!);
      if (entry?.bundledWithPrompt === true) {
        groupChildIndices.add(i);
        continue;
      }
      if (entry?.hookResult === true) continue;
      break;
    }
    removeUndoContextComponents(host, children, lastUserComponentIndex, groupChildIndices);
  }

  const groupEntryIndices = new Set<number>();
  for (let i = lastUserIndex - 1; i >= 0; i--) {
    const prev = entries[i];
    if (prev?.bundledWithPrompt === true) {
      groupEntryIndices.add(i);
      continue;
    }
    if (prev?.hookResult === true) continue;
    break;
  }
  const preservedEntries = entries.filter(
    (entry, index) =>
      !((index >= lastUserIndex || groupEntryIndices.has(index)) && isUndoContextEntry(entry)),
  );
  if (host.replaceTranscriptEntries !== undefined) {
    host.replaceTranscriptEntries(preservedEntries);
  } else {
    entries.splice(0, entries.length, ...preservedEntries);
  }

  if (preservedEntries.length === 0) {
    renderWelcome(host);
  }

  host.state.ui.requestRender();
  return true;
}

async function showUndoSelector(host: SlashCommandHost): Promise<void> {
  if (host.session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  const availability = await resolveUndoAvailability(host);
  const choices = createUndoChoices(
    host.state.transcriptEntries,
    host.state.transcriptContainer.children,
    availability.maxCount,
  );
  if (choices.length === 0) {
    showUndoLimitStatus(host, formatNothingToUndoMessage(availability));
    return;
  }

  host.mountEditorReplacement(
    new UndoSelectorComponent({
      choices,
      layout:
        host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_UNDO_ROWS, follow: 'end' },
      onSelect: (choice) => {
        void undoByCount(host, choice.count).then((undone) => {
          if (undone) {
            host.restoreInputText(choice.input, choice.inlineSkillActivations);
            return;
          }
          host.restoreEditor();
        });
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

function parseUndoCount(args: string): number | undefined {
  const value = args.trim();
  if (value.length === 0) return 1;
  if (!/^[1-9]\d*$/.test(value)) return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : undefined;
}

async function resolveUndoAvailability(host: SlashCommandHost): Promise<UndoAvailability> {
  const local = undoAvailabilityFromTranscript(
    host.state.transcriptEntries,
    host.state.transcriptContainer.children,
  );
  const context = await getSessionContext(host.session);
  if (context === undefined) return local;

  const activeContext = undoAvailabilityFromContext(context.history);
  return {
    maxCount: Math.min(local.maxCount, activeContext.maxCount),
    stoppedAtCompaction: local.stoppedAtCompaction || activeContext.stoppedAtCompaction,
  };
}

async function getSessionContext(
  session: SlashCommandHost['session'],
): Promise<UndoSessionContext | undefined> {
  const getContext = (session as { getContext?: () => Promise<UndoSessionContext> } | undefined)
    ?.getContext;
  if (session === undefined || getContext === undefined) return undefined;
  try {
    return await getContext.call(session);
  } catch {
    return undefined;
  }
}

function undoAvailabilityFromTranscript(
  entries: readonly TranscriptEntry[],
  children: readonly Component[],
): UndoAvailability {
  const { anchors, stoppedAtCompaction } = activeUndoAnchorEntries(entries, children);
  return {
    maxCount: anchors.length,
    stoppedAtCompaction,
  };
}

function undoAvailabilityFromContext(history: readonly ContextMessage[]): UndoAvailability {
  let maxCount = 0;
  let stoppedAtCompaction = false;

  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.origin?.kind === 'injection') continue;
    if (message.origin?.kind === 'compaction_summary') {
      stoppedAtCompaction = true;
      break;
    }
    if (isContextUndoAnchor(message)) maxCount++;
  }

  return { maxCount, stoppedAtCompaction };
}

function isContextUndoAnchor(message: ContextMessage): boolean {
  if (message.role !== 'user') return false;
  const origin = message.origin;
  if (origin === undefined || origin.kind === 'user') return true;
  if (origin.kind === 'skill_activation') {
    return origin.trigger === 'user-slash';
  }
  if (origin.kind === 'plugin_command') {
    return origin.trigger === 'user-slash';
  }
  return false;
}

function createUndoChoices(
  entries: readonly TranscriptEntry[],
  children: readonly Component[],
  maxCount: number,
): readonly UndoChoice[] {
  if (maxCount <= 0) return [];
  const anchors = activeUndoAnchorEntries(entries, children).anchors.slice(-maxCount);
  return anchors.map((entry, index) => ({
    id: entry.id,
    count: anchors.length - index,
    input: formatUndoChoiceInput(entry),
    inlineSkillActivations: entry.inlineSkillActivations,
    label: formatUndoChoiceLabel(entry),
  }));
}

function activeUndoAnchorEntries(
  entries: readonly TranscriptEntry[],
  children: readonly Component[],
): { readonly anchors: readonly TranscriptEntry[]; readonly stoppedAtCompaction: boolean } {
  const lastCompactionChildIndex = children.findLastIndex(
    (child) => child instanceof CompactionComponent,
  );
  if (lastCompactionChildIndex >= 0) {
    return {
      anchors: children
        .slice(lastCompactionChildIndex + 1)
        .map((child) => getTranscriptComponentEntry(child))
        .filter((entry): entry is TranscriptEntry => entry !== undefined)
        .filter(isUndoAnchorEntry),
      stoppedAtCompaction: true,
    };
  }

  const lastCompactionEntryIndex = entries.findLastIndex(
    (entry) => entry.compactionData !== undefined,
  );
  const activeEntries =
    lastCompactionEntryIndex >= 0 ? entries.slice(lastCompactionEntryIndex + 1) : entries;
  return {
    anchors: activeEntries.filter(isUndoAnchorEntry),
    stoppedAtCompaction: lastCompactionEntryIndex >= 0,
  };
}

function formatUndoChoiceLabel(entry: TranscriptEntry): string {
  if (entry.kind === 'skill_activation') {
    const name = singleLine(entry.skillName ?? entry.content.replace(/^Activated skill:\s*/, ''));
    const args = singleLine(entry.skillArgs ?? '');
    if (name.length === 0) return t('tui.statusMessages.undoSkillUnknown');
    return args.length > 0 ? `/${name} ${args}` : `/${name}`;
  }
  if (entry.kind === 'plugin_command' && entry.pluginCommandData !== undefined) {
    return (
      formatPluginCommandSlash(entry.pluginCommandData) ?? t('tui.statusMessages.undoUserMessage')
    );
  }

  const content = singleLine(entry.content);
  const imageCount = entry.imageAttachmentIds?.length ?? 0;
  if (content.length > 0) return content;
  if (imageCount > 0) {
    return t('tui.statusMessages.undoUserMessageWithImage', { count: imageCount });
  }
  return t('tui.statusMessages.undoUserMessage');
}

function formatUndoChoiceInput(entry: TranscriptEntry): string {
  if (entry.kind === 'skill_activation') {
    const name = singleLine(entry.skillName ?? entry.content.replace(/^Activated skill:\s*/, ''));
    const args = singleLine(entry.skillArgs ?? '');
    if (name.length === 0) return '';
    return args.length > 0 ? `/${name} ${args}` : `/${name}`;
  }
  if (entry.kind === 'plugin_command' && entry.pluginCommandData !== undefined) {
    return formatPluginCommandSlash(entry.pluginCommandData) ?? entry.content;
  }
  return entry.content;
}

function formatPluginCommandSlash(
  data: NonNullable<TranscriptEntry['pluginCommandData']>,
): string | undefined {
  const name = `${data.pluginId}:${data.commandName}`;
  const args = singleLine(data.args ?? '');
  if (name.length === 0) return undefined;
  return args.length > 0 ? `/${name} ${args}` : `/${name}`;
}

function singleLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function formatUndoLimitMessage(requestedCount: number, availability: UndoAvailability): string {
  const reason = availability.stoppedAtCompaction
    ? t('tui.statusMessages.undoLimitAfterCompaction')
    : '';
  return t('tui.statusMessages.undoLimit', {
    requested: String(requestedCount),
    max: String(availability.maxCount),
    reason,
  });
}

function formatNothingToUndoMessage(availability: UndoAvailability): string {
  if (availability.stoppedAtCompaction) {
    return t('tui.statusMessages.undoNothingToUndoAfterCompaction');
  }
  return t('tui.statusMessages.undoNothingToUndo');
}

function showUndoLimitStatus(host: SlashCommandHost, message: string): void {
  host.appendTranscriptEntry({
    id: nextTranscriptId(),
    kind: 'status',
    turnId: UNDO_LIMIT_STATUS_TURN_ID,
    renderMode: 'plain',
    content: message,
  });
}

function undoLimitFromError(
  error: unknown,
): (UndoAvailability & { readonly requestedCount: number }) | undefined {
  if (!isKimiError(error)) return undefined;
  const details = error.details;
  if (details?.['reason'] !== 'undo_limit') return undefined;
  const requestedCount = details['requestedCount'];
  const maxCount = details['undoableCount'];
  const stoppedAtCompaction = details['stoppedAtCompaction'];
  if (
    typeof requestedCount !== 'number' ||
    typeof maxCount !== 'number' ||
    typeof stoppedAtCompaction !== 'boolean'
  ) {
    return undefined;
  }
  return { requestedCount, maxCount, stoppedAtCompaction };
}

function isUndoAnchorEntry(entry: TranscriptEntry): boolean {
  return (
    entry.kind === 'user' ||
    (entry.kind === 'skill_activation' &&
      entry.skillTrigger === 'user-slash' &&
      entry.bundledWithPrompt !== true) ||
    entry.kind === 'plugin_command'
  );
}

function findUndoAnchorEntryIndex(
  entries: readonly TranscriptEntry[],
  count: number,
): number | undefined {
  let found = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry !== undefined && isUndoAnchorEntry(entry)) {
      found++;
      if (found === count) return i;
    }
  }
  return undefined;
}

function isUndoContextEntry(entry: TranscriptEntry): boolean {
  switch (entry.kind) {
    case 'user':
    case 'assistant':
    case 'tool_call':
    case 'thinking':
    case 'skill_activation':
    case 'plugin_command':
    case 'cron':
      return true;
    case 'status':
    case 'goal':
      return entry.turnId !== undefined;
    case 'welcome':
      return false;
  }
}

function findUndoAnchorComponentIndex(
  children: readonly Component[],
  count: number,
): number | undefined {
  let found = 0;
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child !== undefined && isUndoAnchorComponent(child)) {
      found++;
      if (found === count) return i;
    }
  }
  return undefined;
}

function removeUndoContextComponents(
  host: SlashCommandHost,
  children: readonly Component[],
  startIndex: number,
  additionalIndices: ReadonlySet<number>,
): void {
  const removed: Component[] = [];
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (
      child !== undefined &&
      (i >= startIndex || additionalIndices.has(i)) &&
      isUndoContextComponent(child)
    ) {
      removed.push(child);
      host.state.transcriptContainer.removeChild(child);
    }
  }
  // Undo drops history the user asked to forget; disposable cards (shell runs,
  // tool cards with timers/listeners) must not keep ticking in the background.
  for (const child of removed) {
    if (hasDispose(child)) child.dispose();
  }
}

function isUndoAnchorComponent(child: Component): boolean {
  const entry = getTranscriptComponentEntry(child);
  return (
    child instanceof UserMessageComponent ||
    (child instanceof SkillActivationComponent &&
      child.trigger === 'user-slash' &&
      entry?.bundledWithPrompt !== true) ||
    child instanceof PluginCommandComponent
  );
}

function isUndoContextComponent(child: Component): boolean {
  const entry = getTranscriptComponentEntry(child);
  if (entry !== undefined) {
    return isUndoContextEntry(entry);
  }

  return (
    child instanceof UserMessageComponent ||
    child instanceof AssistantMessageComponent ||
    child instanceof ThinkingComponent ||
    child instanceof ToolCallComponent ||
    child instanceof AgentGroupComponent ||
    child instanceof AgentSwarmProgressComponent ||
    child instanceof ReadGroupComponent ||
    child instanceof SkillActivationComponent ||
    child instanceof PluginCommandComponent ||
    child instanceof BackgroundAgentStatusComponent ||
    child instanceof CronMessageComponent
  );
}

function renderWelcome(host: SlashCommandHost): void {
  if (host.state.transcriptContainer.children.some((child) => child instanceof WelcomeComponent)) {
    return;
  }
  host.state.transcriptContainer.addChild(new WelcomeComponent(host.state.appState));
}
