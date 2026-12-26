import type { AutocompleteItem, SlashCommand, TuiMode } from '@moonshot-ai/pi-tui';
import type { SkillSummary } from '@moonshot-ai/kimi-code-sdk';

import type { LocalizedText } from '#/tui/i18n';

export type SlashCommandAvailability = 'always' | 'idle-only';

export interface SlashCommandContext {
  readonly tuiMode: TuiMode;
}

export interface SlashCommandBase<Name extends string = string> {
  readonly name: Name;
  readonly aliases: readonly string[];
  readonly priority?: number;
  readonly availability?: SlashCommandAvailability | ((args: string) => SlashCommandAvailability);
  readonly experimentalFlag?: string;
  readonly visible?: (context: SlashCommandContext) => boolean;
  readonly completeArgs?: (argumentPrefix: string) => AutocompleteItem[] | null;
}

export interface BuiltinSlashCommandSpec<
  Name extends string = string,
> extends SlashCommandBase<Name> {
  readonly description: LocalizedText;
  readonly argumentHint?: LocalizedText;
}

export interface KimiSlashCommand<Name extends string = string>
  extends SlashCommandBase<Name>, SlashCommand {
  readonly name: Name;
  readonly description: string;
  readonly skillPath?: string;
  readonly skillSource?: SkillSummary['source'];
  readonly isSkill?: boolean;
  readonly workspaceDir?: string;
}

export interface ParsedSlashInput {
  readonly name: string;
  readonly args: string;
}

export type SlashCommandBusyReason = 'streaming' | 'compacting';

export type SlashCommandInvalidReason = 'unknown';
