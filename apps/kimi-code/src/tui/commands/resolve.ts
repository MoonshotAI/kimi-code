import type { TuiMode } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';

import type { TUIState } from '../state';
import type { InlineSkillActivation } from '../types';
import { extractInlineSkillActivations, findInlineSkillTokens } from '../utils/inline-skill-tokens';
import { isExperimentalFlagEnabled } from './experimental-flags';
import { parseSlashInput } from './parse';
import {
  findBuiltInSlashCommand,
  isSlashCommandVisible,
  resolveSlashCommandAvailability,
  type BuiltinSlashCommand,
  type BuiltinSlashCommandName,
} from './registry';
import type {
  KimiSlashCommand,
  ParsedSlashInput,
  SlashCommandBusyReason,
  SlashCommandInvalidReason,
} from './types';

export type SlashCommandIntent =
  | { readonly kind: 'not-command' }
  | {
      readonly kind: 'builtin';
      readonly command: BuiltinSlashCommand;
      readonly name: BuiltinSlashCommandName;
      readonly args: string;
      /** Queue instead of executing now (/compact while streaming). */
      readonly enqueue?: boolean;
    }
  | {
      readonly kind: 'skill';
      readonly commandName: string;
      readonly skillName: string;
      readonly args: string;
    }
  | {
      readonly kind: 'plugin-command';
      readonly commandName: string;
      readonly pluginId: string;
      readonly args: string;
    }
  | { readonly kind: 'message'; readonly input: string }
  | {
      readonly kind: 'blocked';
      readonly commandName: string;
      readonly reason: SlashCommandBusyReason;
    }
  | {
      readonly kind: 'invalid';
      readonly commandName: string;
      readonly reason: SlashCommandInvalidReason;
    };

export interface ResolveSlashCommandInput {
  readonly input: string;
  readonly skillCommandMap: ReadonlyMap<string, string>;
  readonly pluginCommandMap: ReadonlyMap<string, string>;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly tuiMode: TuiMode;
  readonly skillVariantPathForCommand?: (commandName: string, tokenStart: number) => string | undefined;
  readonly defaultSkillPathForCommand?: (commandName: string) => string | undefined;
}

export function resolveSlashCommandInput(options: ResolveSlashCommandInput): SlashCommandIntent {
  const parsed = parseSlashInput(options.input);
  if (parsed === null) return { kind: 'not-command' };

  const command = findBuiltInSlashCommand(parsed.name);
  // `command` is a literal union where only some members carry `experimentalFlag`; widen to read it.
  const visibilityCommand = command as KimiSlashCommand | undefined;
  if (command !== undefined && visibilityCommand !== undefined) {
    if (!isExperimentalFlagEnabled(visibilityCommand.experimentalFlag)) {
      // The command exists but its experimental flag is off: reject it here
      // instead of letting the slash text fall through to the model as a
      // prompt (the registry declares such commands hidden and blocked).
      return {
        kind: 'invalid',
        commandName: parsed.name,
        reason: 'unknown',
      };
    }
    // Commands hidden in the current TUI mode (e.g. /find outside fullscreen)
    // fall through to a same-named skill or normal input.
    if (isSlashCommandVisible(visibilityCommand, options.tuiMode)) {
      const busyReason = slashCommandBusyReason(options);
      if (
        busyReason !== undefined &&
        resolveSlashCommandAvailability(command, parsed.args) === 'idle-only'
      ) {
        // A live compaction also sets streamingPhase, and busyReason reports
        // 'streaming' first — compacting must stay blocked, not enqueue.
        if (command.name === 'compact' && busyReason === 'streaming' && !options.isCompacting) {
          return {
            kind: 'builtin',
            command,
            name: command.name,
            args: parsed.args,
            enqueue: true,
          };
        }
        return {
          kind: 'blocked',
          commandName: parsed.name,
          reason: command.name === 'compact' && options.isCompacting ? 'compacting' : busyReason,
        };
      }
      return {
        kind: 'builtin',
        command,
        name: command.name,
        args: parsed.args,
      };
    }
  }

  // Skill activations are never blocked by a busy session: the TUI queues
  // them behind the running turn exactly like normal messages (see
  // sendSkillActivation), and Ctrl-S steers them as real activations, so
  // skill commands can be issued any time.
  const exactSkillName = options.skillCommandMap.get(parsed.name) ?? options.skillCommandMap.get(parsed.name.toLowerCase());
  if (exactSkillName !== undefined) {
    return skillCommandIntent(parsed, exactSkillName);
  }

  // A plugin command wins over the skill shorthand for the same
  // `<pluginId>:<name>` input: the skill stays reachable through its explicit
  // `skill:<pluginId>:<name>` command, while the plugin command has no
  // alternative form.
  if (options.pluginCommandMap.has(parsed.name)) {
    const busyReason = slashCommandBusyReason(options);
    if (busyReason !== undefined) {
      return {
        kind: 'blocked',
        commandName: parsed.name,
        reason: busyReason,
      };
    }
    const separator = parsed.name.indexOf(':');
    const pluginId = separator === -1 ? parsed.name : parsed.name.slice(0, separator);
    const commandName = separator === -1 ? '' : parsed.name.slice(separator + 1);
    return {
      kind: 'plugin-command',
      commandName,
      pluginId,
      args: parsed.args.trim(),
    };
  }

  const shorthandSkillName = options.skillCommandMap.get(`skill:${parsed.name}`) ??
    options.skillCommandMap.get(`skill:${parsed.name.toLowerCase()}`);
  if (shorthandSkillName !== undefined) {
    return skillCommandIntent(parsed, shorthandSkillName);
  }

  return {
    kind: 'message',
    input: options.input,
  };
}

