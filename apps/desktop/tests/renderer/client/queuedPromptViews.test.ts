import { describe, expect, it } from 'vitest';

import type { AppMessage, AppMessageContent, AppQueuedInput } from '../../../src/renderer/core/api';
import { queuedPromptViews } from '../../../src/renderer/client/client/queuedPromptViews';

const api = {
  getFileUrl: (fileId: string) => `/files/${fileId}`,
  getSessionMediaUrl: (sessionId: string, fileId: string) => `/sessions/${sessionId}/media/${fileId}`,
};
const content: AppMessageContent[] = [
  { type: 'text', text: 'sent text' },
  { type: 'image', source: { kind: 'file', fileId: 'f1' }, name: 'shot.png' },
];
const clientMetadata = { display_text: 'shown text', edit_text: 'edit text', kimi_code_composer: { doc: 'saved' } };
const sending: AppMessage = {
  id: 'opt-1',
  sessionId: 's1',
  role: 'user',
  content,
  createdAt: '',
  metadata: { 'kimiWeb.promptId': 'p1', 'kimiWeb.queued': true, 'kimiWeb.clientMetadata': clientMetadata },
};
const confirmed: AppQueuedInput = { promptId: 'p1', content, clientMetadata, createdAt: '' };

describe('queuedPromptViews', () => {
  it('shows a message the server has not listed yet like the listed one, without letting the user act on it', () => {
    const [before] = queuedPromptViews(api, 's1', { held: [], confirmed: [], sending: [sending] });
    const [after] = queuedPromptViews(api, 's1', { held: [], confirmed: [confirmed], sending: [] });

    expect(after).toMatchObject({ id: 'p1', text: 'shown text', attachmentCount: 1, editable: true });
    expect(after?.sending).toBeUndefined();
    expect(before).toEqual({ ...after, editable: false, sending: true });
  });

  it('names a file only in the text while the server has not listed the message', () => {
    const file: AppMessageContent = { type: 'file', fileId: 'f2', name: 'notes.txt', mediaType: 'text/plain', size: 5 };
    const [view] = queuedPromptViews(api, 's1', { held: [], confirmed: [], sending: [{ ...sending, content: [...content, file] }] });

    expect(view?.attachments?.map(({ name }) => name)).toEqual(['shot.png']);
  });

  it('lists the files of a message that was not written in the composer', () => {
    const file: AppMessageContent = { type: 'file', fileId: 'f2', name: 'notes.txt', mediaType: 'text/plain', size: 5 };
    const [view] = queuedPromptViews(api, 's1', { held: [], confirmed: [], sending: [{ ...sending, content: [file], metadata: { 'kimiWeb.promptId': 'p1' } }] });

    expect(view?.attachments?.map(({ name }) => name)).toEqual(['notes.txt']);
  });

  it('lists messages still being sent after the ones the server confirmed', () => {
    const views = queuedPromptViews(api, 's1', {
      held: [{ id: 'held', text: 'held' }],
      confirmed: [{ ...confirmed, promptId: 'listed' }],
      sending: [sending],
    });

    expect(views.map(({ id }) => id)).toEqual(['held', 'listed', 'p1']);
  });
});
