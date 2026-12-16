import { ScopeActivation } from '#/_base/di/scope';
import { AgentConversationUndoParticipantRegistry, IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import { IAgentFullCompactionService } from '#/agent/fullCompaction/fullCompaction';
import { AgentFullCompactionService } from '#/agent/fullCompaction/fullCompactionService';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentLoopService } from '#/agent/loop/loopService';
import { IAgentTaskService } from '#/agent/task/task';
import { AgentTaskLifecycleBridge, IAgentTaskLifecycleBridge } from '#/agent/task/taskLifecycle';
import { AgentTaskOutputService, IAgentTaskOutputService } from '#/agent/task/taskOutput';
import { AgentTaskHistoryService, AgentTaskRequestService, IAgentTaskHistoryService } from '#/agent/task/taskService';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { AgentConversationUndoService } from '#/agent/undo/undoService';
import type { CompositionModule } from '#/app/composition/module';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventDispatcherService } from '#/state/eventDispatcherService';

export function loopModule(): CompositionModule {
  return {
    name: 'loop',
    agent: (add) => {
      add(IAgentTaskOutputService, AgentTaskOutputService, ScopeActivation.OnScopeCreated, 'taskOutput');
      add(IEventDispatcher, EventDispatcherService, ScopeActivation.OnScopeCreated, 'state');
      add(IAgentConversationUndoParticipantRegistry, AgentConversationUndoParticipantRegistry, ScopeActivation.OnScopeCreated, 'conversationUndoParticipants');
      add(IAgentTaskHistoryService, AgentTaskHistoryService, ScopeActivation.OnScopeCreated, 'taskHistory');
      add(IAgentTaskService, AgentTaskRequestService, ScopeActivation.OnScopeCreated, 'taskRequests');
      add(IAgentTaskLifecycleBridge, AgentTaskLifecycleBridge, ScopeActivation.OnScopeCreated, 'taskLifecycle');
      add(IAgentLoopService, AgentLoopService, ScopeActivation.OnScopeCreated, 'loop');
      add(IAgentConversationUndoService, AgentConversationUndoService, ScopeActivation.OnScopeCreated, 'undo');
      add(IAgentFullCompactionService, AgentFullCompactionService, ScopeActivation.OnScopeCreated, 'fullCompaction');
    },
  };
}
