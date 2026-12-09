# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 1.93s | 384 | 1.0ms | 566 |

**Top 10:** `postMessage` 26.6%, `anonymous` 14.5%, `stat` 5.5%, `(anonymous)` 5.5%, `stringify` 4.1%, `join` 3.7%, `async searchIndex` 3.6%, `setTimeout` 2.7%, `(anonymous)` 2.1%, `writeFile` 1.9%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 26.6% | 516.2ms | 26.6% | 516.2ms | `postMessage` | `[native code]` |
| 14.5% | 281.4ms | 42.3% | 819.7ms | `anonymous` | `[native code]` |
| 5.5% | 108.2ms | 5.5% | 108.2ms | `stat` | `[native code]` |
| 5.5% | 107.6ms | 5.5% | 107.6ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 4.1% | 81.1ms | 4.1% | 81.1ms | `stringify` | `[native code]` |
| 3.7% | 72.9ms | 3.7% | 72.9ms | `join` | `[native code]` |
| 3.6% | 70.3ms | 3.6% | 70.3ms | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 2.7% | 52.8ms | 2.7% | 52.8ms | `setTimeout` | `[native code]` |
| 2.1% | 41.6ms | 2.1% | 41.6ms | `(anonymous)` | `node:zlib` |
| 1.9% | 37.6ms | 1.9% | 37.6ms | `writeFile` | `[native code]` |
| 1.9% | 37.4ms | 4.3% | 84.4ms | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:75` |
| 1.3% | 26.5ms | 1.9% | 38.0ms | `async call` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:192` |
| 1.3% | 25.1ms | 2.9% | 57.9ms | `normalizeQuery` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:131` |
| 1.2% | 24.5ms | 1.8% | 36.2ms | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:133` |
| 1.2% | 23.5ms | 33.0% | 638.8ms | `async call` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:197` |
| 1.1% | 22.8ms | 1.1% | 22.8ms | `asyncFunctionDrive` | `[native code]` |
| 1.0% | 20.8ms | 1.7% | 33.0ms | `from` | `[native code]` |
| 0.9% | 19.2ms | 0.9% | 19.2ms | `Set` | `[native code]` |
| 0.9% | 18.8ms | 0.9% | 18.8ms | `mkdir` | `[native code]` |
| 0.9% | 18.0ms | 0.9% | 18.0ms | `shouldUseEnvProxy` | `node:_http_agent` |
| 0.9% | 17.7ms | 0.9% | 17.7ms | `push` | `[native code]` |
| 0.7% | 13.6ms | 0.7% | 13.6ms | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:454` |
| 0.6% | 13.0ms | 0.8% | 16.3ms | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:505` |
| 0.6% | 12.2ms | 3.2% | 62.8ms | `map` | `[native code]` |
| 0.6% | 12.2ms | 0.6% | 12.2ms | `next` | `[native code]` |
| 0.5% | 10.8ms | 0.5% | 10.8ms | `noteResult` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts` |
| 0.5% | 9.8ms | 0.5% | 9.8ms | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:105` |
| 0.5% | 9.7ms | 0.5% | 9.7ms | `Date` | `[native code]` |
| 0.4% | 9.3ms | 0.5% | 10.2ms | `toSorted` | `[native code]` |
| 0.4% | 9.3ms | 2.4% | 46.9ms | `async writeFile` | `node:fs/promises:190` |
| 0.4% | 8.6ms | 0.4% | 8.6ms | `tokenize` | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:41` |
| 0.4% | 8.5ms | 0.4% | 8.5ms | `get` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:90` |
| 0.4% | 8.3ms | 0.4% | 8.3ms | `resolve` | `[native code]` |
| 0.4% | 7.9ms | 0.7% | 14.6ms | `startSyncPass` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:349` |
| 0.4% | 7.8ms | 29.8% | 576.9ms | `Promise` | `[native code]` |
| 0.2% | 5.6ms | 0.2% | 5.6ms | `bound inspect` | `[native code]` |
| 0.2% | 5.2ms | 0.2% | 5.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:12` |
| 0.2% | 4.8ms | 0.2% | 4.8ms | `tokenize` | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:36` |
| 0.1% | 3.6ms | 0.1% | 3.6ms | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` |
| 0.1% | 3.6ms | 0.1% | 3.6ms | `async listAllSessions` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 0.1% | 3.5ms | 0.1% | 3.5ms | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:375` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:360` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `copyDataProperties` | `[native code]` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `get` | `[native code]` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `Fi` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 3.3ms | 0.1% | 3.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:18` |
| 0.1% | 3.2ms | 3.4% | 66.9ms | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:106` |
| 0.1% | 3.1ms | 0.1% | 3.1ms | `ensureWorker` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:282` |
| 0.1% | 3.1ms | 0.1% | 3.1ms | `pluginMarketplaceUrl` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\marketplace.ts` |
| 0.1% | 3.0ms | 0.1% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:71` |
| 0.1% | 3.0ms | 0.1% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.1% | 2.9ms | 2.8% | 54.4ms | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:76` |
| 0.1% | 2.9ms | 0.1% | 2.9ms | `assign` | `[native code]` |
| 0.1% | 2.8ms | 22.4% | 434.0ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 0.1% | 2.6ms | 0.1% | 2.6ms | `normalizeQuery` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:152` |
| 0.1% | 2.5ms | 0.1% | 2.5ms | `set` | `[native code]` |
| 0.1% | 2.4ms | 0.1% | 2.4ms | `sendRequest` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:206` |
| 0.1% | 2.1ms | 3.2% | 63.8ms | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:433` |
| 0.1% | 2.0ms | 0.1% | 2.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` |
| 0.1% | 2.0ms | 0.1% | 2.0ms | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:493` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:16` |
| 0.1% | 1.9ms | 5.7% | 111.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:127` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `MC` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `RegExp` | `[native code]` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `fromCallback` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:388` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `isWsOrEol` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1858` |
| 0.0% | 1.8ms | 0.0% | 1.8ms | `userLine` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:47` |
| 0.0% | 1.7ms | 0.7% | 15.4ms | `async listAllSessions` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:406` |
| 0.0% | 1.7ms | 0.0% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:52` |
| 0.0% | 1.7ms | 4.1% | 79.5ms | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:110` |
| 0.0% | 1.7ms | 0.0% | 1.7ms | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:66` |
| 0.0% | 1.6ms | 0.0% | 1.6ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:10` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:17` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `enumToMap` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\domutils\lib\esm\helpers.js` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `async settleWithin` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 0.0% | 1.4ms | 0.0% | 1.4ms | `Qh` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `every` | `[native code]` |
| 0.0% | 1.2ms | 0.5% | 9.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\acp.js:71` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:105` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `freeze` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:137` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(module)` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:472` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:6` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `extractDefs` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `normalizeLiteral` | `D:\kimi\kimi-code\packages\minidb\src\trigram.ts:37` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `Number` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:20` |
| 0.0% | 1.1ms | 0.1% | 2.2ms | `getOwnPropertyDescriptor` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `readPlainScalar` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2206` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `symbolToStringify` | `node:os` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `object` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:107` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `C6` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `async enabled` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:392` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `ZodOptional` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:42` |
| 0.0% | 980us | 0.0% | 980us | `startsWith` | `[native code]` |
| 0.0% | 972us | 0.0% | 972us | `test` | `[native code]` |
| 0.0% | 969us | 0.0% | 969us | `_never` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:454` |
| 0.0% | 952us | 0.0% | 952us | `start` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` |
| 0.0% | 950us | 0.0% | 950us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:64` |
| 0.0% | 945us | 0.0% | 945us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:104` |
| 0.0% | 943us | 0.0% | 943us | `sendTo` | `D:\kimi\kimi-code\node_modules\xstate\dist\log-92e88543.cjs.js:252` |
| 0.0% | 943us | 0.0% | 943us | `flagMap` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:25` |
| 0.0% | 939us | 0.0% | 939us | `inherits` | `node:util:83` |
| 0.0% | 929us | 0.0% | 929us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:13` |
| 0.0% | 915us | 0.0% | 915us | `(anonymous)` | `D:\kimi\kimi-code\packages\minidb\src\cluster\index.ts` |
| 0.0% | 914us | 0.0% | 914us | `storeServiceDependency` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:65` |
| 0.0% | 914us | 0.0% | 914us | `l` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 910us | 0.0% | 910us | `basename` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 0.0% | 906us | 0.0% | 906us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:39` |
| 0.0% | 905us | 0.0% | 905us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:268` |
| 0.0% | 903us | 0.0% | 903us | `node:dns` | `node:dns:2` |
| 0.0% | 902us | 0.0% | 902us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\htmlparser2\node_modules\entities\dist\esm\internal\bin-trie-flags.js` |
| 0.0% | 885us | 0.0% | 885us | `findIndex` | `[native code]` |
| 0.0% | 878us | 0.0% | 878us | `Address6` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.0% | 875us | 0.0% | 875us | `(module)` | `D:\kimi\kimi-code\node_modules\linkedom\esm\shared\html-classes.js:151` |
| 0.0% | 874us | 0.0% | 874us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\extend\index.js:3` |
| 0.0% | 872us | 0.0% | 872us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` |
| 0.0% | 849us | 0.0% | 849us | `getEnumValues` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:14` |
| 0.0% | 837us | 0.0% | 837us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:102` |
| 0.0% | 835us | 0.0% | 835us | `defineProperty` | `[native code]` |
| 0.0% | 835us | 0.0% | 835us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:60` |
| 0.0% | 829us | 0.0% | 829us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:382` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 42.3% | 819.7ms | 14.5% | 281.4ms | `anonymous` | `[native code]` |
| 33.0% | 638.8ms | 1.2% | 23.5ms | `async call` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:197` |
| 31.3% | 606.5ms | 0.0% | 0us | `bound require` | `[native code]` |
| 29.8% | 576.9ms | 0.4% | 7.8ms | `Promise` | `[native code]` |
| 29.8% | 576.9ms | 0.0% | 0us | `sendRequest` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:207` |
| 28.9% | 560.0ms | 0.0% | 0us | `require` | `[native code]` |
| 26.6% | 516.2ms | 26.6% | 516.2ms | `postMessage` | `[native code]` |
| 26.6% | 516.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:219` |
| 22.4% | 434.0ms | 0.1% | 2.8ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 8.5% | 165.6ms | 0.0% | 0us | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:437` |
| 6.3% | 122.5ms | 0.0% | 0us | `ZodString` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 5.9% | 114.4ms | 0.0% | 0us | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:380` |
| 5.7% | 111.4ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:127` |
| 5.6% | 108.4ms | 0.0% | 0us | `clone` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` |
| 5.5% | 108.2ms | 0.0% | 0us | `async pathExists` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:74` |
| 5.5% | 108.2ms | 5.5% | 108.2ms | `stat` | `[native code]` |
| 5.5% | 108.2ms | 0.0% | 0us | `async stat` | `node:fs/promises:247` |
| 5.5% | 108.2ms | 0.0% | 0us | `async pathExists` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:77` |
| 5.5% | 107.6ms | 5.5% | 107.6ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 5.5% | 107.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:21` |
| 5.5% | 107.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:132` |
| 5.5% | 107.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\file\fileService.ts:11` |
| 5.2% | 101.9ms | 0.0% | 0us | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:512` |
| 4.3% | 84.4ms | 1.9% | 37.4ms | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:75` |
| 4.1% | 81.1ms | 4.1% | 81.1ms | `stringify` | `[native code]` |
| 4.1% | 79.5ms | 0.0% | 1.7ms | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:110` |
| 3.7% | 72.9ms | 3.7% | 72.9ms | `join` | `[native code]` |
| 3.6% | 71.2ms | 0.0% | 0us | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:127` |
| 3.6% | 70.3ms | 3.6% | 70.3ms | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 3.4% | 66.9ms | 0.1% | 3.2ms | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:106` |
| 3.2% | 63.8ms | 0.1% | 2.1ms | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:433` |
| 3.2% | 62.8ms | 0.6% | 12.2ms | `map` | `[native code]` |
| 2.9% | 57.9ms | 1.3% | 25.1ms | `normalizeQuery` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:131` |
| 2.8% | 54.4ms | 0.1% | 2.9ms | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:76` |
| 2.8% | 54.4ms | 0.0% | 0us | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:139` |
| 2.7% | 52.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:214` |
| 2.7% | 52.8ms | 2.7% | 52.8ms | `setTimeout` | `[native code]` |
| 2.4% | 46.9ms | 0.4% | 9.3ms | `async writeFile` | `node:fs/promises:190` |
| 2.3% | 44.8ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:52` |
| 2.1% | 41.6ms | 2.1% | 41.6ms | `(anonymous)` | `node:zlib` |
| 2.1% | 41.6ms | 0.0% | 0us | `node:zlib` | `node:zlib:492` |
| 2.1% | 41.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\index.js:2` |
| 2.1% | 40.8ms | 0.0% | 0us | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:473` |
| 2.1% | 40.8ms | 0.0% | 0us | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:161` |
| 2.0% | 39.5ms | 0.0% | 0us | `node:readline` | `node:readline:11` |
| 2.0% | 39.5ms | 0.0% | 0us | `internal:readline/emitKeypressEvents` | `internal:readline/emitKeypressEvents:2` |
| 1.9% | 38.0ms | 1.3% | 26.5ms | `async call` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:192` |
| 1.9% | 37.6ms | 1.9% | 37.6ms | `writeFile` | `[native code]` |
| 1.9% | 37.6ms | 0.0% | 0us | `bound writeFile` | `[native code]` |
| 1.8% | 36.2ms | 1.2% | 24.5ms | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:133` |
| 1.7% | 34.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\index.js:17` |
| 1.7% | 34.2ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:74` |
| 1.7% | 33.0ms | 1.0% | 20.8ms | `from` | `[native code]` |
| 1.6% | 32.6ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:72` |
| 1.6% | 31.5ms | 0.0% | 0us | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:455` |
| 1.5% | 30.1ms | 0.0% | 0us | `internal:stream` | `internal:stream:2` |
| 1.5% | 30.1ms | 0.0% | 0us | `node:stream` | `node:stream:2` |
| 1.5% | 30.1ms | 0.0% | 0us | `internal:streams/compose` | `internal:streams/compose:2` |
| 1.3% | 26.2ms | 0.0% | 0us | `bound join` | `[native code]` |
| 1.3% | 25.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:15` |
| 1.3% | 25.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\smart-buffer\build\smartbuffer.js:3` |
| 1.2% | 24.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\index.js:3` |
| 1.1% | 22.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:54` |
| 1.1% | 22.8ms | 1.1% | 22.8ms | `asyncFunctionDrive` | `[native code]` |
| 1.1% | 21.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:8` |
| 1.1% | 21.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getToken.js:8` |
| 1.1% | 21.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\BedrockTokenGenerator.js:8` |
| 1.0% | 20.9ms | 0.0% | 0us | `node:http` | `node:http:2` |
| 1.0% | 20.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:31` |
| 0.9% | 19.2ms | 0.9% | 19.2ms | `Set` | `[native code]` |
| 0.9% | 18.8ms | 0.0% | 0us | `async mkdir` | `node:fs/promises:247` |
| 0.9% | 18.8ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:73` |
| 0.9% | 18.8ms | 0.9% | 18.8ms | `mkdir` | `[native code]` |
| 0.9% | 18.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:49` |
| 0.9% | 18.0ms | 0.9% | 18.0ms | `shouldUseEnvProxy` | `node:_http_agent` |
| 0.9% | 18.0ms | 0.0% | 0us | `node:_http_agent` | `node:_http_agent:343` |
| 0.9% | 17.7ms | 0.9% | 17.7ms | `push` | `[native code]` |
| 0.8% | 16.3ms | 0.6% | 13.0ms | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:505` |
| 0.7% | 15.4ms | 0.0% | 1.7ms | `async listAllSessions` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:406` |
| 0.7% | 14.9ms | 0.0% | 0us | `_string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` |
| 0.7% | 14.6ms | 0.0% | 0us | `requestSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:344` |
| 0.7% | 14.6ms | 0.4% | 7.9ms | `startSyncPass` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:349` |
| 0.7% | 14.5ms | 0.0% | 0us | `ZodObject` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.7% | 14.5ms | 0.0% | 0us | `object` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:581` |
| 0.7% | 13.6ms | 0.7% | 13.6ms | `async searchIndex` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:454` |
| 0.6% | 13.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\index.js:3` |
| 0.6% | 13.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\index.js:3` |
| 0.6% | 13.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\scan.js:3` |
| 0.6% | 13.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\picomatch.js:3` |
| 0.6% | 12.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:46` |
| 0.6% | 12.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:354` |
| 0.6% | 12.2ms | 0.6% | 12.2ms | `next` | `[native code]` |
| 0.6% | 11.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:2` |
| 0.6% | 11.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:4` |
| 0.5% | 11.5ms | 0.0% | 0us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:159` |
| 0.5% | 10.8ms | 0.0% | 0us | `settleRequest` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:255` |
| 0.5% | 10.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:3` |
| 0.5% | 10.8ms | 0.5% | 10.8ms | `noteResult` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts` |
| 0.5% | 10.8ms | 0.0% | 0us | `onMessage` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:453` |
| 0.5% | 10.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` |
| 0.5% | 10.2ms | 0.4% | 9.3ms | `toSorted` | `[native code]` |
| 0.5% | 9.9ms | 0.0% | 1.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` |
| 0.5% | 9.8ms | 0.5% | 9.8ms | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:105` |
| 0.5% | 9.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:4` |
| 0.5% | 9.7ms | 0.5% | 9.7ms | `Date` | `[native code]` |
| 0.5% | 9.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yazl\index.js:695` |
| 0.4% | 8.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:551` |
| 0.4% | 8.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` |
| 0.4% | 8.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:762` |
| 0.4% | 8.6ms | 0.4% | 8.6ms | `tokenize` | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:41` |
| 0.4% | 8.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:5` |
| 0.4% | 8.5ms | 0.4% | 8.5ms | `get` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:90` |
| 0.4% | 8.5ms | 0.0% | 0us | `async enabled` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:393` |
| 0.4% | 8.5ms | 0.0% | 0us | `databaseGlobalSearchEnabled` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\configSection.ts:50` |
| 0.4% | 8.3ms | 0.4% | 8.3ms | `resolve` | `[native code]` |
| 0.4% | 8.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:8` |
| 0.3% | 7.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:17` |
| 0.3% | 7.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:7` |
| 0.3% | 7.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:122` |
| 0.3% | 7.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:19` |
| 0.3% | 6.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1776` |
| 0.3% | 6.6ms | 0.0% | 0us | `ensureSyncStarted` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:366` |
| 0.3% | 6.6ms | 0.0% | 0us | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:388` |
| 0.3% | 6.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:2` |
| 0.3% | 6.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:253` |
| 0.3% | 6.4ms | 0.0% | 0us | `percentile` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:13` |
| 0.3% | 6.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` |
| 0.3% | 6.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\retry\lib\retry.js:1` |
| 0.3% | 6.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\retry\index.js:1` |
| 0.3% | 6.0ms | 0.0% | 0us | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:387` |
| 0.3% | 6.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:5` |
| 0.3% | 5.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:29` |
| 0.2% | 5.6ms | 0.0% | 0us | `createActor` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js:1150` |
| 0.2% | 5.6ms | 0.0% | 0us | `Actor` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js:629` |
| 0.2% | 5.6ms | 0.0% | 0us | `forEach` | `[native code]` |
| 0.2% | 5.6ms | 0.2% | 5.6ms | `bound inspect` | `[native code]` |
| 0.2% | 5.6ms | 0.0% | 0us | `createDefaultInteractionFacade` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:256` |
| 0.2% | 5.6ms | 0.0% | 0us | `sendInspectionEvent` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js:385` |
| 0.2% | 5.6ms | 0.0% | 0us | `bound bound inspect` | `[native code]` |
| 0.2% | 5.6ms | 0.0% | 0us | `createActorWithInspect` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstate2.ts:22` |
| 0.2% | 5.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:1` |
| 0.2% | 5.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:126` |
| 0.2% | 5.2ms | 0.2% | 5.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:12` |
| 0.2% | 4.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1443` |
| 0.2% | 4.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1444` |
| 0.2% | 4.8ms | 0.2% | 4.8ms | `tokenize` | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:36` |
| 0.2% | 4.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\core.js:4` |
| 0.2% | 4.6ms | 0.0% | 0us | `_int` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:319` |
| 0.2% | 4.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:373` |
| 0.2% | 4.6ms | 0.0% | 0us | `ZodNumberFormat` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.2% | 4.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:12` |
| 0.2% | 4.5ms | 0.0% | 0us | `ZodNumber` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.2% | 4.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:20` |
| 0.2% | 4.0ms | 0.0% | 0us | `Address6` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:161` |
| 0.2% | 4.0ms | 0.0% | 0us | `parse` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:762` |
| 0.2% | 3.9ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:2` |
| 0.2% | 3.9ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 0.2% | 3.9ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 0.2% | 3.9ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 0.2% | 3.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:47` |
| 0.2% | 3.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:60` |
| 0.1% | 3.8ms | 0.0% | 0us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:109` |
| 0.1% | 3.6ms | 0.0% | 0us | `_number` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` |
| 0.1% | 3.6ms | 0.1% | 3.6ms | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` |
| 0.1% | 3.6ms | 0.0% | 0us | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:378` |
| 0.1% | 3.6ms | 0.1% | 3.6ms | `async listAllSessions` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 0.1% | 3.6ms | 0.0% | 0us | `async listAllSessions` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:409` |
| 0.1% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:58` |
| 0.1% | 3.5ms | 0.0% | 0us | `optional` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:889` |
| 0.1% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:396` |
| 0.1% | 3.5ms | 0.1% | 3.5ms | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:375` |
| 0.1% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:4` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:360` |
| 0.1% | 3.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `copyDataProperties` | `[native code]` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `get` | `[native code]` |
| 0.1% | 3.4ms | 0.1% | 3.4ms | `Fi` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 3.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\remote\declaration\remoteEnvironmentDeclaration.ts:13` |
| 0.1% | 3.3ms | 0.1% | 3.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:18` |
| 0.1% | 3.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:27` |
| 0.1% | 3.1ms | 0.1% | 3.1ms | `ensureWorker` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:282` |
| 0.1% | 3.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:3` |
| 0.1% | 3.1ms | 0.1% | 3.1ms | `pluginMarketplaceUrl` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\marketplace.ts` |
| 0.1% | 3.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\marketplace.ts:141` |
| 0.1% | 3.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h2.js:68` |
| 0.1% | 3.0ms | 0.1% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:71` |
| 0.1% | 3.0ms | 0.0% | 0us | `readDocument` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2525` |
| 0.1% | 3.0ms | 0.0% | 0us | `parseNode` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2446` |
| 0.1% | 3.0ms | 0.0% | 0us | `load` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2635` |
| 0.1% | 3.0ms | 0.0% | 0us | `parseFrontmatter` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\text\frontmatter.ts:38` |
| 0.1% | 3.0ms | 0.0% | 0us | `parseNode` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2436` |
| 0.1% | 3.0ms | 0.0% | 0us | `parseSkillText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:66` |
| 0.1% | 3.0ms | 0.0% | 0us | `parseEvents` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2570` |
| 0.1% | 3.0ms | 0.0% | 0us | `loadDocuments` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2591` |
| 0.1% | 3.0ms | 0.1% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.1% | 2.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.1% | 2.9ms | 0.0% | 0us | `async enabled` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:398` |
| 0.1% | 2.9ms | 0.0% | 0us | `extend` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:394` |
| 0.1% | 2.9ms | 0.0% | 0us | `mergeDefs` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:104` |
| 0.1% | 2.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\ask-user-question\ask-user-question.ts:80` |
| 0.1% | 2.9ms | 0.1% | 2.9ms | `assign` | `[native code]` |
| 0.1% | 2.8ms | 0.0% | 0us | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:385` |
| 0.1% | 2.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:59` |
| 0.1% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:116` |
| 0.1% | 2.6ms | 0.1% | 2.6ms | `normalizeQuery` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:152` |
| 0.1% | 2.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:188` |
| 0.1% | 2.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:554` |
| 0.1% | 2.6ms | 0.0% | 0us | `process` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:60` |
| 0.1% | 2.5ms | 0.0% | 0us | `ZodOptional` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:5` |
| 0.1% | 2.5ms | 0.1% | 2.5ms | `set` | `[native code]` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:195` |
| 0.1% | 2.4ms | 0.1% | 2.4ms | `sendRequest` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:206` |
| 0.1% | 2.4ms | 0.0% | 0us | `toInputJsonSchema` | `D:\kimi\kimi-code\packages\agent-core-v2\src\tool\input-schema.ts:4` |
| 0.1% | 2.4ms | 0.0% | 0us | `node:fs/promises` | `node:fs/promises:2` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:6` |
| 0.1% | 2.2ms | 0.0% | 1.1ms | `getOwnPropertyDescriptor` | `[native code]` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\index.js:30` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:17` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:67` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:43` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:56` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:5` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:22` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:28` |
| 0.1% | 2.2ms | 0.0% | 0us | `bound merge` | `[native code]` |
| 0.1% | 2.2ms | 0.0% | 0us | `EM` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:65` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:19` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\awsclient.js:17` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:30` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `[native code]` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:4` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:4` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\boolSchema.js:4` |
| 0.1% | 2.0ms | 0.1% | 2.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` |
| 0.1% | 2.0ms | 0.0% | 0us | `makeService` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:97` |
| 0.1% | 2.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:22` |
| 0.1% | 2.0ms | 0.0% | 0us | `GlobalSearchService` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:256` |
| 0.1% | 2.0ms | 0.1% | 2.0ms | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 0.1% | 2.0ms | 0.0% | 0us | `literal` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:824` |
| 0.1% | 2.0ms | 0.0% | 0us | `ZodLiteral` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 2.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1476` |
| 0.1% | 2.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\check-kimi-code-docs.ts:8` |
| 0.1% | 2.0ms | 0.0% | 0us | `async doSpawn` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:372` |
| 0.1% | 2.0ms | 0.0% | 0us | `Worker` | `[native code]` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:493` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\git.ts:22` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2412` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:16` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:126` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\plan\plan.ts:13` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:12` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getTokenProvider.js:9` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `MC` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.1% | 1.9ms | 0.0% | 0us | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:434` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `RegExp` | `[native code]` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `fromCallback` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:135` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:388` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\task\configSection.ts:20` |
| 0.0% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:6` |
| 0.0% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:33` |
| 0.0% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:30` |
| 0.0% | 1.9ms | 0.0% | 0us | `readPlainScalar` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2185` |
| 0.0% | 1.9ms | 0.0% | 1.9ms | `isWsOrEol` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1858` |
| 0.0% | 1.9ms | 0.0% | 0us | `readBlockMapping` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2338` |
| 0.0% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\update-config.ts:8` |
| 0.0% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\googleToken.js:18` |
| 0.0% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:4` |
| 0.0% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getToken.js:17` |
| 0.0% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:18` |
| 0.0% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:17` |
| 0.0% | 1.8ms | 0.0% | 1.8ms | `userLine` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:47` |
| 0.0% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\index.js:31` |
| 0.0% | 1.7ms | 0.0% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:52` |
| 0.0% | 1.7ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostsConfig\configSection.ts:10` |
| 0.0% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:552` |
| 0.0% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:365` |
| 0.0% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:5` |
| 0.0% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:18` |
| 0.0% | 1.7ms | 0.0% | 1.7ms | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:66` |
| 0.0% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:17` |
| 0.0% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:3` |
| 0.0% | 1.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs:1259` |
| 0.0% | 1.6ms | 0.0% | 1.6ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs` |
| 0.0% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:7` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:10` |
| 0.0% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:32` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:884` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:463` |
| 0.0% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\oauth\src\managed-usage.ts:76` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:494` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:17` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:8` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\unevaluated\index.js:3` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\constants.js:312` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h1.js:57` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `enumToMap` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:3` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:5` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv-formats\dist\index.js:3` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:89` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-utils.js:4` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-agent.js:5` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-recorder.js:7` |
| 0.0% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:24` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\domutils\lib\esm\helpers.js` |
| 0.0% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\domutils\lib\esm\helpers.js:46` |
| 0.0% | 1.5ms | 0.0% | 0us | `async (anonymous)` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:321` |
| 0.0% | 1.5ms | 0.0% | 1.5ms | `async settleWithin` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 0.0% | 1.5ms | 0.0% | 0us | `async (anonymous)` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:312` |
| 0.0% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:96` |
| 0.0% | 1.5ms | 0.0% | 0us | `dispose` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:321` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\crypto.js:33` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\browser\crypto.js:21` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:23` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:24` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\ecdsa-sig-formatter.js:3` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\computeclient.js:19` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\oauth2client.js:20` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\body.js:3` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:4` |
| 0.0% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:140` |
| 0.0% | 1.4ms | 0.0% | 0us | `e_` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:140` |
| 0.0% | 1.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:140` |
| 0.0% | 1.4ms | 0.0% | 0us | `LG` | `[native code]` |
| 0.0% | 1.4ms | 0.0% | 1.4ms | `Qh` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.0% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\config\index.js:6` |
| 0.0% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\endpoints\index.js:1` |
| 0.0% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:7` |
| 0.0% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:55` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `every` | `[native code]` |
| 0.0% | 1.3ms | 0.0% | 0us | `objectProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:287` |
| 0.0% | 1.3ms | 0.0% | 0us | `enumProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:146` |
| 0.0% | 1.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\spawn\spawnTool.ts:67` |
| 0.0% | 1.3ms | 0.0% | 0us | `toJSONSchema` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:602` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\index.js:1` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\lib\stringify.js:1` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\runtime\uri.js:3` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\core.js:22` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\auth.js:76` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\acp.js:71` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\stream\websocketstream.js:12` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:202` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` |
| 0.0% | 1.2ms | 0.0% | 0us | `ZodObject` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 1.2ms | 0.0% | 0us | `zt` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:105` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\mcp\mcpDiscoveryOps.ts:25` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\superAgent\store\state.ts:80` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `freeze` | `[native code]` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:20` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-client.js:5` |
| 0.0% | 1.2ms | 0.0% | 0us | `yM` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 1.2ms | 0.0% | 0us | `_M` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 1.2ms | 0.0% | 0us | `bound extend` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:137` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\prompt\promptEvents.ts:103` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:13` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(module)` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:472` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` |
| 0.0% | 1.1ms | 0.0% | 0us | `Readable` | `internal:streams/readable:162` |
| 0.0% | 1.1ms | 0.0% | 0us | `nextTick` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 0us | `construct` | `internal:streams/destroy:124` |
| 0.0% | 1.1ms | 0.0% | 0us | `setup` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 0us | `ReadStream` | `internal:fs/streams:86` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:70` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:6` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:176` |
| 0.0% | 1.1ms | 0.0% | 0us | `toJSONSchema` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:603` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `extractDefs` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\tools\agent-swarm\agentSwarmTool.ts:39` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:47` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `normalizeLiteral` | `D:\kimi\kimi-code\packages\minidb\src\trigram.ts:37` |
| 0.0% | 1.1ms | 0.0% | 0us | `normalizeQuery` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:130` |
| 0.0% | 1.1ms | 0.0% | 0us | `fromBig` | `D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js:8` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `Number` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 0us | `split` | `D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js:17` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@noble\hashes\sha2.js:158` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts:46` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:20` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:72` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\advisor\configSection.ts:13` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:7` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\headers.js:11` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:811` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:137` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:454` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleDeclaration.js:147` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `readPlainScalar` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2206` |
| 0.0% | 1.1ms | 0.0% | 0us | `readBlockMapping` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2374` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:81` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:44` |
| 0.0% | 1.1ms | 0.0% | 0us | `internal:streams/readable` | `internal:streams/readable:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:7` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:12` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:85` |
| 0.0% | 1.0ms | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:24` |
| 0.0% | 1.0ms | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:26` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:35` |
| 0.0% | 1.0ms | 0.0% | 0us | `node:os` | `node:os:140` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `symbolToStringify` | `node:os` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\projectLocalConfigService.ts:22` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `object` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:797` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:107` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `C6` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.0% | 1.0ms | 0.0% | 0us | `M6` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.0% | 1.0ms | 0.0% | 0us | `U6` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:31` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:76` |
| 0.0% | 1.0ms | 0.0% | 0us | `oI` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` |
| 0.0% | 1.0ms | 0.0% | 0us | `M8` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` |
| 0.0% | 1.0ms | 0.0% | 0us | `KS` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 0us | `discriminatedUnion` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:637` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:53` |
| 0.0% | 1.0ms | 0.0% | 0us | `async runSync` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:376` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.0ms | 0.0% | 0us | `ZodDiscriminatedUnion` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `async enabled` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:392` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:632` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `ZodOptional` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:42` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:610` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:12` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:50` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:883` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:133` |
| 0.0% | 1.0ms | 0.0% | 0us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:89` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:28` |
| 0.0% | 999us | 0.0% | 0us | `node:_http_common` | `node:_http_common:2` |
| 0.0% | 999us | 0.0% | 0us | `node:_http_client` | `node:_http_client:10` |
| 0.0% | 992us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:8` |
| 0.0% | 987us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:883` |
| 0.0% | 987us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1610` |
| 0.0% | 987us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\goal\goalOps.ts:84` |
| 0.0% | 980us | 0.0% | 980us | `startsWith` | `[native code]` |
| 0.0% | 980us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:10` |
| 0.0% | 980us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\proxy-agent.js:3` |
| 0.0% | 976us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:13` |
| 0.0% | 976us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\resolve.js:6` |
| 0.0% | 972us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\scope.js:17` |
| 0.0% | 972us | 0.0% | 972us | `test` | `[native code]` |
| 0.0% | 972us | 0.0% | 0us | `Name` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\code.js:12` |
| 0.0% | 972us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:6` |
| 0.0% | 972us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\index.js:5` |
| 0.0% | 969us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:561` |
| 0.0% | 969us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\spec\tools\spec-submit-for-review\spec-submit-for-review.ts:15` |
| 0.0% | 969us | 0.0% | 969us | `_never` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:454` |
| 0.0% | 962us | 0.0% | 0us | `lazyInspectModule` | `node:util:17` |
| 0.0% | 962us | 0.0% | 0us | `get inspect` | `node:util:482` |
| 0.0% | 962us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\pending-interceptors-formatter.js:4` |
| 0.0% | 960us | 0.0% | 0us | `unknown` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:499` |
| 0.0% | 960us | 0.0% | 0us | `_unknown` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:446` |
| 0.0% | 960us | 0.0% | 0us | `ZodUnknown` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 960us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:495` |
| 0.0% | 960us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2689` |
| 0.0% | 953us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:12` |
| 0.0% | 952us | 0.0% | 0us | `createDefaultInteractionFacade` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:257` |
| 0.0% | 952us | 0.0% | 952us | `start` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` |
| 0.0% | 950us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:272` |
| 0.0% | 950us | 0.0% | 0us | `_array` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:707` |
| 0.0% | 950us | 0.0% | 0us | `ZodArray` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 950us | 0.0% | 950us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:64` |
| 0.0% | 950us | 0.0% | 0us | `array` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:543` |
| 0.0% | 950us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:533` |
| 0.0% | 948us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:53` |
| 0.0% | 945us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1549` |
| 0.0% | 945us | 0.0% | 945us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:104` |
| 0.0% | 945us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:810` |
| 0.0% | 945us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:569` |
| 0.0% | 944us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:29` |
| 0.0% | 943us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:263` |
| 0.0% | 943us | 0.0% | 943us | `flagMap` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:25` |
| 0.0% | 943us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\goal\goalService.ts:1607` |
| 0.0% | 943us | 0.0% | 943us | `sendTo` | `D:\kimi\kimi-code\node_modules\xstate\dist\log-92e88543.cjs.js:252` |
| 0.0% | 940us | 0.0% | 0us | `node:_http_client` | `node:_http_client:16` |
| 0.0% | 939us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\fd-slicer.js:80` |
| 0.0% | 939us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\index.js:3` |
| 0.0% | 939us | 0.0% | 939us | `inherits` | `node:util:83` |
| 0.0% | 939us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:40` |
| 0.0% | 929us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:77` |
| 0.0% | 929us | 0.0% | 929us | `(anonymous)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:13` |
| 0.0% | 926us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:57` |
| 0.0% | 925us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:5` |
| 0.0% | 924us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:23` |
| 0.0% | 923us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:6` |
| 0.0% | 923us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\discriminator\index.js:4` |
| 0.0% | 921us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:20` |
| 0.0% | 918us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:18` |
| 0.0% | 915us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\minidb\src\cluster\index.ts:81` |
| 0.0% | 915us | 0.0% | 915us | `(anonymous)` | `D:\kimi\kimi-code\packages\minidb\src\cluster\index.ts` |
| 0.0% | 914us | 0.0% | 0us | `serviceDecorator` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:92` |
| 0.0% | 914us | 0.0% | 914us | `l` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 914us | 0.0% | 0us | `ie` | `bun:wrap:1` |
| 0.0% | 914us | 0.0% | 914us | `storeServiceDependency` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:65` |
| 0.0% | 914us | 0.0% | 0us | `ZodString` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 914us | 0.0% | 0us | `MC` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.0% | 914us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\fileHistory\fileHistoryService.ts:57` |
| 0.0% | 913us | 0.0% | 0us | `node:http2` | `node:http2:2` |
| 0.0% | 913us | 0.0% | 0us | `node:tls` | `node:tls:11` |
| 0.0% | 910us | 0.0% | 0us | `parseSkillText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:59` |
| 0.0% | 910us | 0.0% | 910us | `basename` | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 0.0% | 906us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws-sdk\credential-providers\dist-cjs\index.js:2` |
| 0.0% | 906us | 0.0% | 906us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:39` |
| 0.0% | 906us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1691` |
| 0.0% | 906us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:8` |
| 0.0% | 905us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:292` |
| 0.0% | 905us | 0.0% | 905us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:268` |
| 0.0% | 905us | 0.0% | 0us | `StateMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:339` |
| 0.0% | 905us | 0.0% | 0us | `memo` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:15` |
| 0.0% | 905us | 0.0% | 0us | `createMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:87` |
| 0.0% | 903us | 0.0% | 903us | `node:dns` | `node:dns:2` |
| 0.0% | 903us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:54` |
| 0.0% | 903us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\dns.js:3` |
| 0.0% | 902us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:8` |
| 0.0% | 902us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\htmlparser2\node_modules\entities\dist\esm\internal\bin-trie-flags.js:16` |
| 0.0% | 902us | 0.0% | 902us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\htmlparser2\node_modules\entities\dist\esm\internal\bin-trie-flags.js` |
| 0.0% | 899us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:14` |
| 0.0% | 890us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\index.js:2` |
| 0.0% | 887us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:5` |
| 0.0% | 887us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\dataType.js:4` |
| 0.0% | 885us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\web\webService.ts:108` |
| 0.0% | 885us | 0.0% | 0us | `registerScopedService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:65` |
| 0.0% | 885us | 0.0% | 885us | `findIndex` | `[native code]` |
| 0.0% | 878us | 0.0% | 878us | `Address6` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.0% | 875us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:10` |
| 0.0% | 875us | 0.0% | 875us | `(module)` | `D:\kimi\kimi-code\node_modules\linkedom\esm\shared\html-classes.js:151` |
| 0.0% | 874us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:20` |
| 0.0% | 874us | 0.0% | 874us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\extend\index.js:3` |
| 0.0% | 873us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:200` |
| 0.0% | 872us | 0.0% | 872us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` |
| 0.0% | 872us | 0.0% | 0us | `_enum` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` |
| 0.0% | 872us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\managedPolicy\policySchema.ts:27` |
| 0.0% | 866us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:181` |
| 0.0% | 857us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:6` |
| 0.0% | 856us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:10` |
| 0.0% | 852us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:2` |
| 0.0% | 849us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1521` |
| 0.0% | 849us | 0.0% | 0us | `ZodEnum` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 849us | 0.0% | 849us | `getEnumValues` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:14` |
| 0.0% | 849us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1224` |
| 0.0% | 849us | 0.0% | 0us | `_enum` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:788` |
| 0.0% | 849us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:747` |
| 0.0% | 845us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:27` |
| 0.0% | 845us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:32` |
| 0.0% | 845us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:143` |
| 0.0% | 845us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv4.js:29` |
| 0.0% | 843us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:28` |
| 0.0% | 837us | 0.0% | 0us | `nullable` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:913` |
| 0.0% | 837us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:907` |
| 0.0% | 837us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\todo\tools\todo-list\todo-list.ts:16` |
| 0.0% | 837us | 0.0% | 0us | `ZodNullable` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 837us | 0.0% | 837us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:102` |
| 0.0% | 835us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1442` |
| 0.0% | 835us | 0.0% | 0us | `inherits` | `node:util:86` |
| 0.0% | 835us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\jws\lib\sign-stream.js:59` |
| 0.0% | 835us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\jws\index.js:2` |
| 0.0% | 835us | 0.0% | 835us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:60` |
| 0.0% | 835us | 0.0% | 835us | `defineProperty` | `[native code]` |
| 0.0% | 833us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:4` |
| 0.0% | 829us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\llmRequestOps.ts:63` |
| 0.0% | 829us | 0.0% | 829us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:382` |

