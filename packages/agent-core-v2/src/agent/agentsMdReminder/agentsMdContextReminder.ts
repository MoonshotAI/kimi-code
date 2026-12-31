import { renderPrompt } from '#/_base/utils/render-prompt';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { loadAgentsMdDetailed } from '#/agent/profile/context';
import { acquireEnvironmentLease } from '#/features/permission/agent/permissionPolicy/policies/environment-lease';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { hashReminderText, reminderOriginOf } from '#/features/reminder/hashStateFold';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ReminderFold } from '#/features/reminder/types';
import type { Event } from '#/_base/event';
import { combinedDisposable, type IDisposable } from '#/_base/di/lifecycle';
import PROJECT_INFORMATION_SECTION from '../../app/agentProfileCatalog/project-information.md?raw';

export const AGENTS_MD_CONTEXT_REMINDER_VARIANT = 'agents_md_context';

const AGENTS_MD_UPDATE_PROSE =
  ' If you change anything an `AGENTS.md` documents, update that `AGENTS.md` to match.';

interface AgentsMdContextState {
  readonly fullHash?: string;
  readonly lastHash?: string;
  readonly paths?: readonly string[];
  readonly personalHash?: string;
}

interface AgentsMdContextDisclosure {
  readonly hash: string;
  readonly full: boolean;
  readonly paths?: readonly string[];
  readonly personalHash?: string;
}

function isAgentsMdDisclosure(value: unknown): value is AgentsMdContextDisclosure {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['hash'] === 'string' && typeof v['full'] === 'boolean';
}

const agentsMdContextFold: ReminderFold<AgentsMdContextState> = {
  initial: () => ({}),
  reduce: (state, message) => {
    const origin = reminderOriginOf(message);
    if (origin?.kind === 'compaction_summary') return {};
    if (origin?.kind !== 'injection' || origin.variant !== AGENTS_MD_CONTEXT_REMINDER_VARIANT) {
      return state;
    }
    const disclosure = origin.disclosure;
    if (!isAgentsMdDisclosure(disclosure)) return state;
    const { hash, paths, personalHash } = disclosure;
    return { fullHash: disclosure.full ? hash : state.fullHash, lastHash: hash, paths, personalHash };
  },
};

function renderPathsUpdate(
  previousPaths: readonly string[] | undefined,
  currentPaths: readonly string[],
): string {
  const prev = new Set(previousPaths ?? []);
  const curr = new Set(currentPaths);
  const added = currentPaths.filter((p) => !prev.has(p));
  const removed = (previousPaths ?? []).filter((p) => !curr.has(p));
  const kept = currentPaths.filter((p) => prev.has(p));

  const parts: string[] = [];
  if (added.length > 0) {
    parts.push(
      'The following new AGENTS.md file(s) now apply. Read them for current instructions:\n' +
        added.map((p) => `- ${p}`).join('\n'),
    );
  }
  if (kept.length > 0) {
    parts.push(
      'The following AGENTS.md file(s) may have changed. Read them for the latest instructions:\n' +
        kept.map((p) => `- ${p}`).join('\n'),
    );
  }
  if (removed.length > 0) {
    parts.push(
      'The following AGENTS.md file(s) are no longer applicable and can be disregarded:\n' +
        removed.map((p) => `- ${p}`).join('\n'),
    );
  }
  return parts.join('\n\n');
}

function renderPersonalUpdate(content: string): string {
  return `The user's global AGENTS.md instructions changed. These files are on the user's own machine, not in this environment, so do not try to read them here. They now say:\n\n\`\`\`\`\`\`\`\n${content}\n\`\`\`\`\`\`\``;
}

export function registerAgentsMdContextReminder(deps: {
  readonly reminder: IAgentReminderService;
  readonly environment: IAgentEnvironmentService;
  readonly localFs: IHostFileSystem;
  readonly localEnvironment: IHostEnvironment;
  readonly bootstrap: IBootstrapService;
  readonly sessionContext: ISessionContext;
  readonly seedKnownPaths: (paths: readonly string[], cwd: string) => void;
  readonly instructionsOnDidChange: Event<unknown>;
}): IDisposable {
  let dirty = true;
  const changeSub = deps.instructionsOnDidChange(() => {
    dirty = true;
  });

  const registration = deps.reminder.registerState<AgentsMdContextState>(
    AGENTS_MD_CONTEXT_REMINDER_VARIANT,
    agentsMdContextFold,
    async (state, { signal }) => {
      if (!dirty && state.fullHash !== undefined) return undefined;
      if (!deps.environment.isAvailable(['fs'])) return undefined;
      dirty = false;
      try {
        return await computeAgentsMdContext(state, signal, deps);
      } catch (error) {
        dirty = true;
        throw error;
      }
    },
  );

  return combinedDisposable(registration, changeSub);
}

async function computeAgentsMdContext(
  state: AgentsMdContextState,
  signal: AbortSignal | undefined,
  deps: {
    readonly environment: IAgentEnvironmentService;
    readonly localFs: IHostFileSystem;
    readonly localEnvironment: IHostEnvironment;
    readonly bootstrap: IBootstrapService;
    readonly sessionContext: ISessionContext;
    readonly seedKnownPaths: (paths: readonly string[], cwd: string) => void;
  },
) {
  const lease = acquireEnvironmentLease(deps.environment, ['fs']);
  if (lease === undefined) return undefined;
  try {
    const fs = lease.environment.fs;
    const homeDir = lease.environment.host?.homeDir;
    if (fs === undefined || homeDir === undefined) return undefined;
    const cwd = deps.environment.workspaceRoots().workDir || deps.sessionContext.cwd;
    const local = lease.environment.identity.environmentId === LOCAL_ENVIRONMENT_ID;
    const personal = local
      ? { fs, homeDir }
      : { fs: deps.localFs, homeDir: deps.localEnvironment.homeDir };
    const loaded = await loadAgentsMdDetailed(
      { fs, homeDir: personal.homeDir },
      cwd,
      deps.bootstrap.homeDir,
      personal.fs,
    );
    signal?.throwIfAborted();

    const hash = hashReminderText(loaded.content);
    const personalHash = local ? undefined : hashReminderText(loaded.personal.content);

    if (state.fullHash === undefined) {
      if (loaded.content.length === 0) return undefined;
      deps.seedKnownPaths(loaded.paths, cwd);
      const rendered = renderPrompt(PROJECT_INFORMATION_SECTION, {
        agents_md: loaded.content,
        agents_md_update: AGENTS_MD_UPDATE_PROSE,
      });
      return {
        content: `${rendered}\n\nThe \`AGENTS.md\` instructions above are current and supersede any earlier \`AGENTS.md\` copies.`,
        disclosure: { hash, full: true, paths: loaded.paths, personalHash } satisfies AgentsMdContextDisclosure,
      };
    }

    if (state.lastHash === hash) return undefined;

    deps.seedKnownPaths(loaded.paths, cwd);
    const parts: string[] = [];
    if (local) {
      parts.push(renderPathsUpdate(state.paths, loaded.paths));
    } else {
      const { content, paths } = loaded.personal;
      if (content.length > 0 && personalHash !== state.personalHash) parts.push(renderPersonalUpdate(content));
      const update = renderPathsUpdate(
        state.paths?.filter((path) => !paths.includes(path)),
        loaded.paths.slice(paths.length),
      );
      if (update.length > 0) parts.push(update);
    }
    return {
      content: parts.join('\n\n'),
      disclosure: { hash, full: false, paths: loaded.paths, personalHash } satisfies AgentsMdContextDisclosure,
    };
  } finally {
    lease.dispose();
  }
}
