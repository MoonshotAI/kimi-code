import {
  ErrorCodes,
  isKimiError,
  type BackgroundTaskInfo,
  type KimiHarness,
} from '@moonshot-ai/kimi-code-sdk/lite';
import type { Component, Focusable } from '@moonshot-ai/pi-tui';

import {
  createLeaveWorktreePrompt,
  type LeaveWorktreeChoice,
  type WorktreeDeleteChoice,
  type WorktreeExitActiveWork,
  type WorktreeRemoval,
} from '#/tui/components/dialogs/worktree-choices';
import { t } from '#/tui/i18n';
import type { TUIState } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { sessionWorktree } from '#/tui/utils/session-work-dir';
import { abbreviateHome } from '#/utils/paths';
import { quoteShellArg } from '#/utils/shell-quote';

import { inspectWorktreeRemoval, removalRiskTelemetry, removeWorktree } from './worktree-removal';

export type WorktreeExitOutcome =
  | {
      readonly kind: 'kept';
      readonly name: string;
      readonly path: string;
      readonly branch: string | undefined;
      readonly uniqueCommits: number;
      readonly uncommittedFiles: number;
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
  track(event: string, props?: Record<string, unknown>): void;
}

type Worktree = NonNullable<AppState['worktree']>;

export class WorktreeExitController {
  outcome: WorktreeExitOutcome | undefined;
  private pendingDelete: PendingExitDelete | undefined;
  private leaving = false;

  constructor(private readonly host: WorktreeExitHost) {}

  get pendingDeleteName(): string | undefined {
    return this.pendingDelete?.removal.name;
  }

  async exit(): Promise<void> {
    const worktree = sessionWorktree(this.host.state.appState);
    if (worktree === undefined) return this.host.stop();
    if (this.leaving) return;
    this.leaving = true;
    try {
      const plan = await this.decide(worktree);
      if (plan.kind === 'stay') {
        this.host.track('worktree_remove_finished', {
          trigger: 'cli_exit',
          outcome: 'cancelled',
          batch_count: 1,
          delete_branch: false,
          duration_ms: 0,
          worktree_origin: 'product',
        });
        return;
      }
      if (plan.kind === 'delete') {
        this.pendingDelete = plan;
      } else {
        this.outcome = plan.outcome;
        const outcome = plan.outcome;
        this.host.track('worktree_remove_finished', {
          trigger: 'cli_exit',
          outcome: outcome.kind === 'in-use' ? 'kept_in_use' : 'kept',
          batch_count: 1,
          delete_branch: false,
          duration_ms: 0,
          worktree_origin: 'product',
          ...(outcome.kind === 'kept'
            ? {
                has_uncommitted: outcome.uncommittedFiles > 0,
                unpushed_commits_bucket: bucketOf(outcome.uniqueCommits),
              }
            : {}),
          ...(outcome.kind === 'in-use' ? { failure_reason: 'in_use' } : {}),
          ...(outcome.kind === 'unchecked' ? { failure_reason: 'unknown' } : {}),
        });
      }
      await this.host.stop();
    } finally {
      this.pendingDelete = undefined;
      this.leaving = false;
    }
  }

