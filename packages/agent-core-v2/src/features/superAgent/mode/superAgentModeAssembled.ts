import type { IFlagService } from '#/app/flag/flag';

const assembledFlagServices = new WeakSet<IFlagService>();
let assembledOverrideForTests: boolean | undefined;

export function markSuperAgentFeatureAssembled(flags: IFlagService): void {
  assembledFlagServices.add(flags);
}

export function withdrawSuperAgentFeatureAssembled(flags: IFlagService): void {
  assembledFlagServices.delete(flags);
}

export function isSuperAgentFeatureAssembled(flags: IFlagService): boolean {
  return assembledOverrideForTests ?? assembledFlagServices.has(flags);
}

export function _setSuperAgentFeatureAssembledForTests(value: boolean | undefined): void {
  assembledOverrideForTests = value;
}
