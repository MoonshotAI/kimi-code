import { ScopeActivation } from '#/_base/di/scope';
import { IAgentAgentsMdReminderService } from '#/agent/agentsMdReminder/agentsMdReminder';
import { AgentAgentsMdReminderService } from '#/agent/agentsMdReminder/agentsMdReminderService';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { AgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifierService';
import { IAgentCommandService } from '#/agent/command/agentCommand';
import { AgentCommandService } from '#/agent/command/agentCommandService';
import { IAgentProfileService } from '#/agent/profile/profile';
import { AgentProfileService } from '#/agent/profile/profileService';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { AgentIdentityService } from '#/app/agentIdentity/agentIdentityService';
import { IAgentProfileRegistry } from '#/app/agentProfileCatalog/agentProfileRegistry';
import { AgentProfileRegistryService } from '#/app/agentProfileCatalog/agentProfileRegistryService';
import { IBuiltinAgentProfileLoader } from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { BuiltinAgentProfileLoaderService } from '#/app/agentProfileCatalog/builtinAgentProfileLoaderService';
import { ICloudBrowserPolicyService } from '#/app/browserPolicy/cloudBrowserPolicy';
import { CloudBrowserPolicyService } from '#/app/browserPolicy/cloudBrowserPolicyService';
import { IBusinessSystemPromptService } from '#/app/businessSystemPrompt/businessSystemPrompt';
import { BusinessSystemPromptService } from '#/app/businessSystemPrompt/businessSystemPromptService';
import type { CompositionModule } from '#/app/composition/module';
import { IKimiCodeClientConfigService } from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from '#/app/kimiCodeClientConfig/kimiCodeClientConfigService';
import { IModelSystemPromptService } from '#/app/modelSystemPrompt/modelSystemPrompt';
import { ModelSystemPromptService } from '#/app/modelSystemPrompt/modelSystemPromptService';
import { IFileEditService } from '#/app/edit/fileEdit';
import { FileEditService } from '#/app/edit/fileEditService';
import { IFileService } from '#/app/file/fileService';
import { FileServiceImpl } from '#/app/file/fileServiceImpl';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { SessionAgentProfileCatalogService } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalogService';

export function profileModule(): CompositionModule {
  return {
    name: 'profile',
    app: (add) => {
      add(IAgentIdentity, AgentIdentityService, ScopeActivation.OnScopeCreated, 'agentIdentity');
      add(IAgentProfileRegistry, AgentProfileRegistryService, ScopeActivation.OnScopeCreated, 'agentProfileCatalog');
      add(IBuiltinAgentProfileLoader, BuiltinAgentProfileLoaderService, ScopeActivation.OnScopeCreated, 'agentProfileCatalog');
      add(IKimiCodeClientConfigService, KimiCodeClientConfigService, ScopeActivation.OnScopeCreated, 'kimiCodeClientConfig');
      add(IBusinessSystemPromptService, BusinessSystemPromptService, ScopeActivation.OnScopeCreated, 'businessSystemPrompt');
      add(ICloudBrowserPolicyService, CloudBrowserPolicyService, ScopeActivation.OnScopeCreated, 'cloudBrowserPolicy');
      add(IModelSystemPromptService, ModelSystemPromptService, ScopeActivation.OnScopeCreated, 'modelSystemPrompt');
      add(IFileService, FileServiceImpl, ScopeActivation.OnScopeCreated, 'file');
      add(IFileEditService, FileEditService, ScopeActivation.OnScopeCreated, 'edit');
    },
    session: (add) => {
      add(ISessionAgentProfileCatalog, SessionAgentProfileCatalogService, ScopeActivation.OnScopeCreated, 'sessionAgentProfileCatalog');
    },
    agent: (add) => {
      add(IAgentCommandService, AgentCommandService, ScopeActivation.OnScopeCreated, 'command');
      add(IAgentAgentsMdReminderService, AgentAgentsMdReminderService, ScopeActivation.OnScopeCreated, 'agentsMdReminder');
      add(IAgentChangeNotifierService, AgentChangeNotifierService, ScopeActivation.OnScopeCreated, 'changeNotifier');
      add(IAgentProfileService, AgentProfileService, ScopeActivation.OnScopeCreated, 'profile');
    },
  };
}
