import { ScopeActivation } from '#/_base/di/scope';
import { IAgentAgentsMdReminderService } from '#/agent/agentsMdReminder/agentsMdReminder';
import { AgentAgentsMdReminderService } from '#/agent/agentsMdReminder/agentsMdReminderService';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { AgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifierService';
import { IAgentCommandService } from '#/agent/command/agentCommand';
import { AgentCommandService } from '#/agent/command/agentCommandService';
import { IAgentProfileService } from '#/agent/profile/profile';
import { AgentProfileService } from '#/agent/profile/profileService';
import {
  AgentOrganizationInstructionsReminderService,
  IAgentOrganizationInstructionsReminderService,
} from '#/agent/profile/organizationInstructionsReminder';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { AgentIdentityService } from '#/app/agentIdentity/agentIdentityService';
import { IAgentProfileRegistry } from '#/app/agentProfileCatalog/agentProfileRegistry';
import { AgentProfileRegistryService } from '#/app/agentProfileCatalog/agentProfileRegistryService';
import { IBuiltinAgentProfileLoader } from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { BuiltinAgentProfileLoaderService } from '#/app/agentProfileCatalog/builtinAgentProfileLoaderService';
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
import { ISessionNotify, SessionNotify } from '#/features/notify/sessionNotify';
import { BuiltinSkillSource, IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import { InMemorySkillDiscovery } from '#/features/skill/catalog/inMemorySkillDiscovery';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import { IUserFileSkillSource, UserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import { ISkillManager, SkillManager } from '#/features/skill/manager/skillManager';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { SessionSkillCatalogService } from '#/features/skill/session/skillCatalogService';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { SessionAgentProfileCatalogService } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalogService';

export function profileModule(): CompositionModule {
  return {
    name: 'profile',
    app: (add) => {
      add(ISkillManager, SkillManager, ScopeActivation.OnDemand, 'skill');
      add(IBuiltinSkillSource, BuiltinSkillSource, ScopeActivation.OnScopeCreated, 'skillCatalog');
      add(IUserFileSkillSource, UserFileSkillSource, ScopeActivation.OnScopeCreated, 'skillCatalog');
      add(IAgentIdentity, AgentIdentityService, ScopeActivation.OnScopeCreated, 'agentIdentity');
      add(IAgentProfileRegistry, AgentProfileRegistryService, ScopeActivation.OnScopeCreated, 'agentProfileCatalog');
      add(IBuiltinAgentProfileLoader, BuiltinAgentProfileLoaderService, ScopeActivation.OnScopeCreated, 'agentProfileCatalog');
      add(ISkillDiscovery, InMemorySkillDiscovery, ScopeActivation.OnScopeCreated, 'skillCatalog');
      add(IKimiCodeClientConfigService, KimiCodeClientConfigService, ScopeActivation.OnScopeCreated, 'kimiCodeClientConfig');
      add(IBusinessSystemPromptService, BusinessSystemPromptService, ScopeActivation.OnScopeCreated, 'businessSystemPrompt');
      add(IModelSystemPromptService, ModelSystemPromptService, ScopeActivation.OnScopeCreated, 'modelSystemPrompt');
      add(IFileService, FileServiceImpl, ScopeActivation.OnScopeCreated, 'file');
      add(IFileEditService, FileEditService, ScopeActivation.OnScopeCreated, 'edit');
    },
    session: (add) => {
      add(ISessionNotify, SessionNotify, ScopeActivation.OnScopeCreated, 'notify');
      add(ISessionSkillCatalog, SessionSkillCatalogService, ScopeActivation.OnScopeCreated, 'sessionSkillCatalog');
      add(ISessionAgentProfileCatalog, SessionAgentProfileCatalogService, ScopeActivation.OnScopeCreated, 'sessionAgentProfileCatalog');
    },
    agent: (add) => {
      add(IAgentCommandService, AgentCommandService, ScopeActivation.OnScopeCreated, 'command');
      add(IAgentAgentsMdReminderService, AgentAgentsMdReminderService, ScopeActivation.OnScopeCreated, 'agentsMdReminder');
      add(IAgentChangeNotifierService, AgentChangeNotifierService, ScopeActivation.OnScopeCreated, 'changeNotifier');
      add(IAgentProfileService, AgentProfileService, ScopeActivation.OnScopeCreated, 'profile');
      add(IAgentOrganizationInstructionsReminderService, AgentOrganizationInstructionsReminderService, ScopeActivation.OnScopeCreated, 'profile');
    },
  };
}