## Function Details

### `postMessage`
`[native code]` | Self: 26.6% (516.2ms) | Total: 26.6% (516.2ms) | Samples: 84

**Called by:**
- `(anonymous)` (84)

### `anonymous`
`[native code]` | Self: 14.5% (281.4ms) | Total: 42.3% (819.7ms) | Samples: 91

**Called by:**
- `require` (278)
- `bound require` (6)
- `node:http` (4)
- `node:crypto` (2)
- `internal:streams/lazy_transform` (2)
- `internal:streams/duplex` (2)
- `internal:streams/transform` (2)
- `internal:readline/emitKeypressEvents` (1)
- `node:_http_client` (1)
- `internal:streams/readable` (1)
- `internal:stream` (1)
- `node:readline` (1)
- `internal:streams/compose` (1)
- `node:_http_client` (1)
- `node:fs/promises` (1)
- `node:_http_common` (1)
- `node:http2` (1)
- `node:stream` (1)
- `node:tls` (1)
- `lazyInspectModule` (1)
- `setup` (1)

**Calls:**
- `(anonymous)` (9)
- `(anonymous)` (9)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `internal:streams/lazy_transform` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `internal:streams/duplex` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `internal:streams/transform` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (1)
- `internal:stream` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:streams/readable` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:zlib` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:http2` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_client` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:readline/emitKeypressEvents` (1)
- `(anonymous)` (1)
- `internal:streams/compose` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_agent` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_client` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_common` (1)
- `(anonymous)` (1)
- `node:dns` (1)
- `node:tls` (1)
- `(anonymous)` (1)

