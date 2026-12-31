import type { McpServer, SessionNotification } from '@agentclientprotocol/sdk';
import { mergeKimiConfig, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig } from '@moonshot-ai/testkit/model';
import type { HomeFixtures, ModelFixtures } from '@moonshot-ai/testkit/vitest';

import { createTestClient, type TestClient } from './acpClient';

export type SessionUpdate = SessionNotification['update'];

export interface EditorSession {
  readonly id: string;
  prompt(text: string): Promise<unknown>;
  cancel(): void;
  updates(): SessionUpdate[];
  /** The messages of the agent, each put together from its chunks. */
  shownTexts(): string[];
}

export interface EditorOptions {
  readonly modelOptions?: Parameters<typeof fakeModelConfig>[1];
  readonly config?: Parameters<typeof mergeKimiConfig>[1];
  readonly capabilities?: Record<string, unknown>;
}

export interface Editor {
  readonly client: TestClient;
  openSession(options?: { readonly mcpServers?: readonly McpServer[] }): Promise<EditorSession>;
}

export interface EditorFixtures {
  readonly openEditor: (options?: EditorOptions) => Promise<Editor>;
}

export function editorFixtures() {
  return {
    openEditor: async (
      { model, testHome }: HomeFixtures & ModelFixtures,
      use: (openEditor: EditorFixtures['openEditor']) => Promise<void>,
    ): Promise<void> => {
      const clients: TestClient[] = [];
      await model.listen();
      await use(async ({ modelOptions, config = {}, capabilities = {} } = {}) => {
        await writeKimiConfig(
          testHome.dataDir,
          mergeKimiConfig({ promptPrediction: { enabled: false } }, mergeKimiConfig(fakeModelConfig(model, modelOptions), config)),
        );
        const client = await createTestClient({ homeDir: testHome.dataDir });
        clients.push(client);
        await client.send('initialize', { protocolVersion: 1, clientCapabilities: capabilities });
        return {
          client,
          openSession: async ({ mcpServers = [] } = {}) => {
            const { sessionId } = (await client.send('session/new', { cwd: testHome.workspace, mcpServers })) as {
              sessionId: string;
            };
            return editorSession(client, sessionId);
          },
        };
      });
      for (const client of clients) await client.close();
    },
  };
}

function editorSession(client: TestClient, sessionId: string): EditorSession {
  const updates = (): SessionUpdate[] =>
    client
      .sessionUpdates()
      .map((message) => message.params as SessionNotification)
      .filter((notification) => notification.sessionId === sessionId)
      .map((notification) => notification.update);
  return {
    id: sessionId,
    prompt: (text) => client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }),
    cancel: () => { client.notify('session/cancel', { sessionId }); },
    updates,
    shownTexts: () => {
      const texts: { readonly id: unknown; text: string }[] = [];
      let last: { readonly id: unknown; text: string } | undefined;
      for (const update of updates()) {
        if (update.sessionUpdate !== 'agent_message_chunk' || update.content.type !== 'text') {
          last = undefined;
        } else if (last !== undefined && last.id === update.messageId) {
          last.text += update.content.text;
        } else {
          last = { id: update.messageId, text: update.content.text };
          texts.push(last);
        }
      }
      return texts.map(({ text }) => text);
    },
  };
}
