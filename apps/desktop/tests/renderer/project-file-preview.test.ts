import { effectScope, ref } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { useProjectFilePreview } from '../../src/renderer/components/projects/useProjectFilePreview';
import { projectActions } from '../../src/renderer/client/composables/projectActions';

afterEach(() => vi.restoreAllMocks());

const output = (id: string, mimeType?: string) => ({ id, name: id.slice(7).split('/').at(-1)!, path: `outputs/${id.slice(7)}`, size: 1, mimeType, updatedAt: '' });

function setup() {
  const openFile = vi.fn();
  const openMedia = vi.fn();
  const notifyError = vi.fn();
  const project = {
    files: [{ id: 'docs', kind: 'folder', path: '/repo/docs', name: 'docs' }, { id: 'note', kind: 'text', name: 'Note', content: 'hi' }],
    outputs: [output('output:reports/q4.pdf', 'application/pdf'), output('output:plan.md', 'text/markdown'), output('output:shot.png', 'image/png')],
    outcome: [{ id: 'outcome:site', name: 'site', kind: 'folder', path: '/home/projects/p1/outcome/site', addedAt: '' }],
    paths: { outputsDir: '/home/projects/p1/outputs' },
  };
  const scope = effectScope();
  const preview = scope.run(() => useProjectFilePreview({
    shell: { projectId: ref('p1'), project: ref(project) } as never, openFile, openMedia, notifyError, notifyMissing: vi.fn(),
  }))!;
  return { preview, openFile, openMedia, notifyError, scope };
}

it('opens what a thread made from its file on disk, so a PDF is shown as a PDF', () => {
  const download = vi.spyOn(projectActions(), 'downloadFile');
  const { preview, openFile } = setup();
  preview({ fileId: 'output:reports/q4.pdf' });
  preview({ fileId: 'output:plan.md' });
  preview({ fileId: 'outcome:site', path: 'index.html' });
  expect(openFile.mock.calls).toEqual([
    [{ path: '/home/projects/p1/outputs/reports/q4.pdf' }],
    [{ path: '/home/projects/p1/outputs/plan.md' }],
    [{ path: '/home/projects/p1/outcome/site/index.html' }],
  ]);
  expect(download).not.toHaveBeenCalled();
});

it('shows a picture in the viewer and reports one that cannot be read', async () => {
  const download = vi.spyOn(projectActions(), 'downloadFile').mockResolvedValueOnce(new Blob(['x'], { type: 'image/png' }));
  const { preview, openMedia, notifyError, scope } = setup();
  preview({ fileId: 'output:shot.png' });
  await vi.waitFor(() => expect(openMedia).toHaveBeenCalledWith({ media: { kind: 'image', url: expect.stringMatching(/^blob:/), name: 'shot.png' } }));
  download.mockRejectedValueOnce(new Error('gone'));
  preview({ fileId: 'output:shot.png' });
  await vi.waitFor(() => expect(notifyError).toHaveBeenCalledOnce());
  scope.stop();
});

it('opens a file inside an added folder by its full path, and a note by its text', () => {
  const { preview, openFile } = setup();
  preview({ fileId: 'docs', path: 'a/b.md' });
  preview({ fileId: 'note' });
  expect(openFile.mock.calls).toEqual([[{ path: '/repo/docs/a/b.md' }], [{ path: 'Note', content: 'hi' }]]);
});
