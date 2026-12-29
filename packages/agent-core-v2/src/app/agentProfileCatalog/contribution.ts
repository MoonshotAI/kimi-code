import type { AgentProfile } from './agentProfileCatalog';

const _profileContributions: AgentProfile[] = [];

export function registerAgentProfile(definition: AgentProfile): void {
  const existingIndex = _profileContributions.findIndex((d) => d.name === definition.name);
  if (existingIndex >= 0) {
    _profileContributions.splice(existingIndex, 1);
  }
  _profileContributions.push(definition);
}

export function getAgentProfileContributions(): readonly AgentProfile[] {
  return _profileContributions;
}

export function _clearAgentProfileContributionsForTests(): void {
  _profileContributions.length = 0;
}