### `stat`
`[native code]` | Self: 5.5% (108.2ms) | Total: 5.5% (108.2ms) | Samples: 17

**Called by:**
- `async stat` (17)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` | Self: 5.5% (107.6ms) | Total: 5.5% (107.6ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `stringify`
`[native code]` | Self: 4.1% (81.1ms) | Total: 4.1% (81.1ms) | Samples: 3

**Called by:**
- `async writeCorpus` (2)
- `async writeCorpus` (1)

### `join`
`[native code]` | Self: 3.7% (72.9ms) | Total: 3.7% (72.9ms) | Samples: 7

**Called by:**
- `async writeWire` (2)
- `async runSync` (2)
- `async writeWire` (2)
- `bound join` (1)

### `async searchIndex`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` | Self: 3.6% (70.3ms) | Total: 3.6% (70.3ms) | Samples: 1

**Called by:**
- `async searchIndex` (1)

### `setTimeout`
`[native code]` | Self: 2.7% (52.8ms) | Total: 2.7% (52.8ms) | Samples: 3

**Called by:**
- `(anonymous)` (3)

### `(anonymous)`
`node:zlib` | Self: 2.1% (41.6ms) | Total: 2.1% (41.6ms) | Samples: 1

**Called by:**
- `map` (1)

### `writeFile`
`[native code]` | Self: 1.9% (37.6ms) | Total: 1.9% (37.6ms) | Samples: 4

