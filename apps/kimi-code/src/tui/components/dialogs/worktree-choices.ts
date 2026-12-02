import { t } from '#/i18n';
import { abbreviateHome } from '#/utils/paths';

import { ChoicePickerComponent, type ChoiceNoticeLine, type ChoiceOption } from './choice-picker';

const navigateHint = (meaning: string): string => t('tui.worktree.choices.navigateHint', { meaning });

export type SetupScriptChoice = 'run' | 'skip';
export type WorktreeFailedChoice = 'retry' | 'stay';
export type SetupFailedChoice = 'again' | 'continue' | 'delete';

export function createSetupScriptPrompt(input: {
  readonly script: string;
  readonly sourceDir: string;
  readonly onChoose: (choice: SetupScriptChoice) => void;
}): ChoicePickerComponent {
  return new ChoicePickerComponent({
    title: t('tui.worktree.choices.setupTitle'),
    hint: navigateHint(t('tui.worktree.choices.setupSkipHint')),
    notice: t('tui.worktree.choices.setupNotice', {
      script: input.script,
      path: abbreviateHome(input.sourceDir),
    }),
    noticeTone: 'text',
    options: [
      { value: 'run', label: t('tui.worktree.choices.setupRun') },
      { value: 'skip', label: t('tui.worktree.choices.setupSkip') },
    ],
    spaceSelect: false,
    onSelect: (value) => {
      input.onChoose(value === 'run' ? 'run' : 'skip');
    },
    onCancel: () => {
      input.onChoose('skip');
    },
  });
}

export function createWorktreeFailedPrompt(input: {
  readonly sourceDir: string;
  readonly onChoose: (choice: WorktreeFailedChoice) => void;
}): ChoicePickerComponent {
  return new ChoicePickerComponent({
    title: t('tui.worktree.choices.failedTitle'),
    hint: navigateHint(t('tui.worktree.choices.failedStayHint')),
    options: [
      { value: 'retry', label: t('tui.worktree.choices.failedRetry') },
      {
        value: 'stay',
        label: t('tui.worktree.choices.failedStay', {
          path: abbreviateHome(input.sourceDir),
        }),
      },
    ],
    spaceSelect: false,
    onSelect: (value) => {
      input.onChoose(value === 'retry' ? 'retry' : 'stay');
    },
    onCancel: () => {
      input.onChoose('stay');
    },
  });
}

export function createSetupFailedPrompt(input: {
  readonly onChoose: (choice: SetupFailedChoice) => void;
}): ChoicePickerComponent {
  return new ChoicePickerComponent({
    title: t('tui.worktree.choices.setupFailedTitle'),
    hint: navigateHint(t('tui.worktree.choices.setupFailedContinueHint')),
    options: [
      { value: 'again', label: t('tui.worktree.choices.setupAgain') },
      { value: 'continue', label: t('tui.worktree.choices.setupContinue') },
      {
        value: 'delete',
        label: t('tui.worktree.choices.setupDelete'),
        tone: 'danger',
      },
    ],
    spaceSelect: false,
    onSelect: (value) => {
      input.onChoose(value === 'again' || value === 'delete' ? value : 'continue');
    },
    onCancel: () => {
      input.onChoose('continue');
    },
  });
}

export interface WorktreeRemoval {
  readonly repoRoot: string;
  readonly path: string;
  readonly name: string;
  readonly branch: string | undefined;
  readonly uncommittedFiles: number;
  readonly commitsLostWithWorktree: number;
  readonly commitsLostWithBranch: number;
  readonly openSessionIds: readonly string[];
  readonly closedSessionCount: number;
  readonly hasSubmodules?: boolean;
  readonly locked?: boolean;
}

export type WorktreeDeleteChoice = 'delete' | 'delete-branch';

export function removalLosses(
  removal: WorktreeRemoval,
  choice: WorktreeDeleteChoice,
): { readonly files: number; readonly commits: number } {
  return {
    files: removal.uncommittedFiles,
    commits:
      choice === 'delete-branch' ? removal.commitsLostWithBranch : removal.commitsLostWithWorktree,
  };
}

function counted(count: number, singularKey: string, pluralKey: string): string {
  return t(count === 1 ? singularKey : pluralKey, { count: String(count) });
}

function discards(losses: { readonly files: number; readonly commits: number }): string | undefined {
  const parts = [
    ...(losses.files > 0
      ? [counted(losses.files, 'tui.worktree.choices.file_one', 'tui.worktree.choices.file_other')]
      : []),
    ...(losses.commits > 0
      ? [
          counted(
            losses.commits,
            'tui.worktree.choices.commit_one',
            'tui.worktree.choices.commit_other',
          ),
        ]
      : []),
  ];
  return parts.length === 0
    ? undefined
    : t('tui.worktree.choices.discards', { parts: parts.join(' and ') });
}

function requiresForce(removal: WorktreeRemoval): boolean {
  return removal.hasSubmodules === true || removal.locked === true;
}

