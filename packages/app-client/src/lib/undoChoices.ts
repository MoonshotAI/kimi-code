import {
  canUndoSkillActivation,
  canUndoSkillActivations,
  skillActivationEditText,
  skillActivationsEditText,
  skillSnapshotWithVariantPaths,
} from '@moonshot-ai/app-composer/features/mention';
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';
import type { ChatTurn, TurnAttachment } from '@moonshot-ai/app-core/client';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { editRefillAttachments } from './composerAttachments';
import { composerSnapshotFromMetadata, rebindComposerSnapshotMedia } from './composerMessageSnapshot';

export interface UndoTurnOptions {
  readonly defaultSkillPath?: (name: string) => string | undefined;
}

/** What selecting a turn puts back into the composer, exactly as the per-turn undo does. */
export interface UndoChoicePayload {
  readonly text: string;
  readonly attachments: TurnAttachment[];
  readonly snapshot?: ComposerDocumentSnapshot;
}

export interface UndoChoice extends UndoChoicePayload {
  /** Daemon turn id the undo starts from; every later turn goes with it. */
  readonly turnId: string;
  /** Single-line label shown in the selector. */
  readonly label: string;
}

const snapshotCache = new WeakMap<ChatTurn, ComposerDocumentSnapshot | null>();

export function undoTurnSnapshotOf(turn: ChatTurn, opts: UndoTurnOptions = {}): ComposerDocumentSnapshot | undefined {
  if (!snapshotCache.has(turn)) {
    const snapshot = composerSnapshotFromMetadata(turn.clientMetadata);
    if (snapshot === null) {
      snapshotCache.set(turn, null);
    } else {
      const acts = turn.skillActivation === undefined ? (turn.skillActivations ?? []) : [turn.skillActivation];
      const rebound = rebindComposerSnapshotMedia(snapshot, editRefillAttachments(turn));
      snapshotCache.set(turn, skillSnapshotWithVariantPaths(acts, rebound, { defaultPath: opts.defaultSkillPath }));
    }
  }
  return snapshotCache.get(turn) ?? undefined;
}

export function canUndoTurn(turn: ChatTurn, opts: UndoTurnOptions = {}): boolean {
  if (turn.role !== 'user' || turn.undoTurnId === undefined || turn.steered === true) return false;
  if (turn.pluginCommand !== undefined) return false;
  if (
    turn.skillActivation !== undefined &&
    !canUndoSkillActivation(turn.skillActivation, {
      revivePill: true,
      defaultPath: opts.defaultSkillPath?.(turn.skillActivation.name),
    })
  ) {
    return false;
  }
  if (
    turn.skillActivations !== undefined &&
    !canUndoSkillActivations(turn.skillActivations, turn.text, { revivePill: true, defaultPath: opts.defaultSkillPath })
  ) {
    return false;
  }
  return true;
}

/** Turns the current undo can still reach: everything after the last compaction. */
function undoableTurnsOf(
  turns: readonly ChatTurn[],
  opts: UndoTurnOptions = {},
): readonly (ChatTurn & { undoTurnId: string })[] {
  const afterCompaction = turns.slice(turns.findLastIndex((turn) => turn.role === 'compaction') + 1);
  return afterCompaction.filter((turn): turn is ChatTurn & { undoTurnId: string } => canUndoTurn(turn, opts));
}

export function undoChoicePayloadOf(turn: ChatTurn, opts: UndoTurnOptions = {}): UndoChoicePayload {
  const text = turn.skillActivation
    ? (skillActivationEditText(turn.skillActivation, {
        revivePill: true,
        defaultPath: opts.defaultSkillPath?.(turn.skillActivation.name),
      }) ?? turn.text)
    : turn.skillActivations
      ? (skillActivationsEditText(turn.skillActivations, turn.text, {
          revivePill: true,
          defaultPath: opts.defaultSkillPath,
        }) ?? turn.text)
      : turn.text;
  return { text, attachments: editRefillAttachments(turn), snapshot: undoTurnSnapshotOf(turn, opts) };
}

/**
 * The selector's rows, oldest first, mirroring the TUI undo selector: one row
 * per undoable anchor, labelled with the message the user typed (skill and
 * plugin activations as their slash form), so picking an older row undoes every
 * turn from it onward.
 */
export function undoChoicesOf(turns: readonly ChatTurn[], opts: UndoTurnOptions & { t: Translator }): readonly UndoChoice[] {
  return undoableTurnsOf(turns, opts).map((turn) => {
    const payload = undoChoicePayloadOf(turn, opts);
    return {
      text: payload.text,
      attachments: payload.attachments,
      snapshot: payload.snapshot,
      turnId: turn.undoTurnId,
      label: undoChoiceLabel(turn, opts.t),
    };
  });
}

function undoChoiceLabel(turn: ChatTurn, t: Translator): string {
  if (turn.skillActivation !== undefined) {
    const name = singleLine(turn.skillActivation.name);
    const args = singleLine(turn.skillActivation.args ?? '');
    if (name.length === 0) return t('commands.undo.skillUnknown');
    return args.length > 0 ? `/${name} ${args}` : `/${name}`;
  }
  const content = singleLine(turn.text);
  if (content.length > 0) return content;
  const imageCount = (turn.attachments ?? []).filter((attachment) => attachment.kind === 'image').length;
  if (imageCount > 0) return t('commands.undo.userMessageWithImage', { count: imageCount });
  return t('commands.undo.userMessage');
}

function singleLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}
