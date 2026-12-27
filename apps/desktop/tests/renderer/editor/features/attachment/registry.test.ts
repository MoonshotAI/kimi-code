import { describe, expect, it } from 'vitest';
import { ATTACHMENT_LINK_BASE, textToDoc } from '../../../../../src/renderer/editor/model';
import { orderedDocAttachments } from '../../../../../src/renderer/editor/features/attachment/registry';
import { mergePastedEntries } from '../../../../../src/renderer/editor/features/attachment/clipboard';
import {
  attachmentKeyFor,
  newAttId,
  normalizeAttachmentPath,
  serializableAttachmentEntry,
  type AttachmentEntry,
} from '../../../../../src/renderer/editor/features/attachment/entry';

const link = (name: string, attId: string): string => `[${name}](${ATTACHMENT_LINK_BASE}${attId})`;

function entry(partial: Partial<AttachmentEntry> & { attId: string }): AttachmentEntry {
  return {
    key: `blob:${partial.attId}`,
    kind: 'file',
    name: `${partial.attId}.ts`,
    refCount: 0,
    uploading: false,
    ...partial,
  };
}

describe('newAttId', () => {
  it('mints unique 8-char base36 ids', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newAttId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9a-z]{8}$/);
  });
});

describe('normalizeAttachmentPath', () => {
  it('collapses duplicates and resolves dot segments lexically', () => {
    expect(normalizeAttachmentPath('/a/./b//c/')).toBe('/a/b/c');
    expect(normalizeAttachmentPath('/a/b/../c')).toBe('/a/c');
    expect(normalizeAttachmentPath('a/b/')).toBe('a/b');
    expect(normalizeAttachmentPath('../a/./b')).toBe('../a/b');
  });

  it('clamps .. at an absolute root but keeps it in a relative path', () => {
    expect(normalizeAttachmentPath('/a/../../b')).toBe('/b');
    expect(normalizeAttachmentPath('../../a')).toBe('../../a');
  });

  it('unifies separators and keeps drive / UNC / POSIX roots', () => {
    expect(normalizeAttachmentPath('C:\\a\\b\\')).toBe('C:/a/b');
    expect(normalizeAttachmentPath('//server/share/')).toBe('//server/share');
    expect(normalizeAttachmentPath('/')).toBe('/');
  });
});

describe('attachmentKeyFor', () => {
  it('keys path-backed entries on the normalized path (folders with a trailing slash)', () => {
    expect(attachmentKeyFor({ kind: 'file', path: '/a/b.ts', attId: 'x' })).toBe('file:///a/b.ts');
    expect(attachmentKeyFor({ kind: 'folder', path: '/a/b', attId: 'x' })).toBe('file:///a/b/');
    expect(attachmentKeyFor({ kind: 'folder', path: '/a/b/', attId: 'x' })).toBe('file:///a/b/');
    expect(attachmentKeyFor({ kind: 'file', path: '/a/b', attId: 'x' })).not.toBe(
      attachmentKeyFor({ kind: 'folder', path: '/a/b', attId: 'x' }),
    );
  });

  it('keys pathless entries on their own id (no byte dedup)', () => {
    expect(attachmentKeyFor({ kind: 'file', attId: 'x' })).toBe('blob:x');
    expect(attachmentKeyFor({ kind: 'file', attId: 'x' })).not.toBe(attachmentKeyFor({ kind: 'file', attId: 'y' }));
  });
});

describe('orderedDocAttachments', () => {
  it('collects attIds in document first-mention order, deduplicated', () => {
    const text = `x ${link('b.ts', 'bbbbbbbb')} ${link('a.ts', 'aaaaaaaa')}\n${link('b.ts', 'bbbbbbbb')}`;
    expect(orderedDocAttachments(textToDoc(text, { reviveMentions: true }))).toEqual(['bbbbbbbb', 'aaaaaaaa']);
  });

  it('returns [] for a doc without attachments', () => {
    expect(orderedDocAttachments(textToDoc('plain [a.ts](src/a.ts)', { reviveMentions: true }))).toEqual([]);
  });
});

