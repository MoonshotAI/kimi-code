import { ScopeActivation } from '#/_base/di/instantiation';
import { IFlagService } from '#/app/flag/flag';
import { Feature } from '#/features/feature';

import { IAgentTaskService } from './agent/task';
import { AgentTaskLifecycleBridge, IAgentTaskLifecycleBridge } from './agent/taskLifecycle';
import { AgentTaskOutputService, IAgentTaskOutputService } from './agent/taskOutput';
import {
  AgentTaskHistoryService,
  AgentTaskRequestService,
  IAgentTaskHistoryService,
} from './agent/taskService';
import { ITaskListTool } from './tools/task-list/task-list';
import { TaskListTool } from './tools/task-list/taskListTool';
import { ITaskOutputTool } from './tools/task-output/task-output';
import { TaskOutputTool } from './tools/task-output/taskOutputTool';
import { ITaskStopTool } from './tools/task-stop/task-stop';
import { TaskStopTool } from './tools/task-stop/taskStopTool';
import { WAIT_FOR_FLAG_ID } from './tools/task-wait/flag';
import { IWaitForTool } from './tools/task-wait/task-wait';
import { WaitForTool } from './tools/task-wait/taskWaitTool';

export class TaskFeature extends Feature {
  static override readonly name = 'task';

  constructor() {
    super();
    this.contributeAgentService(IAgentTaskOutputService, AgentTaskOutputService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentTaskHistoryService, AgentTaskHistoryService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentTaskService, AgentTaskRequestService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentTaskLifecycleBridge, AgentTaskLifecycleBridge, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(ITaskListTool, TaskListTool, { name: 'TaskList', domain: 'agentTask' });
    this.contributeTool(ITaskOutputTool, TaskOutputTool, { name: 'TaskOutput', domain: 'agentTask' });
    this.contributeTool(ITaskStopTool, TaskStopTool, { name: 'TaskStop', domain: 'agentTask' });
    this.contributeTool(IWaitForTool, WaitForTool, {
      name: 'WaitFor',
      domain: 'agentTask',
      when: (accessor) => accessor.get(IFlagService).enabled(WAIT_FOR_FLAG_ID),
    });
  }
}
