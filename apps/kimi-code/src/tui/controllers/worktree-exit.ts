import type { BackgroundTaskInfo, KimiHarness } from '@moonshot-ai/kimi-code-sdk';
import type { Component, Focusable } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { isExperimentalFlagEnabled } from '#/tui/commands/experimental-flags';
import {
  createLeaveWorktreePrompt,
  type LeaveWorktreeChoice,
  type WorktreeDeleteChoice,
  type WorktreeExitActiveWork,
  type WorktreeRemoval,
} from '#/tui/components/dialogs/worktree-choices';
import type { TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { sessionWorktree } from '#/tui/utils/session-work-dir';
import { abbreviateHome } from '#/utils/paths';
import { quoteShellArg } from '#/utils/shell-quote';

import { inspectWorktreeRemoval, removeWorktree } from './worktree-removal';

export type WorktreeExitOutcome =
  | {
      readonly kind: 'kept';
      readonly name: string;
      readonly path: string;
      readonly branch: string | undefined;
      readonly uniqueCommits: number;
    }
  | { readonly kind: 'in-use'; readonly name: string }
  | { readonly kind: 'deleted'; readonly name: string; readonly branch: string | undefined }
  | {
      readonly kind: 'delete-failed';
      readonly name: string;
      readonly path: string;
      readonly branch: string | undefined;
      readonly reason: string;
    }
  | { readonly kind: 'unchecked'; readonly name: string; readonly reason: string };

interface PendingExitDelete {
  readonly removal: WorktreeRemoval;
  readonly choice: WorktreeDeleteChoice;
  readonly excludeSessionId: string | undefined;
}

type ExitPlan =
  | { readonly kind: 'stay' }
  | { readonly kind: 'outcome'; readonly outcome: WorktreeExitOutcome }
  | ({ readonly kind: 'delete' } & PendingExitDelete);

export interface WorktreeExitHost {
  readonly harness: Pick<KimiHarness, 'inspectWorktreeRemoval' | 'removeWorktree'>;
  readonly state: Pick<TUIState, 'appState'>;
  readonly backgroundTasks: ReadonlyMap<string, Pick<BackgroundTaskInfo, 'status'>>;
  mountEditorReplacement(panel: Component & Focusable, onDisplaced?: () => void): void;
  restoreEditor(): void;
  stop(exitCode?: number): Promise<void>;
}

type Worktree = NonNullable<AppState['worktree']>;

export class WorktreeExitController {
  outcome: WorktreeExitOutcome | undefined;
  private pendingDelete: PendingExitDelete | undefined;
  private leaving = false;

  constructor(private readonly host: WorktreeExitHost) {}

  async exit(): Promise<void> {
    const worktree = isExperimentalFlagEnabled('worktree')
      ? sessionWorktree(this.host.state.appState)
      : undefined;
    if (worktree === undefined) return this.host.stop();
    if (this.leaving) return;
    this.leaving = true;
    try {
      const plan = await this.decide(worktree);
      if (plan.kind === 'stay') return;
      if (plan.kind === 'delete') {
        this.pendingDelete = plan;
      } else {
        this.outcome = plan.outcome;
      }
      await this.host.stop();
    } finally {
      this.pendingDelete = undefined;
      this.leaving = false;
    }
  }

  async finishShutdown(): Promise<void> {
    const pending = this.pendingDelete;
    if (pending === undefined) return;
    this.pendingDelete = undefined;
    const branch = pending.choice === 'delete-branch' ? pending.removal.branch : undefined;
    try {
      await removeWorktree(
        this.host.harness,
        pending.removal,
        pending.choice,
        pending.excludeSessionId,
      );
    } catch (error) {
      this.outcome = {
        kind: 'delete-failed',
        name: pending.removal.name,
        path: pending.removal.path,
        branch,
        reason: error instanceof Error ? error.message : String(error),
      };
      return;
    }
    this.outcome = { kind: 'deleted', name: pending.removal.name, branch };
  }

  private async decide(worktree: Worktree): Promise<ExitPlan> {
    let removal: WorktreeRemoval;
    try {
      removal = await this.inspect(worktree);
    } catch (error) {
      return {
        kind: 'outcome',
        outcome: {
          kind: 'unchecked',
          name: worktree.name,
          reason: error instanceof Error ? error.message : String(error),
        },
      };
    }
    if (removal.openSessionIds.length > 0) {
      return { kind: 'outcome', outcome: { kind: 'in-use', name: worktree.name } };
    }
    const excludeSessionId = this.currentSessionId();
    const choice = await this.choose(removal);
    if (choice === 'cancel') return { kind: 'stay' };
    if (choice === 'keep') {
      return {
        kind: 'outcome',
        outcome: {
          kind: 'kept',
          name: worktree.name,
          path: worktree.root,
          branch: removal.branch,
          uniqueCommits: removal.commitsLostWithWorktree,
        },
      };
    }
    return { kind: 'delete', removal, choice, excludeSessionId };
  }

  private inspect(worktree: Worktree): Promise<WorktreeRemoval> {
    return inspectWorktreeRemoval(this.host.harness, {
      repoRoot: worktree.repoRoot,
      worktree: { path: worktree.root, name: worktree.name },
      excludeSessionId: this.currentSessionId(),
    });
  }

  private activeWork(): WorktreeExitActiveWork {
    const { streamingPhase, isCompacting } = this.host.state.appState;
    let backgroundTasks = 0;
    for (const info of this.host.backgroundTasks.values()) {
      if (info.status === 'running') backgroundTasks += 1;
    }
    return {
      foreground: streamingPhase !== 'idle' || isCompacting,
      backgroundTasks,
    };
  }

  private currentSessionId(): string | undefined {
    const { sessionId } = this.host.state.appState;
    return sessionId === '' ? undefined : sessionId;
  }

  private choose(removal: WorktreeRemoval): Promise<LeaveWorktreeChoice> {
    const activeWork = this.activeWork();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (choice: LeaveWorktreeChoice, restore: boolean): void => {
        if (settled) return;
        settled = true;
        if (restore) this.host.restoreEditor();
        resolve(choice);
      };
      this.host.mountEditorReplacement(
        createLeaveWorktreePrompt({
          removal,
          activeWork,
          onChoose: (choice) => {
            finish(choice, true);
          },
        }),
        () => {
          finish('cancel', false);
        },
      );
    });
  }
}