**Called by:**
- `bound writeFile` (4)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:75` | Self: 1.9% (37.4ms) | Total: 4.3% (84.4ms) | Samples: 1

**Calls:**
- `async writeFile` (5)

### `async call`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:192` | Self: 1.3% (26.5ms) | Total: 1.9% (38.0ms) | Samples: 3

**Called by:**
- `async call` (4)

**Calls:**
- `resolve` (2)
- `ensureWorker` (1)

### `normalizeQuery`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:131` | Self: 1.3% (25.1ms) | Total: 2.9% (57.9ms) | Samples: 2

**Called by:**
- `async search` (11)

**Calls:**
- `Set` (7)
- `tokenize` (1)
- `tokenize` (1)

### `async writeCorpus`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:133` | Self: 1.2% (24.5ms) | Total: 1.8% (36.2ms) | Samples: 1

**Calls:**
- `stringify` (1)

### `async call`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:197` | Self: 1.2% (23.5ms) | Total: 33.0% (638.8ms) | Samples: 2

**Called by:**
- `async search` (6)

**Calls:**
- `sendRequest` (88)
- `async call` (4)
- `asyncFunctionDrive` (1)
- `sendRequest` (1)

### `asyncFunctionDrive`
`[native code]` | Self: 1.1% (22.8ms) | Total: 1.1% (22.8ms) | Samples: 3

**Called by:**
- `async call` (1)
- `async enabled` (1)
- `async search` (1)

### `from`
`[native code]` | Self: 1.0% (20.8ms) | Total: 1.7% (33.0ms) | Samples: 6

**Called by:**
- `async searchIndex` (6)
- `(anonymous)` (1)

**Calls:**
- `next` (1)

### `Set`
`[native code]` | Self: 0.9% (19.2ms) | Total: 0.9% (19.2ms) | Samples: 7

**Called by:**
- `normalizeQuery` (7)

### `mkdir`
`[native code]` | Self: 0.9% (18.8ms) | Total: 0.9% (18.8ms) | Samples: 2

**Called by:**
- `async mkdir` (2)

### `shouldUseEnvProxy`
`node:_http_agent` | Self: 0.9% (18.0ms) | Total: 0.9% (18.0ms) | Samples: 1

**Called by:**
- `node:_http_agent` (1)

### `push`
`[native code]` | Self: 0.9% (17.7ms) | Total: 0.9% (17.7ms) | Samples: 5

**Called by:**
- `parse` (3)
- `async listAllSessions` (2)

### `async searchIndex`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:454` | Self: 0.7% (13.6ms) | Total: 0.7% (13.6ms) | Samples: 2

### `async searchIndex`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:505` | Self: 0.6% (13.0ms) | Total: 0.8% (16.3ms) | Samples: 1

**Calls:**
- `map` (1)

### `map`
`[native code]` | Self: 0.6% (12.2ms) | Total: 3.2% (62.8ms) | Samples: 3

**Called by:**
- `(anonymous)` (4)
- `async runSync` (1)
- `node:zlib` (1)
- `async runSync` (1)
- `_enum` (1)
- `async searchIndex` (1)
- `(module)` (1)

**Calls:**
- `(anonymous)` (4)
- `(anonymous)` (1)
- `pluginMarketplaceUrl` (1)
- `(anonymous)` (1)

### `next`
`[native code]` | Self: 0.6% (12.2ms) | Total: 0.6% (12.2ms) | Samples: 1

**Called by:**
- `from` (1)

### `noteResult`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts` | Self: 0.5% (10.8ms) | Total: 0.5% (10.8ms) | Samples: 1

**Called by:**
- `settleRequest` (1)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:105` | Self: 0.5% (9.8ms) | Total: 0.5% (9.8ms) | Samples: 2

**Called by:**
- `async medianMs` (2)

### `Date`
`[native code]` | Self: 0.5% (9.7ms) | Total: 0.5% (9.7ms) | Samples: 4

**Called by:**
- `(anonymous)` (4)

### `toSorted`
`[native code]` | Self: 0.4% (9.3ms) | Total: 0.5% (10.2ms) | Samples: 7

**Called by:**
- `percentile` (6)
- `async medianMs` (2)

**Calls:**
- `(anonymous)` (1)

### `async writeFile`
`node:fs/promises:190` | Self: 0.4% (9.3ms) | Total: 2.4% (46.9ms) | Samples: 1

**Called by:**
- `async writeWire` (5)

**Calls:**
- `bound writeFile` (4)

### `tokenize`
`D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:41` | Self: 0.4% (8.6ms) | Total: 0.4% (8.6ms) | Samples: 1

**Called by:**
- `normalizeQuery` (1)

### `get`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:90` | Self: 0.4% (8.5ms) | Total: 0.4% (8.5ms) | Samples: 1

**Called by:**
- `databaseGlobalSearchEnabled` (1)

### `resolve`
`[native code]` | Self: 0.4% (8.3ms) | Total: 0.4% (8.3ms) | Samples: 2

**Called by:**
- `async call` (2)

### `startSyncPass`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:349` | Self: 0.4% (7.9ms) | Total: 0.7% (14.6ms) | Samples: 1

**Called by:**
- `requestSync` (4)

**Calls:**
- `ensureSyncStarted` (3)

### `Promise`
`[native code]` | Self: 0.4% (7.8ms) | Total: 29.8% (576.9ms) | Samples: 1

**Called by:**
- `sendRequest` (88)

**Calls:**
- `(anonymous)` (84)
- `(anonymous)` (3)

### `bound inspect`
`[native code]` | Self: 0.2% (5.6ms) | Total: 0.2% (5.6ms) | Samples: 1

**Called by:**
- `bound bound inspect` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:12` | Self: 0.2% (5.2ms) | Total: 0.2% (5.2ms) | Samples: 2

**Called by:**
- `init` (2)

### `tokenize`
`D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:36` | Self: 0.2% (4.8ms) | Total: 0.2% (4.8ms) | Samples: 1

**Called by:**
- `normalizeQuery` (1)

### `defineLazy`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` | Self: 0.1% (3.6ms) | Total: 0.1% (3.6ms) | Samples: 2

**Called by:**
- `(anonymous)` (1)
- `(anonymous)` (1)

### `async listAllSessions`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` | Self: 0.1% (3.6ms) | Total: 0.1% (3.6ms) | Samples: 1

