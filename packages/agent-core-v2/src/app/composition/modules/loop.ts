import { ScopeActivation } from '#/_base/di/scope';
import { AcpTurnRunnerService, IAcpTurnRunnerService } from '#/agent/acp/acpTurnRunnerService';
import { AgentConversationUndoParticipantRegistry, IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentLoopService } from '#/agent/loop/loopService';
import { IAgentPromptService, PromptService } from '#/agent/prompt/promptService';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { AgentConversationUndoService } from '#/agent/undo/undoService';
import type { CompositionModule } from '#/app/composition/module';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventDispatcherService } from '#/state/eventDispatcherService';

export function loopModule(): CompositionModule {
  return {
    name: 'loop',
    agent: (add) => {
      add(IEventDispatcher, EventDispatcherService, ScopeActivation.OnScopeCreated, 'state');
      add(IAgentConversationUndoParticipantRegistry, AgentConversationUndoParticipantRegistry, ScopeActivation.OnScopeCreated, 'conversationUndoParticipants');
      add(IAcpTurnRunnerService, AcpTurnRunnerService, ScopeActivation.OnScopeCreated, 'acpTurnRunner');
      add(IAgentLoopService, AgentLoopService, ScopeActivation.OnScopeCreated, 'loop');
      add(IAgentPromptService, PromptService, ScopeActivation.OnScopeCreated, 'prompt');
      add(IAgentConversationUndoService, AgentConversationUndoService, ScopeActivation.OnScopeCreated, 'undo');
    },
  };
}