describe('mergePastedEntries', () => {
  const current = () => [entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts' })];

  it('same key + same attId: nothing moves, no remap', () => {
    const cur = current();
    const pasted = [entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts' })];
    const { entries, attIdRemap } = mergePastedEntries(cur, pasted);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toBe(cur[0]);
    expect(attIdRemap).toEqual({});
  });

  it('same key + different attId: the existing entry wins, the pasted id remaps', () => {
    const cur = current();
    const pasted = [entry({ attId: 'zzzzzzzz', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts' })];
    const { entries, attIdRemap } = mergePastedEntries(cur, pasted);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toBe(cur[0]);
    expect(attIdRemap).toEqual({ zzzzzzzz: 'aaaaaaaa' });
  });

  it('new key + free attId: adopted as-is', () => {
    const cur = current();
    const pasted = [entry({ attId: 'bbbbbbbb', key: 'file:///b.ts', path: '/b.ts', name: 'b.ts' })];
    const { entries, attIdRemap } = mergePastedEntries(cur, pasted);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toBe(pasted[0]);
    expect(attIdRemap).toEqual({});
  });

  it('new key + taken attId: mints a fresh id and remaps', () => {
    const cur = current();
    const pasted = [entry({ attId: 'aaaaaaaa', key: 'file:///b.ts', path: '/b.ts', name: 'b.ts' })];
    const { entries, attIdRemap } = mergePastedEntries(cur, pasted);
    expect(entries).toHaveLength(2);
    const minted = attIdRemap['aaaaaaaa']!;
    expect(minted).toMatch(/^[0-9a-z]{8}$/);
    expect(entries[1]).toEqual({ ...pasted[0], attId: minted });
    expect(entries[0]).toBe(cur[0]);
  });

  it('dedups pasted entries among themselves (second same-key remaps to the first)', () => {
    const pasted = [
      entry({ attId: 'bbbbbbbb', key: 'file:///b.ts', path: '/b.ts', name: 'b.ts' }),
      entry({ attId: 'cccccccc', key: 'file:///b.ts', path: '/b.ts', name: 'b.ts' }),
    ];
    const { entries, attIdRemap } = mergePastedEntries([], pasted);
    expect(entries).toHaveLength(1);
    expect(attIdRemap).toEqual({ cccccccc: 'bbbbbbbb' });
  });

  it('does not mutate the current array', () => {
    const cur = current();
    mergePastedEntries(cur, [entry({ attId: 'bbbbbbbb', key: 'file:///b.ts' })]);
    expect(cur).toHaveLength(1);
  });

  it('attId-first: a pasted pill re-anchors on its OWN version when the key holds several', () => {
    const v1 = entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10, lastModified: 111, uploading: true, fileId: undefined });
    const v2 = entry({ attId: 'bbbbbbbb', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 12, lastModified: 222, fileId: 'f_v2' });
    const cur = [v1, v2];

    const pastedV1 = [entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10, lastModified: 111, uploading: true })];
    const mergedV1 = mergePastedEntries(cur, pastedV1);
    expect(mergedV1.entries).toHaveLength(2);
    expect(mergedV1.entries[0]).toBe(v1);
    expect(mergedV1.attIdRemap).toEqual({});

    const pastedV2 = [entry({ attId: 'bbbbbbbb', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 12, lastModified: 222, fileId: 'f_v2' })];
    const mergedV2 = mergePastedEntries(cur, pastedV2);
    expect(mergedV2.entries).toHaveLength(2);
    expect(mergedV2.entries[1]).toBe(v2);
    expect(mergedV2.attIdRemap).toEqual({});
  });

  it('keeps a cross-session paste of a DIFFERENT version as its own entry (no key collapse)', () => {
    const v2 = entry({ attId: 'bbbbbbbb', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 12, lastModified: 222, fileId: 'f_v2' });
    const v1 = entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10, lastModified: 111, fileId: 'f_v1' });
    const merged = mergePastedEntries([v2], [v1]);
    expect(merged.entries).toHaveLength(2);
    expect(merged.entries[1]).toBe(v1);
    expect(merged.attIdRemap).toEqual({});
  });

  it('still dedups by key for the SAME version (different fileIds are one content, two uploads)', () => {
    const existing = entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10, lastModified: 111, fileId: 'f_first' });
    const reupload = entry({ attId: 'zzzzzzzz', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10, lastModified: 111, fileId: 'f_second' });
    const merged = mergePastedEntries([existing], [reupload]);
    expect(merged.entries).toHaveLength(1);
    expect(merged.entries[0]).toBe(existing);
    expect(merged.attIdRemap).toEqual({ zzzzzzzz: 'aaaaaaaa' });
  });

  it('keeps the key dedup when the version is unprovable (a marker missing on either side)', () => {
    const legacy = entry({ attId: 'aaaaaaaa', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10 });
    const pasted = entry({ attId: 'zzzzzzzz', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 10, lastModified: 222 });
    const merged = mergePastedEntries([legacy], [pasted]);
    expect(merged.entries).toHaveLength(1);
    expect(merged.attIdRemap).toEqual({ zzzzzzzz: 'aaaaaaaa' });
    const differ = entry({ attId: 'zzzzzzzz', key: 'file:///a.ts', path: '/a.ts', name: 'a.ts', size: 12, lastModified: 222 });
    expect(mergePastedEntries([legacy], [differ]).entries).toHaveLength(2);
  });

  it('attId match with a DIFFERENT key is no anchor — the attId collision mints a fresh id', () => {
    const cur = current();
    const pasted = [entry({ attId: 'aaaaaaaa', key: 'file:///other.ts', path: '/other.ts', name: 'other.ts' })];
    const { entries, attIdRemap } = mergePastedEntries(cur, pasted);
    expect(entries).toHaveLength(2);
    expect(attIdRemap['aaaaaaaa']).toMatch(/^[0-9a-z]{8}$/);
    expect(entries[0]).toBe(cur[0]);
  });
});

describe('serializableAttachmentEntry', () => {
  it('strips previewUrl and uploadProgress and passes everything else through', () => {
    const withMemoryFields = entry({ attId: 'aaaaaaaa', previewUrl: 'blob:x', uploadProgress: 0.5, fileId: 'f1' });
    const stripped = serializableAttachmentEntry(withMemoryFields);
    expect(stripped.previewUrl).toBeUndefined();
    expect(stripped.uploadProgress).toBeUndefined();
    expect(stripped.fileId).toBe('f1');
    expect(stripped.attId).toBe('aaaaaaaa');
    const plain = entry({ attId: 'aaaaaaaa' });
    expect(serializableAttachmentEntry(plain)).toBe(plain);
  });
});
