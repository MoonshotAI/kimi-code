const { getRawAsset } = require('node:sea');
const { Script, constants } = require('node:vm');

const { emitWarning } = process;
process.emitWarning = (warning, ...rest) => {
  if (!String(warning).startsWith('vm.USE_MAIN_CONTEXT_DEFAULT_LOADER ')) {
    emitWarning.call(process, warning, ...rest);
    return;
  }
  process.emitWarning = emitWarning;
};

const script = new Script(Buffer.from(getRawAsset('startup/main.cjs')).toString('utf8'), {
  filename: 'main.cjs',
  cachedData: Buffer.from(getRawAsset('startup/main.cache')),
  importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
});
if (script.cachedDataRejected && process.env.KIMI_CODE_NATIVE_ASSET_SMOKE === '1') {
  throw new Error('The embedded code cache was rejected.');
}
script.runInThisContext()(exports, require, module, __filename, __dirname);