export function resolveUserInput(options: ResolveSlashCommandInput): {
  readonly intent: SlashCommandIntent;
  readonly activations: readonly InlineSkillActivation[];
} {
  const intent = resolveSlashCommandInput(options);
  if (
    intent.kind !== 'skill' &&
    intent.kind !== 'message' &&
    intent.kind !== 'not-command' &&
    !(intent.kind === 'builtin' && intent.name === 'btw')
  ) {
    return { intent, activations: [] };
  }
  const text = options.input;
  const selectedActivations = extractInlineSkillActivations(text, options.skillCommandMap, {
    includeLeading: true,
    skillVariantPathForCommand: options.skillVariantPathForCommand,
    defaultSkillPathForCommand: options.defaultSkillPathForCommand,
  }).filter((activation) => intent.kind !== 'builtin' || activation.start !== 0);
  const tokens = findInlineSkillTokens(text, {
    isKnownSkill: (name) => resolveSkillCommand(options.skillCommandMap, name) !== undefined,
    includeLeading: true,
  });
  const token = tokens[0];
  if (selectedActivations.length === 1 && tokens.length === 1 && token?.start === 0) {
    if (intent.kind !== 'skill') return { intent, activations: [] };
    return {
      intent,
      activations: [
        {
          skillName: selectedActivations[0]!.skillName,
          path: selectedActivations[0]!.path,
          start: selectedActivations[0]!.start,
          args: text.slice(token.end).trim(),
        },
      ],
    };
  }
  return { intent, activations: selectedActivations };
}

export interface SlashCommandResolutionHost {
  readonly state: {
    readonly appState: Pick<TUIState['appState'], 'streamingPhase' | 'isCompacting'>;
    readonly ui: Pick<TUIState['ui'], 'mode'>;
  };
  readonly skillCommandMap: ReadonlyMap<string, string>;
  readonly pluginCommandMap: ReadonlyMap<string, string>;
  readonly skillVariantPathForCommand?: (commandName: string, tokenStart: number) => string | undefined;
  readonly defaultSkillPathForCommand?: (commandName: string) => string | undefined;
}

