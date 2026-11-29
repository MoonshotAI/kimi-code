import { provide } from 'vue';
import { modelDisplayName, subagentEffortSuffix } from '@moonshot-ai/app-core/lib';
import { ResolveImageKey } from '@moonshot-ai/app-core/contracts';
import type { SwarmMember } from '@moonshot-ai/app-core/client';
import { turnFileContentFetcher, type useKimiWebClient } from '@moonshot-ai/app-client/client';
import {
  FetchTurnFileContentKey,
  InsertPathMentionKey,
  ModelDisplayKey,
  ResolveSwarmMembersKey,
  SubagentEffortKey,
} from '@moonshot-ai/app-client/contracts';

type TranscriptClient = Pick<ReturnType<typeof useKimiWebClient>, 'resolveImageUrl' | 'swarmMembersByToolCallId' | 'models' | 'activeSessionId'>;

export function provideTranscriptServices(client: TranscriptClient, insertPathMention: (path: string, kind: 'file' | 'folder') => void): void {
  provide(ResolveImageKey, client.resolveImageUrl);
  provide(InsertPathMentionKey, insertPathMention);
  provide(ResolveSwarmMembersKey, (toolCallId: string): SwarmMember[] => client.swarmMembersByToolCallId.value.get(toolCallId) ?? []);
  provide(ModelDisplayKey, (alias: string | undefined): string | undefined => modelDisplayName(alias, client.models.value));
  provide(FetchTurnFileContentKey, turnFileContentFetcher(() => client.activeSessionId.value || undefined));
  provide(SubagentEffortKey, (effort: string | undefined): string | undefined => subagentEffortSuffix(effort));
}