function worktreeDeleteOptions(removal: WorktreeRemoval): ChoiceOption[] {
  const option = (value: WorktreeDeleteChoice, label: string): ChoiceOption => ({
    value,
    label,
    tone: 'danger',
    description: discards(removalLosses(removal, value)),
    descriptionTone: 'warning',
  });
  const force = requiresForce(removal);
  return [
    { value: 'keep', label: t('tui.worktree.choices.keep') },
    option(
      'delete',
      force
        ? t('tui.worktree.choices.forceDelete')
        : t('tui.worktree.choices.delete'),
    ),
    ...(removal.branch === undefined
      ? []
      : [
          option(
            'delete-branch',
            force
              ? t('tui.worktree.choices.forceDeleteBranch', { branch: removal.branch })
              : t('tui.worktree.choices.deleteBranch', { branch: removal.branch }),
          ),
        ]),
  ];
}

export interface WorktreeExitActiveWork {
  readonly foreground: boolean;
  readonly backgroundTasks: number;
}

function removalNotice(
  removal: WorktreeRemoval,
  activeWork?: WorktreeExitActiveWork,
): ChoiceNoticeLine[] {
  const lines: ChoiceNoticeLine[] = [
    { text: abbreviateHome(removal.path), tone: 'text' },
  ];
  if (activeWork?.foreground === true) {
    lines.push({ text: t('tui.worktree.choices.foregroundRunning'), tone: 'warning' });
  }
  const backgroundTasks = activeWork?.backgroundTasks ?? 0;
  if (backgroundTasks > 0) {
    lines.push({
      text: t(
        backgroundTasks === 1
          ? 'tui.worktree.choices.backgroundRunning_one'
          : 'tui.worktree.choices.backgroundRunning_other',
        { count: String(backgroundTasks) },
      ),
      tone: 'warning',
    });
  }
  if (removal.hasSubmodules === true) {
    lines.push({ text: t('tui.worktree.choices.submodules'), tone: 'warning' });
  }
  if (removal.locked === true) {
    lines.push({ text: t('tui.worktree.choices.locked'), tone: 'warning' });
  }
  if (removal.uncommittedFiles > 0) {
    lines.push({
      text: t(
        removal.uncommittedFiles === 1
          ? 'tui.worktree.choices.uncommitted_one'
          : 'tui.worktree.choices.uncommitted_other',
        { count: String(removal.uncommittedFiles) },
      ),
      tone: 'warning',
    });
  }
  const commits =
    removal.branch === undefined
      ? removal.commitsLostWithWorktree
      : removal.commitsLostWithBranch;
  if (commits > 0) {
    const where =
      removal.branch === undefined
        ? t('tui.worktree.choices.commitWhereWorktree')
        : t('tui.worktree.choices.commitWhereBranch', { branch: removal.branch });
    lines.push({
      text: t(
        commits === 1
          ? 'tui.worktree.choices.commitsOnly_one'
          : 'tui.worktree.choices.commitsOnly_other',
        { count: String(commits), where },
      ),
      tone: 'warning',
    });
  }
  if (removal.closedSessionCount > 0) {
    lines.push({
      text: t(
        removal.closedSessionCount === 1
          ? 'tui.worktree.choices.earlierSession_one'
          : 'tui.worktree.choices.earlierSession_other',
        { count: String(removal.closedSessionCount) },
      ),
      tone: 'textMuted',
    });
  }
  return lines;
}

function createRemovalPrompt<T extends string>(input: {
  readonly title: string;
  readonly hint?: string;
  readonly removal: WorktreeRemoval;
  readonly activeWork?: WorktreeExitActiveWork;
  readonly onChoose: (choice: T) => void;
  readonly cancelChoice: T;
  readonly exitChoice?: T;
}): ChoicePickerComponent {
  const exitChoice = input.exitChoice;
  return new ChoicePickerComponent({
    title: input.title,
    hint: input.hint,
    notice: { lines: removalNotice(input.removal, input.activeWork) },
    options: worktreeDeleteOptions(input.removal),
    spaceSelect: false,
    onSelect: (value) => {
      input.onChoose(
        (value === 'delete' || value === 'delete-branch' ? value : 'keep') as T,
      );
    },
    onCancel: () => {
      input.onChoose(input.cancelChoice);
    },
    onExitKey:
      exitChoice === undefined
        ? undefined
        : () => {
            input.onChoose(exitChoice);
          },
  });
}

export function createWorktreeDeletePrompt(input: {
  readonly removal: WorktreeRemoval;
  readonly onChoose: (choice: WorktreeDeleteChoice | 'keep') => void;
}): ChoicePickerComponent {
  return createRemovalPrompt({
    title: t('tui.worktree.choices.deleteTitle', { name: input.removal.name }),
    removal: input.removal,
    onChoose: input.onChoose,
    cancelChoice: 'keep',
  });
}

export type LeaveWorktreeChoice = WorktreeDeleteChoice | 'keep' | 'cancel';

export function createLeaveWorktreePrompt(input: {
  readonly removal: WorktreeRemoval;
  readonly activeWork?: WorktreeExitActiveWork;
  readonly onChoose: (choice: LeaveWorktreeChoice) => void;
}): ChoicePickerComponent {
  return createRemovalPrompt({
    title: t('tui.worktree.choices.leaveTitle', { name: input.removal.name }),
    hint: t('tui.worktree.choices.leaveHint'),
    removal: input.removal,
    activeWork: input.activeWork,
    onChoose: input.onChoose,
    cancelChoice: 'cancel',
    exitChoice: 'keep',
  });
}