**Called by:**
- `async listAllSessions` (1)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:375` | Self: 0.1% (3.5ms) | Total: 0.1% (3.5ms) | Samples: 1

**Called by:**
- `async runSync` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:360` | Self: 0.1% (3.4ms) | Total: 0.1% (3.4ms) | Samples: 1

### `copyDataProperties`
`[native code]` | Self: 0.1% (3.4ms) | Total: 0.1% (3.4ms) | Samples: 2

**Called by:**
- `(module)` (2)

### `get`
`[native code]` | Self: 0.1% (3.4ms) | Total: 0.1% (3.4ms) | Samples: 2

**Called by:**
- `require` (1)
- `Worker` (1)

### `Fi`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.1% (3.4ms) | Total: 0.1% (3.4ms) | Samples: 2

**Called by:**
- `yM` (1)
- `EM` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:18` | Self: 0.1% (3.3ms) | Total: 0.1% (3.3ms) | Samples: 3

**Called by:**
- `init` (3)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:106` | Self: 0.1% (3.2ms) | Total: 3.4% (66.9ms) | Samples: 1

**Called by:**
- `async medianMs` (15)

**Calls:**
- `async search` (8)
- `(anonymous)` (5)
- `(anonymous)` (1)

### `ensureWorker`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:282` | Self: 0.1% (3.1ms) | Total: 0.1% (3.1ms) | Samples: 1

**Called by:**
- `async call` (1)

### `pluginMarketplaceUrl`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\marketplace.ts` | Self: 0.1% (3.1ms) | Total: 0.1% (3.1ms) | Samples: 1

**Called by:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:71` | Self: 0.1% (3.0ms) | Total: 0.1% (3.0ms) | Samples: 2

**Called by:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.1% (3.0ms) | Total: 0.1% (3.0ms) | Samples: 3

**Called by:**
- `(anonymous)` (2)
- `KS` (1)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:76` | Self: 0.1% (2.9ms) | Total: 2.8% (54.4ms) | Samples: 1

**Called by:**
- `async writeCorpus` (6)

**Calls:**
- `async writeWire` (3)
- `async writeWire` (2)

### `assign`
`[native code]` | Self: 0.1% (2.9ms) | Total: 0.1% (2.9ms) | Samples: 1

**Called by:**
- `mergeDefs` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` | Self: 0.1% (2.8ms) | Total: 22.4% (434.0ms) | Samples: 3

**Called by:**
- `ZodString` (13)
- `(anonymous)` (7)
- `ZodObject` (6)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `ZodNumber` (4)
- `ZodNumberFormat` (3)
- `(anonymous)` (3)
- `ZodOptional` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `ZodLiteral` (2)
- `ZodEnum` (1)
- `(anonymous)` (1)
- `ZodUnknown` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodDiscriminatedUnion` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodArray` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodNullable` (1)

**Calls:**
- `(anonymous)` (8)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `normalizeQuery`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:152` | Self: 0.1% (2.6ms) | Total: 0.1% (2.6ms) | Samples: 1

**Called by:**
- `async search` (1)

### `set`
`[native code]` | Self: 0.1% (2.5ms) | Total: 0.1% (2.5ms) | Samples: 2

**Called by:**
- `flattenMessages` (1)
- `require` (1)

### `sendRequest`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:206` | Self: 0.1% (2.4ms) | Total: 0.1% (2.4ms) | Samples: 1

**Called by:**
- `async call` (1)

### `async search`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:433` | Self: 0.1% (2.1ms) | Total: 3.2% (63.8ms) | Samples: 1

**Called by:**
- `async search` (13)

**Calls:**
- `normalizeQuery` (11)
- `normalizeQuery` (1)
- `normalizeQuery` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` | Self: 0.1% (2.0ms) | Total: 0.1% (2.0ms) | Samples: 2

**Called by:**
- `init` (2)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` | Self: 0.1% (2.0ms) | Total: 0.1% (2.0ms) | Samples: 1

**Called by:**
- `async runSync` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:493` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:16` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:127` | Self: 0.1% (1.9ms) | Total: 5.7% (111.4ms) | Samples: 1

**Called by:**
- `init` (4)

**Calls:**
- `init` (3)

### `MC`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `RegExp`
`[native code]` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 2

**Called by:**
- `(anonymous)` (1)
- `string` (1)

### `fromCallback`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:388` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `init` (1)

### `isWsOrEol`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1858` | Self: 0.0% (1.9ms) | Total: 0.0% (1.9ms) | Samples: 1

**Called by:**
- `readPlainScalar` (1)

### `userLine`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:47` | Self: 0.0% (1.8ms) | Total: 0.0% (1.8ms) | Samples: 1

**Called by:**
- `async writeCorpus` (1)

### `async listAllSessions`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:406` | Self: 0.0% (1.7ms) | Total: 0.7% (15.4ms) | Samples: 1

**Calls:**
- `push` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:52` | Self: 0.0% (1.7ms) | Total: 0.0% (1.7ms) | Samples: 1

**Called by:**
- `init` (1)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:110` | Self: 0.0% (1.7ms) | Total: 4.1% (79.5ms) | Samples: 1

**Called by:**
- `(module)` (10)
- `(module)` (3)
- `(module)` (3)
- `(module)` (3)

**Calls:**
- `async medianMs` (15)
- `async medianMs` (2)
- `async medianMs` (1)

### `defineLazy`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:66` | Self: 0.0% (1.7ms) | Total: 0.0% (1.7ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs` | Self: 0.0% (1.6ms) | Total: 0.0% (1.6ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:10` | Self: 0.0% (1.5ms) | Total: 0.0% (1.5ms) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:17` | Self: 0.0% (1.5ms) | Total: 0.0% (1.5ms) | Samples: 1

**Called by:**
- `init` (1)

