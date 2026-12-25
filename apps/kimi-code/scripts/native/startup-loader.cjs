const { getRawAsset } = require('node:sea');
const { Script, constants } = require('node:vm');

const script = new Script(Buffer.from(getRawAsset('startup/main.cjs')).toString('latin1'), {
  filename: 'main.cjs',
  cachedData: Buffer.from(getRawAsset('startup/main.cache')),
  importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
});
if (script.cachedDataRejected && process.env.KIMI_CODE_NATIVE_ASSET_SMOKE === '1') {
  throw new Error('The embedded code cache was rejected.');
}
script.runInThisContext()(exports, require, module, __filename, __dirname);
