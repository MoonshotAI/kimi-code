import { clearLine, cursorTo, emitKeypressEvents, moveCursor } from 'node:readline';

import chalk from 'chalk';

import { PRODUCT_NAME } from '#/constant/app';
import { HIDE_CURSOR, SHOW_CURSOR } from '#/constant/terminal';
import {
  UPDATE_PROMPT_MUTED,
  UPDATE_PROMPT_PRIMARY,
  UPDATE_PROMPT_SUCCESS,
  UPDATE_PROMPT_TEXT_DIM,
  UPDATE_PROMPT_WARNING,
} from '#/constant/update';
import { t } from '#/i18n';

import { type ActionableUpdatePlan, type InstallSource } from './types';

export const CHANGELOG_URL =
  'https://moonshotai.github.io/kimi-code/en/release-notes/changelog.html';

export type InstallPromptChoiceValue = 'install' | 'skip';

export interface InstallPromptChoice {
  readonly value: InstallPromptChoiceValue;
  readonly label: string;
}

export interface InstallPromptOptions {
  readonly currentVersion: string;
  readonly plan: ActionableUpdatePlan;
  readonly installCommand: string;
  readonly installSource: InstallSource;
  readonly input?: NodeJS.ReadStream;
  readonly output?: NodeJS.WriteStream;
}

function getInstallHint(): string {
  return t('tui.statusMessages.updatePromptInstallNow');
}
function getSkipHint(): string {
  return t('tui.statusMessages.updatePromptContinue');
}

export function createInstallPromptChoices(
  plan: ActionableUpdatePlan,
): readonly InstallPromptChoice[] {
  if (plan.kind === 'switch-channel') {
    return [
      {
        value: 'install',
        label: t('tui.statusMessages.updatePromptSwitchTo', {
          channel: plan.target.channel,
          version: plan.target.version,
        }),
      },
      {
        value: 'skip',
        label: t('tui.statusMessages.updatePromptStayOn', { channel: plan.sourceChannel }),
      },
    ];
  }
  return [
    { value: 'install', label: `${getInstallHint()} (${plan.target.version})` },
    { value: 'skip', label: getSkipHint() },
  ];
}

export function getDefaultInstallPromptSelection(choices: readonly InstallPromptChoice[]): number {
  const installIndex = choices.findIndex((choice) => choice.value === 'install');
  return Math.max(installIndex, 0);
}

export function moveInstallPromptSelection(
  currentIndex: number,
  direction: 'up' | 'down',
  choiceCount: number,
): number {
  if (direction === 'up') {
    return Math.max(0, currentIndex - 1);
  }
  return Math.min(choiceCount - 1, currentIndex + 1);
}

function renderInstallPrompt(
  options: InstallPromptOptions,
  choices: readonly InstallPromptChoice[],
  selectedIndex: number,
): readonly string[] {
  const label = chalk.hex(UPDATE_PROMPT_TEXT_DIM).bold;
  const currentVersion = chalk.hex(UPDATE_PROMPT_WARNING).bold(options.currentVersion);
  const targetVersion = chalk.hex(UPDATE_PROMPT_SUCCESS).bold(options.plan.target.version);
  const sourceLabel = chalk.hex(UPDATE_PROMPT_PRIMARY).bold(options.installSource);
  const command = chalk.hex(UPDATE_PROMPT_PRIMARY)(options.installCommand);
  const changelogText = chalk
    .hex(UPDATE_PROMPT_PRIMARY)
    .underline(t('tui.statusMessages.updatePromptChangelog', { url: CHANGELOG_URL }));
  const switching = options.plan.kind === 'switch-channel';
  const channelSwitch = switching
    ? `${options.plan.sourceChannel} -> ${options.plan.target.channel}`
    : null;
  const lines = [
    chalk
      .hex(UPDATE_PROMPT_PRIMARY)
      .bold(
        switching
          ? t('tui.statusMessages.updatePromptSwitchTitle')
          : t('tui.statusMessages.updatePromptTitle'),
      ),
    chalk.hex(UPDATE_PROMPT_MUTED)(
      switching
        ? t('tui.statusMessages.updatePromptSwitchNewer')
        : t('tui.statusMessages.updatePromptNewer', { name: PRODUCT_NAME }),
    ),
    `\u001b]8;;${CHANGELOG_URL}\u001b\\${changelogText}\u001b]8;;\u001b\\`,
    '',
    ...(channelSwitch === null
      ? []
      : [`${label(t('tui.statusMessages.updatePromptChannel'))}  ${channelSwitch}`]),
    `${label(t('tui.statusMessages.updatePromptCurrent'))}  ${currentVersion}`,
    `${label(t('tui.statusMessages.updatePromptTarget'))}  ${targetVersion}`,
    `${label(t('tui.statusMessages.updatePromptSource'))}  ${sourceLabel}`,
    `${label(t('tui.statusMessages.updatePromptCommand'))}  ${command}`,
    '',
    chalk.hex(UPDATE_PROMPT_MUTED)(t('tui.statusMessages.updatePromptNavHint')),
    '',
  ];

  for (let i = 0; i < choices.length; i++) {
    const choice = choices[i];
    if (choice === undefined) continue;
    const isSelected = i === selectedIndex;
    const pointer = isSelected ? '❯' : ' ';
    const content = ` ${pointer} ${choice.label}`;
    if (isSelected) {
      lines.push(chalk.hex(UPDATE_PROMPT_PRIMARY).bold(content));
      continue;
    }
    lines.push(chalk.hex(UPDATE_PROMPT_TEXT_DIM)(content));
  }

  return lines;
}