### `enumToMap`
`D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` | Self: 0.0% (1.5ms) | Total: 0.0% (1.5ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\domutils\lib\esm\helpers.js` | Self: 0.0% (1.5ms) | Total: 0.0% (1.5ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `async settleWithin`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` | Self: 0.0% (1.5ms) | Total: 0.0% (1.5ms) | Samples: 1

**Called by:**
- `async (anonymous)` (1)

### `Qh`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.0% (1.4ms) | Total: 0.0% (1.4ms) | Samples: 1

**Called by:**
- `e_` (1)

### `every`
`[native code]` | Self: 0.0% (1.3ms) | Total: 0.0% (1.3ms) | Samples: 1

**Called by:**
- `enumProcessor` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` | Self: 0.0% (1.2ms) | Total: 0.5% (9.9ms) | Samples: 1

**Called by:**
- `init` (8)

**Calls:**
- `init` (7)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\acp.js:71` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `ZodObject` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:105` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `init` (1)

### `freeze`
`[native code]` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:137` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:472` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:6` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `extractDefs`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `toJSONSchema` (1)

### `normalizeLiteral`
`D:\kimi\kimi-code\packages\minidb\src\trigram.ts:37` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `normalizeQuery` (1)

### `Number`
`[native code]` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `fromBig` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:20` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `ZodObject` (1)

### `getOwnPropertyDescriptor`
`[native code]` | Self: 0.0% (1.1ms) | Total: 0.1% (2.2ms) | Samples: 1

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (1)

### `readPlainScalar`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2206` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `parseNode` (1)

### `symbolToStringify`
`node:os` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `node:os` (1)

### `object`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:107` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `init` (1)

### `C6`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `M6` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `init` (1)

### `async enabled`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:392` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `async enabled` (1)

### `ZodOptional`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:42` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `optional` (1)

### `startsWith`
`[native code]` | Self: 0.0% (980us) | Total: 0.0% (980us) | Samples: 1

**Called by:**
- `require` (1)

### `test`
`[native code]` | Self: 0.0% (972us) | Total: 0.0% (972us) | Samples: 1

**Called by:**
- `Name` (1)

### `_never`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:454` | Self: 0.0% (969us) | Total: 0.0% (969us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `start`
`D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` | Self: 0.0% (952us) | Total: 0.0% (952us) | Samples: 1

**Called by:**
- `createDefaultInteractionFacade` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:64` | Self: 0.0% (950us) | Total: 0.0% (950us) | Samples: 1

**Called by:**
- `init` (1)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:104` | Self: 0.0% (945us) | Total: 0.0% (945us) | Samples: 1

**Called by:**
- `async medianMs` (1)

### `sendTo`
`D:\kimi\kimi-code\node_modules\xstate\dist\log-92e88543.cjs.js:252` | Self: 0.0% (943us) | Total: 0.0% (943us) | Samples: 1

**Called by:**
- `(module)` (1)

### `flagMap`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:25` | Self: 0.0% (943us) | Total: 0.0% (943us) | Samples: 1

**Called by:**
- `(module)` (1)

### `inherits`
`node:util:83` | Self: 0.0% (939us) | Total: 0.0% (939us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:13` | Self: 0.0% (929us) | Total: 0.0% (929us) | Samples: 1

**Called by:**
- `toSorted` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\minidb\src\cluster\index.ts` | Self: 0.0% (915us) | Total: 0.0% (915us) | Samples: 1

**Called by:**
- `(module)` (1)

### `storeServiceDependency`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:65` | Self: 0.0% (914us) | Total: 0.0% (914us) | Samples: 1

**Called by:**
- `serviceDecorator` (1)

### `l`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (914us) | Total: 0.0% (914us) | Samples: 1

**Called by:**
- `ZodString` (1)

### `basename`
`D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` | Self: 0.0% (910us) | Total: 0.0% (910us) | Samples: 1

**Called by:**
- `parseSkillText` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:39` | Self: 0.0% (906us) | Total: 0.0% (906us) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:268` | Self: 0.0% (905us) | Total: 0.0% (905us) | Samples: 1

**Called by:**
- `memo` (1)

### `node:dns`
`node:dns:2` | Self: 0.0% (903us) | Total: 0.0% (903us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\htmlparser2\node_modules\entities\dist\esm\internal\bin-trie-flags.js` | Self: 0.0% (902us) | Total: 0.0% (902us) | Samples: 1

**Called by:**
- `(module)` (1)

### `findIndex`
`[native code]` | Self: 0.0% (885us) | Total: 0.0% (885us) | Samples: 1

**Called by:**
- `registerScopedService` (1)

### `Address6`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` | Self: 0.0% (878us) | Total: 0.0% (878us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\linkedom\esm\shared\html-classes.js:151` | Self: 0.0% (875us) | Total: 0.0% (875us) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\extend\index.js:3` | Self: 0.0% (874us) | Total: 0.0% (874us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` | Self: 0.0% (872us) | Total: 0.0% (872us) | Samples: 1

**Called by:**
- `map` (1)

### `getEnumValues`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:14` | Self: 0.0% (849us) | Total: 0.0% (849us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:102` | Self: 0.0% (837us) | Total: 0.0% (837us) | Samples: 1

**Called by:**
- `(module)` (1)

### `defineProperty`
`[native code]` | Self: 0.0% (835us) | Total: 0.0% (835us) | Samples: 1

**Called by:**
- `inherits` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:60` | Self: 0.0% (835us) | Total: 0.0% (835us) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:382` | Self: 0.0% (829us) | Total: 0.0% (829us) | Samples: 1

**Called by:**
- `init` (1)

### `createActorWithInspect`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstate2.ts:22` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `createDefaultInteractionFacade` (1)

**Calls:**
- `createActor` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1776` | Self: 0.0% (0us) | Total: 0.3% (6.9ms) | Samples: 0

**Calls:**
- `object` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:12` | Self: 0.0% (0us) | Total: 0.2% (4.5ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\index.js:1` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:4` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `clone`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` | Self: 0.0% (0us) | Total: 5.6% (108.4ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodString` (1)
- `ZodNumber` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 0.2% (3.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:554` | Self: 0.0% (0us) | Total: 0.1% (2.6ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `defineLazy` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:463` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\file\fileService.ts:11` | Self: 0.0% (0us) | Total: 5.5% (107.6ms) | Samples: 0

**Calls:**
- `clone` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs:1259` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:72` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `percentile` (1)

### `ZodOptional`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `optional` (2)

**Calls:**
- `init` (2)

### `toJSONSchema`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:602` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `toInputJsonSchema` (1)

**Calls:**
- `process` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:126` | Self: 0.0% (0us) | Total: 0.2% (5.4ms) | Samples: 0

**Calls:**
- `bound require` (4)

### `(anonymous)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:47` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `async medianMs` (1)

**Calls:**
- `async search` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:533` | Self: 0.0% (0us) | Total: 0.0% (950us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\dns.js:3` | Self: 0.0% (0us) | Total: 0.0% (903us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\runtime\uri.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `inherits`
`node:util:86` | Self: 0.0% (0us) | Total: 0.0% (835us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `defineProperty` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-utils.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodObject`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.7% (14.5ms) | Samples: 0

**Called by:**
- `object` (7)

**Calls:**
- `init` (6)
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yazl\index.js:695` | Self: 0.0% (0us) | Total: 0.5% (9.7ms) | Samples: 0

**Calls:**
- `Date` (4)

### `(anonymous)`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:354` | Self: 0.0% (0us) | Total: 0.6% (12.5ms) | Samples: 0

**Calls:**
- `requestSync` (3)

### `serviceDecorator`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:92` | Self: 0.0% (0us) | Total: 0.0% (914us) | Samples: 0

**Called by:**
- `ie` (1)

**Calls:**
- `storeServiceDependency` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:22` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Calls:**
- `makeService` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:43` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:140` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Calls:**
- `LG` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` | Self: 0.0% (0us) | Total: 0.3% (6.4ms) | Samples: 0

**Called by:**
- `init` (5)

**Calls:**
- `init` (5)

### `ReadStream`
`internal:fs/streams:86` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `Readable` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\remote\declaration\remoteEnvironmentDeclaration.ts:13` | Self: 0.0% (0us) | Total: 0.1% (3.3ms) | Samples: 0

**Calls:**
- `_string` (3)

### `settleRequest`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:255` | Self: 0.0% (0us) | Total: 0.5% (10.8ms) | Samples: 0

**Called by:**
- `onMessage` (1)

**Calls:**
- `noteResult` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv-formats\dist\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `KS`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `oI` (1)

**Calls:**
- `(anonymous)` (1)

### `ZodNumberFormat`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.2% (4.6ms) | Samples: 0

**Called by:**
- `_int` (3)

**Calls:**
- `init` (3)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:378` | Self: 0.0% (0us) | Total: 0.1% (3.6ms) | Samples: 0

**Calls:**
- `async listAllSessions` (1)

### `async pathExists`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:77` | Self: 0.0% (0us) | Total: 5.5% (108.2ms) | Samples: 0

**Called by:**
- `async runSync` (17)

**Calls:**
- `async pathExists` (17)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:797` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `node:_http_client`
`node:_http_client:16` | Self: 0.0% (0us) | Total: 0.0% (940us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `async search`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:437` | Self: 0.0% (0us) | Total: 8.5% (165.6ms) | Samples: 0

**Called by:**
- `async medianMs` (8)
- `(anonymous)` (5)
- `(anonymous)` (1)

**Calls:**
- `async search` (13)
- `async searchIndex` (7)
- `async search` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:53` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `discriminatedUnion` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:60` | Self: 0.0% (0us) | Total: 0.2% (3.8ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `object`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:581` | Self: 0.0% (0us) | Total: 0.7% (14.5ms) | Samples: 0

**Called by:**
- `(module)` (3)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodObject` (7)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\check-kimi-code-docs.ts:8` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Calls:**
- `parseSkillText` (1)
- `parseSkillText` (1)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:73` | Self: 0.0% (0us) | Total: 0.9% (18.8ms) | Samples: 0

**Called by:**
- `async writeWire` (2)

**Calls:**
- `async mkdir` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:56` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\packages\oauth\src\managed-usage.ts:76` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:494` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (852us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:30` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (2)

### `fromBig`
`D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js:8` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `split` (1)

**Calls:**
- `Number` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:762` | Self: 0.0% (0us) | Total: 0.4% (8.9ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:28` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `ZodString`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (914us) | Samples: 0

**Called by:**
- `MC` (1)

**Calls:**
- `l` (1)

### `optional`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:889` | Self: 0.0% (0us) | Total: 0.1% (3.5ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `ZodOptional` (2)
- `ZodOptional` (1)

### `ZodUnknown`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `_unknown` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:883` | Self: 0.0% (0us) | Total: 0.0% (987us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:23` | Self: 0.0% (0us) | Total: 0.0% (924us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\tools\agent-swarm\agentSwarmTool.ts:39` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `toInputJsonSchema` (1)

### `nullable`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:913` | Self: 0.0% (0us) | Total: 0.0% (837us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodNullable` (1)

### `onMessage`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:453` | Self: 0.0% (0us) | Total: 0.5% (10.8ms) | Samples: 0

**Calls:**
- `settleRequest` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\dataType.js:4` | Self: 0.0% (0us) | Total: 0.0% (887us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getTokenProvider.js:9` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1444` | Self: 0.0% (0us) | Total: 0.2% (4.9ms) | Samples: 0

**Called by:**
- `map` (4)

**Calls:**
- `Address6` (3)
- `Address6` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1443` | Self: 0.0% (0us) | Total: 0.2% (4.9ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `map` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\lib\stringify.js:1` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:7` | Self: 0.0% (0us) | Total: 0.3% (7.6ms) | Samples: 0

**Called by:**
- `anonymous` (7)

**Calls:**
- `bound require` (7)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:12` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `internal:stream`
`internal:stream:2` | Self: 0.0% (0us) | Total: 1.5% (30.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:6` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `parseSkillText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:66` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `parseFrontmatter` (2)

### `ZodLiteral`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `literal` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:29` | Self: 0.0% (0us) | Total: 0.0% (944us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:200` | Self: 0.0% (0us) | Total: 0.0% (873us) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:44` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:29` | Self: 0.0% (0us) | Total: 0.3% (5.9ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\marketplace.ts:141` | Self: 0.0% (0us) | Total: 0.1% (3.1ms) | Samples: 0

**Calls:**
- `map` (1)

### `lazyInspectModule`
`node:util:17` | Self: 0.0% (0us) | Total: 0.0% (962us) | Samples: 0

**Called by:**
- `get inspect` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:4` | Self: 0.0% (0us) | Total: 0.6% (11.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\computeclient.js:19` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:35` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `flattenMessages` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\stream\websocketstream.js:12` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1476` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:67` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `node:zlib`
`node:zlib:492` | Self: 0.0% (0us) | Total: 2.1% (41.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:5` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `parseNode`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2446` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `readBlockMapping` (1)
- `readBlockMapping` (1)

**Calls:**
- `readPlainScalar` (1)
- `readPlainScalar` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\auth.js:76` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `string` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\update-config.ts:8` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Calls:**
- `parseSkillText` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:202` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\crypto.js:33` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `createMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:87` | Self: 0.0% (0us) | Total: 0.0% (905us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `StateMachine` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:50` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `createDefaultInteractionFacade`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:256` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `createActorWithInspect` (1)

### `node:os`
`node:os:140` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `symbolToStringify` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\pending-interceptors-formatter.js:4` | Self: 0.0% (0us) | Total: 0.0% (962us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `enumProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:146` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `process` (1)

**Calls:**
- `every` (1)

### `bound bound inspect`
`[native code]` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `forEach` (1)

**Calls:**
- `bound inspect` (1)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:109` | Self: 0.0% (0us) | Total: 0.1% (3.8ms) | Samples: 0

**Calls:**
- `toSorted` (2)

### `require`
`[native code]` | Self: 0.0% (0us) | Total: 28.9% (560.0ms) | Samples: 0

**Called by:**
- `bound require` (281)

**Calls:**
- `anonymous` (278)
- `get` (1)
- `startsWith` (1)
- `set` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:907` | Self: 0.0% (0us) | Total: 0.0% (837us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (925us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (890us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `percentile`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:13` | Self: 0.0% (0us) | Total: 0.3% (6.4ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `toSorted` (6)

### `string`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:159` | Self: 0.0% (0us) | Total: 0.5% (11.5ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `_string` (9)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:85` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `percentile` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\domutils\lib\esm\helpers.js:46` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:122` | Self: 0.0% (0us) | Total: 0.3% (7.5ms) | Samples: 0

**Calls:**
- `MC` (1)
- `zt` (1)
- `bound merge` (1)
- `bound extend` (1)
- `MC` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\advisor\configSection.ts:13` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `_number`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` | Self: 0.0% (0us) | Total: 0.1% (3.6ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodNumber` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:811` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` | Self: 0.0% (0us) | Total: 0.5% (10.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(module)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)

### `internal:streams/compose`
`internal:streams/compose:2` | Self: 0.0% (0us) | Total: 1.5% (30.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:4` | Self: 0.0% (0us) | Total: 0.1% (3.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `ZodString`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 6.3% (122.5ms) | Samples: 0

**Called by:**
- `_string` (12)
- `clone` (1)

**Calls:**
- `init` (13)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:31` | Self: 0.0% (0us) | Total: 1.0% (20.9ms) | Samples: 0

**Calls:**
- `bound require` (14)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:454` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `bound extend`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_M` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostsConfig\configSection.ts:10` | Self: 0.0% (0us) | Total: 0.0% (1.7ms) | Samples: 0

**Calls:**
- `object` (1)

### `parseNode`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2436` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `readDocument` (2)

**Calls:**
- `readBlockMapping` (1)
- `readBlockMapping` (1)

### `Name`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\code.js:12` | Self: 0.0% (0us) | Total: 0.0% (972us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `test` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:610` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:632` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:33` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:76` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `percentile` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:46` | Self: 0.0% (0us) | Total: 0.6% (12.9ms) | Samples: 0

**Calls:**
- `async medianMs` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\fd-slicer.js:80` | Self: 0.0% (0us) | Total: 0.0% (939us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `inherits` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:495` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `e_`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:140` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `Qh` (1)

### `async writeCorpus`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:139` | Self: 0.0% (0us) | Total: 2.8% (54.4ms) | Samples: 0

**Calls:**
- `async writeWire` (6)

### `memo`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:15` | Self: 0.0% (0us) | Total: 0.0% (905us) | Samples: 0

**Called by:**
- `StateMachine` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:19` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `process`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:60` | Self: 0.0% (0us) | Total: 0.1% (2.6ms) | Samples: 0

**Called by:**
- `toJSONSchema` (1)
- `objectProcessor` (1)

**Calls:**
- `objectProcessor` (1)
- `enumProcessor` (1)

### `async search`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:434` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `async search` (1)

**Calls:**
- `async enabled` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1442` | Self: 0.0% (0us) | Total: 0.0% (835us) | Samples: 0

**Calls:**
- `clone` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\proxy-agent.js:3` | Self: 0.0% (0us) | Total: 0.0% (980us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1691` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Calls:**
- `_number` (1)

### `async search`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:161` | Self: 0.0% (0us) | Total: 2.1% (40.8ms) | Samples: 0

**Called by:**
- `async searchIndex` (7)

**Calls:**
- `async call` (6)
- `asyncFunctionDrive` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv4.js:29` | Self: 0.0% (0us) | Total: 0.0% (845us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\retry\index.js:1` | Self: 0.0% (0us) | Total: 0.3% (6.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\ask-user-question\ask-user-question.ts:80` | Self: 0.0% (0us) | Total: 0.1% (2.9ms) | Samples: 0

**Calls:**
- `extend` (1)

### `StateMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:339` | Self: 0.0% (0us) | Total: 0.0% (905us) | Samples: 0

**Called by:**
- `createMachine` (1)

**Calls:**
- `memo` (1)

### `EM`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `bound merge` (1)

**Calls:**
- `Fi` (1)

### `node:fs/promises`
`node:fs/promises:2` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `internal:streams/transform`
`internal:streams/transform:2` | Self: 0.0% (0us) | Total: 0.2% (3.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1549` | Self: 0.0% (0us) | Total: 0.0% (945us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `RegExp` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1521` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `getEnumValues` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\jws\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (835us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async mkdir`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 0.9% (18.8ms) | Samples: 0

**Called by:**
- `async writeWire` (2)

**Calls:**
- `mkdir` (2)

### `load`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2635` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `parseFrontmatter` (2)

**Calls:**
- `loadDocuments` (2)

### `_M`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `bound extend` (1)

**Calls:**
- `yM` (1)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 0.2% (3.9ms) | Samples: 0

**Calls:**
- `anonymous` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleDeclaration.js:147` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `node:http`
`node:http:2` | Self: 0.0% (0us) | Total: 1.0% (20.9ms) | Samples: 0

**Calls:**
- `anonymous` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts:46` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-recorder.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `zt`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodObject` (1)

### `_string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` | Self: 0.0% (0us) | Total: 0.7% (14.9ms) | Samples: 0

**Called by:**
- `string` (9)
- `(module)` (3)

**Calls:**
- `ZodString` (12)

### `node:_http_common`
`node:_http_common:2` | Self: 0.0% (0us) | Total: 0.0% (999us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:272` | Self: 0.0% (0us) | Total: 0.0% (950us) | Samples: 0

**Calls:**
- `array` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:143` | Self: 0.0% (0us) | Total: 0.0% (845us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:292` | Self: 0.0% (0us) | Total: 0.0% (905us) | Samples: 0

**Calls:**
- `createMachine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\unevaluated\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `literal`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:824` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodLiteral` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:6` | Self: 0.0% (0us) | Total: 0.0% (972us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:27` | Self: 0.0% (0us) | Total: 0.0% (845us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\spawn\spawnTool.ts:67` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Calls:**
- `toInputJsonSchema` (1)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:387` | Self: 0.0% (0us) | Total: 0.3% (6.0ms) | Samples: 0

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:8` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `Actor`
`D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js:629` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `createActor` (1)

**Calls:**
- `sendInspectionEvent` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `M8` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\browser\crypto.js:21` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:65` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:12` | Self: 0.0% (0us) | Total: 0.0% (953us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\git.ts:22` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1224` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Calls:**
- `_enum` (1)

### `ZodEnum`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Called by:**
- `_enum` (1)

**Calls:**
- `init` (1)

### `_unknown`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:446` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `unknown` (1)

**Calls:**
- `ZodUnknown` (1)

### `Worker`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `async doSpawn` (1)

**Calls:**
- `get` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\index.js:3` | Self: 0.0% (0us) | Total: 0.6% (13.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\resolve.js:6` | Self: 0.0% (0us) | Total: 0.0% (976us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `parseEvents`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2570` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `loadDocuments` (2)

**Calls:**
- `readDocument` (2)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:72` | Self: 0.0% (0us) | Total: 1.6% (32.6ms) | Samples: 0

**Called by:**
- `async writeWire` (3)

**Calls:**
- `join` (2)
- `bound join` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:8` | Self: 0.0% (0us) | Total: 0.0% (902us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `loadDocuments`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2591` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `load` (2)

**Calls:**
- `parseEvents` (2)

### `oI`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `M8` (1)

**Calls:**
- `KS` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:5` | Self: 0.0% (0us) | Total: 0.4% (8.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.1% (2.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `(anonymous)` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\index.js:3` | Self: 0.0% (0us) | Total: 1.2% (24.9ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\prompt\promptEvents.ts:103` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\index.js:2` | Self: 0.0% (0us) | Total: 2.1% (41.6ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\config\index.js:6` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:18` | Self: 0.0% (0us) | Total: 0.0% (918us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\htmlparser2\node_modules\entities\dist\esm\internal\bin-trie-flags.js:16` | Self: 0.0% (0us) | Total: 0.0% (902us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:8` | Self: 0.0% (0us) | Total: 1.1% (21.8ms) | Samples: 0

**Calls:**
- `bound require` (9)

### `array`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:543` | Self: 0.0% (0us) | Total: 0.0% (950us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_array` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\web\webService.ts:108` | Self: 0.0% (0us) | Total: 0.0% (885us) | Samples: 0

**Calls:**
- `registerScopedService` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:89` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `from` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\body.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async searchIndex`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:512` | Self: 0.0% (0us) | Total: 5.2% (101.9ms) | Samples: 0

**Called by:**
- `async search` (7)

**Calls:**
- `async searchIndex` (6)
- `async searchIndex` (1)

### `bound writeFile`
`[native code]` | Self: 0.0% (0us) | Total: 1.9% (37.6ms) | Samples: 0

**Called by:**
- `async writeFile` (4)

**Calls:**
- `writeFile` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:4` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `readDocument`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2525` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `parseEvents` (2)

**Calls:**
- `parseNode` (2)

### `U6`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `M6` (1)

### `internal:streams/readable`
`internal:streams/readable:2` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:3` | Self: 0.0% (0us) | Total: 0.1% (3.1ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `createActor`
`D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js:1150` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `createActorWithInspect` (1)

**Calls:**
- `Actor` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:373` | Self: 0.0% (0us) | Total: 0.2% (4.6ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `_int` (3)

### `flattenMessages`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:24` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `flattenMessages` (1)

**Calls:**
- `set` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:188` | Self: 0.0% (0us) | Total: 0.1% (2.6ms) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:10` | Self: 0.0% (0us) | Total: 0.0% (875us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `MC`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.0% (914us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodString` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:5` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:3` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:59` | Self: 0.0% (0us) | Total: 0.1% (2.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `async pathExists`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:74` | Self: 0.0% (0us) | Total: 5.5% (108.2ms) | Samples: 0

**Called by:**
- `async pathExists` (17)

**Calls:**
- `async stat` (17)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:376` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `async runSync` (1)

**Calls:**
- `async enabled` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:30` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:380` | Self: 0.0% (0us) | Total: 5.9% (114.4ms) | Samples: 0

**Calls:**
- `async pathExists` (17)
- `join` (2)

### `M8`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `oI` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:6` | Self: 0.0% (0us) | Total: 0.0% (923us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:57` | Self: 0.0% (0us) | Total: 0.0% (926us) | Samples: 0

**Calls:**
- `bound require` (1)

### `async searchIndex`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:473` | Self: 0.0% (0us) | Total: 2.1% (40.8ms) | Samples: 0

**Calls:**
- `async search` (7)

### `readBlockMapping`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2374` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `parseNode` (1)

**Calls:**
- `parseNode` (1)

### `createDefaultInteractionFacade`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:257` | Self: 0.0% (0us) | Total: 0.0% (952us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `start` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:49` | Self: 0.0% (0us) | Total: 0.9% (18.5ms) | Samples: 0

**Calls:**
- `async medianMs` (3)
- `async medianMs` (1)

### `(module)`
`D:\kimi\kimi-code\packages\minidb\src\cluster\index.ts:81` | Self: 0.0% (0us) | Total: 0.0% (915us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `node:http2`
`node:http2:2` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:8` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `sendRequest`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:207` | Self: 0.0% (0us) | Total: 29.8% (576.9ms) | Samples: 0

**Called by:**
- `async call` (88)

**Calls:**
- `Promise` (88)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\core.js:22` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` | Self: 0.0% (0us) | Total: 0.4% (8.9ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` | Self: 0.0% (0us) | Total: 0.1% (3.4ms) | Samples: 0

**Calls:**
- `copyDataProperties` (2)

### `node:_http_client`
`node:_http_client:10` | Self: 0.0% (0us) | Total: 0.0% (999us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `bound require`
`[native code]` | Self: 0.0% (0us) | Total: 31.3% (606.5ms) | Samples: 0

**Called by:**
- `(anonymous)` (14)
- `(anonymous)` (10)
- `(anonymous)` (9)
- `(anonymous)` (9)
- `(anonymous)` (9)
- `(anonymous)` (9)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `require` (281)
- `anonymous` (6)

### `sendInspectionEvent`
`D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js:385` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `Actor` (1)

**Calls:**
- `forEach` (1)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:388` | Self: 0.0% (0us) | Total: 0.3% (6.6ms) | Samples: 0

**Called by:**
- `ensureSyncStarted` (3)

**Calls:**
- `async runSync` (1)
- `async runSync` (1)
- `async runSync` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:21` | Self: 0.0% (0us) | Total: 5.5% (107.6ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:17` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2412` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `object` (1)

### `unknown`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:499` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_unknown` (1)

### `makeService`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:97` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `GlobalSearchService` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:28` | Self: 0.0% (0us) | Total: 0.0% (843us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (887us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `node:stream`
`node:stream:2` | Self: 0.0% (0us) | Total: 1.5% (30.1ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-agent.js:5` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:58` | Self: 0.0% (0us) | Total: 0.1% (3.5ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `optional` (3)

### `extend`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:394` | Self: 0.0% (0us) | Total: 0.1% (2.9ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `mergeDefs` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2689` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Calls:**
- `unknown` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:884` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h2.js:68` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:20` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (972us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:551` | Self: 0.0% (0us) | Total: 0.4% (8.9ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `ZodNullable`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (837us) | Samples: 0

**Called by:**
- `nullable` (1)

**Calls:**
- `init` (1)

### `_int`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:319` | Self: 0.0% (0us) | Total: 0.2% (4.6ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `ZodNumberFormat` (3)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:52` | Self: 0.0% (0us) | Total: 2.3% (44.8ms) | Samples: 0

**Calls:**
- `async medianMs` (10)

### `parseSkillText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:59` | Self: 0.0% (0us) | Total: 0.0% (910us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `basename` (1)

### `ZodObject`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `zt` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@noble\hashes\sha2.js:158` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `split` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:4` | Self: 0.0% (0us) | Total: 0.5% (9.8ms) | Samples: 0

**Calls:**
- `bound require` (7)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:569` | Self: 0.0% (0us) | Total: 0.0% (945us) | Samples: 0

**Calls:**
- `literal` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:24` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:135` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `fromCallback` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:552` | Self: 0.0% (0us) | Total: 0.0% (1.7ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws-sdk\credential-providers\dist-cjs\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (906us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `node:_http_agent`
`node:_http_agent:343` | Self: 0.0% (0us) | Total: 0.9% (18.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `shouldUseEnvProxy` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\index.js:31` | Self: 0.0% (0us) | Total: 0.0% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:561` | Self: 0.0% (0us) | Total: 0.0% (969us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_never` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:28` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `toInputJsonSchema`
`D:\kimi\kimi-code\packages\agent-core-v2\src\tool\input-schema.ts:4` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `toJSONSchema` (1)
- `toJSONSchema` (1)

### `normalizeQuery`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:130` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `async search` (1)

**Calls:**
- `normalizeLiteral` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:20` | Self: 0.0% (0us) | Total: 0.2% (4.4ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\llhttp\constants.js:312` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `enumToMap` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\picomatch.js:3` | Self: 0.0% (0us) | Total: 0.6% (13.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async (anonymous)`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:312` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `async (anonymous)` (1)

**Calls:**
- `async settleWithin` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:883` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:18` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `objectProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:287` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `process` (1)

**Calls:**
- `process` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:137` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `literal` (1)

### `async stat`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 5.5% (108.2ms) | Samples: 0

**Called by:**
- `async pathExists` (17)

**Calls:**
- `stat` (17)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\mcp\mcpDiscoveryOps.ts:25` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `string` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:96` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `dispose` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\index.js:17` | Self: 0.0% (0us) | Total: 1.7% (34.2ms) | Samples: 0

**Calls:**
- `bound require` (9)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:365` | Self: 0.0% (0us) | Total: 0.0% (1.7ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:5` | Self: 0.0% (0us) | Total: 0.3% (6.0ms) | Samples: 0

**Calls:**
- `bound require` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:6` | Self: 0.0% (0us) | Total: 0.0% (857us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:8` | Self: 0.0% (0us) | Total: 0.4% (8.2ms) | Samples: 0

**Called by:**
- `anonymous` (7)

**Calls:**
- `bound require` (7)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `U6` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\discriminator\index.js:4` | Self: 0.0% (0us) | Total: 0.0% (923us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:55` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `_enum`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:788` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodEnum` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:181` | Self: 0.0% (0us) | Total: 0.0% (866us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:19` | Self: 0.0% (0us) | Total: 0.3% (7.0ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:6` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:27` | Self: 0.0% (0us) | Total: 0.1% (3.3ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\scope.js:17` | Self: 0.0% (0us) | Total: 0.0% (972us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `Name` (1)

### `Readable`
`internal:streams/readable:162` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `ReadStream` (1)

**Calls:**
- `construct` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\index.js:3` | Self: 0.0% (0us) | Total: 0.6% (13.4ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `discriminatedUnion`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:637` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodDiscriminatedUnion` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:4` | Self: 0.0% (0us) | Total: 0.0% (833us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:10` | Self: 0.0% (0us) | Total: 0.0% (856us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `node:tls`
`node:tls:11` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `flattenMessages`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:26` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `flattenMessages` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:253` | Self: 0.0% (0us) | Total: 0.3% (6.5ms) | Samples: 0

**Calls:**
- `createDefaultInteractionFacade` (1)
- `createDefaultInteractionFacade` (1)

### `(module)`
`D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:32` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\oauth2client.js:20` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:81` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `percentile` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\headers.js:11` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\superAgent\store\state.ts:80` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `freeze` (1)

### `_enum`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` | Self: 0.0% (0us) | Total: 0.0% (872us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:23` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async searchIndex`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:455` | Self: 0.0% (0us) | Total: 1.6% (31.5ms) | Samples: 0

**Called by:**
- `async searchIndex` (6)

**Calls:**
- `from` (6)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:22` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `async listAllSessions`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:409` | Self: 0.0% (0us) | Total: 0.1% (3.6ms) | Samples: 0

**Called by:**
- `async runSync` (1)

**Calls:**
- `async listAllSessions` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:17` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `getOwnPropertyDescriptor` (2)

### `dispose`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:321` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `async (anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:54` | Self: 0.0% (0us) | Total: 1.1% (22.8ms) | Samples: 0

**Called by:**
- `async medianMs` (5)

**Calls:**
- `async search` (5)

### `setup`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `nextTick` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:133` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `string` (1)

### `async runSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:385` | Self: 0.0% (0us) | Total: 0.1% (2.8ms) | Samples: 0

**Calls:**
- `map` (1)

### `bound join`
`[native code]` | Self: 0.0% (0us) | Total: 1.3% (26.2ms) | Samples: 0

**Called by:**
- `async writeWire` (1)

**Calls:**
- `join` (1)

### `async writeCorpus`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:127` | Self: 0.0% (0us) | Total: 3.6% (71.2ms) | Samples: 0

**Calls:**
- `stringify` (2)
- `userLine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\index.js:30` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\core.js:4` | Self: 0.0% (0us) | Total: 0.2% (4.8ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:396` | Self: 0.0% (0us) | Total: 0.1% (3.5ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:14` | Self: 0.0% (0us) | Total: 0.0% (899us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:810` | Self: 0.0% (0us) | Total: 0.0% (945us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `readPlainScalar`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2185` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `parseNode` (1)

**Calls:**
- `isWsOrEol` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\goal\goalOps.ts:84` | Self: 0.0% (0us) | Total: 0.0% (987us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\scan.js:3` | Self: 0.0% (0us) | Total: 0.6% (13.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `registerScopedService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:65` | Self: 0.0% (0us) | Total: 0.0% (885us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `findIndex` (1)

### `parseFrontmatter`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\text\frontmatter.ts:38` | Self: 0.0% (0us) | Total: 0.1% (3.0ms) | Samples: 0

**Called by:**
- `parseSkillText` (2)

**Calls:**
- `load` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:13` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:10` | Self: 0.0% (0us) | Total: 0.0% (980us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:747` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:53` | Self: 0.0% (0us) | Total: 0.0% (948us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:77` | Self: 0.0% (0us) | Total: 0.0% (929us) | Samples: 0

**Calls:**
- `percentile` (1)

### `readBlockMapping`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2338` | Self: 0.0% (0us) | Total: 0.0% (1.9ms) | Samples: 0

**Called by:**
- `parseNode` (1)

**Calls:**
- `parseNode` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:140` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `LG` (1)

**Calls:**
- `e_` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:70` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `percentile` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getToken.js:17` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:13` | Self: 0.0% (0us) | Total: 0.0% (976us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\googleToken.js:18` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `_array`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:707` | Self: 0.0% (0us) | Total: 0.0% (950us) | Samples: 0

**Called by:**
- `array` (1)

**Calls:**
- `ZodArray` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:5` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:15` | Self: 0.0% (0us) | Total: 1.3% (25.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `split`
`D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js:17` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `fromBig` (1)

### `bound merge`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `EM` (1)

### `requestSync`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:344` | Self: 0.0% (0us) | Total: 0.7% (14.6ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)
- `GlobalSearchService` (1)

**Calls:**
- `startSyncPass` (4)

### `node:readline`
`node:readline:11` | Self: 0.0% (0us) | Total: 2.0% (39.5ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getToken.js:8` | Self: 0.0% (0us) | Total: 1.1% (21.8ms) | Samples: 0

**Called by:**
- `anonymous` (9)

**Calls:**
- `bound require` (9)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:195` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `async doSpawn`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:372` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Calls:**
- `Worker` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\endpoints\index.js:1` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `construct`
`internal:streams/destroy:124` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `Readable` (1)

**Calls:**
- `nextTick` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:2` | Self: 0.0% (0us) | Total: 0.6% (11.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:2` | Self: 0.0% (0us) | Total: 0.3% (6.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:17` | Self: 0.0% (0us) | Total: 0.0% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1610` | Self: 0.0% (0us) | Total: 0.0% (987us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:20` | Self: 0.0% (0us) | Total: 0.0% (921us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\managedPolicy\policySchema.ts:27` | Self: 0.0% (0us) | Total: 0.0% (872us) | Samples: 0

**Calls:**
- `_enum` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:1` | Self: 0.0% (0us) | Total: 0.2% (5.5ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `internal:readline/emitKeypressEvents`
`internal:readline/emitKeypressEvents:2` | Self: 0.0% (0us) | Total: 2.0% (39.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `ZodArray`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (950us) | Samples: 0

**Called by:**
- `_array` (1)

**Calls:**
- `init` (1)

### `async (anonymous)`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:321` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `dispose` (1)

**Calls:**
- `async (anonymous)` (1)

### `(anonymous)`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `getOwnPropertyDescriptor` (1)
- `(anonymous)` (1)

**Calls:**
- `ReadStream` (1)
- `get inspect` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:214` | Self: 0.0% (0us) | Total: 2.7% (52.8ms) | Samples: 0

**Called by:**
- `Promise` (3)

**Calls:**
- `setTimeout` (3)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\backends\node-fs\projectLocalConfigService.ts:22` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `object` (1)

### `get inspect`
`node:util:482` | Self: 0.0% (0us) | Total: 0.0% (962us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `lazyInspectModule` (1)

### `string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:89` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `RegExp` (1)

### `M6`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `U6` (1)

**Calls:**
- `C6` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:116` | Self: 0.0% (0us) | Total: 0.1% (2.7ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `defineLazy` (1)
- `defineLazy` (1)

### `toJSONSchema`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:603` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `toInputJsonSchema` (1)

**Calls:**
- `extractDefs` (1)

### `forEach`
`[native code]` | Self: 0.0% (0us) | Total: 0.2% (5.6ms) | Samples: 0

**Called by:**
- `sendInspectionEvent` (1)

**Calls:**
- `bound bound inspect` (1)

### `async enabled`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:393` | Self: 0.0% (0us) | Total: 0.4% (8.5ms) | Samples: 0

**Calls:**
- `databaseGlobalSearchEnabled` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:126` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `(anonymous)` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\jws\lib\sign-stream.js:59` | Self: 0.0% (0us) | Total: 0.0% (835us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `inherits` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\BedrockTokenGenerator.js:8` | Self: 0.0% (0us) | Total: 1.1% (21.8ms) | Samples: 0

**Called by:**
- `anonymous` (9)

**Calls:**
- `bound require` (9)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\boolSchema.js:4` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h1.js:57` | Self: 0.0% (0us) | Total: 0.0% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\ecdsa-sig-formatter.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `LG`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (939us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:32` | Self: 0.0% (0us) | Total: 0.0% (845us) | Samples: 0

**Calls:**
- `bound require` (1)

### `databaseGlobalSearchEnabled`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\configSection.ts:50` | Self: 0.0% (0us) | Total: 0.4% (8.5ms) | Samples: 0

**Called by:**
- `async enabled` (1)

**Calls:**
- `get` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\retry\lib\retry.js:1` | Self: 0.0% (0us) | Total: 0.3% (6.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `nextTick`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `construct` (1)

**Calls:**
- `setup` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async enabled`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:398` | Self: 0.0% (0us) | Total: 0.1% (2.9ms) | Samples: 0

**Called by:**
- `async search` (1)
- `async runSync` (1)

**Calls:**
- `asyncFunctionDrive` (1)
- `async enabled` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\fileHistory\fileHistoryService.ts:57` | Self: 0.0% (0us) | Total: 0.0% (914us) | Samples: 0

**Calls:**
- `ie` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\goal\goalService.ts:1607` | Self: 0.0% (0us) | Total: 0.0% (943us) | Samples: 0

**Calls:**
- `sendTo` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:24` | Self: 0.0% (0us) | Total: 0.0% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:176` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `ZodDiscriminatedUnion`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `discriminatedUnion` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\smart-buffer\build\smartbuffer.js:3` | Self: 0.0% (0us) | Total: 1.3% (25.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:263` | Self: 0.0% (0us) | Total: 0.0% (943us) | Samples: 0

**Calls:**
- `flagMap` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 0.2% (3.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:40` | Self: 0.0% (0us) | Total: 0.0% (939us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:12` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:74` | Self: 0.0% (0us) | Total: 1.7% (34.2ms) | Samples: 0

**Calls:**
- `join` (2)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:47` | Self: 0.0% (0us) | Total: 0.2% (3.9ms) | Samples: 0

**Calls:**
- `async medianMs` (3)

### `ensureSyncStarted`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:366` | Self: 0.0% (0us) | Total: 0.3% (6.6ms) | Samples: 0

**Called by:**
- `startSyncPass` (3)

**Calls:**
- `async runSync` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:54` | Self: 0.0% (0us) | Total: 0.0% (903us) | Samples: 0

**Calls:**
- `bound require` (1)

### `ZodNumber`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.2% (4.5ms) | Samples: 0

**Called by:**
- `_number` (3)
- `clone` (1)

**Calls:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:17` | Self: 0.0% (0us) | Total: 0.3% (7.6ms) | Samples: 0

**Called by:**
- `anonymous` (7)

**Calls:**
- `bound require` (7)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\llmRequestOps.ts:63` | Self: 0.0% (0us) | Total: 0.0% (829us) | Samples: 0

**Calls:**
- `_number` (1)

### `yM`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `_M` (1)

**Calls:**
- `Fi` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:3` | Self: 0.0% (0us) | Total: 0.5% (10.8ms) | Samples: 0

**Calls:**
- `bound require` (10)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:8` | Self: 0.0% (0us) | Total: 0.0% (992us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:762` | Self: 0.0% (0us) | Total: 0.2% (4.0ms) | Samples: 0

**Called by:**
- `Address6` (3)

**Calls:**
- `push` (3)

### `GlobalSearchService`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:256` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `makeService` (1)

**Calls:**
- `requestSync` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\todo\tools\todo-list\todo-list.ts:16` | Self: 0.0% (0us) | Total: 0.0% (837us) | Samples: 0

**Calls:**
- `nullable` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\plan\plan.ts:13` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:18` | Self: 0.0% (0us) | Total: 0.0% (1.7ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\awsclient.js:17` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\spec\tools\spec-submit-for-review\spec-submit-for-review.ts:15` | Self: 0.0% (0us) | Total: 0.0% (969us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:219` | Self: 0.0% (0us) | Total: 26.6% (516.2ms) | Samples: 0

**Called by:**
- `Promise` (84)

**Calls:**
- `postMessage` (84)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:31` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:20` | Self: 0.0% (0us) | Total: 0.0% (874us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ie`
`bun:wrap:1` | Self: 0.0% (0us) | Total: 0.0% (914us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `serviceDecorator` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\task\configSection.ts:20` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `_number` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:132` | Self: 0.0% (0us) | Total: 5.5% (107.6ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:12` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `mergeDefs`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:104` | Self: 0.0% (0us) | Total: 0.1% (2.9ms) | Samples: 0

**Called by:**
- `extend` (1)

**Calls:**
- `assign` (1)

### `Address6`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:161` | Self: 0.0% (0us) | Total: 0.2% (4.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `parse` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-client.js:5` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 69.1% | 1.33s | `[native code]` |
| 7.6% | 148.5ms | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts` |
| 5.5% | 107.6ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 4.7% | 91.9ms | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts` |
| 3.4% | 66.4ms | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts` |
| 2.1% | 41.6ms | `node:zlib` |
| 1.3% | 26.9ms | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.9% | 18.0ms | `node:_http_agent` |
| 0.7% | 14.1ms | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.6% | 13.5ms | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts` |
| 0.5% | 10.8ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.4% | 9.3ms | `node:fs/promises` |
| 0.3% | 6.2ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.2% | 4.9ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` |
| 0.2% | 4.1ms | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 0.1% | 3.4ms | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js` |
| 0.1% | 3.1ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\marketplace.ts` |
| 0.1% | 1.9ms | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js` |
| 0.0% | 1.6ms | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs` |
| 0.0% | 1.5ms | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` |
| 0.0% | 1.5ms | `D:\kimi\kimi-code\node_modules\domutils\lib\esm\helpers.js` |
| 0.0% | 1.2ms | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\acp.js` |
| 0.0% | 1.1ms | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js` |
| 0.0% | 1.1ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js` |
| 0.0% | 1.1ms | `D:\kimi\kimi-code\packages\minidb\src\trigram.ts` |
| 0.0% | 1.0ms | `node:os` |
| 0.0% | 969us | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` |
| 0.0% | 952us | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` |
| 0.0% | 943us | `D:\kimi\kimi-code\node_modules\xstate\dist\log-92e88543.cjs.js` |
| 0.0% | 943us | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts` |
| 0.0% | 939us | `node:util` |
| 0.0% | 929us | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts` |
| 0.0% | 915us | `D:\kimi\kimi-code\packages\minidb\src\cluster\index.ts` |
| 0.0% | 914us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` |
| 0.0% | 910us | `D:\kimi\kimi-code\node_modules\pathe\dist\shared\pathe.M-eThtNZ.mjs` |
| 0.0% | 905us | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js` |
| 0.0% | 903us | `node:dns` |
| 0.0% | 902us | `D:\kimi\kimi-code\node_modules\htmlparser2\node_modules\entities\dist\esm\internal\bin-trie-flags.js` |
| 0.0% | 878us | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.0% | 875us | `D:\kimi\kimi-code\node_modules\linkedom\esm\shared\html-classes.js` |
| 0.0% | 874us | `D:\kimi\kimi-code\node_modules\extend\index.js` |