export function resolveHostUserInput(
  host: SlashCommandResolutionHost,
  input: string,
  overrides?: Partial<Pick<ResolveSlashCommandInput, 'isStreaming' | 'isCompacting' | 'tuiMode'>>,
): ReturnType<typeof resolveUserInput> {
  return resolveUserInput({
    input,
    skillCommandMap: host.skillCommandMap,
    pluginCommandMap: host.pluginCommandMap,
    isStreaming: overrides?.isStreaming ?? host.state.appState.streamingPhase !== 'idle',
    isCompacting: overrides?.isCompacting ?? host.state.appState.isCompacting,
    tuiMode: overrides?.tuiMode ?? host.state.ui.mode,
    skillVariantPathForCommand:
      host.skillVariantPathForCommand === undefined
        ? undefined
        : (commandName, tokenStart) => host.skillVariantPathForCommand?.(commandName, tokenStart),
    defaultSkillPathForCommand:
      host.defaultSkillPathForCommand === undefined
        ? undefined
        : (commandName) => host.defaultSkillPathForCommand?.(commandName),
  });
}

export function resolveSkillCommand(
  skillCommandMap: ReadonlyMap<string, string>,
  commandName: string,
): string | undefined {
  const normalized = commandName.toLowerCase();
  return skillCommandMap.get(commandName) ?? skillCommandMap.get(`skill:${commandName}`) ??
    skillCommandMap.get(normalized) ?? skillCommandMap.get(`skill:${normalized}`);
}

export function skillVariantPathsForInput(
  text: string,
  activations: readonly InlineSkillActivation[],
  skillCommandMap: ReadonlyMap<string, string>,
): Array<{ commandName: string; path: string; start: number }> {
  const tokens = findInlineSkillTokens(text, {
    isKnownSkill: (commandName) => resolveSkillCommand(skillCommandMap, commandName) !== undefined,
    includeLeading: true,
  });
  const claimed = new Set<number>();
  const selected: Array<{ commandName: string; path: string; start: number }> = [];
  for (const activation of activations) {
    if (activation.path === undefined) continue;
    const occurrences = activation.occurrences ?? [{ commandName: undefined, start: activation.start }];
    for (const occurrence of occurrences) {
      const token = tokens.find((candidate) =>
        !claimed.has(candidate.start) &&
        resolveSkillCommand(skillCommandMap, candidate.commandName) === activation.skillName &&
        (occurrence.commandName === undefined || candidate.commandName === occurrence.commandName) &&
        (occurrence.start === undefined || candidate.start === occurrence.start)
      );
      if (token !== undefined) {
        claimed.add(token.start);
        const commandName = token.commandName.startsWith('skill:') ? token.commandName : `skill:${token.commandName}`;
        selected.push({ commandName, path: activation.path, start: token.start });
      }
    }
  }
  return selected;
}

function skillCommandIntent(parsed: ParsedSlashInput, skillName: string): SlashCommandIntent {
  return {
    kind: 'skill',
    commandName: parsed.name,
    skillName,
    args: parsed.args.trim(),
  };
}

export function slashCommandBusyReason(
  options: Pick<ResolveSlashCommandInput, 'isStreaming' | 'isCompacting'>,
): SlashCommandBusyReason | undefined {
  if (options.isStreaming) return 'streaming';
  if (options.isCompacting) return 'compacting';
  return undefined;
}

export function slashBusyMessage(commandName: string, reason: SlashCommandBusyReason): string {
  if (reason === 'streaming') {
    return t('tui.messages.resolveCannotWhileStreaming', { name: commandName });
  }
  return t('tui.messages.resolveCannotWhileCompacting', { name: commandName });
}

/**
 * Whether a delayed input restore is still safe: the editor must be empty (no
 * newer draft) and something must not have taken the interaction over in the
 * meantime.
 *
 * Two takeover forms are checked, because they are different mechanisms:
 * `editorReplacementMounted` covers the dialogs that really do swap the editor
 * out (help, pickers, question dialog), while `hasBlockingRegion()` covers the
 * inline approval, which leaves the editor mounted and only refuses
 * submissions. Checkingonly the first would let a delayed restore overwrite the
 * user's draft while an approval is pending. Restores that run synchronously
 * with submit do not need this.
 */
export function canRestoreSubmittedInput(host: { state: TUIState }): boolean {
  return (
    host.state.editor.getText().length === 0 &&
    !host.state.editorReplacementMounted &&
    !host.state.statusSurface.hasBlockingRegion()
  );
}
