import { ScopeActivation } from '#/_base/di/scope';
import {
  AgentEnvironmentService,
  DefaultAgentEnvironmentOverlay,
  IAgentEnvironmentOverlay,
  IAgentEnvironmentService,
} from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { AgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBindingService';
import {
  AgentEnvironmentSnapshotReminderService,
  IAgentEnvironmentSnapshotReminderService,
} from '#/agent/environmentBinding/environmentSnapshotReminder';
import {
  AgentTempDirReminderService,
  IAgentTempDirReminderService,
} from '#/agent/environmentBinding/tempDirReminder';
import {
  AgentWorkspaceDirsReminderService,
  IAgentWorkspaceDirsReminderService,
} from '#/agent/environmentBinding/workspaceDirsReminder';
import type { CompositionModule } from '#/app/composition/module';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { BashParserService } from '#/app/bashParser/bashParserService';
import { ICapabilityService } from '#/app/capability/capability';
import { CapabilityService } from '#/app/capability/capabilityService';
import { IEnvironmentService } from '#/app/environment/environment';
import { EnvironmentService } from '#/app/environment/environmentService';
import { IEnvironmentDeclarationService } from '#/app/environmentDeclaration/environmentDeclaration';
import { EnvironmentDeclarationService } from '#/app/environmentDeclaration/environmentDeclarationService';
import { IHostFolderBrowser } from '#/app/hostFolderBrowser/hostFolderBrowser';
import { HostFolderBrowser } from '#/app/hostFolderBrowser/hostFolderBrowserService';
import { IRegionService } from '#/features/serviceRegion/serviceRegion';
import { RegionService } from '#/features/serviceRegion/service';
import { HostClockService } from '#/os/backends/node-local/hostClockService';
import { HostEnvironmentService } from '#/os/backends/node-local/hostEnvironmentService';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostClock } from '#/os/interface/hostClock';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IHostProcessService } from '#/os/interface/hostProcess';

export function environmentModule(): CompositionModule {
  return {
    name: 'environment',
    app: (add) => {
      add(IEnvironmentService, EnvironmentService, ScopeActivation.OnScopeCreated, 'environment');
      add(IEnvironmentDeclarationService, EnvironmentDeclarationService, ScopeActivation.OnScopeCreated, 'environmentDeclaration');
      add(IHostClock, HostClockService, ScopeActivation.OnScopeCreated, 'hostClock');
      add(IHostEnvironment, HostEnvironmentService, ScopeActivation.OnScopeCreated, 'hostEnvironment');
      add(IHostFileSystem, HostFileSystem, ScopeActivation.OnScopeCreated, 'hostFs');
      add(IHostProcessService, HostProcessService, ScopeActivation.OnScopeCreated, 'hostProcess');
      add(ICapabilityService, CapabilityService, ScopeActivation.OnScopeCreated, 'capability');
      add(IBashParserService, BashParserService, ScopeActivation.OnScopeCreated, 'bashParser');
      add(IHostFolderBrowser, HostFolderBrowser, ScopeActivation.OnScopeCreated, 'hostFolderBrowser');
      add(IRegionService, RegionService, ScopeActivation.OnScopeCreated, 'region');
    },
    session: (add) => {
      add(IAgentEnvironmentOverlay, DefaultAgentEnvironmentOverlay, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
    },
    agent: (add) => {
      add(IAgentEnvironmentService, AgentEnvironmentService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
      add(IAgentEnvironmentBindingService, AgentEnvironmentBindingService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
      add(IAgentEnvironmentSnapshotReminderService, AgentEnvironmentSnapshotReminderService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
      add(IAgentWorkspaceDirsReminderService, AgentWorkspaceDirsReminderService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
      add(IAgentTempDirReminderService, AgentTempDirReminderService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
    },
  };
}