function writePromptFrame(
  output: NodeJS.WriteStream,
  lines: readonly string[],
  previousLineCount: number,
): number {
  if (previousLineCount > 0) {
    moveCursor(output, 0, -(previousLineCount - 1));
  }

  for (let i = 0; i < lines.length; i++) {
    clearLine(output, 0);
    cursorTo(output, 0);
    output.write(lines[i] ?? '');
    if (i < lines.length - 1) {
      output.write('\n');
    }
  }

  return lines.length;
}

export async function promptForInstallChoice(
  options: InstallPromptOptions,
): Promise<InstallPromptChoiceValue> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const choices = createInstallPromptChoices(options.plan);
  let selectedIndex = getDefaultInstallPromptSelection(choices);

  return new Promise<InstallPromptChoiceValue>((resolve) => {
    let lineCount = 0;
    let settled = false;
    const hadRawMode = 'isRaw' in input ? input.isRaw : false;
    const canSetRawMode = typeof input.setRawMode === 'function';

    const cleanup = (): void => {
      input.off('keypress', onKeypress);
      input.off('end', onInputClosed);
      input.off('close', onInputClosed);
      input.off('error', onInputClosed);
      if (canSetRawMode) {
        input.setRawMode(hadRawMode);
      }
      output.write(SHOW_CURSOR);
      output.write('\n');
    };

    const finish = (choice: InstallPromptChoiceValue): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(choice);
    };

    // A prompt only settles on a keypress, so a terminal that goes away under
    // it (ssh disconnect, closed pty, piped stdin that ends) leaves the command
    // hanging forever with the cursor hidden. Nothing can answer any more, so
    // the safe answer is the one that installs nothing.
    const onInputClosed = (): void => {
      finish('skip');
    };

    const render = (): void => {
      lineCount = writePromptFrame(
        output,
        renderInstallPrompt(options, choices, selectedIndex),
        lineCount,
      );
    };

    const onKeypress = (_input: string, key: { name?: string; ctrl?: boolean }): void => {
      if (key.name === 'up') {
        selectedIndex = moveInstallPromptSelection(selectedIndex, 'up', choices.length);
        render();
        return;
      }
      if (key.name === 'down') {
        selectedIndex = moveInstallPromptSelection(selectedIndex, 'down', choices.length);
        render();
        return;
      }
      if (key.name === 'return' || key.name === 'enter') {
        const chosen = choices[selectedIndex]?.value ?? 'skip';
        finish(chosen);
        return;
      }
      if (key.name === 'escape' || (key.ctrl === true && key.name === 'c')) {
        finish('skip');
      }
    };

    emitKeypressEvents(input);
    if (canSetRawMode) {
      input.setRawMode(true);
    }
    input.resume();
    input.on('keypress', onKeypress);
    input.on('end', onInputClosed);
    input.on('close', onInputClosed);
    input.on('error', onInputClosed);
    output.write(HIDE_CURSOR);
    render();
  });
}
