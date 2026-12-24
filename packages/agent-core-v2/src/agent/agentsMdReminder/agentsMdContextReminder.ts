import { renderPrompt } from '#/_base/utils/render-prompt';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { loadAgentsMdDetailed } from '#/agent/profile/context';
import { acquireEnvironmentLease } from '#/agent/permissionPolicy/policies/environment-lease';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  hashReminderText,
  hashStateFold,
  type HashReminderDisclosure,
  type HashReminderState,
} from '#/features/reminder/hashStateFold';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { IDisposable } from '#/_base/di/lifecycle';
import PROJECT_INFORMATION_SECTION from '../../app/agentProfileCatalog/project-information.md?raw';

export const AGENTS_MD_CONTEXT_REMINDER_VARIANT = 'agents_md_context';

const AGENTS_MD_UPDATE_PROSE =
  ' If you change anything an `AGENTS.md` documents, update that `AGENTS.md` to match.';

export function registerAgentsMdContextReminder(deps: {
  readonly reminder: IAgentReminderService;
  readonly environment: IAgentEnvironmentService;
  readonly bootstrap: IBootstrapService;
  readonly sessionContext: ISessionContext;
  readonly seedKnownPaths: (paths: readonly string[], cwd: string) => void;
}): IDisposable {
  return deps.reminder.registerState<HashReminderState>(
    AGENTS_MD_CONTEXT_REMINDER_VARIANT,
    hashStateFold(AGENTS_MD_CONTEXT_REMINDER_VARIANT),
    async (state, { signal }) => {
      const lease = acquireEnvironmentLease(deps.environment, ['fs']);
      if (lease === undefined) return undefined;
      try {
        const fs = lease.environment.fs;
        const homeDir = lease.environment.host?.homeDir;
        if (fs === undefined || homeDir === undefined) return undefined;
        const cwd = deps.environment.workspaceRoots().workDir || deps.sessionContext.cwd;
        const loaded = await loadAgentsMdDetailed(
          { fs, homeDir },
          cwd,
          deps.bootstrap.homeDir,
        );
        signal?.throwIfAborted();

        const hash = hashReminderText(loaded.content);
        if (state.hash === hash) return undefined;
        if (loaded.content.length === 0 && state.hash === undefined) return undefined;

        deps.seedKnownPaths(loaded.paths, cwd);
        if (loaded.content.length === 0) {
          return {
            content:
              'All previously applicable `AGENTS.md` files are now empty or removed; disregard any earlier `AGENTS.md` instruction copies.',
            disclosure: { hash } satisfies HashReminderDisclosure,
          };
        }
        const rendered = renderPrompt(PROJECT_INFORMATION_SECTION, {
          agents_md: loaded.content,
          agents_md_update: AGENTS_MD_UPDATE_PROSE,
        });
        return {
          content: `${rendered}\n\nThe \`AGENTS.md\` instructions above are current and supersede any earlier \`AGENTS.md\` copies.`,
          disclosure: { hash } satisfies HashReminderDisclosure,
        };
      } finally {
        lease.dispose();
      }
    },
  );
}
