// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { useConfirmDialog } from '../../src/renderer/client/composables';

import { useFloatingChatSession } from '../../src/renderer/composables/floatingChatSession';

let app: App | undefined;

afterEach(() => {
  useConfirmDialog().settle(false);
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
});

function mountSession() {
  const archiveSessionWithToast = vi.fn(async () => {});
  const client = {
    activeSessionId: ref('session-1'),
    sessions: ref([{ id: 'session-1', title: 'Fix the build' }]),
    archiveSessionWithToast,
  };
  let api: ReturnType<typeof useFloatingChatSession> | undefined;
  app = createApp({
    setup() {
      api = useFloatingChatSession(client as never);
      return () => h('div');
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(document.createElement('div'));
  return { run: api!.run, archiveSessionWithToast };
}

describe('floating chat session actions', () => {
  it('asks before archiving the open session and archives only once confirmed', async () => {
    const { run, archiveSessionWithToast } = mountSession();
    const dialog = useConfirmDialog();
    run('archive');
    await nextTick();
    expect(dialog.current.value?.title).toBe('Archive session');
    expect(dialog.current.value?.message).toContain('"Fix the build"');
    expect(archiveSessionWithToast).not.toHaveBeenCalled();
    await dialog.runAction();
    await vi.waitFor(() => expect(archiveSessionWithToast).toHaveBeenCalledWith('session-1'));
  });

  it('leaves the session alone when the archive is cancelled', async () => {
    const { run, archiveSessionWithToast } = mountSession();
    const dialog = useConfirmDialog();
    run('archive');
    await nextTick();
    dialog.settle(false);
    await nextTick();
    await nextTick();
    expect(archiveSessionWithToast).not.toHaveBeenCalled();
  });
});
