import type { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { ISubagentTool } from '#/agent/tools/agent/agent';
import { SubagentTool } from '#/agent/tools/agent/agentTool';
import { IEditTool } from '#/agent/tools/edit/edit';
import { EditTool } from '#/agent/tools/edit/editTool';
import { IBashTool } from '#/agent/tools/os/bash/bash';
import { BashTool } from '#/agent/tools/os/bash/bashTool';
import { IGlobTool } from '#/agent/tools/os/glob/glob';
import { GlobTool } from '#/agent/tools/os/glob/globTool';
import { IGrepTool } from '#/agent/tools/os/grep/grep';
import { GrepTool } from '#/agent/tools/os/grep/grepTool';
import { IReadTool } from '#/agent/tools/os/read/read';
import { ReadTool } from '#/agent/tools/os/read/readTool';
import { IWriteTool } from '#/agent/tools/os/write/write';
import { WriteTool } from '#/agent/tools/os/write/writeTool';
import { ITaskListTool } from '#/agent/tools/task/task-list/task-list';
import { TaskListTool } from '#/agent/tools/task/task-list/taskListTool';
import { ITaskOutputTool } from '#/agent/tools/task/task-output/task-output';
import { TaskOutputTool } from '#/agent/tools/task/task-output/taskOutputTool';
import { ITaskStopTool } from '#/agent/tools/task/task-stop/task-stop';
import { TaskStopTool } from '#/agent/tools/task/task-stop/taskStopTool';
import { WAIT_FOR_FLAG_ID } from '#/agent/tools/task/task-wait/flag';
import { IWaitForTool } from '#/agent/tools/task/task-wait/task-wait';
import { WaitForTool } from '#/agent/tools/task/task-wait/taskWaitTool';
import { IFlagService } from '#/app/flag/flag';

export const builtinToolContributions: readonly AgentToolContribution[] = [
  {
    id: IBashTool,
    ctor: BashTool,
    options: { name: 'Bash', domain: 'os/backends', requiredEnvironmentCapabilities: ['process'] },
  },
  {
    id: IGlobTool,
    ctor: GlobTool,
    options: { name: 'Glob', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs', 'process'] },
  },
  {
    id: IGrepTool,
    ctor: GrepTool,
    options: { name: 'Grep', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs', 'process'] },
  },
  {
    id: IReadTool,
    ctor: ReadTool,
    options: { name: 'Read', domain: 'os/backends' },
  },
  {
    id: IWriteTool,
    ctor: WriteTool,
    options: { name: 'Write', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs'] },
  },
  {
    id: ITaskListTool,
    ctor: TaskListTool,
    options: { name: 'TaskList', domain: 'agentTask' },
  },
  {
    id: ITaskOutputTool,
    ctor: TaskOutputTool,
    options: { name: 'TaskOutput', domain: 'agentTask' },
  },
  {
    id: ITaskStopTool,
    ctor: TaskStopTool,
    options: { name: 'TaskStop', domain: 'agentTask' },
  },
  {
    id: IWaitForTool,
    ctor: WaitForTool,
    options: {
      name: 'WaitFor',
      domain: 'agentTask',
      when: (accessor) => accessor.get(IFlagService).enabled(WAIT_FOR_FLAG_ID),
      reconcileOnFlagChange: true,
    },
  },
  {
    id: ISubagentTool,
    ctor: SubagentTool,
    options: { name: 'Agent', domain: 'subagent', requiredEnvironmentCapabilities: ['process'] },
  },
  {
    id: IEditTool,
    ctor: EditTool,
    options: { name: 'Edit', domain: 'edit', requiredEnvironmentCapabilities: ['fs'] },
  },
];
