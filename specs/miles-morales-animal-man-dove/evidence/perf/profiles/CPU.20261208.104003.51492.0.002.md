# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 1.39s | 232 | 1.0ms | 507 |

**Top 10:** `anonymous` 25.8%, `write` 16.3%, `stringify` 10.5%, `Schema` 8.0%, `internal:perf_hooks/monitorEventLoopDelay` 7.5%, `mkdir` 5.8%, `join` 4.3%, `assistantLine` 2.8%, `writeFile` 2.3%, `endsWith` 1.8%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 25.8% | 360.6ms | 63.2% | 882.3ms | `anonymous` | `[native code]` |
| 16.3% | 227.6ms | 16.3% | 227.6ms | `write` | `[native code]` |
| 10.5% | 146.7ms | 10.5% | 146.7ms | `stringify` | `[native code]` |
| 8.0% | 112.3ms | 8.0% | 112.3ms | `Schema` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 7.5% | 105.0ms | 7.5% | 105.0ms | `internal:perf_hooks/monitorEventLoopDelay` | `internal:perf_hooks/monitorEventLoopDelay:2` |
| 5.8% | 81.8ms | 5.8% | 81.8ms | `mkdir` | `[native code]` |
| 4.3% | 60.3ms | 4.3% | 60.3ms | `join` | `[native code]` |
| 2.8% | 40.1ms | 2.8% | 40.1ms | `assistantLine` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:59` |
| 2.3% | 32.3ms | 2.3% | 32.3ms | `writeFile` | `[native code]` |
| 1.8% | 26.3ms | 1.8% | 26.3ms | `endsWith` | `[native code]` |
| 1.4% | 20.8ms | 1.4% | 20.8ms | `get` | `[native code]` |
| 0.8% | 12.3ms | 3.2% | 44.6ms | `async writeFile` | `node:fs/promises:190` |
| 0.8% | 11.3ms | 0.8% | 11.3ms | `Date` | `[native code]` |
| 0.5% | 8.3ms | 0.5% | 8.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:10` |
| 0.5% | 7.4ms | 0.5% | 7.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\stringify.js` |
| 0.5% | 7.0ms | 0.5% | 7.0ms | `ZodLiteral` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:39` |
| 0.4% | 5.7ms | 0.4% | 5.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.3% | 5.1ms | 0.3% | 5.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` |
| 0.3% | 4.9ms | 0.4% | 6.0ms | `getOwnPropertyDescriptor` | `[native code]` |
| 0.3% | 4.5ms | 0.3% | 4.5ms | `ie` | `bun:wrap:1` |
| 0.3% | 4.3ms | 0.3% | 4.3ms | `with` | `D:\kimi\kimi-code\packages\core\src\llm\protocol\protocol.ts` |
| 0.3% | 4.2ms | 0.3% | 4.2ms | `parse` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:762` |
| 0.2% | 4.1ms | 0.2% | 4.1ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\progressTrack\progressTracker.ts:25` |
| 0.2% | 3.1ms | 0.2% | 3.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.2% | 3.0ms | 0.2% | 3.0ms | `copyDataProperties` | `[native code]` |
| 0.2% | 3.0ms | 0.2% | 3.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\agent\injection\swarmInjection.ts:24` |
| 0.1% | 2.7ms | 6.3% | 89.0ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 0.1% | 2.5ms | 0.1% | 2.5ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:8` |
| 0.1% | 2.5ms | 0.1% | 2.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1552` |
| 0.1% | 2.4ms | 0.4% | 6.1ms | `(anonymous)` | `[native code]` |
| 0.1% | 2.2ms | 0.1% | 2.2ms | `entries` | `[native code]` |
| 0.1% | 2.1ms | 0.2% | 3.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` |
| 0.1% | 2.1ms | 0.1% | 2.1ms | `RegExp` | `[native code]` |
| 0.1% | 2.1ms | 0.1% | 2.1ms | `defineProperty` | `[native code]` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `ZP` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `patch` | `D:\kimi\kimi-code\node_modules\graceful-fs\polyfills.js` |
| 0.1% | 1.9ms | 0.4% | 6.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `skipSeparationSpace` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1897` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `Er` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` |
| 0.1% | 1.7ms | 0.1% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts` |
| 0.1% | 1.7ms | 0.1% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:387` |
| 0.1% | 1.6ms | 0.1% | 1.6ms | `tokenize` | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:41` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:132` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:17` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:390` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `getOwnPropertyNames` | `[native code]` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `wre` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:153` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `parse` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\grep\grep.ts:94` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `findIndex` | `[native code]` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `Segmenter` | `[native code]` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `staticIndex` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `for` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `repeat` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\classes\semver.js` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:18` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:11` |
| 0.0% | 1.0ms | 0.1% | 1.9ms | `bound extend` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\internal\re.js:193` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\llm-kimi\trait.ts:85` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `call` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:7` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `stream` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostFolderBrowser\hostFolderBrowserService.ts:18` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `literal` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `createXstateInspectionCollector` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstateInspection.ts` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\multipleOf.js:13` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `isArray` | `[native code]` |
| 0.0% | 988us | 0.0% | 988us | `node:perf_hooks` | `node:perf_hooks:16` |
| 0.0% | 985us | 0.0% | 985us | `parseNode` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 0.0% | 975us | 0.0% | 975us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:1` |
| 0.0% | 974us | 0.0% | 974us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js` |
| 0.0% | 973us | 0.0% | 973us | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` |
| 0.0% | 967us | 0.0% | 967us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:784` |
| 0.0% | 960us | 0.0% | 960us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:504` |
| 0.0% | 959us | 0.0% | 959us | `union` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 958us | 0.0% | 958us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\webidl\index.js` |
| 0.0% | 938us | 0.0% | 938us | `xr` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 929us | 0.0% | 929us | `createInteractionMachine` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\machine.ts:33` |
| 0.0% | 920us | 0.0% | 920us | `toString` | `[native code]` |
| 0.0% | 919us | 0.0% | 919us | `has` | `[native code]` |
| 0.0% | 913us | 0.0% | 913us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js:100` |
| 0.0% | 901us | 0.0% | 901us | `(module)` | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs:20304` |
| 0.0% | 895us | 0.0% | 895us | `reduce` | `[native code]` |
| 0.0% | 889us | 0.0% | 889us | `set` | `[native code]` |
| 0.0% | 882us | 0.0% | 882us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:5` |
| 0.0% | 875us | 0.6% | 8.9ms | `l` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 873us | 0.0% | 873us | `node:tls` | `node:tls:18` |
| 0.0% | 864us | 0.0% | 864us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:79` |
| 0.0% | 862us | 0.0% | 862us | `merge` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:417` |
| 0.0% | 860us | 0.0% | 860us | `Buffer` | `[native code]` |
| 0.0% | 852us | 0.0% | 852us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts` |
| 0.0% | 849us | 0.0% | 849us | `getOwnPropertyDescriptors` | `[native code]` |
| 0.0% | 846us | 0.0% | 846us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\protocol.js:170` |
| 0.0% | 845us | 0.0% | 845us | `bound refine` | `[native code]` |
| 0.0% | 837us | 0.0% | 837us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:157` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 63.2% | 882.3ms | 25.8% | 360.6ms | `anonymous` | `[native code]` |
| 46.4% | 647.9ms | 0.0% | 0us | `bound require` | `[native code]` |
| 45.9% | 641.0ms | 0.0% | 0us | `require` | `[native code]` |
| 16.3% | 227.6ms | 0.0% | 0us | `writeFast` | `internal:fs/streams:382` |
| 16.3% | 227.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:98` |
| 16.3% | 227.6ms | 16.3% | 227.6ms | `write` | `[native code]` |
| 10.5% | 146.7ms | 10.5% | 146.7ms | `stringify` | `[native code]` |
| 10.1% | 142.2ms | 0.0% | 0us | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:139` |
| 10.1% | 142.2ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:76` |
| 8.0% | 112.3ms | 8.0% | 112.3ms | `Schema` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 8.0% | 112.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:907` |
| 7.5% | 105.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:30` |
| 7.5% | 105.0ms | 0.0% | 0us | `monitorEventLoopDelay` | `node:perf_hooks:222` |
| 7.5% | 105.0ms | 7.5% | 105.0ms | `internal:perf_hooks/monitorEventLoopDelay` | `internal:perf_hooks/monitorEventLoopDelay:2` |
| 7.2% | 101.7ms | 0.0% | 0us | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:127` |
| 6.3% | 89.0ms | 0.1% | 2.7ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 6.1% | 85.1ms | 0.0% | 0us | `async writeCorpus` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:133` |
| 5.8% | 81.8ms | 5.8% | 81.8ms | `mkdir` | `[native code]` |
| 5.8% | 81.8ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:73` |
| 5.8% | 81.8ms | 0.0% | 0us | `async mkdir` | `node:fs/promises:247` |
| 5.7% | 80.6ms | 0.0% | 0us | `node:readline` | `node:readline:2` |
| 4.3% | 60.3ms | 4.3% | 60.3ms | `join` | `[native code]` |
| 4.3% | 60.3ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:72` |
| 3.6% | 50.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:4` |
| 3.2% | 44.6ms | 0.8% | 12.3ms | `async writeFile` | `node:fs/promises:190` |
| 3.2% | 44.6ms | 0.0% | 0us | `async writeWire` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:75` |
| 2.8% | 40.1ms | 2.8% | 40.1ms | `assistantLine` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:59` |
| 2.6% | 36.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\index.js:17` |
| 2.3% | 32.3ms | 0.0% | 0us | `bound writeFile` | `[native code]` |
| 2.3% | 32.3ms | 2.3% | 32.3ms | `writeFile` | `[native code]` |
| 2.1% | 29.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleDeclaration.js:147` |
| 2.1% | 29.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\index.js:3` |
| 2.0% | 29.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:8` |
| 1.9% | 27.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:451` |
| 1.8% | 26.3ms | 1.8% | 26.3ms | `endsWith` | `[native code]` |
| 1.7% | 24.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:31` |
| 1.5% | 22.0ms | 0.0% | 0us | `node:http` | `node:http:2` |
| 1.4% | 20.8ms | 0.0% | 0us | `Worker` | `[native code]` |
| 1.4% | 20.8ms | 0.0% | 0us | `async doSpawn` | `D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:372` |
| 1.4% | 20.8ms | 1.4% | 20.8ms | `get` | `[native code]` |
| 1.3% | 18.6ms | 0.0% | 0us | `node:_http_agent` | `node:_http_agent:8` |
| 1.1% | 16.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\index.js:3` |
| 1.0% | 15.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\index.js:3` |
| 0.8% | 12.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\BedrockTokenGenerator.js:8` |
| 0.8% | 12.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getToken.js:8` |
| 0.8% | 12.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:4` |
| 0.8% | 11.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:3` |
| 0.8% | 11.3ms | 0.8% | 11.3ms | `Date` | `[native code]` |
| 0.8% | 11.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yazl\index.js:695` |
| 0.7% | 11.0ms | 0.0% | 0us | `ZodString` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.7% | 11.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` |
| 0.7% | 10.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:8` |
| 0.7% | 9.8ms | 0.0% | 0us | `map` | `[native code]` |
| 0.6% | 9.7ms | 0.0% | 0us | `clone` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` |
| 0.6% | 9.5ms | 0.0% | 0us | `literal` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:824` |
| 0.6% | 8.9ms | 0.0% | 0us | `process` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:60` |
| 0.6% | 8.9ms | 0.0% | 875us | `l` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.6% | 8.5ms | 0.0% | 0us | `_string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` |
| 0.6% | 8.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:551` |
| 0.6% | 8.5ms | 0.0% | 0us | `ZodObject` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.6% | 8.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:1` |
| 0.6% | 8.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:5` |
| 0.6% | 8.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:17` |
| 0.5% | 8.3ms | 0.5% | 8.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:10` |
| 0.5% | 8.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:5` |
| 0.5% | 7.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:122` |
| 0.5% | 7.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:7` |
| 0.5% | 7.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:126` |
| 0.5% | 7.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\stringify.js:15` |
| 0.5% | 7.4ms | 0.5% | 7.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\stringify.js` |
| 0.5% | 7.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\index.js:22` |
| 0.5% | 7.0ms | 0.5% | 7.0ms | `ZodLiteral` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:39` |
| 0.5% | 7.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1821` |
| 0.5% | 6.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:19` |
| 0.4% | 6.9ms | 0.0% | 0us | `object` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:581` |
| 0.4% | 6.9ms | 0.1% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` |
| 0.4% | 6.5ms | 0.0% | 0us | `ZodNumber` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.4% | 6.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:29` |
| 0.4% | 6.1ms | 0.1% | 2.4ms | `(anonymous)` | `[native code]` |
| 0.4% | 6.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\core.js:4` |
| 0.4% | 6.0ms | 0.3% | 4.9ms | `getOwnPropertyDescriptor` | `[native code]` |
| 0.4% | 5.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` |
| 0.4% | 5.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` |
| 0.4% | 5.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:2` |
| 0.4% | 5.7ms | 0.4% | 5.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.3% | 5.5ms | 0.0% | 0us | `Address6` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:161` |
| 0.3% | 5.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:12` |
| 0.3% | 5.1ms | 0.3% | 5.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` |
| 0.3% | 5.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.3% | 4.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:764` |
| 0.3% | 4.8ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 0.3% | 4.8ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 0.3% | 4.8ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:2` |
| 0.3% | 4.8ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 0.3% | 4.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:60` |
| 0.3% | 4.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:20` |
| 0.3% | 4.5ms | 0.0% | 0us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:159` |
| 0.3% | 4.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\btw\btwService.ts:20` |
| 0.3% | 4.5ms | 0.3% | 4.5ms | `ie` | `bun:wrap:1` |
| 0.3% | 4.4ms | 0.0% | 0us | `objectProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:287` |
| 0.3% | 4.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\core\src\llm\builtin\provider\kimi\protocol.ts:141` |
| 0.3% | 4.3ms | 0.3% | 4.3ms | `with` | `D:\kimi\kimi-code\packages\core\src\llm\protocol\protocol.ts` |
| 0.3% | 4.3ms | 0.0% | 0us | `optional` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:889` |
| 0.3% | 4.3ms | 0.0% | 0us | `ZodOptional` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.3% | 4.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1455` |
| 0.3% | 4.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1454` |
| 0.3% | 4.2ms | 0.3% | 4.2ms | `parse` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:762` |
| 0.3% | 4.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:32` |
| 0.2% | 4.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:5` |
| 0.2% | 4.1ms | 0.2% | 4.1ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\progressTrack\progressTracker.ts:25` |
| 0.2% | 3.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.2% | 3.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:6` |
| 0.2% | 3.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:27` |
| 0.2% | 3.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h2.js:68` |
| 0.2% | 3.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:30` |
| 0.2% | 3.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` |
| 0.2% | 3.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` |
| 0.2% | 3.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\boolSchema.js:4` |
| 0.2% | 3.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:4` |
| 0.2% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:365` |
| 0.2% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:5` |
| 0.2% | 3.1ms | 0.1% | 2.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` |
| 0.2% | 3.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\endpoints\index.js:1` |
| 0.2% | 3.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:126` |
| 0.2% | 3.1ms | 0.2% | 3.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.2% | 3.1ms | 0.0% | 0us | `node:events` | `node:events:10` |
| 0.2% | 3.1ms | 0.0% | 0us | `node:fs/promises` | `node:fs/promises:2` |
| 0.2% | 3.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:251` |
| 0.2% | 3.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` |
| 0.2% | 3.0ms | 0.2% | 3.0ms | `copyDataProperties` | `[native code]` |
| 0.2% | 3.0ms | 0.2% | 3.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\agent\injection\swarmInjection.ts:24` |
| 0.2% | 2.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:58` |
| 0.2% | 2.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\sessionQuery\toolInput.ts:41` |
| 0.2% | 2.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:884` |
| 0.2% | 2.9ms | 0.0% | 0us | `parseEvents` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2570` |
| 0.2% | 2.9ms | 0.0% | 0us | `parseSkillText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:66` |
| 0.2% | 2.9ms | 0.0% | 0us | `loadDocuments` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2591` |
| 0.2% | 2.9ms | 0.0% | 0us | `parseFrontmatter` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\text\frontmatter.ts:38` |
| 0.2% | 2.9ms | 0.0% | 0us | `load` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2635` |
| 0.1% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:22` |
| 0.1% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:3` |
| 0.1% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\headers.js:11` |
| 0.1% | 2.5ms | 0.1% | 2.5ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:8` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:56` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:43` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\index.js:30` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:67` |
| 0.1% | 2.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\remote\declaration\remoteEnvironmentDeclaration.ts:11` |
| 0.1% | 2.5ms | 0.1% | 2.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1552` |
| 0.1% | 2.5ms | 0.0% | 0us | `ZodLiteral` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:810` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:4` |
| 0.1% | 2.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\notify\tools\notify-user\notify-user.ts:24` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:75` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:20` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\permessage-deflate.js:7` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\receiver.js:17` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:195` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:396` |
| 0.1% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:373` |
| 0.1% | 2.4ms | 0.0% | 0us | `_int` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:319` |
| 0.1% | 2.4ms | 0.0% | 0us | `ZodNumberFormat` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 2.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\glob\glob.ts:11` |
| 0.1% | 2.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:23` |
| 0.1% | 2.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\crypto.js:33` |
| 0.1% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:20` |
| 0.1% | 2.2ms | 0.1% | 2.2ms | `entries` | `[native code]` |
| 0.1% | 2.2ms | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:26` |
| 0.1% | 2.2ms | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:21` |
| 0.1% | 2.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:35` |
| 0.1% | 2.2ms | 0.0% | 0us | `toInputJsonSchema` | `D:\kimi\kimi-code\packages\agent-core-v2\src\tool\input-schema.ts:4` |
| 0.1% | 2.2ms | 0.0% | 0us | `toJSONSchema` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:602` |
| 0.1% | 2.2ms | 0.0% | 0us | `arrayProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:278` |
| 0.1% | 2.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\ask-user-question\askUserQuestionTool.ts:63` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:11` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\2020.js:5` |
| 0.1% | 2.1ms | 0.0% | 0us | `_enum` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:788` |
| 0.1% | 2.1ms | 0.0% | 0us | `ZodEnum` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 2.1ms | 0.1% | 2.1ms | `RegExp` | `[native code]` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1524` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:747` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:18` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\jws\index.js:2` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:4` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:17` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getToken.js:17` |
| 0.1% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\googleToken.js:18` |
| 0.1% | 2.1ms | 0.1% | 2.1ms | `defineProperty` | `[native code]` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:12` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getTokenProvider.js:9` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\config\index.js:6` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\computeclient.js:19` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:24` |
| 0.1% | 2.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:730` |
| 0.1% | 2.0ms | 0.0% | 0us | `ZodRecord` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:678` |
| 0.1% | 2.0ms | 0.0% | 0us | `record` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:684` |
| 0.1% | 2.0ms | 0.0% | 0us | `node:_http_client` | `node:_http_client:10` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\core.js:22` |
| 0.1% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\runtime\uri.js:3` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `ZP` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:59` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `patch` | `D:\kimi\kimi-code\node_modules\graceful-fs\polyfills.js` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:96` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:4` |
| 0.1% | 1.9ms | 0.0% | 0us | `patch` | `D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:104` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\index.js:31` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:23` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:168` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\index.js:1` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:65` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\lib\stringify.js:1` |
| 0.1% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:7` |
| 0.1% | 1.9ms | 0.0% | 0us | `readDocument` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2503` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `skipSeparationSpace` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1897` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\sub-skill.ts:33` |
| 0.1% | 1.9ms | 0.0% | 0us | `makeBuiltin` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\sub-skill.ts:14` |
| 0.1% | 1.9ms | 0.0% | 1.0ms | `bound extend` | `[native code]` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.1% | 1.9ms | 0.1% | 1.9ms | `Er` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` |
| 0.1% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\auth.js:203` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:4` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\retry-agent.js:4` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:13` |
| 0.1% | 1.8ms | 0.0% | 0us | `lazyInspectModule` | `node:util:17` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\pending-interceptors-formatter.js:4` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:28` |
| 0.1% | 1.8ms | 0.0% | 0us | `get inspect` | `node:util:482` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:33` |
| 0.1% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:4` |
| 0.1% | 1.7ms | 0.1% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts` |
| 0.1% | 1.7ms | 0.0% | 0us | `filter` | `[native code]` |
| 0.1% | 1.7ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:849` |
| 0.1% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:22` |
| 0.1% | 1.7ms | 0.1% | 1.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:387` |
| 0.1% | 1.7ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\goal\tools\set-goal-budget\set-goal-budget.ts:10` |
| 0.1% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:13` |
| 0.1% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\resolve.js:6` |
| 0.1% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:6` |
| 0.1% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:219` |
| 0.1% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\eventsource\eventsource.js:6` |
| 0.1% | 1.6ms | 0.0% | 0us | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:433` |
| 0.1% | 1.6ms | 0.0% | 0us | `async search` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:437` |
| 0.1% | 1.6ms | 0.0% | 0us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:110` |
| 0.1% | 1.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:45` |
| 0.1% | 1.6ms | 0.0% | 0us | `async medianMs` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:106` |
| 0.1% | 1.6ms | 0.0% | 0us | `normalizeQuery` | `D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:131` |
| 0.1% | 1.6ms | 0.1% | 1.6ms | `tokenize` | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:41` |
| 0.1% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:19` |
| 0.1% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\handler\cache-handler.js:12` |
| 0.1% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:6` |
| 0.1% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:55` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:132` |
| 0.1% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostsConfig\configSection.ts:14` |
| 0.1% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\remote\declaration\remoteEnvironmentDeclaration.ts:61` |
| 0.1% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1058` |
| 0.1% | 1.5ms | 0.0% | 0us | `ZodCatch` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 1.5ms | 0.0% | 0us | `_catch` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:986` |
| 0.1% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:494` |
| 0.1% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\superAgent\configSection.ts:129` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:17` |
| 0.1% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:194` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:390` |
| 0.1% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\oauth\src\managed-userinfo.ts:24` |
| 0.1% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1468` |
| 0.1% | 1.5ms | 0.1% | 1.5ms | `getOwnPropertyNames` | `[native code]` |
| 0.1% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\baseexternalclient.js:20` |
| 0.1% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:17` |
| 0.1% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:61` |
| 0.1% | 1.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2234` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `wre` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.0% | 1.3ms | 0.0% | 0us | `xt` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` |
| 0.0% | 1.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:153` |
| 0.0% | 1.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:14` |
| 0.0% | 1.3ms | 0.0% | 1.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:153` |
| 0.0% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:3` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `parse` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1443` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1444` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\grep\grep.ts:94` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\identitypoolclient.js:21` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:18` |
| 0.0% | 1.2ms | 0.0% | 0us | `registerScopedService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:65` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\read\readTool.ts:934` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `findIndex` | `[native code]` |
| 0.0% | 1.2ms | 0.0% | 0us | `registerAgentToolService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\toolRegistry\toolContribution.ts:40` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\registry.ts:296` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `Segmenter` | `[native code]` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:4` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:4` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:18` |
| 0.0% | 1.2ms | 0.0% | 1.2ms | `staticIndex` | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:21` |
| 0.0% | 1.2ms | 0.0% | 0us | `transform` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:877` |
| 0.0% | 1.2ms | 0.0% | 0us | `ZodTransform` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2981` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:66` |
| 0.0% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:843` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\request.js:7` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:9` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:11` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:29` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:536` |
| 0.0% | 1.1ms | 0.0% | 0us | `$ZodCheckMinLength` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 1.1ms | 0.0% | 0us | `_minLength` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:590` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\git.ts:64` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws-sdk\credential-providers\dist-cjs\index.js:2` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:8` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\llm-adapter\model\catalog.ts:71` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\schema\index.js:141` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:11` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws-sdk\util-format-url\dist-cjs\index.js:1` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `for` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\schema\index.js:142` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\client\index.js:7` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:176` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\cache\cachestorage.js:3` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:309` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\next.js:4` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\dependentSchemas.js:3` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft2020.js:7` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `repeat` | `[native code]` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:137` |
| 0.0% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:137` |
| 0.0% | 1.1ms | 0.0% | 0us | `ZodUnknown` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 1.1ms | 0.0% | 0us | `pA` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:45` |
| 0.0% | 1.1ms | 0.0% | 0us | `Comparator` | `D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:25` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\ranges\subset.js:73` |
| 0.0% | 1.1ms | 0.0% | 0us | `parse` | `D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:53` |
| 0.0% | 1.1ms | 0.0% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\classes\semver.js` |
| 0.0% | 1.1ms | 0.0% | 0us | `SemVer` | `D:\kimi\kimi-code\node_modules\semver\classes\semver.js:82` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\balanced-pool.js:6` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:6` |
| 0.0% | 1.1ms | 0.0% | 0us | `deprecate` | `internal:util/deprecate:33` |
| 0.0% | 1.1ms | 0.0% | 0us | `node:_http_outgoing` | `node:_http_outgoing:754` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\classes\range.js:220` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:143` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:32` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\fd-slicer.js:8` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv4.js:29` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\index.js:3` |
| 0.0% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:27` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:19` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:18` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1796` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:11` |
| 0.0% | 1.0ms | 0.0% | 0us | `_refine` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:948` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:2065` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:54` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1091` |
| 0.0% | 1.0ms | 0.0% | 0us | `ZodCustom` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionRules\configSection.ts:33` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:51` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\finding\finding.ts:8` |
| 0.0% | 1.0ms | 0.0% | 0us | `_enum` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:8` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\index.js:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:18` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\oauth2client.js:21` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\internal\re.js:193` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\llm-kimi\trait.ts:85` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:streams/destroy` | `internal:streams/destroy:2` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `call` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:errors` | `internal:errors:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:primordials` | `internal:primordials:83` |
| 0.0% | 1.0ms | 0.0% | 0us | `bound call` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 0us | `internal:streams/readable` | `internal:streams/readable:2` |
| 0.0% | 1.0ms | 0.0% | 0us | `makeSafe` | `internal:primordials:35` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\smart-buffer\build\smartbuffer.js:3` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:430` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:15` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:44` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:7` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:17` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `stream` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostFolderBrowser\hostFolderBrowserService.ts:18` |
| 0.0% | 1.0ms | 0.0% | 0us | `R` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.0% | 1.0ms | 0.0% | 0us | `ZodObject` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:2` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `literal` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1035` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstateInspection.ts:72` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `createXstateInspectionCollector` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstateInspection.ts` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-uri\index.js:3` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:4` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\multipleOf.js:13` |
| 0.0% | 1.0ms | 0.0% | 1.0ms | `isArray` | `[native code]` |
| 0.0% | 1.0ms | 0.0% | 0us | `literal` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:826` |
| 0.0% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:204` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:12` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:6` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:3` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\refs\json-schema-2020-12\index.js:4` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\2020.js:7` |
| 0.0% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:40` |
| 0.0% | 993us | 0.0% | 0us | `internal:readline/interface` | `internal:readline/interface:788` |
| 0.0% | 993us | 0.0% | 0us | `internal:readline/emitKeypressEvents` | `internal:readline/emitKeypressEvents:2` |
| 0.0% | 993us | 0.0% | 0us | `node:readline` | `node:readline:11` |
| 0.0% | 988us | 0.0% | 988us | `node:perf_hooks` | `node:perf_hooks:16` |
| 0.0% | 985us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\check-kimi-code-docs.ts:8` |
| 0.0% | 985us | 0.0% | 985us | `parseNode` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 0.0% | 985us | 0.0% | 0us | `readDocument` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2525` |
| 0.0% | 975us | 0.0% | 0us | `TstNode` | `D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:24` |
| 0.0% | 975us | 0.0% | 0us | `insert` | `D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:135` |
| 0.0% | 975us | 0.0% | 975us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:1` |
| 0.0% | 975us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:154` |
| 0.0% | 975us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:13` |
| 0.0% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:6` |
| 0.0% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js:4` |
| 0.0% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js:15` |
| 0.0% | 974us | 0.0% | 974us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js` |
| 0.0% | 973us | 0.0% | 0us | `ZodUnion` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 973us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:602` |
| 0.0% | 973us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:960` |
| 0.0% | 973us | 0.0% | 973us | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` |
| 0.0% | 973us | 0.0% | 0us | `union` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:608` |
| 0.0% | 973us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:15` |
| 0.0% | 970us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\index.js:5` |
| 0.0% | 969us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\kosongConfig\configSection.ts:40` |
| 0.0% | 969us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:453` |
| 0.0% | 969us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\CSSImportRule.js:3` |
| 0.0% | 967us | 0.0% | 967us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:784` |
| 0.0% | 960us | 0.0% | 0us | `_never` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:452` |
| 0.0% | 960us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:561` |
| 0.0% | 960us | 0.0% | 0us | `ZodNever` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.0% | 960us | 0.0% | 960us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:504` |
| 0.0% | 960us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\send\send.ts:18` |
| 0.0% | 959us | 0.0% | 959us | `union` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.0% | 959us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\manifest.ts:13` |
| 0.0% | 958us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\request.js:1060` |
| 0.0% | 958us | 0.0% | 958us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\webidl\index.js` |
| 0.0% | 958us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:14` |
| 0.0% | 954us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:10` |
| 0.0% | 947us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\dns.js:3` |
| 0.0% | 947us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:54` |
| 0.0% | 946us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:5` |
| 0.0% | 944us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:3` |
| 0.0% | 942us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h1.js:57` |
| 0.0% | 942us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\constants.js:4` |
| 0.0% | 940us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:459` |
| 0.0% | 938us | 0.0% | 938us | `xr` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 935us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\picomatch.js:3` |
| 0.0% | 935us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\utils.js:9` |
| 0.0% | 935us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\scan.js:3` |
| 0.0% | 932us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\body.js:16` |
| 0.0% | 929us | 0.0% | 929us | `createInteractionMachine` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\machine.ts:33` |
| 0.0% | 929us | 0.0% | 0us | `createDefaultInteractionFacade` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:256` |
| 0.0% | 929us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:253` |
| 0.0% | 926us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:10` |
| 0.0% | 925us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:25` |
| 0.0% | 923us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:9` |
| 0.0% | 920us | 0.0% | 920us | `toString` | `[native code]` |
| 0.0% | 920us | 0.0% | 0us | `rm` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:41` |
| 0.0% | 920us | 0.0% | 0us | `eQ` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:41` |
| 0.0% | 920us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:41` |
| 0.0% | 919us | 0.0% | 0us | `lt` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.0% | 919us | 0.0% | 0us | `bound optional` | `[native code]` |
| 0.0% | 919us | 0.0% | 0us | `ZodOptional` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 919us | 0.0% | 919us | `has` | `[native code]` |
| 0.0% | 917us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:19` |
| 0.0% | 917us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\awsclient.js:19` |
| 0.0% | 915us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-client.js:16` |
| 0.0% | 913us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\externalHooks\configSection.ts:15` |
| 0.0% | 913us | 0.0% | 913us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js:100` |
| 0.0% | 913us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:493` |
| 0.0% | 912us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:30` |
| 0.0% | 902us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1470` |
| 0.0% | 901us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\dataType.js:5` |
| 0.0% | 901us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:5` |
| 0.0% | 901us | 0.0% | 901us | `(module)` | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs:20304` |
| 0.0% | 897us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:56` |
| 0.0% | 895us | 0.0% | 895us | `reduce` | `[native code]` |
| 0.0% | 895us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:1080` |
| 0.0% | 895us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:24` |
| 0.0% | 889us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\browser\crypto.js:21` |
| 0.0% | 889us | 0.0% | 889us | `set` | `[native code]` |
| 0.0% | 882us | 0.0% | 882us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:5` |
| 0.0% | 875us | 0.0% | 0us | `ZodCustom` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 875us | 0.0% | 0us | `TA` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.0% | 873us | 0.0% | 873us | `node:tls` | `node:tls:18` |
| 0.0% | 873us | 0.0% | 0us | `node:http2` | `node:http2:2` |
| 0.0% | 867us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:9` |
| 0.0% | 864us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\fileHistory\fileHistoryOps.ts:24` |
| 0.0% | 864us | 0.0% | 0us | `_number` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` |
| 0.0% | 864us | 0.0% | 864us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:79` |
| 0.0% | 862us | 0.0% | 862us | `merge` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:417` |
| 0.0% | 862us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:658` |
| 0.0% | 860us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 860us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:24` |
| 0.0% | 860us | 0.0% | 860us | `Buffer` | `[native code]` |
| 0.0% | 860us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-agent.js:5` |
| 0.0% | 852us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts:95` |
| 0.0% | 852us | 0.0% | 852us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts` |
| 0.0% | 849us | 0.0% | 0us | `_M` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 849us | 0.0% | 849us | `getOwnPropertyDescriptors` | `[native code]` |
| 0.0% | 849us | 0.0% | 0us | `Ln` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.0% | 846us | 0.0% | 846us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\protocol.js:170` |
| 0.0% | 845us | 0.0% | 845us | `bound refine` | `[native code]` |
| 0.0% | 840us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2580` |
| 0.0% | 839us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:5` |
| 0.0% | 838us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:27` |
| 0.0% | 837us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:10` |
| 0.0% | 837us | 0.0% | 837us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:157` |
| 0.0% | 837us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\refs\json-schema-2019-09\index.js:7` |

## Function Details

### `anonymous`
`[native code]` | Self: 25.8% (360.6ms) | Total: 63.2% (882.3ms) | Samples: 107

**Called by:**
- `require` (338)
- `bound require` (7)
- `node:http` (4)
- `node:crypto` (3)
- `internal:streams/lazy_transform` (3)
- `internal:streams/duplex` (3)
- `internal:streams/transform` (3)
- `node:_http_client` (2)
- `lazyInspectModule` (2)
- `internal:streams/destroy` (1)
- `node:events` (1)
- `internal:readline/emitKeypressEvents` (1)
- `internal:streams/readable` (1)
- `node:readline` (1)
- `node:_http_agent` (1)
- `internal:errors` (1)
- `monitorEventLoopDelay` (1)
- `node:http2` (1)
- `node:fs/promises` (1)
- `node:readline` (1)

**Calls:**
- `(anonymous)` (12)
- `(anonymous)` (12)
- `(anonymous)` (10)
- `(anonymous)` (8)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `internal:streams/lazy_transform` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `internal:streams/transform` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `internal:streams/duplex` (3)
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
- `node:_http_client` (2)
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
- `node:tls` (1)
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
- `internal:streams/readable` (1)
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
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:perf_hooks/monitorEventLoopDelay` (1)
- `internal:errors` (1)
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
- `node:_http_outgoing` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:streams/destroy` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:events` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:readline/emitKeypressEvents` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:primordials` (1)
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
- `internal:readline/interface` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `write`
`[native code]` | Self: 16.3% (227.6ms) | Total: 16.3% (227.6ms) | Samples: 1

