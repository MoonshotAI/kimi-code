import { until } from '@moonshot-ai/testkit/fixtures';
import type { KapHarness } from '@moonshot-ai/testkit/kap';

export type ThreadStatus = 'working' | 'waiting_on_you' | 'idle' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'queued';

export interface UsageDto {
  readonly input: number;
  readonly output: number;
  readonly cache_read: number;
  readonly cache_creation: number;
  readonly turns: number;
}

export interface ThreadDto {
  readonly id: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly role?: string;
  readonly role_name?: string;
  readonly wait_reason?: { readonly kind: string; readonly resume_at?: string };
  readonly last_turn?: {
    readonly outcome: string;
    readonly by?: string;
    readonly reason?: string;
    readonly step_index?: number;
    readonly step_count?: number;
  };
  readonly usage?: UsageDto;
}

export interface PendingMessageDto {
  readonly id: string;
  readonly to: string;
  readonly summary: string;
}

export interface ThreadListDto {
  readonly threads: readonly ThreadDto[];
  readonly pending_messages: readonly PendingMessageDto[];
}

export interface FileDto {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly path: string;
  readonly missing?: boolean;
  readonly child_count?: number;
}

export interface RoleDto {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly color?: string;
  readonly when_to_use?: string;
  readonly prompt: string;
}

export interface ProjectDto {
  readonly id: string;
  readonly name: string;
  readonly archived_at?: string;
  readonly thread_counts?: Readonly<Record<string, number>>;
  readonly files: readonly FileDto[];
  readonly roles: readonly RoleDto[];
  readonly paths: { readonly root_dir: string; readonly roles_dir: string; readonly outputs_dir: string };
  readonly outcome: readonly { readonly name: string; readonly path: string }[];
}

export interface ProjectMessageOriginDto {
  readonly kind: 'project_message';
  readonly message_id: string;
  readonly from_agent_id: string;
  readonly summary: string;
  readonly report?: { readonly status: string; readonly outcome: string; readonly reason?: string; readonly turn_number?: number };
  readonly recipients?: readonly string[];
}

export class ProjectScenario {
  constructor(
    readonly kap: KapHarness,
    readonly project: ProjectDto,
    readonly sessionId: string,
  ) {}

  get projectPath(): string {
    return `/api/v1/projects/${this.project.id}`;
  }

  get sessionPath(): string {
    return `/api/v1/sessions/${this.sessionId}`;
  }

  detail(): Promise<ProjectDto> {
    return this.kap.rest.get(this.projectPath);
  }

  createThread(body: Readonly<Record<string, unknown>>): Promise<ThreadDto> {
    return this.kap.rest.post(`${this.sessionPath}/threads`, body);
  }

  async addRoleThatChangesNothing(name: string): Promise<string> {
    const { role } = await this.kap.rest.put<{ readonly role: { readonly id: string } }>(`${this.projectPath}/roles/new`, {
      name,
      access: { off: ['edit', 'commands'], servers: {}, new_servers: true },
    });
    return role.id;
  }

  patchThread(threadId: string, body: Readonly<Record<string, unknown>>): Promise<ThreadDto> {
    return this.kap.rest.patch(`${this.sessionPath}/threads/${threadId}`, body);
  }

  listThreads(): Promise<ThreadListDto> {
    return this.kap.rest.get(`${this.sessionPath}/threads`);
  }

  async thread(title: string): Promise<ThreadDto> {
    const thread = (await this.listThreads()).threads.find((candidate) => candidate.title === title);
    if (thread === undefined) throw new Error(`no thread is titled ${JSON.stringify(title)}`);
    return thread;
  }

  async waitForThreads(expected: Readonly<Record<string, ThreadStatus>>): Promise<void> {
    let last: unknown;
    try {
      await until(`threads to become ${JSON.stringify(expected)}`, async () => {
        const { threads } = await this.listThreads();
        last = Object.fromEntries(threads.map((thread) => [thread.title, thread.status]));
        return Object.entries(expected).every(([title, status]) =>
          threads.some((thread) => thread.title === title && thread.status === status),
        );
      });
    } catch (error) {
      throw new Error(`threads are ${JSON.stringify(last)}, expected ${JSON.stringify(expected)}`, { cause: error });
    }
  }

  async waitForCoordinator(): Promise<void> {
    await until('the coordinator to finish', async () => {
      const { active, queued } = await this.kap.prompts(this.sessionId);
      return active === null && queued.length === 0;
    });
  }

  promptThread(threadId: string, text: string, promptId?: string): Promise<unknown> {
    return this.kap.prompt(this.sessionId, text, { agentId: threadId, promptId });
  }

  async projectMessages(agentId: string): Promise<ProjectMessageOriginDto[]> {
    const turns = await this.kap.turns(this.sessionId, agentId);
    return turns
      .flatMap((turn) => turn.items)
      .flatMap((item) => {
        const origin = (item as { readonly origin?: { readonly kind?: string } }).origin;
        return origin?.kind === 'project_message' ? [origin as ProjectMessageOriginDto] : [];
      });
  }
}

export async function startProject(
  kap: KapHarness,
  fields: Readonly<Record<string, unknown>> = {},
): Promise<ProjectScenario> {
  const project = await kap.rest.post<ProjectDto>('/api/v1/projects', {
    name: 'Release train',
    workspace_path: kap.home.workspace,
    ...fields,
  });
  const { session } = await kap.rest.post<{ readonly session: { readonly id: string } }>(
    `/api/v1/projects/${project.id}/sessions`,
    { set_as_primary: true },
  );
  return new ProjectScenario(kap, project, session.id);
}