  async finishShutdown(): Promise<void> {
    const startedAt = Date.now();
    const pending = this.pendingDelete;
    if (pending === undefined) return;
    this.pendingDelete = undefined;
    const deleteBranch = pending.choice === 'delete-branch';
    const branch = deleteBranch ? pending.removal.branch : undefined;
    const risk = removalRiskTelemetry(pending.removal, deleteBranch);
    try {
      await removeWorktree(
        this.host.harness,
        pending.removal,
        pending.choice,
        pending.excludeSessionId,
      );
    } catch (error) {
      this.host.track('worktree_remove_finished', {
        trigger: 'cli_exit',
        outcome: 'failed',
        batch_count: 1,
        delete_branch: deleteBranch,
        duration_ms: Date.now() - startedAt,
        worktree_origin: 'product',
        ...risk,
        failure_reason:
          isKimiError(error) && error.code === ErrorCodes.WORKTREE_IN_USE ? 'session_busy' : 'unknown',
      });
      this.outcome = {
        kind: 'delete-failed',
        name: pending.removal.name,
        path: pending.removal.path,
        branch,
        reason: error instanceof Error ? error.message : String(error),
      };
      return;
    }
    this.host.track('worktree_remove_finished', {
      trigger: 'cli_exit',
      outcome: 'removed',
      batch_count: 1,
      delete_branch: deleteBranch,
      duration_ms: Date.now() - startedAt,
      worktree_origin: 'product',
      ...risk,
    });
    this.outcome = {
      kind: 'deleted',
      name: pending.removal.name,
      branch,
    };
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
          uncommittedFiles: removal.uncommittedFiles,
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

function bucketOf(count: number): '0' | '1-5' | '6-20' | '20+' {
  return count <= 0 ? '0' : count <= 5 ? '1-5' : count <= 20 ? '6-20' : '20+';
}

export function formatWorktreeExit(outcome: WorktreeExitOutcome): string[] {
  switch (outcome.kind) {
    case 'kept': {
      const displayPath = abbreviateHome(outcome.path);
      const checkout =
        outcome.branch === undefined
          ? t({ en: 'detached HEAD', zh: '分离头指针' })
          : t({ en: `branch ${outcome.branch}`, zh: `分支 ${outcome.branch}` });
      const lines = [
        t({
          en: `Kept worktree ${outcome.name} at ${displayPath} (${checkout}).`,
          zh: `已保留 worktree ${outcome.name}，位于 ${displayPath}（${checkout}）。`,
        }),
      ];
      if (outcome.branch === undefined && outcome.uniqueCommits > 0) {
        const one = outcome.uniqueCommits === 1;
        lines.push(
          t({
            en: `${outcome.uniqueCommits} ${one ? 'commit exists' : 'commits exist'} only in this worktree. To keep ${one ? 'it' : 'them'} on a branch:`,
            zh: `${outcome.uniqueCommits} 个提交只存在于这个 worktree 中。要保留到分支上，运行：`,
          }),
          `  git -C ${quoteShellArg(outcome.path)} switch -c <branch-name>`,
        );
      }
      return lines;
    }
    case 'in-use':
      return [
        t({
          en: `Kept worktree ${outcome.name}: it is open in another Kimi Code window.`,
          zh: `已保留 worktree ${outcome.name}，另一个 Kimi Code 窗口正在使用它。`,
        }),
      ];
    case 'deleted':
      return [
        outcome.branch === undefined
          ? t({ en: `Deleted worktree ${outcome.name}.`, zh: `已删除 worktree ${outcome.name}。` })
          : t({
              en: `Deleted worktree ${outcome.name} and branch ${outcome.branch}.`,
              zh: `已删除 worktree ${outcome.name} 和分支 ${outcome.branch}。`,
            }),
      ];
    case 'delete-failed': {
      const displayPath = abbreviateHome(outcome.path);
      const target =
        outcome.branch === undefined
          ? `worktree ${outcome.name}`
          : t({
              en: `worktree ${outcome.name} and branch ${outcome.branch}`,
              zh: `worktree ${outcome.name} 和分支 ${outcome.branch}`,
            });
      return [
        t({
          en: `Couldn't delete ${target} (${displayPath}): ${outcome.reason}`,
          zh: `无法删除 ${target}（${displayPath}）：${outcome.reason}`,
        }),
      ];
    }
    case 'unchecked':
      return [
        t({
          en: `Couldn't check worktree ${outcome.name}, so it was left as it is: ${outcome.reason}`,
          zh: `无法检查 worktree ${outcome.name}，已原样保留：${outcome.reason}`,
        }),
      ];
  }
}