**Called by:**
- `writeFast` (1)

### `stringify`
`[native code]` | Self: 10.5% (146.7ms) | Total: 10.5% (146.7ms) | Samples: 4

**Called by:**
- `async writeCorpus` (3)
- `async writeCorpus` (1)

### `Schema`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` | Self: 8.0% (112.3ms) | Total: 8.0% (112.3ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `internal:perf_hooks/monitorEventLoopDelay`
`internal:perf_hooks/monitorEventLoopDelay:2` | Self: 7.5% (105.0ms) | Total: 7.5% (105.0ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `mkdir`
`[native code]` | Self: 5.8% (81.8ms) | Total: 5.8% (81.8ms) | Samples: 2

**Called by:**
- `async mkdir` (2)

### `join`
`[native code]` | Self: 4.3% (60.3ms) | Total: 4.3% (60.3ms) | Samples: 2

**Called by:**
- `async writeWire` (2)

### `assistantLine`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:59` | Self: 2.8% (40.1ms) | Total: 2.8% (40.1ms) | Samples: 1

**Called by:**
- `async writeCorpus` (1)

### `writeFile`
`[native code]` | Self: 2.3% (32.3ms) | Total: 2.3% (32.3ms) | Samples: 2

**Called by:**
- `bound writeFile` (2)

### `endsWith`
`[native code]` | Self: 1.8% (26.3ms) | Total: 1.8% (26.3ms) | Samples: 1

**Called by:**
- `require` (1)

### `get`
`[native code]` | Self: 1.4% (20.8ms) | Total: 1.4% (20.8ms) | Samples: 1

**Called by:**
- `Worker` (1)

### `async writeFile`
`node:fs/promises:190` | Self: 0.8% (12.3ms) | Total: 3.2% (44.6ms) | Samples: 1

**Called by:**
- `async writeWire` (3)

**Calls:**
- `bound writeFile` (2)

### `Date`
`[native code]` | Self: 0.8% (11.3ms) | Total: 0.8% (11.3ms) | Samples: 3

**Called by:**
- `(anonymous)` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:10` | Self: 0.5% (8.3ms) | Total: 0.5% (8.3ms) | Samples: 4

**Called by:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\stringify.js` | Self: 0.5% (7.4ms) | Total: 0.5% (7.4ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `ZodLiteral`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:39` | Self: 0.5% (7.0ms) | Total: 0.5% (7.0ms) | Samples: 3

**Called by:**
- `literal` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.4% (5.7ms) | Total: 0.4% (5.7ms) | Samples: 4

**Called by:**
- `map` (1)
- `(module)` (1)
- `process` (1)
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` | Self: 0.3% (5.1ms) | Total: 0.3% (5.1ms) | Samples: 3

**Called by:**
- `init` (3)

### `getOwnPropertyDescriptor`
`[native code]` | Self: 0.3% (4.9ms) | Total: 0.4% (6.0ms) | Samples: 2

**Called by:**
- `(anonymous)` (2)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (1)

### `ie`
`bun:wrap:1` | Self: 0.3% (4.5ms) | Total: 0.3% (4.5ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `with`
`D:\kimi\kimi-code\packages\core\src\llm\protocol\protocol.ts` | Self: 0.3% (4.3ms) | Total: 0.3% (4.3ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:762` | Self: 0.3% (4.2ms) | Total: 0.3% (4.2ms) | Samples: 1

**Called by:**
- `Address6` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\progressTrack\progressTracker.ts:25` | Self: 0.2% (4.1ms) | Total: 0.2% (4.1ms) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.2% (3.1ms) | Total: 0.2% (3.1ms) | Samples: 3

**Called by:**
- `(anonymous)` (3)

### `copyDataProperties`
`[native code]` | Self: 0.2% (3.0ms) | Total: 0.2% (3.0ms) | Samples: 3

**Called by:**
- `(module)` (3)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\agent\injection\swarmInjection.ts:24` | Self: 0.2% (3.0ms) | Total: 0.2% (3.0ms) | Samples: 1

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` | Self: 0.1% (2.7ms) | Total: 6.3% (89.0ms) | Samples: 2

**Called by:**
- `ZodString` (6)
- `ZodObject` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `ZodNumber` (4)
- `ZodEnum` (2)
- `ZodNumberFormat` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `(anonymous)` (2)
- `ZodLiteral` (2)
- `(anonymous)` (2)
- `ZodCustom` (1)
- `(anonymous)` (1)
- `ZodNever` (1)
- `ZodTransform` (1)
- `ZodCatch` (1)
- `(anonymous)` (1)
- `$ZodCheckMinLength` (1)
- `ZodOptional` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodRecord` (1)
- `ZodUnion` (1)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (3)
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

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:8` | Self: 0.1% (2.5ms) | Total: 0.1% (2.5ms) | Samples: 2

**Called by:**
- `ZodOptional` (1)
- `ZodString` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1552` | Self: 0.1% (2.5ms) | Total: 0.1% (2.5ms) | Samples: 2

**Called by:**
- `init` (2)

### `(anonymous)`
`[native code]` | Self: 0.1% (2.4ms) | Total: 0.4% (6.1ms) | Samples: 1

**Called by:**
- `(anonymous)` (2)
- `getOwnPropertyDescriptor` (1)
- `(anonymous)` (1)
- `(module)` (1)

**Calls:**
- `get inspect` (2)
- `stream` (1)
- `Buffer` (1)

### `entries`
`[native code]` | Self: 0.1% (2.2ms) | Total: 0.1% (2.2ms) | Samples: 1

**Called by:**
- `flattenMessages` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` | Self: 0.1% (2.1ms) | Total: 0.2% (3.1ms) | Samples: 2

**Called by:**
- `l` (3)

**Calls:**
- `l` (1)

### `RegExp`
`[native code]` | Self: 0.1% (2.1ms) | Total: 0.1% (2.1ms) | Samples: 2

**Called by:**
- `(anonymous)` (2)

### `defineProperty`
`[native code]` | Self: 0.1% (2.1ms) | Total: 0.1% (2.1ms) | Samples: 2

**Called by:**
- `internal:readline/interface` (1)
- `deprecate` (1)

### `ZP`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `patch`
`D:\kimi\kimi-code\node_modules\graceful-fs\polyfills.js` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `patch` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` | Self: 0.1% (1.9ms) | Total: 0.4% (6.9ms) | Samples: 1

**Called by:**
- `init` (3)

**Calls:**
- `init` (2)

### `skipSeparationSpace`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1897` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `readDocument` (1)

### `Er`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` | Self: 0.1% (1.9ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts` | Self: 0.1% (1.7ms) | Total: 0.1% (1.7ms) | Samples: 1

**Called by:**
- `filter` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:387` | Self: 0.1% (1.7ms) | Total: 0.1% (1.7ms) | Samples: 1

**Called by:**
- `init` (1)

### `tokenize`
`D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts:41` | Self: 0.1% (1.6ms) | Total: 0.1% (1.6ms) | Samples: 1

**Called by:**
- `normalizeQuery` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:132` | Self: 0.1% (1.5ms) | Total: 0.1% (1.5ms) | Samples: 1

**Called by:**
- `init` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:17` | Self: 0.1% (1.5ms) | Total: 0.1% (1.5ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:390` | Self: 0.1% (1.5ms) | Total: 0.1% (1.5ms) | Samples: 1

**Called by:**
- `init` (1)

### `getOwnPropertyNames`
`[native code]` | Self: 0.1% (1.5ms) | Total: 0.1% (1.5ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `wre`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.0% (1.3ms) | Total: 0.0% (1.3ms) | Samples: 1

**Called by:**
- `xt` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:153` | Self: 0.0% (1.3ms) | Total: 0.0% (1.3ms) | Samples: 1

**Called by:**
- `init` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `Address6` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\grep\grep.ts:94` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

### `findIndex`
`[native code]` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `registerScopedService` (1)

### `Segmenter`
`[native code]` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `staticIndex`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts` | Self: 0.0% (1.2ms) | Total: 0.0% (1.2ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `for`
`[native code]` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `repeat`
`[native code]` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\classes\semver.js` | Self: 0.0% (1.1ms) | Total: 0.0% (1.1ms) | Samples: 1

**Called by:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:18` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:11` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `init` (1)

### `bound extend`
`[native code]` | Self: 0.0% (1.0ms) | Total: 0.1% (1.9ms) | Samples: 1

**Called by:**
- `(module)` (2)

**Calls:**
- `_M` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\internal\re.js:193` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\llm-kimi\trait.ts:85` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

### `call`
`[native code]` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `bound call` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:7` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `ZodString` (1)

### `stream`
`[native code]` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostFolderBrowser\hostFolderBrowserService.ts:18` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

### `literal`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `createXstateInspectionCollector`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstateInspection.ts` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\multipleOf.js:13` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `isArray`
`[native code]` | Self: 0.0% (1.0ms) | Total: 0.0% (1.0ms) | Samples: 1

**Called by:**
- `literal` (1)

### `node:perf_hooks`
`node:perf_hooks:16` | Self: 0.0% (988us) | Total: 0.0% (988us) | Samples: 1

### `parseNode`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` | Self: 0.0% (985us) | Total: 0.0% (985us) | Samples: 1

**Called by:**
- `readDocument` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:1` | Self: 0.0% (975us) | Total: 0.0% (975us) | Samples: 1

**Called by:**
- `TstNode` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js` | Self: 0.0% (974us) | Total: 0.0% (974us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `defineLazy`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` | Self: 0.0% (973us) | Total: 0.0% (973us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:784` | Self: 0.0% (967us) | Total: 0.0% (967us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:504` | Self: 0.0% (960us) | Total: 0.0% (960us) | Samples: 1

**Called by:**
- `init` (1)

### `union`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.0% (959us) | Total: 0.0% (959us) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\webidl\index.js` | Self: 0.0% (958us) | Total: 0.0% (958us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `xr`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (938us) | Total: 0.0% (938us) | Samples: 1

**Called by:**
- `(module)` (1)

### `createInteractionMachine`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\machine.ts:33` | Self: 0.0% (929us) | Total: 0.0% (929us) | Samples: 1

**Called by:**
- `createDefaultInteractionFacade` (1)

### `toString`
`[native code]` | Self: 0.0% (920us) | Total: 0.0% (920us) | Samples: 1

**Called by:**
- `rm` (1)

### `has`
`[native code]` | Self: 0.0% (919us) | Total: 0.0% (919us) | Samples: 1

**Called by:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js:100` | Self: 0.0% (913us) | Total: 0.0% (913us) | Samples: 1

**Called by:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs:20304` | Self: 0.0% (901us) | Total: 0.0% (901us) | Samples: 1

### `reduce`
`[native code]` | Self: 0.0% (895us) | Total: 0.0% (895us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `set`
`[native code]` | Self: 0.0% (889us) | Total: 0.0% (889us) | Samples: 1

**Called by:**
- `require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:5` | Self: 0.0% (882us) | Total: 0.0% (882us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `l`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (875us) | Total: 0.6% (8.9ms) | Samples: 1

**Called by:**
- `(anonymous)` (4)
- `(anonymous)` (1)
- `ZodOptional` (1)
- `ZodUnknown` (1)
- `ZodCustom` (1)
- `ZodObject` (1)

**Calls:**
- `(anonymous)` (4)
- `(anonymous)` (3)
- `has` (1)

### `node:tls`
`node:tls:18` | Self: 0.0% (873us) | Total: 0.0% (873us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:79` | Self: 0.0% (864us) | Total: 0.0% (864us) | Samples: 1

**Called by:**
- `init` (1)

### `merge`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:417` | Self: 0.0% (862us) | Total: 0.0% (862us) | Samples: 1

**Called by:**
- `(module)` (1)

### `Buffer`
`[native code]` | Self: 0.0% (860us) | Total: 0.0% (860us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts` | Self: 0.0% (852us) | Total: 0.0% (852us) | Samples: 1

**Called by:**
- `(module)` (1)

### `getOwnPropertyDescriptors`
`[native code]` | Self: 0.0% (849us) | Total: 0.0% (849us) | Samples: 1

**Called by:**
- `Ln` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\protocol.js:170` | Self: 0.0% (846us) | Total: 0.0% (846us) | Samples: 1

### `bound refine`
`[native code]` | Self: 0.0% (845us) | Total: 0.0% (845us) | Samples: 1

**Called by:**
- `(module)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:157` | Self: 0.0% (837us) | Total: 0.0% (837us) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\index.js:22` | Self: 0.0% (0us) | Total: 0.5% (7.4ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\receiver.js:17` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:6` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:32` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\handler\cache-handler.js:12` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `readDocument`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2503` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `parseEvents` (1)

**Calls:**
- `skipSeparationSpace` (1)

### `ZodNumber`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.4% (6.5ms) | Samples: 0

**Called by:**
- `clone` (3)
- `_number` (1)

**Calls:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:17` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:843` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js:4` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (1)

### `makeSafe`
`internal:primordials:35` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `internal:primordials` (1)

**Calls:**
- `bound call` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:12` | Self: 0.0% (0us) | Total: 0.3% (5.4ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:4` | Self: 0.0% (0us) | Total: 0.2% (3.4ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `clone`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` | Self: 0.0% (0us) | Total: 0.6% (9.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodNumber` (3)
- `ZodString` (1)
- `ZodObject` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\index.js:1` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 0.3% (4.8ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `anonymous` (3)

### `ZodTransform`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `transform` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:54` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_refine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-client.js:16` | Self: 0.0% (0us) | Total: 0.0% (915us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1796` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `ZodOptional`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.3% (4.3ms) | Samples: 0

**Called by:**
- `optional` (2)

**Calls:**
- `init` (1)
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:126` | Self: 0.0% (0us) | Total: 0.5% (7.4ms) | Samples: 0

**Calls:**
- `bound require` (7)

### `toJSONSchema`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:602` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `toInputJsonSchema` (1)

**Calls:**
- `process` (1)

### `node:readline`
`node:readline:2` | Self: 0.0% (0us) | Total: 5.7% (80.6ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\dns.js:3` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:764` | Self: 0.0% (0us) | Total: 0.3% (4.9ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `getOwnPropertyDescriptor` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\runtime\uri.js:3` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\sessionQuery\toolInput.ts:41` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\fileHistory\fileHistoryOps.ts:24` | Self: 0.0% (0us) | Total: 0.0% (864us) | Samples: 0

**Calls:**
- `_number` (1)

### `ZodObject`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.6% (8.5ms) | Samples: 0

**Called by:**
- `object` (3)
- `clone` (1)

**Calls:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yazl\index.js:695` | Self: 0.0% (0us) | Total: 0.8% (11.3ms) | Samples: 0

**Calls:**
- `Date` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:66` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `transform` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\2020.js:5` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:11` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:51` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `bound optional`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (919us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `lt` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionRules\configSection.ts:33` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `writeFast`
`internal:fs/streams:382` | Self: 0.0% (0us) | Total: 16.3% (227.6ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `write` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:43` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (1)
- `getOwnPropertyNames` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` | Self: 0.0% (0us) | Total: 0.4% (5.9ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `lt`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.0% (919us) | Samples: 0

**Called by:**
- `bound optional` (1)

**Calls:**
- `ZodOptional` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:459` | Self: 0.0% (0us) | Total: 0.0% (940us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:137` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `map` (1)

### `(module)`
`D:\kimi\kimi-code\packages\core\src\llm\builtin\provider\kimi\protocol.ts:141` | Self: 0.0% (0us) | Total: 0.3% (4.3ms) | Samples: 0

**Calls:**
- `with` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\remote\declaration\remoteEnvironmentDeclaration.ts:61` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `clone` (1)

### `ZodNumberFormat`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `_int` (2)

**Calls:**
- `init` (2)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:98` | Self: 0.0% (0us) | Total: 16.3% (227.6ms) | Samples: 0

**Calls:**
- `writeFast` (1)

### `async search`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:437` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `async medianMs` (1)

**Calls:**
- `async search` (1)

### `TstNode`
`D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:24` | Self: 0.0% (0us) | Total: 0.0% (975us) | Samples: 0

**Called by:**
- `insert` (1)

**Calls:**
- `(anonymous)` (1)

### `pA`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodUnknown` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.2% (3.9ms) | Samples: 0

**Called by:**
- `l` (4)

**Calls:**
- `l` (4)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:14` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Calls:**
- `_string` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\read\readTool.ts:934` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `registerAgentToolService` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\goal\tools\set-goal-budget\set-goal-budget.ts:10` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `_never`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:452` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `ZodNever` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\check-kimi-code-docs.ts:8` | Self: 0.0% (0us) | Total: 0.0% (985us) | Samples: 0

**Calls:**
- `parseSkillText` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:60` | Self: 0.0% (0us) | Total: 0.3% (4.6ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `object`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:581` | Self: 0.0% (0us) | Total: 0.4% (6.9ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodObject` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:6` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:56` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `(anonymous)` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\llm-adapter\model\catalog.ts:71` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `_enum` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:9` | Self: 0.0% (0us) | Total: 0.0% (923us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1091` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `internal:readline/interface`
`internal:readline/interface:788` | Self: 0.0% (0us) | Total: 0.0% (993us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `defineProperty` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `filter`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:168` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:494` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\schema\index.js:142` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `for` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:5` | Self: 0.0% (0us) | Total: 0.0% (946us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:30` | Self: 0.0% (0us) | Total: 0.0% (912us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (1)

### `async search`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:433` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `async search` (1)

**Calls:**
- `normalizeQuery` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\registry.ts:296` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `Segmenter` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:8` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:28` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:73` | Self: 0.0% (0us) | Total: 5.8% (81.8ms) | Samples: 0

**Called by:**
- `async writeWire` (2)

**Calls:**
- `async mkdir` (2)

### `optional`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:889` | Self: 0.0% (0us) | Total: 0.3% (4.3ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `ZodOptional` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:23` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:6` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\dataType.js:5` | Self: 0.0% (0us) | Total: 0.0% (901us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodNever`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `_never` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:13` | Self: 0.0% (0us) | Total: 0.0% (975us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getTokenProvider.js:9` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1444` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `Address6` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1443` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\lib\stringify.js:1` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:7` | Self: 0.0% (0us) | Total: 0.5% (7.5ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1470` | Self: 0.0% (0us) | Total: 0.0% (902us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostsConfig\configSection.ts:14` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `_string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:6` | Self: 0.0% (0us) | Total: 0.2% (3.8ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `parseSkillText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:66` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `makeBuiltin` (1)
- `(module)` (1)

**Calls:**
- `parseFrontmatter` (2)

### `ZodLiteral`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `literal` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:29` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `makeBuiltin`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\sub-skill.ts:14` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `parseSkillText` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:44` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:29` | Self: 0.0% (0us) | Total: 0.4% (6.4ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `lazyInspectModule`
`node:util:17` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `get inspect` (2)

**Calls:**
- `anonymous` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\computeclient.js:19` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:35` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Calls:**
- `flattenMessages` (1)

### `arrayProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:278` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `process` (1)

**Calls:**
- `process` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:67` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\ask-user-question\askUserQuestionTool.ts:63` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Calls:**
- `toInputJsonSchema` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:3` | Self: 0.0% (0us) | Total: 0.0% (944us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:5` | Self: 0.0% (0us) | Total: 0.2% (4.1ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:15` | Self: 0.0% (0us) | Total: 0.0% (973us) | Samples: 0

**Calls:**
- `union` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (860us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:13` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `ZodOptional`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (919us) | Samples: 0

**Called by:**
- `lt` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\crypto.js:33` | Self: 0.0% (0us) | Total: 0.1% (2.3ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `createDefaultInteractionFacade`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:256` | Self: 0.0% (0us) | Total: 0.0% (929us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `createInteractionMachine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\oauth2client.js:21` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodCustom`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (875us) | Samples: 0

**Called by:**
- `TA` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\pending-interceptors-formatter.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `(anonymous)` (2)

### `Ln`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Called by:**
- `_M` (1)

**Calls:**
- `getOwnPropertyDescriptors` (1)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:75` | Self: 0.0% (0us) | Total: 3.2% (44.6ms) | Samples: 0

**Calls:**
- `async writeFile` (3)

### `require`
`[native code]` | Self: 0.0% (0us) | Total: 45.9% (641.0ms) | Samples: 0

**Called by:**
- `bound require` (340)

**Calls:**
- `anonymous` (338)
- `set` (1)
- `endsWith` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (839us) | Samples: 0

**Calls:**
- `bound require` (1)

### `string`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:159` | Self: 0.0% (0us) | Total: 0.3% (4.5ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `_string` (4)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:122` | Self: 0.0% (0us) | Total: 0.5% (7.6ms) | Samples: 0

**Calls:**
- `bound extend` (2)
- `bound optional` (1)
- `pA` (1)
- `bound refine` (1)
- `TA` (1)
- `R` (1)
- `xr` (1)

### `_number`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` | Self: 0.0% (0us) | Total: 0.0% (864us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodNumber` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\send\send.ts:18` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` | Self: 0.0% (0us) | Total: 0.7% (11.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (5)
- `(module)` (3)
- `(anonymous)` (2)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (5)
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(anonymous)` (1)

### `ZodString`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.7% (11.0ms) | Samples: 0

**Called by:**
- `_string` (7)
- `clone` (1)

**Calls:**
- `init` (6)
- `init` (1)
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:31` | Self: 0.0% (0us) | Total: 1.7% (24.2ms) | Samples: 0

**Calls:**
- `bound require` (15)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\identitypoolclient.js:21` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\ranges\subset.js:73` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `Comparator` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:75` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:33` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `(anonymous)` (2)

### `node:_http_outgoing`
`node:_http_outgoing:754` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `deprecate` (1)

### `async writeCorpus`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:139` | Self: 0.0% (0us) | Total: 10.1% (142.2ms) | Samples: 0

**Calls:**
- `async writeWire` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:19` | Self: 0.0% (0us) | Total: 0.0% (917us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `process`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:60` | Self: 0.0% (0us) | Total: 0.6% (8.9ms) | Samples: 0

**Called by:**
- `objectProcessor` (2)
- `toJSONSchema` (1)
- `arrayProcessor` (1)

**Calls:**
- `objectProcessor` (2)
- `(anonymous)` (1)
- `arrayProcessor` (1)

### `flattenMessages`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:21` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `flattenMessages` (1)

**Calls:**
- `entries` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\dependentSchemas.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:678` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\request.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv4.js:29` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\notify\tools\notify-user\notify-user.ts:24` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `bound call`
`[native code]` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `makeSafe` (1)

**Calls:**
- `call` (1)

### `internal:primordials`
`internal:primordials:83` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `makeSafe` (1)

### `node:fs/promises`
`node:fs/promises:2` | Self: 0.0% (0us) | Total: 0.2% (3.1ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `internal:streams/transform`
`internal:streams/transform:2` | Self: 0.0% (0us) | Total: 0.3% (4.8ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `anonymous` (3)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:658` | Self: 0.0% (0us) | Total: 0.0% (862us) | Samples: 0

**Calls:**
- `merge` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\jws\index.js:2` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async mkdir`
`node:fs/promises:247` | Self: 0.0% (0us) | Total: 5.8% (81.8ms) | Samples: 0

**Called by:**
- `async writeWire` (2)

**Calls:**
- `mkdir` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\CSSImportRule.js:3` | Self: 0.0% (0us) | Total: 0.0% (969us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\externalHooks\configSection.ts:15` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `load`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2635` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `parseFrontmatter` (2)

**Calls:**
- `loadDocuments` (2)

### `_M`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (849us) | Samples: 0

**Called by:**
- `bound extend` (1)

**Calls:**
- `Ln` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleDeclaration.js:147` | Self: 0.0% (0us) | Total: 2.1% (29.6ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `node:http`
`node:http:2` | Self: 0.0% (0us) | Total: 1.5% (22.0ms) | Samples: 0

**Calls:**
- `anonymous` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:493` | Self: 0.0% (0us) | Total: 0.0% (913us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:153` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Calls:**
- `xt` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\remote\declaration\remoteEnvironmentDeclaration.ts:11` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Calls:**
- `literal` (2)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 0.3% (4.8ms) | Samples: 0

**Calls:**
- `anonymous` (3)

### `normalizeQuery`
`D:\kimi\kimi-code\packages\kap-server\src\search\searchService.ts:131` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `async search` (1)

**Calls:**
- `tokenize` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:4` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:219` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `_string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` | Self: 0.0% (0us) | Total: 0.6% (8.5ms) | Samples: 0

**Called by:**
- `string` (4)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodString` (7)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:106` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `async medianMs` (1)

**Calls:**
- `async search` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:143` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:27` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:30` | Self: 0.0% (0us) | Total: 7.5% (105.0ms) | Samples: 0

**Calls:**
- `monitorEventLoopDelay` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:39` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `ZP` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:41` | Self: 0.0% (0us) | Total: 0.0% (920us) | Samples: 0

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\schema\index.js:141` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\awsclient.js:19` | Self: 0.0% (0us) | Total: 0.0% (917us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:65` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `_minLength`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:590` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `$ZodCheckMinLength` (1)

### `$ZodCheckMinLength`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `_minLength` (1)

**Calls:**
- `init` (1)

### `literal`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:824` | Self: 0.0% (0us) | Total: 0.6% (9.5ms) | Samples: 0

**Called by:**
- `(module)` (3)
- `(module)` (2)

**Calls:**
- `ZodLiteral` (3)
- `ZodLiteral` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:9` | Self: 0.0% (0us) | Total: 0.0% (867us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:56` | Self: 0.0% (0us) | Total: 0.0% (897us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\btw\btwService.ts:20` | Self: 0.0% (0us) | Total: 0.3% (4.5ms) | Samples: 0

**Calls:**
- `ie` (1)

### `Worker`
`[native code]` | Self: 0.0% (0us) | Total: 1.4% (20.8ms) | Samples: 0

**Called by:**
- `async doSpawn` (1)

**Calls:**
- `get` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\index.js:3` | Self: 0.0% (0us) | Total: 1.1% (16.3ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\resolve.js:6` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodEnum`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `_enum` (2)

**Calls:**
- `init` (2)

### `parseEvents`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2570` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `loadDocuments` (2)

**Calls:**
- `readDocument` (1)
- `readDocument` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:24` | Self: 0.0% (0us) | Total: 0.0% (895us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:19` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:72` | Self: 0.0% (0us) | Total: 4.3% (60.3ms) | Samples: 0

**Called by:**
- `async writeWire` (2)

**Calls:**
- `join` (2)

### `loadDocuments`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2591` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `load` (2)

**Calls:**
- `parseEvents` (2)

### `record`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:684` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodRecord` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:5` | Self: 0.0% (0us) | Total: 0.6% (8.4ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:10` | Self: 0.0% (0us) | Total: 0.0% (837us) | Samples: 0

**Calls:**
- `bound require` (1)

### `bound writeFile`
`[native code]` | Self: 0.0% (0us) | Total: 2.3% (32.3ms) | Samples: 0

**Called by:**
- `async writeFile` (2)

**Calls:**
- `writeFile` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\index.js:3` | Self: 0.0% (0us) | Total: 2.1% (29.6ms) | Samples: 0

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` | Self: 0.0% (0us) | Total: 0.2% (3.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\config\index.js:6` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:18` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:8` | Self: 0.0% (0us) | Total: 2.0% (29.0ms) | Samples: 0

**Calls:**
- `bound require` (13)

### `_catch`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:986` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodCatch` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft2020.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\browser\crypto.js:21` | Self: 0.0% (0us) | Total: 0.0% (889us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `readDocument`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2525` | Self: 0.0% (0us) | Total: 0.0% (985us) | Samples: 0

**Called by:**
- `parseEvents` (1)

**Calls:**
- `parseNode` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.3% (5.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (5)

**Calls:**
- `(anonymous)` (5)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\sub-skill.ts:33` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `makeBuiltin` (1)

### `internal:streams/readable`
`internal:streams/readable:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:3` | Self: 0.0% (0us) | Total: 0.1% (2.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `SemVer`
`D:\kimi\kimi-code\node_modules\semver\classes\semver.js:82` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `parse` (1)

**Calls:**
- `map` (1)

### `eQ`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:41` | Self: 0.0% (0us) | Total: 0.0% (920us) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `rm` (1)

### `rm`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:41` | Self: 0.0% (0us) | Total: 0.0% (920us) | Samples: 0

**Called by:**
- `eQ` (1)

**Calls:**
- `toString` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:373` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `_int` (2)

### `xt`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `wre` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\stringify.js:15` | Self: 0.0% (0us) | Total: 0.5% (7.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:5` | Self: 0.0% (0us) | Total: 0.2% (3.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:3` | Self: 0.0% (0us) | Total: 0.0% (1.3ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:4` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\baseexternalclient.js:20` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\body.js:16` | Self: 0.0% (0us) | Total: 0.0% (932us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:30` | Self: 0.0% (0us) | Total: 0.2% (3.6ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `deprecate`
`internal:util/deprecate:33` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `node:_http_outgoing` (1)

**Calls:**
- `defineProperty` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:2065` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1035` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `literal` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:194` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `node:http2`
`node:http2:2` | Self: 0.0% (0us) | Total: 0.0% (873us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:536` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_minLength` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\core.js:22` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\fast-uri\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\fd-slicer.js:8` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\oauth\src\managed-userinfo.ts:24` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `clone` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:61` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `optional` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:137` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `repeat` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\superAgent\configSection.ts:129` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` | Self: 0.0% (0us) | Total: 0.2% (3.0ms) | Samples: 0

**Calls:**
- `copyDataProperties` (3)

### `node:_http_client`
`node:_http_client:10` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `anonymous` (2)

### `bound require`
`[native code]` | Self: 0.0% (0us) | Total: 46.4% (647.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (15)
- `(anonymous)` (13)
- `(anonymous)` (12)
- `(anonymous)` (12)
- `(anonymous)` (11)
- `(anonymous)` (10)
- `(anonymous)` (8)
- `(anonymous)` (8)
- `(anonymous)` (8)
- `(anonymous)` (7)
- `(anonymous)` (6)
- `(anonymous)` (5)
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
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (3)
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
- `require` (340)
- `anonymous` (7)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:59` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:11` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws-sdk\util-format-url\dist-cjs\index.js:1` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:10` | Self: 0.0% (0us) | Total: 0.0% (926us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js:15` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:309` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `_string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (901us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:8` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-agent.js:5` | Self: 0.0% (0us) | Total: 0.0% (860us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async writeCorpus`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:133` | Self: 0.0% (0us) | Total: 6.1% (85.1ms) | Samples: 0

**Calls:**
- `stringify` (1)
- `assistantLine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:884` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:849` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Calls:**
- `filter` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:907` | Self: 0.0% (0us) | Total: 8.0% (112.3ms) | Samples: 0

**Calls:**
- `Schema` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:20` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\index.js:5` | Self: 0.0% (0us) | Total: 0.0% (970us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:551` | Self: 0.0% (0us) | Total: 0.6% (8.5ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\balanced-pool.js:6` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `_int`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:319` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `ZodNumberFormat` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\retry-agent.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodObject`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `R` (1)

**Calls:**
- `l` (1)

### `union`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:608` | Self: 0.0% (0us) | Total: 0.0% (973us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodUnion` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:6` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h2.js:68` | Self: 0.0% (0us) | Total: 0.2% (3.6ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:4` | Self: 0.0% (0us) | Total: 0.8% (12.0ms) | Samples: 0

**Calls:**
- `bound require` (8)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:58` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `optional` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:24` | Self: 0.0% (0us) | Total: 0.0% (860us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2234` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `node:events`
`node:events:10` | Self: 0.0% (0us) | Total: 0.2% (3.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws-sdk\credential-providers\dist-cjs\index.js:2` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:27` | Self: 0.0% (0us) | Total: 0.0% (838us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\index.js:31` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `toInputJsonSchema`
`D:\kimi\kimi-code\packages\agent-core-v2\src\tool\input-schema.ts:4` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `toJSONSchema` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:20` | Self: 0.0% (0us) | Total: 0.3% (4.5ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:561` | Self: 0.0% (0us) | Total: 0.0% (960us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_never` (1)

### `ZodCatch`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Called by:**
- `_catch` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\next.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:45` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `literal`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:826` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `isArray` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:32` | Self: 0.0% (0us) | Total: 0.3% (4.2ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `clone` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts:95` | Self: 0.0% (0us) | Total: 0.0% (852us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:602` | Self: 0.0% (0us) | Total: 0.0% (973us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\finding\finding.ts:8` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `_enum` (1)

### `objectProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:287` | Self: 0.0% (0us) | Total: 0.3% (4.4ms) | Samples: 0

**Called by:**
- `process` (2)

**Calls:**
- `process` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\index.js:17` | Self: 0.0% (0us) | Total: 2.6% (36.8ms) | Samples: 0

**Calls:**
- `bound require` (8)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:19` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:365` | Self: 0.0% (0us) | Total: 0.2% (3.2ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:5` | Self: 0.0% (0us) | Total: 0.5% (8.0ms) | Samples: 0

**Calls:**
- `bound require` (6)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:8` | Self: 0.0% (0us) | Total: 0.7% (10.4ms) | Samples: 0

**Called by:**
- `anonymous` (10)

**Calls:**
- `bound require` (10)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:960` | Self: 0.0% (0us) | Total: 0.0% (973us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `defineLazy` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:55` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `_enum`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:788` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodEnum` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:4` | Self: 0.0% (0us) | Total: 3.6% (50.9ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\permessage-deflate.js:7` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\index.js:3` | Self: 0.0% (0us) | Total: 1.0% (15.0ms) | Samples: 0

**Calls:**
- `bound require` (3)

### `registerAgentToolService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\toolRegistry\toolContribution.ts:40` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `registerScopedService` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:204` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `literal` (1)

### `insert`
`D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:135` | Self: 0.0% (0us) | Total: 0.0% (975us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `TstNode` (1)

### `flattenMessages`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:26` | Self: 0.0% (0us) | Total: 0.1% (2.2ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `flattenMessages` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\facade.ts:253` | Self: 0.0% (0us) | Total: 0.0% (929us) | Samples: 0

**Calls:**
- `createDefaultInteractionFacade` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\auth.js:203` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\headers.js:11` | Self: 0.0% (0us) | Total: 0.1% (2.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:23` | Self: 0.0% (0us) | Total: 0.1% (2.3ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:6` | Self: 0.0% (0us) | Total: 0.0% (974us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:22` | Self: 0.0% (0us) | Total: 0.1% (2.7ms) | Samples: 0

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\request.js:1060` | Self: 0.0% (0us) | Total: 0.0% (958us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `Comparator`
`D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:25` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `parse` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:730` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Calls:**
- `record` (1)

### `async writeCorpus`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:127` | Self: 0.0% (0us) | Total: 7.2% (101.7ms) | Samples: 0

**Calls:**
- `stringify` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:18` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:430` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\index.js:30` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `ZodCustom`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `_refine` (1)

**Calls:**
- `init` (1)

### `R`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodObject` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` | Self: 0.0% (0us) | Total: 0.2% (3.6ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:14` | Self: 0.0% (0us) | Total: 0.0% (958us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `registerScopedService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:65` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `registerAgentToolService` (1)

**Calls:**
- `findIndex` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:810` | Self: 0.0% (0us) | Total: 0.1% (2.5ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\scan.js:3` | Self: 0.0% (0us) | Total: 0.0% (935us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1821` | Self: 0.0% (0us) | Total: 0.5% (7.0ms) | Samples: 0

**Calls:**
- `literal` (3)

### `map`
`[native code]` | Self: 0.0% (0us) | Total: 0.7% (9.8ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `_enum` (1)
- `SemVer` (1)

**Calls:**
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `eQ` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:10` | Self: 0.0% (0us) | Total: 0.0% (954us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1455` | Self: 0.0% (0us) | Total: 0.3% (4.2ms) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `Address6` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\picomatch.js:3` | Self: 0.0% (0us) | Total: 0.0% (935us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `patch`
`D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:104` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `patch` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\glob\glob.ts:11` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Calls:**
- `clone` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getToken.js:17` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:13` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\googleToken.js:18` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:7` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:15` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:18` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `node:readline`
`node:readline:11` | Self: 0.0% (0us) | Total: 0.0% (993us) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getToken.js:8` | Self: 0.0% (0us) | Total: 0.8% (12.5ms) | Samples: 0

**Called by:**
- `anonymous` (12)

**Calls:**
- `bound require` (12)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async doSpawn`
`D:\kimi\kimi-code\packages\kap-server\src\search\worker\host.ts:372` | Self: 0.0% (0us) | Total: 1.4% (20.8ms) | Samples: 0

**Calls:**
- `Worker` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\endpoints\index.js:1` | Self: 0.0% (0us) | Total: 0.2% (3.1ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(module)`
`D:\kimi\kimi-code\packages\transcript\src\contract\schema.ts:251` | Self: 0.0% (0us) | Total: 0.2% (3.0ms) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:2` | Self: 0.0% (0us) | Total: 0.4% (5.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1468` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:9` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:17` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:20` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:1` | Self: 0.0% (0us) | Total: 0.6% (8.4ms) | Samples: 0

**Called by:**
- `anonymous` (8)

**Calls:**
- `bound require` (8)

### `internal:readline/emitKeypressEvents`
`internal:readline/emitKeypressEvents:2` | Self: 0.0% (0us) | Total: 0.0% (993us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:12` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodUnknown`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `pA` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:27` | Self: 0.0% (0us) | Total: 0.2% (3.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2981` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:19` | Self: 0.0% (0us) | Total: 0.5% (6.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `monitorEventLoopDelay`
`node:perf_hooks:222` | Self: 0.0% (0us) | Total: 7.5% (105.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Calls:**
- `Er` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2580` | Self: 0.0% (0us) | Total: 0.0% (840us) | Samples: 0

**Calls:**
- `string` (1)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:21` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `staticIndex` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:1080` | Self: 0.0% (0us) | Total: 0.0% (895us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `reduce` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:22` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:126` | Self: 0.0% (0us) | Total: 0.2% (3.1ms) | Samples: 0

**Calls:**
- `(anonymous)` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\cache\cachestorage.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `_enum`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:787` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\BedrockTokenGenerator.js:8` | Self: 0.0% (0us) | Total: 0.8% (12.5ms) | Samples: 0

**Called by:**
- `anonymous` (12)

**Calls:**
- `bound require` (12)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:11` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `internal:errors`
`internal:errors:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\plugin\manifest.ts:13` | Self: 0.0% (0us) | Total: 0.0% (959us) | Samples: 0

**Calls:**
- `union` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\boolSchema.js:4` | Self: 0.0% (0us) | Total: 0.2% (3.4ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(module)`
`D:\kimi\kimi-code\packages\kap-server\test\search\search.bench.ts:45` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Calls:**
- `async medianMs` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h1.js:57` | Self: 0.0% (0us) | Total: 0.0% (942us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:96` | Self: 0.0% (0us) | Total: 0.1% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `patch` (1)

### `transform`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:877` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `ZodTransform` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:451` | Self: 0.0% (0us) | Total: 1.9% (27.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async medianMs`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:110` | Self: 0.0% (0us) | Total: 0.1% (1.6ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `async medianMs` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:17` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `getOwnPropertyDescriptor` (1)

### `_refine`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:948` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `ZodCustom` (1)

### `ZodUnion`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.0% (973us) | Samples: 0

**Called by:**
- `union` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:24` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:176` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1058` | Self: 0.0% (0us) | Total: 0.1% (1.5ms) | Samples: 0

**Calls:**
- `_catch` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\smart-buffer\build\smartbuffer.js:3` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\core.js:4` | Self: 0.0% (0us) | Total: 0.4% (6.0ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `ZodRecord`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Called by:**
- `record` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 0.3% (4.8ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `anonymous` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:40` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\classes\range.js:220` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:54` | Self: 0.0% (0us) | Total: 0.0% (947us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\client\index.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:396` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\refs\json-schema-2020-12\index.js:4` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1524` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `RegExp` (2)

### `parseFrontmatter`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\text\frontmatter.ts:38` | Self: 0.0% (0us) | Total: 0.2% (2.9ms) | Samples: 0

**Called by:**
- `parseSkillText` (2)

**Calls:**
- `load` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:17` | Self: 0.0% (0us) | Total: 0.6% (8.4ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `internal:streams/destroy`
`internal:streams/destroy:2` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:3` | Self: 0.0% (0us) | Total: 0.8% (11.6ms) | Samples: 0

**Calls:**
- `bound require` (11)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js:154` | Self: 0.0% (0us) | Total: 0.0% (975us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `insert` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\llhttp\constants.js:4` | Self: 0.0% (0us) | Total: 0.0% (942us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\utils.js:9` | Self: 0.0% (0us) | Total: 0.0% (935us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:747` | Self: 0.0% (0us) | Total: 0.1% (2.1ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:25` | Self: 0.0% (0us) | Total: 0.0% (925us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:453` | Self: 0.0% (0us) | Total: 0.0% (969us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\2020.js:7` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\kosongConfig\configSection.ts:40` | Self: 0.0% (0us) | Total: 0.0% (969us) | Samples: 0

**Calls:**
- `_enum` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:18` | Self: 0.0% (0us) | Total: 0.0% (1.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\git.ts:64` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `node:_http_agent`
`node:_http_agent:8` | Self: 0.0% (0us) | Total: 1.3% (18.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `TA`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.0% (875us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodCustom` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstateInspection.ts:72` | Self: 0.0% (0us) | Total: 0.0% (1.0ms) | Samples: 0

**Calls:**
- `createXstateInspectionCollector` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\semver\classes\comparator.js:53` | Self: 0.0% (0us) | Total: 0.0% (1.1ms) | Samples: 0

**Called by:**
- `Comparator` (1)

**Calls:**
- `SemVer` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` | Self: 0.0% (0us) | Total: 0.4% (5.9ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\eventsource\eventsource.js:6` | Self: 0.0% (0us) | Total: 0.1% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\refs\json-schema-2019-09\index.js:7` | Self: 0.0% (0us) | Total: 0.0% (837us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:195` | Self: 0.0% (0us) | Total: 0.1% (2.4ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:12` | Self: 0.0% (0us) | Total: 0.1% (2.0ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1454` | Self: 0.0% (0us) | Total: 0.3% (4.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `map` (1)

### `Address6`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:161` | Self: 0.0% (0us) | Total: 0.3% (5.5ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `parse` (1)
- `parse` (1)

### `async writeWire`
`D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts:76` | Self: 0.0% (0us) | Total: 10.1% (142.2ms) | Samples: 0

**Called by:**
- `async writeCorpus` (4)

**Calls:**
- `async writeWire` (2)
- `async writeWire` (2)

### `get inspect`
`node:util:482` | Self: 0.0% (0us) | Total: 0.1% (1.8ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)

**Calls:**
- `lazyInspectModule` (2)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 71.8% | 1.00s | `[native code]` |
| 8.2% | 115.3ms | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 7.5% | 105.0ms | `internal:perf_hooks/monitorEventLoopDelay` |
| 2.9% | 41.3ms | `D:\kimi\kimi-code\packages\kap-server\test\search\benchSupport.ts` |
| 2.1% | 30.3ms | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 1.0% | 14.8ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` |
| 0.9% | 13.2ms | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.8% | 12.3ms | `node:fs/promises` |
| 0.5% | 7.4ms | `D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\stringify.js` |
| 0.4% | 5.5ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.3% | 5.5ms | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.3% | 4.5ms | `bun:wrap` |
| 0.3% | 4.3ms | `D:\kimi\kimi-code\packages\core\src\llm\protocol\protocol.ts` |
| 0.2% | 4.1ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\progressTrack\progressTracker.ts` |
| 0.2% | 3.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\agent\injection\swarmInjection.ts` |
| 0.1% | 1.9ms | `D:\kimi\kimi-code\node_modules\graceful-fs\polyfills.js` |
| 0.1% | 1.8ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.1% | 1.7ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts` |
| 0.1% | 1.6ms | `D:\kimi\kimi-code\packages\minidb\src\text-index\tokenize.ts` |
| 0.0% | 1.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\grep\grep.ts` |
| 0.0% | 1.1ms | `D:\kimi\kimi-code\node_modules\semver\classes\semver.js` |
| 0.0% | 1.0ms | `D:\kimi\kimi-code\node_modules\semver\internal\re.js` |
| 0.0% | 1.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\llm-kimi\trait.ts` |
| 0.0% | 1.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\hostFolderBrowser\hostFolderBrowserService.ts` |
| 0.0% | 1.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\xstateInspection.ts` |
| 0.0% | 1.0ms | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\multipleOf.js` |
| 0.0% | 988us | `node:perf_hooks` |
| 0.0% | 975us | `D:\kimi\kimi-code\node_modules\undici\lib\core\tree.js` |
| 0.0% | 974us | `D:\kimi\kimi-code\node_modules\fast-sha256\sha256.js` |
| 0.0% | 967us | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js` |
| 0.0% | 958us | `D:\kimi\kimi-code\node_modules\undici\lib\web\webidl\index.js` |
| 0.0% | 929us | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\interaction\machine.ts` |
| 0.0% | 913us | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 0.0% | 901us | `D:\kimi\kimi-code\node_modules\@google\genai\dist\node\index.mjs` |
| 0.0% | 882us | `D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js` |
| 0.0% | 873us | `node:tls` |
| 0.0% | 852us | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextEvents.ts` |
| 0.0% | 846us | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\protocol.js` |
