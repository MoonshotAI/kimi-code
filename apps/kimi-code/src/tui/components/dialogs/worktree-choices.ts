import { t } from '#/tui/i18n';
import { abbreviateHome } from '#/utils/paths';

import { ChoicePickerComponent, type ChoiceNoticeLine, type ChoiceOption } from './choice-picker';

const escHint = (meaning: string): string =>
  t({
    en: `↑↓ navigate · Enter select · Esc ${meaning}`,
    zh: `↑↓ 移动 · Enter 确认 · Esc ${meaning}`,
  });

export type WorktreeFailedChoice = 'retry' | 'stay';

export function createWorktreeFailedPrompt(input: {
  readonly sourceDir: string;
  readonly onChoose: (choice: WorktreeFailedChoice) => void;
}): ChoicePickerComponent {
  return new ChoicePickerComponent({
    title: t({ en: "Couldn't create the worktree", zh: '无法创建 worktree' }),
    hint: escHint(t({ en: 'stay', zh: '留在原目录' })),
    options: [
      { value: 'retry', label: t({ en: 'Try again', zh: '重试' }) },
      {
        value: 'stay',
        label: t({
          en: `Stay in ${abbreviateHome(input.sourceDir)}`,
          zh: `留在 ${abbreviateHome(input.sourceDir)}`,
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
    commits: choice === 'delete-branch' ? removal.commitsLostWithBranch : removal.commitsLostWithWorktree,
  };
}

function counted(count: number, singular: string, plural: string): string {
  return `${String(count)} ${count === 1 ? singular : plural}`;
}

function discards(losses: { readonly files: number; readonly commits: number }): string | undefined {
  const parts = [
    ...(losses.files > 0
      ? [t({ en: counted(losses.files, 'file', 'files'), zh: `${String(losses.files)} 个文件` })]
      : []),
    ...(losses.commits > 0
      ? [
          t({
            en: counted(losses.commits, 'commit', 'commits'),
            zh: `${String(losses.commits)} 个提交`,
          }),
        ]
      : []),
  ];
  return parts.length === 0
    ? undefined
    : t({ en: `Discards ${parts.join(' and ')}`, zh: `会丢失 ${parts.join('和 ')}` });
}

function requiresForce(removal: WorktreeRemoval): boolean {
  return removal.hasSubmodules === true || removal.locked === true;
}

function worktreeDeleteOptions(removal: WorktreeRemoval): ChoiceOption[] {
  const verb = requiresForce(removal)
    ? t({ en: 'Force delete', zh: '强制删除' })
    : t({ en: 'Delete', zh: '删除' });
  const option = (value: WorktreeDeleteChoice, label: string): ChoiceOption => ({
    value,
    label,
    tone: 'danger',
    description: discards(removalLosses(removal, value)),
    descriptionTone: 'warning',
  });
  return [
    { value: 'keep', label: t({ en: 'Keep it', zh: '保留' }) },
    option('delete', `${verb} worktree`),
    ...(removal.branch === undefined
      ? []
      : [
          option(
            'delete-branch',
            t({
              en: `${verb} worktree and branch ${removal.branch}`,
              zh: `${verb} worktree 和分支 ${removal.branch}`,
            }),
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
  const lines: ChoiceNoticeLine[] = [{ text: abbreviateHome(removal.path), tone: 'text' }];
  if (activeWork?.foreground === true) {
    lines.push({
      text: t({
        en: 'Work is still running in this session and will be stopped.',
        zh: '会话里还有工作在进行，退出后会停止。',
      }),
      tone: 'warning',
    });
  }
  if ((activeWork?.backgroundTasks ?? 0) > 0) {
    const tasks = counted(
      activeWork!.backgroundTasks,
      'background task is',
      'background tasks are',
    );
    lines.push({
      text: t({
        en: `${tasks} still running and will be stopped.`,
        zh: `还有 ${String(activeWork!.backgroundTasks)} 个后台任务在运行，退出后会停止。`,
      }),
      tone: 'warning',
    });
  }
  if (removal.hasSubmodules === true) {
    lines.push({
      text: t({
        en: 'Contains git submodules. Force delete is required.',
        zh: '包含 git submodule，需要强制删除。',
      }),
      tone: 'warning',
    });
  }
  if (removal.locked === true) {
    lines.push({
      text: t({
        en: 'This worktree is locked (for example, on a removable drive). Force delete is required.',
        zh: '这个 worktree 已锁定（例如位于可移动磁盘上），需要强制删除。',
      }),
      tone: 'warning',
    });
  }
  if (removal.uncommittedFiles > 0) {
    const files = counted(removal.uncommittedFiles, 'uncommitted file', 'uncommitted files');
    lines.push({
      text: t({
        en: `${files} will be lost.`,
        zh: `${String(removal.uncommittedFiles)} 个未提交的文件会丢失。`,
      }),
      tone: 'warning',
    });
  }
  const commits = removal.branch === undefined ? removal.commitsLostWithWorktree : removal.commitsLostWithBranch;
  if (commits > 0) {
    const where = removal.branch === undefined ? 'in this worktree' : `on branch ${removal.branch}`;
    const exist = counted(commits, 'commit exists', 'commits exist');
    lines.push({
      text: t({
        en: `${exist} only ${where}.`,
        zh:
          removal.branch === undefined
            ? `${String(commits)} 个提交只存在于这个 worktree 中。`
            : `${String(commits)} 个提交只存在于分支 ${removal.branch} 上。`,
      }),
      tone: 'warning',
    });
  }
  if (removal.closedSessionCount > 0) {
    const sessions = counted(removal.closedSessionCount, 'earlier session', 'earlier sessions');
    lines.push({
      text: t({
        en: `${sessions} worked here. Their conversation history stays available.`,
        zh: `之前有 ${String(removal.closedSessionCount)} 个会话用过这个 worktree，对话记录会保留。`,
      }),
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
  return new ChoicePickerComponent({
    title: input.title,
    hint: input.hint,
    notice: { lines: removalNotice(input.removal, input.activeWork) },
    options: worktreeDeleteOptions(input.removal),
    spaceSelect: false,
    onSelect: (value) => {
      input.onChoose((value === 'delete' || value === 'delete-branch' ? value : 'keep') as T);
    },
    onCancel: () => {
      input.onChoose(input.cancelChoice);
    },
    onExitKey:
      input.exitChoice === undefined
        ? undefined
        : () => {
            input.onChoose(input.exitChoice!);
          },
  });
}

export function createWorktreeDeletePrompt(input: {
  readonly removal: WorktreeRemoval;
  readonly onChoose: (choice: WorktreeDeleteChoice | 'keep') => void;
}): ChoicePickerComponent {
  return createRemovalPrompt({
    title: t({
      en: `Delete worktree ${input.removal.name}?`,
      zh: `删除 worktree ${input.removal.name}？`,
    }),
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
    title: t({
      en: `Leaving worktree ${input.removal.name}`,
      zh: `离开 worktree ${input.removal.name}`,
    }),
    hint: t({
      en: '↑↓ navigate · Enter select · Esc stay · Ctrl+C keep and exit',
      zh: '↑↓ 移动 · Enter 确认 · Esc 不退出 · Ctrl+C 保留并退出',
    }),
    removal: input.removal,
    activeWork: input.activeWork,
    onChoose: input.onChoose,
    cancelChoice: 'cancel',
    exitChoice: 'keep',
  });
}
