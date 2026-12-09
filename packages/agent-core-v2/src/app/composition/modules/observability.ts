import { ScopeActivation } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { AppLogService } from '#/_base/log/logService';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import type { CompositionModule } from '#/app/composition/module';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import { IEventService } from '#/app/event/event';
import { EventService } from '#/app/event/eventService';
import { IAppStateService } from '#/app/state/appState';
import { AppStateService } from '#/app/state/appStateService';
import { ITaskService } from '#/app/task/task';
import { TaskService } from '#/app/task/taskService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { TelemetryService } from '#/app/telemetry/telemetryService';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { SessionActivityView } from '#/session/sessionActivity/sessionActivityService';
import { ISessionOutcomeMirror } from '#/session/sessionActivity/sessionOutcomeMirror';
import { SessionOutcomeMirror } from '#/session/sessionActivity/sessionOutcomeMirrorService';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { SessionRunGateService } from '#/session/sessionActivity/sessionRunGateService';
import { SessionLogService } from '#/session/sessionLog/sessionLogService';
import { ISessionStateService } from '#/session/state/sessionState';
import { SessionStateService } from '#/session/state/sessionStateService';

export function observabilityModule(): CompositionModule {
  return {
    name: 'observability',
    app: (add) => {
      add(ILogService, AppLogService, ScopeActivation.OnScopeCreated, 'log');
      add(ITelemetryService, TelemetryService, ScopeActivation.OnScopeCreated, 'telemetry');
      add(ITaskService, TaskService, ScopeActivation.OnScopeCreated, 'task');
      add(IEventService, EventService, ScopeActivation.OnScopeCreated, 'event');
      add(IAppStateService, AppStateService, ScopeActivation.OnScopeCreated, 'state');
    },
    session: (add) => {
      add(ILogService, SessionLogService, ScopeActivation.OnScopeCreated, 'log');
      add(ISessionEventBus, EventBusService, ScopeActivation.OnScopeCreated, 'event');
      add(ISessionStateService, SessionStateService, ScopeActivation.OnScopeCreated, 'state');
      add(ISessionActivityView, SessionActivityView, ScopeActivation.OnScopeCreated, 'sessionActivity');
      add(ISessionOutcomeMirror, SessionOutcomeMirror, ScopeActivation.OnScopeCreated, 'sessionActivity');
      add(ISessionRunGate, SessionRunGateService, ScopeActivation.OnScopeCreated, 'sessionActivity');
      add(ISessionRequestAttributionService, SessionRequestAttributionService, ScopeActivation.OnScopeCreated, 'requestAttribution');
    },
    agent: (add) => {
      add(IEventBus, AgentEventBusView, ScopeActivation.OnScopeCreated, 'eventView');
      add(IAgentStateService, AgentStateService, ScopeActivation.OnScopeCreated, 'state');
    },
  };
}
