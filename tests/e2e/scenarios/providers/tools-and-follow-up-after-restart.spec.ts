import { bash, edit, read, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, RESPONSES, reportedContext, scenario, solidPng } from '../../support/scenario';

const SIGN = solidPng(16, 12, [200, 30, 30, 255]);

function toolImages(request: ModelRequest | undefined): number {
  return (request?.view.messages ?? []).filter((message) => message.role === 'tool').flatMap((message) => message.parts).filter((part) => part.type === 'image' && (part.url.startsWith('ms://') || part.url.includes(Buffer.from(SIGN).toString('base64')))).length;
}

for (const { name, provider, calls, answer, carries } of [KIMI, ...PROTOCOLS, RESPONSES]) {
  scenario(
    `reads an image and a file, edits the file and goes on with tools after a restart, on a model with the ${name} protocol`,
    {
      provider,
      reportCachedTokens: true,
      workspace: { 'sign.png': SIGN, 'notes.txt': 'gate: closed\n' },
      config: { defaultPermissionMode: 'auto' },
    },
    async ({ product, model, workspace }) => {
      const command = "printf 'checked\\n' > status.txt";
      model.script(
        calls('look', read('sign.png'), read('notes.txt')),
        calls('change', edit({ path: 'notes.txt', old_string: 'closed', new_string: 'open' })),
        answer('first', 'The gate is open now.'),
        calls('record', bash(command)),
        answer('second', 'The check is recorded.'),
      );

      await product.send('Look at sign.png and open the gate in notes.txt.');
      await product.waitIdle();
      await product.expectReply('The gate is open now.');
      await workspace.expectFile('notes.txt', 'gate: open\n');

      await product.restart();
      await product.expectContextUsage(reportedContext(model.requests('main').at(-1)));
      await product.send('Record the check.');
      await product.waitIdle();
      await product.expectReply('The check is recorded.');
      await product.expectContextUsage(reportedContext(model.requests('main').at(-1)));
      await workspace.expectFile('status.txt', 'checked\n');

      const requests = model.requests('main');
      expect(requests.map((request) => request.state), '每个请求都被模型服务接受，没有靠重试通过').toEqual(Array.from({ length: 5 }, () => 'finished'));
      expect(requests.slice(1).map(toolImages), '读到的图片随工具结果交给模型，重启后仍在').toEqual([1, 1, 1, 1]);
      expect(requests.slice(1).map((request) => request.texts('tool').some((text) => text.includes('gate: closed'))), '读到的文件内容重启后仍在').toEqual([true, true, true, true]);
      expect(carries(requests[1]!.rawBody, 'look'), '工具结果和模型返回的签名一起发回').toBe(true);
      expect(carries(requests[4]!.rawBody, 'record'), '重启后新一步的签名也一起发回').toBe(true);
    },
  );
}
