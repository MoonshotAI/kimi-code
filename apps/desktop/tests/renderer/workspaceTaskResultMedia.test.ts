import { effectScope, ref, shallowRef } from 'vue';
import { expect, it } from 'vitest';
import { getLiveSessionById, ISessionMediaStore, parseDaemonFileUrl } from '@moonshot-ai/agent-core-v2';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import { useTaskResultPreview } from '@moonshot-ai/app-client/composables';
import { DaemonKimiWebApi, type AppWorkspaceTaskResultRef } from '@moonshot-ai/app-core/api';
import { FILE_PREVIEW_MAX_BYTES } from '@moonshot-ai/app-core/client';
import { startServer, type RunningServer } from '@moonshot-ai/kap-server';
import { until } from '@moonshot-ai/testkit/fixtures';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';

const test = it.extend<KapFixtures<RunningServer>>(kapFixtures({ startServer }));

test('previews an empty stored session file and rejects an oversized file through the bounded media client', async ({ kap }) => {
  const session = await kap.createSession();
  const store = getLiveSessionById(kap.server.core.accessor, session.id)!.accessor.get(ISessionMediaStore);
  const save = async (size: number) => parseDaemonFileUrl(await store.put({
    bytes: new Uint8Array(size), mimeType: 'text/plain', filename: 'example.txt',
  }))!.fileId;
  const empty = await save(0);
  const large = await save(FILE_PREVIEW_MAX_BYTES + 1);
  const api = new DaemonKimiWebApi({ origin: kap.origin, credentialStore: { getToken: () => kap.token },
    identity: { clientName: 'example', clientId: 'example', clientUiMode: 'web', clientVersion: '1' } });
  initClientApi(api);
  const scope = effectScope();
  try {
    const result = shallowRef<AppWorkspaceTaskResultRef>();
    const preview = scope.run(() => useTaskResultPreview(ref({ enabled: true, target: { workspaceId: session.workspace_id, sessionId: session.id, taskId: 'task', executionId: 'run' } }),
      result, () => true, () => 'File exceeds preview limit'))!;
    result.value = { kind: 'file', artifactId: empty };
    await until('empty session media loaded or error returned', () => !!preview.file.value || !!preview.fileError.value);
    expect(preview.fileError.value).toBe('');
    expect(preview.file.value).toMatchObject({ content: '', size: 0, isBinary: false });
    result.value = { kind: 'file', artifactId: large };
    await until('oversized media rejected', () => !!preview.fileError.value);
    expect(preview.fileError.value).toBe('File exceeds preview limit');
    expect(preview.blob.value).toBeUndefined();
  } finally { scope.stop(); resetClientApi(); }
});
