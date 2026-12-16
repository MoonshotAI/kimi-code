import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('importProjectDirectory', {
  positive: {
    'saves the folder from the project config and recognizes it on the next edit': {
      outsideFiles: { 'map.txt': 'Trail map' },
      run: async ({ product, model, workspace, outsideFile }) => {
        const directory = outsideFile('map.txt').slice(0, -'/map.txt'.length);
        const config = `[workspace]\nadditional_dir = [${JSON.stringify(directory)}]\n`;
        model.script(say('Ready.'));
        await product.send('Plan the hike');
        await product.waitIdle();
        await workspace.write('.kimi-code/local.toml', config);
        await product.importProjectDirectory(directory);
        await expect(product.importProjectDirectory(directory)).rejects.toThrow('already listed before import');
        await product.expectReply('Ready.');
        await workspace.expectFile('.kimi-code/local.toml', config);
      },
    },
  },
  negative: {
    'reports an empty project config without saving it': {
      run: async ({ product, model, workspace }) => {
        model.script(say('No folders yet.'));
        await product.send('Check the project');
        await product.waitIdle();
        await workspace.write('.kimi-code/local.toml', '[workspace]\nadditional_dir = []\n');
        await expect(product.importProjectDirectory(workspace.path('missing'))).rejects.toThrow('no importable directories');
        await product.expectReply('No folders yet.');
      },
    },
  },
});
