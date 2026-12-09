import { read, say, type StepFactory } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const NOTES = 'Release checklist: bump the version, then tag the commit.\n';
const NOTICE = /Attached file "notes\.txt" \([^)]*\): (.+?) — open it with the Read tool/;
const RESOURCE = /<resource uri="(file:[^"]+notes\.txt)">/;

function attachedPath(text: string): string | undefined {
  const noticed = NOTICE.exec(text)?.[1];
  if (noticed !== undefined) return noticed;
  const linked = RESOURCE.exec(text)?.[1];
  return linked === undefined ? undefined : decodeURIComponent(new URL(linked).pathname).replace(/^\/([A-Za-z]:)/, '$1');
}

const readTheAttachedFile: StepFactory = (request) => read(attachedPath(request.userTextsSinceReply.join('\n')) ?? 'the-attachment-never-reached-the-model.txt');

scenario(
  'gives the model an attached file it can open, and keeps the attachment in the conversation after a restart',
  {
    workspace: { 'notes.txt': NOTES },
    except: { tui: 'The terminal UI has no file picker: it attaches only an image pasted from the clipboard, which pasted-image-reaches-the-model covers.' },
  },
  async ({ product, model }) => {
    model.script(readTheAttachedFile, say('Bump the version, then tag.'), say('Yes, two steps.'));

    await product.attach('notes.txt', 'What does this checklist ask for?');
    await product.waitIdle();
    await product.expectReply('Bump the version, then tag.');

    await product.restart();
    await product.expectTranscript('What does this checklist ask for?');
    await product.send('Is that all?');
    await product.waitIdle();
    await product.expectReply('Yes, two steps.');

    const requests = model.requests('main');
    expect(requests, '读取附件并追问各请求一次，重启不重发').toHaveLength(3);
    expect(requests[0]?.firstUserText, '附件随用户的问题一起发给模型').toContain('What does this checklist ask for?');
    expect(attachedPath(requests[0]?.firstUserText ?? ''), '模型收到可以打开附件的位置').toBeDefined();
    expect(requests[1]?.texts('tool').join('\n'), '模型按附件位置读到正确的文件内容').toContain('bump the version, then tag the commit.');
    expect(attachedPath(requests[2]?.firstUserText ?? ''), '重启后模型收到的附件位置保持不变').toBe(attachedPath(requests[0]?.firstUserText ?? ''));
  },
);
