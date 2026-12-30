// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';

import { appWorkspace } from '../../../src/renderer/client/testing';
import type { AppWorkspace } from '../../../src/renderer/core/api';
import type { TurnAttachment } from '../../../src/renderer/core/client/types';
import AppToasts from '../../../src/renderer/features/AppToasts.vue';
import Composer, { type ComposerSubmitPayload } from '../../../src/renderer/features/composer/Composer.vue';
import { settle, useLiveUi, type Screen } from '../support/liveUi';
import { msg, press } from './helpers/dom';

const localProject = appWorkspace('ws-local', { root: '/work/app' });
const remoteProject: AppWorkspace = { ...appWorkspace('ws-remote', { root: '/srv/app' }), hostId: 'build-server' };

let answerUpload: 'at once' | 'when released' = 'at once';
let releaseUpload = (): void => {};

const ui = useLiveUi({
  workspaces: [localProject, remoteProject],
  sessions: [
    { id: 'with-file', workspaceId: localProject.id },
    { id: 'with-image', workspaceId: localProject.id },
    { id: 'with-lost-image', workspaceId: localProject.id },
    { id: 'with-folder', workspaceId: localProject.id },
  ],
  server: {
    uploadFile: (input: { name?: string }) => {
      const uploaded = { id: 'uploaded-again', name: input.name ?? 'image', mediaType: 'image/png', size: 3 };
      if (answerUpload === 'at once') return Promise.resolve(uploaded);
      return new Promise((resolve) => {
        releaseUpload = () => resolve(uploaded);
      });
    },
  } as never,
});

const image: TurnAttachment = { kind: 'image', url: 'data:image/png;base64,AAAA', name: 'layout.png', mediaType: 'image/png' };
const file: TurnAttachment = { kind: 'file', url: '', fileId: 'notes-file', name: 'notes.txt', size: 12 };

interface Shown {
  screen: Screen;
  input: HTMLElement;
  sent: ComposerSubmitPayload[];
  recall(text: string, attachments: TurnAttachment[]): Promise<void>;
  send(): Promise<void>;
}

async function showComposer(): Promise<Shown> {
  const sent: ComposerSubmitPayload[] = [];
  let composer!: InstanceType<typeof Composer>;
  const { screen } = await ui.mount(() => [
    h(Composer, {
      onSubmit: (payload: ComposerSubmitPayload) => sent.push(payload),
      ref: (value: unknown) => { if (value !== null) composer = value as InstanceType<typeof Composer>; },
    }),
    h(AppToasts),
  ]);
  const input = screen.getByRole('combobox', { name: 'Message input' });
  return {
    screen,
    input,
    sent,
    recall: async (text, attachments) => {
      composer.loadForEdit(text);
      composer.loadAttachmentsForEdit(attachments);
      await settle();
    },
    send: async () => {
      press(input, 'Enter');
      await settle();
    },
  };
}

beforeEach(() => {
  answerUpload = 'at once';
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
});

describe('editing a message that had attachments', () => {
  it('shows a file of the original message and sends it again', async () => {
    await ui.openSession('with-file');
    const composer = await showComposer();
    await composer.recall('Read the notes', [file]);
    expect(composer.input.textContent).toContain('notes.txt');

    await composer.send();
    expect(composer.sent.map(payload => payload.attachments?.map(attachment => attachment.fileId))).toEqual([['notes-file']]);
  });

  it('uploads an image that has no stored file again and waits for it before sending', async () => {
    answerUpload = 'when released';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['png'], { type: 'image/png' }))));
    await ui.openSession('with-image');
    const composer = await showComposer();
    await composer.recall('Fix this layout', [image]);
    await vi.waitFor(() => expect(ui.sent('uploadFile')).toHaveLength(1));
    expect((ui.sent('uploadFile')[0]![0] as { name?: string }).name).toBe('layout.png');

    await composer.send();
    expect(composer.sent).toEqual([]);

    releaseUpload();
    await settle();
    await composer.send();
    expect(composer.sent.map(payload => payload.attachments?.map(attachment => attachment.fileId))).toEqual([['uploaded-again']]);
  });

  it('does not send the message without its image when the image cannot be read any more', async () => {
    const readImage = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', readImage);
    await ui.openSession('with-lost-image');
    const composer = await showComposer();
    await composer.recall('Fix this layout', [image]);
    await vi.waitFor(() => expect(readImage).toHaveBeenCalledTimes(1));
    await settle();

    await composer.send();
    expect(ui.sent('uploadFile')).toEqual([]);
    expect(composer.sent).toEqual([]);
    expect(composer.input.textContent).toContain('Fix this layout');
  });
});

describe('dropping a folder on the message field', () => {
  async function drop(target: HTMLElement, path: string): Promise<void> {
    const folder = new File([], path.split('/').pop()!);
    vi.stubGlobal('kimiDesktop', { getPathForFile: () => path });
    const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        items: [{ kind: 'file', type: '', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true, isFile: false }) }],
        files: [folder],
        types: ['Files'],
        getData: () => '',
      },
    });
    target.dispatchEvent(event);
    await settle();
  }

  it('puts the folder into the message and sends its path', async () => {
    await ui.openSession('with-folder');
    const composer = await showComposer();
    await drop(composer.input, '/work/shared-assets');
    expect(composer.input.textContent).toContain('shared-assets');

    await composer.send();
    expect(composer.sent).toHaveLength(1);
    expect(composer.sent[0]!.text).toContain('/work/shared-assets');
  });

  it('warns instead of adding a local folder to a project on another host', async () => {
    ui.server.onEvent({ type: 'hostsChanged', hosts: [{ id: 'build-server', host: 'build.example.test', status: 'ready' }] }, { sessionId: '' });
    await settle();
    await ui.openNewChat(remoteProject.id);
    const composer = await showComposer();
    await drop(composer.input, '/work/shared-assets');

    expect(composer.screen.queryByText(msg('composer.localFolderOnRemote'))).not.toBeNull();
    expect(composer.input.textContent).not.toContain('shared-assets');
  });
});
