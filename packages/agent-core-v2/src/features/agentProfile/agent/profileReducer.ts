import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { EnvironmentDisclosureSnapshot } from '#/features/agentProfile/catalog/agentProfileCatalog';

import { ProfileError, ProfileErrors } from './errors';
import type { ConfigUpdatePayload, ProfileBind } from './profileOps';

export type { ThinkingEffort } from '@moonshot-ai/core/llm/request';

export interface ProfileBindingSnapshot {
  readonly modelAlias?: string;
  readonly profileName?: string;
  readonly thinkingLevel: string;
  readonly systemPrompt: string;
  /** Bound before tool discovery completes. A settled tool list takes precedence on resume. */
  readonly toolDescriptions?: ReadonlyMap<string, string>;
  readonly environmentDisclosure?: EnvironmentDisclosureSnapshot;
  readonly renderGeneration?: number;
  readonly agentsMdPaths?: readonly string[];
  readonly activeToolNames?: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly subagents?: readonly string[];
}


export type ProfileBindPayload = Omit<ProfileBind, 'agentId'>;

export const EMPTY_LOOP_PROFILE: ProfileBindingSnapshot = {
  thinkingLevel: 'off',
  systemPrompt: '',
  renderGeneration: 0,
};

export function reduceLoopProfileBind(
  current: ProfileBindingSnapshot | undefined,
  event: ProfileBindPayload,
): ProfileBindingSnapshot {
  return {
    modelAlias: event.modelAlias ?? current?.modelAlias,
    profileName: event.profileName ?? current?.profileName,
    thinkingLevel: event.thinkingEffort,
    systemPrompt: event.systemPrompt,
    toolDescriptions: event.toolDescriptions === undefined
      ? current?.toolDescriptions
      : new Map(Object.entries(event.toolDescriptions)),
    environmentDisclosure: event.environmentDisclosure,
    renderGeneration: event.renderGeneration ?? (current?.renderGeneration ?? 0) + 1,
    agentsMdPaths: event.agentsMdPaths ?? current?.agentsMdPaths,
    activeToolNames: event.activeToolNames,
    disallowedTools: event.disallowedTools,
    subagents: event.subagents,
  };
}

export function reduceLoopConfigUpdate(
  current: ProfileBindingSnapshot,
  event: ConfigUpdatePayload,
): ProfileBindingSnapshot {
  let next: { -readonly [K in keyof ProfileBindingSnapshot]: ProfileBindingSnapshot[K] } | undefined;
  const update = (): { -readonly [K in keyof ProfileBindingSnapshot]: ProfileBindingSnapshot[K] } =>
    next ??= { ...current };
  if (event.modelAlias !== undefined && event.modelAlias !== current.modelAlias) {
    update().modelAlias = event.modelAlias;
  }
  if (event.profileName !== undefined && event.profileName !== current.profileName) {
    update().profileName = event.profileName;
  }
  const thinkingLevel = configUpdateThinkingLevel(event);
  if (thinkingLevel !== undefined && thinkingLevel !== current.thinkingLevel) {
    update().thinkingLevel = thinkingLevel;
  }
  if (
    event.systemPrompt !== undefined &&
    (event.systemPrompt !== current.systemPrompt ||
      event.environmentDisclosure !== undefined ||
      event.renderGeneration !== undefined)
  ) {
    next = update();
    next.systemPrompt = event.systemPrompt;
    next.environmentDisclosure = event.environmentDisclosure;
    next.renderGeneration = event.renderGeneration ?? (current.renderGeneration ?? 0) + 1;
  }
  if (event.agentsMdPaths !== undefined && !stringArrayEqual(event.agentsMdPaths, current.agentsMdPaths)) {
    update().agentsMdPaths = event.agentsMdPaths;
  }
  if (event.disallowedTools !== undefined && !stringArrayEqual(event.disallowedTools, current.disallowedTools)) {
    update().disallowedTools = event.disallowedTools;
  }
  return next ?? current;
}

export function reduceLoopActiveTools(
  current: ProfileBindingSnapshot,
  names: readonly string[] | undefined,
): ProfileBindingSnapshot {
  return stringArrayEqual(names, current.activeToolNames) ? current : { ...current, activeToolNames: names };
}

function stringArrayEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function configUpdateThinkingLevel(e: ConfigUpdatePayload): ThinkingEffort | undefined {
  if (e.thinkingEffort !== undefined && e.thinkingLevel !== undefined) {
    if (e.thinkingEffort !== e.thinkingLevel) {
      throw new ProfileError(
        ProfileErrors.codes.THINKING_ALIAS_CONFLICT,
        `config.update has conflicting thinkingEffort (${e.thinkingEffort}) and legacy thinkingLevel (${e.thinkingLevel})`,
        {
          type: 'config.update',
          thinkingEffort: e.thinkingEffort,
          thinkingLevel: e.thinkingLevel,
        },
      );
    }
    return e.thinkingEffort;
  }
  if (e.thinkingEffort !== undefined) return e.thinkingEffort;
  return e.thinkingLevel;
}


export function reduceProfileBindingFrames(
  frames: readonly { readonly event: { readonly type: string } }[],
): { readonly profile?: ProfileBindingSnapshot; readonly bound: boolean } {
  let profile: ProfileBindingSnapshot | undefined;
  let bound = false;
  for (const { event } of frames) {
    if (event.type === 'profile.bind') {
      profile = reduceLoopProfileBind(profile, event as unknown as ProfileBindPayload);
      bound = true;
      continue;
    }
    if (event.type === 'config.update') {
      profile = reduceLoopConfigUpdate(profile ?? EMPTY_LOOP_PROFILE, event as unknown as ConfigUpdatePayload);
      continue;
    }
    if (event.type === 'tools.set_active_tools') {
      profile = reduceLoopActiveTools(profile ?? EMPTY_LOOP_PROFILE, (event as unknown as Record<string, unknown>)['names'] as readonly string[]);
      continue;
    }
    if (event.type === 'tools.reset_active_tools') {
      profile = reduceLoopActiveTools(profile ?? EMPTY_LOOP_PROFILE, undefined);
    }
  }
  return { ...(profile === undefined ? {} : { profile }), bound };
}
