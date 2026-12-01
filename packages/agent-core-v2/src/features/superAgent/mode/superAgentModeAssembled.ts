import type { IFlagService } from '#/app/flag/flag';

const assembledFlagServices = new WeakSet<IFlagService>();

export function markSuperAgentFeatureAssembled(flags: IFlagService): void {
  assembledFlagServices.add(flags);
}

export function withdrawSuperAgentFeatureAssembled(flags: IFlagService): void {
  assembledFlagServices.delete(flags);
}

export function isSuperAgentFeatureAssembled(flags: IFlagService): boolean {
  return assembledFlagServices.has(flags);
}
