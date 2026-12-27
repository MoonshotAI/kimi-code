import { rawResponse, say } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

const PAGE = '<html>\r\n<head><title>403 Forbidden</title></head>\r\n<body>\r\n<center><h1>403 Forbidden</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';

for (const { name, provider } of [KIMI, ...PROTOCOLS]) {
  scenario(
    `says what happened when a gateway answers with an error page instead of the model service, on a model with the ${name} protocol`,
    { provider },
    async ({ product, model }) => {
      model.script(rawResponse({ status: 403, headers: { 'content-type': 'text/html' }, chunks: [PAGE] }), say('The gateway works again.'));

      await product.send('Is anyone there?');
      await product.waitIdle();
      await product.expectError('403 Forbidden');
      await product.expectAbsent('<center>');

      await product.send('And now?');
      await product.waitIdle();
      await product.expectReply('The gateway works again.');
      expect(model.requests('main'), '错误页不重试，下一条消息正常完成').toHaveLength(2);
    },
  );
}
