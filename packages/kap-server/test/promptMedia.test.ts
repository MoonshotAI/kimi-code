import { describe, expect, it } from 'bun:test';

import type { ISessionMediaStore } from '@moonshot-ai/agent-core-v2/agent/media/sessionMediaStore';
import type { IFileService } from '@moonshot-ai/agent-core-v2/app/file/fileService';
import { fileNotFoundError } from '@moonshot-ai/agent-core-v2/app/file/fileService';

import { contentToCoreParts, resolvePromptSessionMediaRefs } from '../src/lib/promptMedia';

type Wire = Parameters<typeof contentToCoreParts>[0];

describe('contentToCoreParts: documents', () => {
  it('maps a wire file part to a document_url part', () => {
    const parts = contentToCoreParts([
      { type: 'text', text: 'read this' },
      { type: 'file', file_id: 'file-d1', name: 'report.pdf', media_type: 'application/pdf' },
    ] as unknown as Wire);

    expect(parts).toEqual([
      { type: 'text', text: 'read this' },
      {
        type: 'document_url',
        documentUrl: {
          url: 'kimi-file://file-d1',
          mimeType: 'application/pdf',
          id: 'file-d1',
          name: 'report.pdf',
        },
      },
    ]);
  });

  it('defaults the mime type to application/pdf when the wire omits it', () => {
    const parts = contentToCoreParts([
      { type: 'file', path: '/tmp/report.pdf' },
    ] as unknown as Wire);

    expect(parts).toEqual([
      {
        type: 'document_url',
        documentUrl: { url: '/tmp/report.pdf', mimeType: 'application/pdf' },
      },
    ]);
  });
});

describe('resolvePromptSessionMediaRefs: staged uploads', () => {
  const content = [
    { type: 'image', source: { kind: 'session_media', file_id: 'f_staged' } },
  ] as unknown as Wire;

  it('falls back to the staged upload when the session store misses', async () => {
    const resolved = await resolvePromptSessionMediaRefs(
      content,
      { open: () => Promise.resolve(undefined) } as unknown as ISessionMediaStore,
      {
        get: () => Promise.resolve({
          meta: {
            id: 'f_staged',
            name: 'paste.png',
            media_type: 'image/png',
            size: 3,
            created_at: '2026-01-01T00:00:00.000Z',
          },
          stream: () => {
            throw new Error('not read during resolution');
          },
        }),
      } as unknown as IFileService,
    );

    expect(resolved[0]).toMatchObject({ name: 'paste.png' });
  });

  it('rejects a file id that is neither in the session store nor staged', async () => {
    let message = '';
    try {
      await resolvePromptSessionMediaRefs(
        content,
        { open: () => Promise.resolve(undefined) } as unknown as ISessionMediaStore,
        {
          get: () => Promise.reject(fileNotFoundError('f_staged')),
        } as unknown as IFileService,
      );
    } catch (error) {
      message = String(error);
    }

    expect(message).toContain('file not found');
  });
});
