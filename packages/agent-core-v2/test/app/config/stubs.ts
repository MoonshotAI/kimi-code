import { SyncDescriptor } from '#/_base/di/descriptors';
import { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import type { ServiceRegistration, TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { stubManagedPolicyService } from '../../features/managedPolicy/stubs';

export function registerConfigServices(reg: ServiceRegistration): void {
  reg.defineInstance(IConfigRegistry, new ConfigRegistry());
  reg.definePartialInstance(IConfigService, {});
  reg.define(IAtomicTomlDocumentStore, TomlAtomicDocumentStore);
}

export function stubConfigService(sections: Record<string, unknown> = {}): IConfigService {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidChangeConfiguration: Event.None,
    onDidSectionChange: Event.None,
    get: (domain: string) => sections[domain],
  } as unknown as IConfigService;
}

export function registerTestConfigService(ix: TestInstantiationService): void {
  if (!ix.get(IManagedPolicyService)) ix.set(IManagedPolicyService, stubManagedPolicyService());
  ix.set(IConfigService, new SyncDescriptor(ConfigService));
}