export function formatWorktreeExit(outcome: WorktreeExitOutcome): string[] {
  switch (outcome.kind) {
    case 'kept': {
      const displayPath = abbreviateHome(outcome.path);
      const checkout =
        outcome.branch === undefined
          ? t('tui.worktree.exit.checkoutDetached')
          : t('tui.worktree.exit.checkoutBranch', { branch: outcome.branch });
      const lines = [
        t('tui.worktree.exit.kept', {
          name: outcome.name,
          path: displayPath,
          checkout,
        }),
      ];
      if (outcome.branch === undefined && outcome.uniqueCommits > 0) {
        lines.push(
          t(
            outcome.uniqueCommits === 1
              ? 'tui.worktree.exit.uniqueCommit_one'
              : 'tui.worktree.exit.uniqueCommit_other',
            { count: String(outcome.uniqueCommits) },
          ),
          t('tui.worktree.exit.branchCommand', { path: quoteShellArg(outcome.path) }),
        );
      }
      return lines;
    }
    case 'in-use':
      return [t('tui.worktree.exit.inUse', { name: outcome.name })];
    case 'deleted':
      return [
        outcome.branch === undefined
          ? t('tui.worktree.exit.deleted', { name: outcome.name })
          : t('tui.worktree.exit.deletedBranch', {
              name: outcome.name,
              branch: outcome.branch,
            }),
      ];
    case 'delete-failed': {
      const target =
        outcome.branch === undefined
          ? t('tui.worktree.exit.deleteTargetWorktree', { name: outcome.name })
          : t('tui.worktree.exit.deleteTargetBranch', {
              name: outcome.name,
              branch: outcome.branch,
            });
      return [
        t('tui.worktree.exit.deleteFailed', {
          target,
          path: abbreviateHome(outcome.path),
          reason: outcome.reason,
        }),
      ];
    }
    case 'unchecked':
      return [t('tui.worktree.exit.unchecked', { name: outcome.name, reason: outcome.reason })];
  }
}
