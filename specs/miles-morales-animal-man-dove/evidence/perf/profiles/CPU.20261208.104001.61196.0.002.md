# CPU Profile

| Duration | Samples | Interval | Functions |
|----------|---------|----------|----------|
| 749.5ms | 271 | 1.0ms | 601 |

**Top 10:** `anonymous` 50.1%, `for` 13.8%, `set` 3.3%, `(anonymous)` 1.9%, `(anonymous)` 1.7%, `Date` 1.4%, `makeSafeRegex` 1.2%, `(anonymous)` 1.0%, `(anonymous)` 0.9%, `RegExp` 0.9%

## Hot Functions (Self Time)

| Self% | Self | Total% | Total | Function | Location |
|------:|-----:|-------:|------:|----------|----------|
| 50.1% | 375.5ms | 100.0% | 929.2ms | `anonymous` | `[native code]` |
| 13.8% | 103.7ms | 13.8% | 103.7ms | `for` | `[native code]` |
| 3.3% | 24.9ms | 3.3% | 24.9ms | `set` | `[native code]` |
| 1.9% | 14.2ms | 2.3% | 17.3ms | `(anonymous)` | `[native code]` |
| 1.7% | 13.4ms | 1.7% | 13.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js` |
| 1.4% | 10.9ms | 1.4% | 10.9ms | `Date` | `[native code]` |
| 1.2% | 8.9ms | 1.2% | 8.9ms | `makeSafeRegex` | `D:\kimi\kimi-code\node_modules\semver\internal\re.js` |
| 1.0% | 8.0ms | 1.0% | 8.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:71` |
| 0.9% | 7.2ms | 0.9% | 7.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:79` |
| 0.9% | 6.8ms | 0.9% | 6.8ms | `RegExp` | `[native code]` |
| 0.8% | 6.1ms | 0.8% | 6.1ms | `(anonymous)` | `node:child_process` |
| 0.7% | 5.7ms | 0.7% | 5.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.6% | 4.7ms | 0.6% | 4.7ms | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` |
| 0.6% | 4.6ms | 0.6% | 4.6ms | `debuglog` | `node:util` |
| 0.5% | 3.9ms | 18.6% | 139.4ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 0.5% | 3.9ms | 0.5% | 3.9ms | `::bunternal::` | `internal:validators` |
| 0.5% | 3.9ms | 0.5% | 3.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:364` |
| 0.4% | 3.2ms | 0.4% | 3.2ms | `(module)` | `D:\kimi\kimi-code\packages\pi-tui\src\tui-main-screen.ts:135` |
| 0.4% | 3.1ms | 0.4% | 3.1ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` |
| 0.4% | 3.1ms | 0.4% | 3.1ms | `mapIterationNext` | `[native code]` |
| 0.4% | 3.0ms | 0.4% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:2064` |
| 0.4% | 3.0ms | 0.5% | 4.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:54` |
| 0.3% | 2.9ms | 97.2% | 728.6ms | `require` | `[native code]` |
| 0.3% | 2.8ms | 0.3% | 2.8ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` |
| 0.3% | 2.8ms | 0.3% | 2.8ms | `copyDataProperties` | `[native code]` |
| 0.3% | 2.7ms | 0.3% | 2.7ms | `getOwnPropertyDescriptors` | `[native code]` |
| 0.3% | 2.4ms | 0.6% | 4.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:28` |
| 0.3% | 2.4ms | 0.3% | 2.4ms | `parseString` | `D:\kimi\kimi-code\node_modules\smol-toml\dist\primitive.js` |
| 0.3% | 2.4ms | 1.0% | 7.8ms | `_number` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` |
| 0.3% | 2.3ms | 1.1% | 8.9ms | `l` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.3% | 2.3ms | 0.3% | 2.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.3% | 2.2ms | 0.3% | 2.2ms | `push` | `[native code]` |
| 0.2% | 2.1ms | 0.2% | 2.1ms | `flagMap` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts` |
| 0.2% | 2.1ms | 0.2% | 2.1ms | `Set` | `[native code]` |
| 0.2% | 2.1ms | 0.2% | 2.1ms | `partial` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.2% | 2.1ms | 0.4% | 3.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` |
| 0.2% | 2.0ms | 0.2% | 2.0ms | `replace` | `[native code]` |
| 0.2% | 1.9ms | 0.2% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:43` |
| 0.2% | 1.9ms | 0.2% | 1.9ms | `internal:util/inspect` | `internal:util/inspect:9` |
| 0.2% | 1.9ms | 0.2% | 1.9ms | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:46` |
| 0.2% | 1.8ms | 0.2% | 1.8ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\protocol\store.ts:377` |
| 0.2% | 1.7ms | 0.2% | 1.7ms | `Function` | `[native code]` |
| 0.2% | 1.6ms | 0.2% | 1.6ms | `parseKey` | `D:\kimi\kimi-code\node_modules\smol-toml\dist\struct.js:42` |
| 0.2% | 1.6ms | 0.2% | 1.6ms | `(module)` | `D:\kimi\kimi-code\node_modules\openai\lib\AssistantStream.mjs:336` |
| 0.2% | 1.6ms | 0.2% | 1.6ms | `flattenRef` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:291` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `Address6` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:100` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `normalizeVerify` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `fromEntries` | `[native code]` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `(module)` | `D:\kimi\kimi-code\packages\minidb\src\store.ts:119` |
| 0.1% | 1.4ms | 0.1% | 1.4ms | `allowSet` | `D:\kimi\kimi-code\node_modules\fast-uri\lib\schemes.js` |
| 0.1% | 1.4ms | 0.1% | 1.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:16` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `createEnvironmentPath` | `D:\kimi\kimi-code\packages\agent-core-v2\src\environment\environmentDefaults.ts:33` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `ZodArray` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:41` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `AdhocDebugLogger` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `async bootstrap` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `Segmenter` | `[native code]` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:188` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:29` |
| 0.1% | 1.1ms | 0.6% | 4.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `WriteStream` | `internal:fs/streams:198` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `createDecorator` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:95` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `readDoubleQuotedScalar` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `isTransforming` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:366` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:135` |
| 0.1% | 1.1ms | 1.1% | 8.3ms | `clone` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `getOwnPropertyDescriptor` | `[native code]` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `createProgram` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\commands.ts` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `fromBig` | `D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `main` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:184` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `Argument` | `D:\kimi\kimi-code\node_modules\commander\lib\argument.js` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:56` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `get value` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\tool\toolContract.ts:213` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `defineProperty` | `[native code]` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `_gt` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `Promise` | `[native code]` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\i18n\src\locales\zh.ts:7` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `node:_http_server` | `node:_http_server:2` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `cached` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.1% | 996us | 0.1% | 996us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.1% | 992us | 0.1% | 992us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:371` |
| 0.1% | 977us | 0.1% | 977us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\htmlparser2\dist\esm\Tokenizer.js` |
| 0.1% | 971us | 0.1% | 971us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` |
| 0.1% | 969us | 0.1% | 969us | `_refine` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` |
| 0.1% | 964us | 0.1% | 964us | `add` | `D:\kimi\kimi-code\node_modules\zod\v4\core\registries.js:11` |
| 0.1% | 957us | 0.1% | 957us | `EventEmitter` | `node:events:13` |
| 0.1% | 955us | 0.1% | 955us | `$i` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 952us | 0.1% | 952us | `text` | `[native code]` |
| 0.1% | 952us | 0.1% | 952us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\eventsource\eventsource.js:81` |
| 0.1% | 943us | 0.1% | 943us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getCredentials.js` |
| 0.1% | 934us | 0.1% | 934us | `y` | `D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:18` |
| 0.1% | 930us | 0.1% | 930us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\externalHooks\configSection.ts:16` |
| 0.1% | 925us | 0.1% | 925us | `join` | `[native code]` |
| 0.1% | 925us | 0.1% | 925us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:55` |
| 0.1% | 925us | 0.1% | 925us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\protocols\index.js:2529` |
| 0.1% | 921us | 0.1% | 921us | `from` | `[native code]` |
| 0.1% | 919us | 0.1% | 919us | `GYe` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` |
| 0.1% | 910us | 0.1% | 910us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:792` |
| 0.1% | 907us | 0.1% | 907us | `formatTransitions` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` |
| 0.1% | 904us | 0.1% | 904us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\provider-catalog\model\catalog.ts:24` |
| 0.1% | 899us | 0.1% | 899us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:540` |
| 0.1% | 898us | 0.1% | 898us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:107` |
| 0.1% | 893us | 0.1% | 893us | `walkEnvBindings` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts` |
| 0.1% | 879us | 0.5% | 4.2ms | `map` | `[native code]` |
| 0.1% | 875us | 0.1% | 875us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:88` |
| 0.1% | 874us | 0.1% | 874us | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.1% | 873us | 0.1% | 873us | `createRequester` | `D:\kimi\kimi-code\packages\core\src\llm\requester.ts` |
| 0.1% | 867us | 0.1% | 867us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:118` |
| 0.1% | 866us | 0.1% | 866us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js:320` |
| 0.1% | 857us | 0.1% | 857us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\v6\constants.js:11` |
| 0.1% | 845us | 0.2% | 1.8ms | `filter` | `[native code]` |
| 0.1% | 841us | 0.1% | 841us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\gitService.ts:37` |
| 0.1% | 839us | 0.1% | 839us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:152` |
| 0.1% | 838us | 0.1% | 838us | `repeat` | `[native code]` |
| 0.1% | 837us | 0.1% | 837us | `getParamSize` | `D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\param-bytes-for-alg.js` |
| 0.1% | 835us | 0.2% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:75` |

## Call Tree (Total Time)

| Total% | Total | Self% | Self | Function | Location |
|-------:|------:|------:|-----:|----------|----------|
| 100.0% | 929.2ms | 50.1% | 375.5ms | `anonymous` | `[native code]` |
| 100.0% | 858.3ms | 0.0% | 0us | `bound require` | `[native code]` |
| 97.2% | 728.6ms | 0.3% | 2.9ms | `require` | `[native code]` |
| 18.6% | 139.4ms | 0.5% | 3.9ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` |
| 15.1% | 113.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\index.js:2` |
| 13.8% | 103.7ms | 13.8% | 103.7ms | `for` | `[native code]` |
| 13.8% | 103.7ms | 0.0% | 0us | `(module)` | `bun:wrap:1` |
| 9.6% | 72.4ms | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\apps\kimi-code\src\i18n\index.ts:44` |
| 5.4% | 40.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\index.js:17` |
| 4.6% | 35.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:16` |
| 4.6% | 34.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\BedrockTokenGenerator.js:8` |
| 4.6% | 34.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:8` |
| 4.6% | 34.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getToken.js:8` |
| 4.3% | 32.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:8` |
| 3.9% | 29.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:31` |
| 3.3% | 24.9ms | 3.3% | 24.9ms | `set` | `[native code]` |
| 3.2% | 24.1ms | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\apps\kimi-code\src\i18n\index.ts:42` |
| 3.2% | 24.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\apps\kimi-code\src\i18n\index.ts:52` |
| 3.0% | 22.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:3` |
| 2.9% | 22.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:3` |
| 2.3% | 17.3ms | 1.9% | 14.2ms | `(anonymous)` | `[native code]` |
| 2.2% | 16.5ms | 0.0% | 0us | `ZodString` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 2.1% | 16.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:4` |
| 1.9% | 14.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:19` |
| 1.9% | 14.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\index.js:31` |
| 1.7% | 13.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\core.js:4` |
| 1.7% | 13.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:28` |
| 1.7% | 13.4ms | 1.7% | 13.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js` |
| 1.7% | 13.1ms | 0.0% | 0us | `_string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` |
| 1.7% | 13.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:60` |
| 1.6% | 12.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\index.js:3` |
| 1.6% | 12.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\picomatch.js:3` |
| 1.6% | 12.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\picomatch\lib\scan.js:3` |
| 1.6% | 12.1ms | 0.0% | 0us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:159` |
| 1.6% | 12.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h2.js:68` |
| 1.5% | 11.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` |
| 1.4% | 11.1ms | 0.0% | 0us | `optional` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:889` |
| 1.4% | 11.1ms | 0.0% | 0us | `ZodOptional` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 1.4% | 11.1ms | 0.0% | 0us | `async (anonymous)` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:133` |
| 1.4% | 10.9ms | 1.4% | 10.9ms | `Date` | `[native code]` |
| 1.4% | 10.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yazl\index.js:695` |
| 1.3% | 10.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\backend\configSection.ts:33` |
| 1.2% | 9.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:126` |
| 1.2% | 9.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` |
| 1.2% | 9.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:58` |
| 1.2% | 9.1ms | 0.0% | 0us | `_array` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:707` |
| 1.2% | 9.0ms | 0.0% | 0us | `node:http2` | `node:http2:2` |
| 1.2% | 9.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:6` |
| 1.2% | 8.9ms | 1.2% | 8.9ms | `makeSafeRegex` | `D:\kimi\kimi-code\node_modules\semver\internal\re.js` |
| 1.2% | 8.9ms | 0.0% | 0us | `createToken` | `D:\kimi\kimi-code\node_modules\semver\internal\re.js:43` |
| 1.2% | 8.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\internal\re.js:59` |
| 1.2% | 8.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:4` |
| 1.1% | 8.9ms | 0.3% | 2.3ms | `l` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 1.1% | 8.8ms | 0.0% | 0us | `ZodArray` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 1.1% | 8.5ms | 0.0% | 0us | `internal:streams/duplex` | `internal:streams/duplex:2` |
| 1.1% | 8.5ms | 0.0% | 0us | `node:net` | `node:net:2` |
| 1.1% | 8.3ms | 0.0% | 0us | `async bootstrap` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:436` |
| 1.1% | 8.3ms | 0.1% | 1.1ms | `clone` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` |
| 1.1% | 8.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` |
| 1.1% | 8.2ms | 0.0% | 0us | `array` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:543` |
| 1.0% | 8.1ms | 0.0% | 0us | `internal:streams/transform` | `internal:streams/transform:23` |
| 1.0% | 8.1ms | 0.0% | 0us | `node:crypto` | `node:crypto:2` |
| 1.0% | 8.1ms | 0.0% | 0us | `internal:streams/lazy_transform` | `internal:streams/lazy_transform:2` |
| 1.0% | 8.0ms | 1.0% | 8.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:71` |
| 1.0% | 7.8ms | 0.3% | 2.4ms | `_number` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` |
| 0.9% | 7.2ms | 0.9% | 7.2ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:79` |
| 0.9% | 7.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:22` |
| 0.9% | 7.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:533` |
| 0.9% | 6.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\index.js:19` |
| 0.9% | 6.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:12` |
| 0.9% | 6.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\mcpConfig\configSection.ts:20` |
| 0.9% | 6.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:884` |
| 0.9% | 6.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:5` |
| 0.9% | 6.8ms | 0.9% | 6.8ms | `RegExp` | `[native code]` |
| 0.8% | 6.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:1` |
| 0.8% | 6.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\index.js:3` |
| 0.8% | 6.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:204` |
| 0.8% | 6.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:122` |
| 0.8% | 6.2ms | 0.0% | 0us | `internal:streams/legacy` | `internal:streams/legacy:2` |
| 0.8% | 6.1ms | 0.0% | 0us | `(anonymous)` | `node:child_process:915` |
| 0.8% | 6.1ms | 0.8% | 6.1ms | `(anonymous)` | `node:child_process` |
| 0.8% | 6.1ms | 0.0% | 0us | `node:child_process` | `node:child_process:532` |
| 0.8% | 6.1ms | 0.0% | 0us | `node:tls` | `node:tls:811` |
| 0.7% | 5.8ms | 0.0% | 0us | `ZodObject` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.7% | 5.8ms | 0.0% | 0us | `node:url` | `node:url:2` |
| 0.7% | 5.7ms | 0.7% | 5.7ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 0.7% | 5.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:17` |
| 0.7% | 5.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:7` |
| 0.7% | 5.4ms | 0.0% | 0us | `ZodNumber` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.7% | 5.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:20` |
| 0.6% | 5.1ms | 0.0% | 0us | `node:http` | `node:http:2` |
| 0.6% | 5.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` |
| 0.6% | 4.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:551` |
| 0.6% | 4.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` |
| 0.6% | 4.7ms | 0.6% | 4.7ms | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` |
| 0.6% | 4.7ms | 0.3% | 2.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:28` |
| 0.6% | 4.7ms | 0.1% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.6% | 4.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:33` |
| 0.6% | 4.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:34` |
| 0.6% | 4.6ms | 0.6% | 4.6ms | `debuglog` | `node:util` |
| 0.6% | 4.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:4` |
| 0.6% | 4.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\parse.js:6` |
| 0.6% | 4.5ms | 0.0% | 0us | `validateConfigTomlV2` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:105` |
| 0.5% | 4.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\endpoints\index.js:1` |
| 0.5% | 4.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:5` |
| 0.5% | 4.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:32` |
| 0.5% | 4.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:883` |
| 0.5% | 4.2ms | 0.1% | 879us | `map` | `[native code]` |
| 0.5% | 4.1ms | 0.0% | 0us | `node:readline/promises` | `node:readline/promises:2` |
| 0.5% | 4.1ms | 0.0% | 0us | `validateConfigTomlV2` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:86` |
| 0.5% | 4.0ms | 0.4% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:54` |
| 0.5% | 3.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:2` |
| 0.5% | 3.9ms | 0.0% | 0us | `Zy` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.5% | 3.9ms | 0.5% | 3.9ms | `::bunternal::` | `internal:validators` |
| 0.5% | 3.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` |
| 0.5% | 3.9ms | 0.0% | 0us | `realpathSync` | `node:fs:353` |
| 0.5% | 3.9ms | 0.5% | 3.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:364` |
| 0.5% | 3.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\turnEvents.ts:202` |
| 0.5% | 3.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:3` |
| 0.5% | 3.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\headers.js:11` |
| 0.5% | 3.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:747` |
| 0.5% | 3.7ms | 0.0% | 0us | `_enum` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:788` |
| 0.5% | 3.7ms | 0.0% | 0us | `ZodEnum` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.5% | 3.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1524` |
| 0.4% | 3.6ms | 0.0% | 0us | `toInputJsonSchema` | `D:\kimi\kimi-code\packages\agent-core-v2\src\tool\input-schema.ts:4` |
| 0.4% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:29` |
| 0.4% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:921` |
| 0.4% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:28` |
| 0.4% | 3.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:22` |
| 0.4% | 3.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:126` |
| 0.4% | 3.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:127` |
| 0.4% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.4% | 3.2ms | 0.2% | 2.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` |
| 0.4% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:17` |
| 0.4% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\googleToken.js:18` |
| 0.4% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:27` |
| 0.4% | 3.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1610` |
| 0.4% | 3.2ms | 0.4% | 3.2ms | `(module)` | `D:\kimi\kimi-code\packages\pi-tui\src\tui-main-screen.ts:135` |
| 0.4% | 3.1ms | 0.4% | 3.1ms | `init` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` |
| 0.4% | 3.1ms | 0.4% | 3.1ms | `mapIterationNext` | `[native code]` |
| 0.4% | 3.1ms | 0.0% | 0us | `_parseCommand` | `D:\kimi\kimi-code\node_modules\commander\lib\command.js:1535` |
| 0.4% | 3.1ms | 0.0% | 0us | `DualOptions` | `D:\kimi\kimi-code\node_modules\commander\lib\option.js:270` |
| 0.4% | 3.1ms | 0.0% | 0us | `parse` | `D:\kimi\kimi-code\node_modules\commander\lib\command.js:1075` |
| 0.4% | 3.1ms | 0.0% | 0us | `forEach` | `[native code]` |
| 0.4% | 3.1ms | 0.0% | 0us | `_parseOptionsImplied` | `D:\kimi\kimi-code\node_modules\commander\lib\command.js:1957` |
| 0.4% | 3.0ms | 0.0% | 0us | `_custom` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:937` |
| 0.4% | 3.0ms | 0.4% | 3.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:2064` |
| 0.4% | 3.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1091` |
| 0.4% | 3.0ms | 0.0% | 0us | `ZodCustom` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.4% | 3.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextOps.ts:82` |
| 0.4% | 3.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:5` |
| 0.4% | 3.0ms | 0.0% | 0us | `object` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:581` |
| 0.3% | 2.9ms | 0.0% | 0us | `process` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:60` |
| 0.3% | 2.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:30` |
| 0.3% | 2.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:195` |
| 0.3% | 2.8ms | 0.3% | 2.8ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` |
| 0.3% | 2.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:59` |
| 0.3% | 2.8ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` |
| 0.3% | 2.8ms | 0.3% | 2.8ms | `copyDataProperties` | `[native code]` |
| 0.3% | 2.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:4` |
| 0.3% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:55` |
| 0.3% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1398` |
| 0.3% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:219` |
| 0.3% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:922` |
| 0.3% | 2.7ms | 0.3% | 2.7ms | `getOwnPropertyDescriptors` | `[native code]` |
| 0.3% | 2.7ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\authLegacy\authLegacy.ts:14` |
| 0.3% | 2.7ms | 0.0% | 0us | `mergeDefs` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:103` |
| 0.3% | 2.7ms | 0.0% | 0us | `generateFastpass` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:896` |
| 0.3% | 2.7ms | 0.0% | 0us | `compile` | `D:\kimi\kimi-code\node_modules\zod\v4\core\doc.js:33` |
| 0.3% | 2.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:116` |
| 0.3% | 2.7ms | 0.0% | 0us | `ZodRecord` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.3% | 2.7ms | 0.0% | 0us | `record` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:684` |
| 0.3% | 2.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\core.js:22` |
| 0.3% | 2.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\runtime\uri.js:3` |
| 0.3% | 2.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\check-kimi-code-docs.ts:8` |
| 0.3% | 2.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:18` |
| 0.3% | 2.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:4` |
| 0.3% | 2.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\boolSchema.js:4` |
| 0.3% | 2.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\config\index.js:6` |
| 0.3% | 2.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\llm-adapter\model\catalog.ts:71` |
| 0.3% | 2.4ms | 0.0% | 0us | `ZodDefault` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.3% | 2.4ms | 0.0% | 0us | `_default` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:930` |
| 0.3% | 2.4ms | 0.0% | 0us | `parse` | `D:\kimi\kimi-code\node_modules\smol-toml\dist\parse.js:153` |
| 0.3% | 2.4ms | 0.3% | 2.4ms | `parseString` | `D:\kimi\kimi-code\node_modules\smol-toml\dist\primitive.js` |
| 0.3% | 2.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\grep\grep.ts:95` |
| 0.3% | 2.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:3` |
| 0.3% | 2.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\auth.js:134` |
| 0.3% | 2.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:67` |
| 0.3% | 2.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\index.js:30` |
| 0.3% | 2.3ms | 0.3% | 2.3ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 0.3% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getToken.js:17` |
| 0.3% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:4` |
| 0.3% | 2.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\configSection.ts:18` |
| 0.3% | 2.2ms | 0.3% | 2.2ms | `push` | `[native code]` |
| 0.2% | 2.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:4` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\index.js:3` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleDeclaration.js:147` |
| 0.2% | 2.1ms | 0.0% | 0us | `async bootstrap` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:323` |
| 0.2% | 2.1ms | 0.2% | 2.1ms | `flagMap` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts` |
| 0.2% | 2.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:147` |
| 0.2% | 2.1ms | 0.2% | 2.1ms | `Set` | `[native code]` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getTokenProvider.js:9` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:12` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\commander\index.js:1` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\commander\lib\argument.js:1` |
| 0.2% | 2.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\kosongConfig\configSection.ts:202` |
| 0.2% | 2.1ms | 0.2% | 2.1ms | `partial` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\next.js:5` |
| 0.2% | 2.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:7` |
| 0.2% | 2.0ms | 0.0% | 0us | `toJSONSchema` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:602` |
| 0.2% | 2.0ms | 0.2% | 2.0ms | `replace` | `[native code]` |
| 0.2% | 2.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:65` |
| 0.2% | 2.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1746` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:61` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:7` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\index.js:23` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:6` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv-formats\dist\index.js:4` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv-formats\dist\limit.js:4` |
| 0.2% | 1.9ms | 0.1% | 835us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:75` |
| 0.2% | 1.9ms | 0.2% | 1.9ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:43` |
| 0.2% | 1.9ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\backend\configSection.ts:24` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:762` |
| 0.2% | 1.9ms | 0.0% | 0us | `get inspect` | `node:util:482` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\pending-interceptors-formatter.js:4` |
| 0.2% | 1.9ms | 0.0% | 0us | `lazyInspectModule` | `node:util:17` |
| 0.2% | 1.9ms | 0.2% | 1.9ms | `internal:util/inspect` | `internal:util/inspect:9` |
| 0.2% | 1.9ms | 0.2% | 1.9ms | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:46` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:133` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-agent.js:5` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:24` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\handler\cache-handler.js:11` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:6` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:10` |
| 0.2% | 1.9ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:6` |
| 0.2% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:15` |
| 0.2% | 1.8ms | 0.2% | 1.8ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\protocol\store.ts:377` |
| 0.2% | 1.8ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\superAgent\configSection.ts:106` |
| 0.2% | 1.8ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h1.js:57` |
| 0.2% | 1.8ms | 0.1% | 845us | `filter` | `[native code]` |
| 0.2% | 1.7ms | 0.2% | 1.7ms | `Function` | `[native code]` |
| 0.2% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:4` |
| 0.2% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\computeclient.js:19` |
| 0.2% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:24` |
| 0.2% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:20` |
| 0.2% | 1.7ms | 0.0% | 0us | `createMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:87` |
| 0.2% | 1.7ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:797` |
| 0.2% | 1.7ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:10` |
| 0.2% | 1.6ms | 0.0% | 0us | `parse` | `D:\kimi\kimi-code\node_modules\smol-toml\dist\parse.js:148` |
| 0.2% | 1.6ms | 0.2% | 1.6ms | `parseKey` | `D:\kimi\kimi-code\node_modules\smol-toml\dist\struct.js:42` |
| 0.2% | 1.6ms | 0.2% | 1.6ms | `(module)` | `D:\kimi\kimi-code\node_modules\openai\lib\AssistantStream.mjs:336` |
| 0.2% | 1.6ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:72` |
| 0.2% | 1.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:246` |
| 0.2% | 1.6ms | 0.0% | 0us | `finalize` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:296` |
| 0.2% | 1.6ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\tools\agent-swarm\agentSwarmTool.ts:39` |
| 0.2% | 1.6ms | 0.2% | 1.6ms | `flattenRef` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:291` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\client\index.js:7` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:132` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 0.2% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\tools\agent-swarm\agent-swarm.ts:23` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:21` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `Address6` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:100` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1454` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1455` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `normalizeVerify` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts` |
| 0.2% | 1.5ms | 0.0% | 0us | `parseSkillText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:84` |
| 0.2% | 1.5ms | 0.0% | 0us | `normalizeMetadata` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:145` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `fromEntries` | `[native code]` |
| 0.2% | 1.5ms | 0.0% | 0us | `transformTomlData` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\config\toml.ts:49` |
| 0.2% | 1.5ms | 0.0% | 0us | `validateConfigTomlV2` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:95` |
| 0.2% | 1.5ms | 0.0% | 0us | `experimentalFromToml` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\flag\flag.ts:46` |
| 0.2% | 1.5ms | 0.2% | 1.5ms | `(module)` | `D:\kimi\kimi-code\packages\minidb\src\store.ts:119` |
| 0.2% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\read\read.ts:23` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:677` |
| 0.2% | 1.5ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1243` |
| 0.2% | 1.5ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1306` |
| 0.1% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-uri\lib\schemes.js:285` |
| 0.1% | 1.4ms | 0.1% | 1.4ms | `allowSet` | `D:\kimi\kimi-code\node_modules\fast-uri\lib\schemes.js` |
| 0.1% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\fast-uri\index.js:4` |
| 0.1% | 1.4ms | 0.1% | 1.4ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:16` |
| 0.1% | 1.4ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\mirrorAgentRun.ts:62` |
| 0.1% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\mirrorAgentRun.ts:66` |
| 0.1% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\commander\lib\command.js:9` |
| 0.1% | 1.4ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\commander\index.js:2` |
| 0.1% | 1.3ms | 0.0% | 0us | `_boolean` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:369` |
| 0.1% | 1.3ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\managedPolicy\policySchema.ts:21` |
| 0.1% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:415` |
| 0.1% | 1.3ms | 0.0% | 0us | `ZodBoolean` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 1.3ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:497` |
| 0.1% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\environment\environmentDefaults.ts:57` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `createEnvironmentPath` | `D:\kimi\kimi-code\packages\agent-core-v2\src\environment\environmentDefaults.ts:33` |
| 0.1% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1580` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `ZodArray` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:41` |
| 0.1% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:141` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `AdhocDebugLogger` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js` |
| 0.1% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `async bootstrap` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts` |
| 0.1% | 1.2ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\pi-tui\src\utils.ts:4` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `Segmenter` | `[native code]` |
| 0.1% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\dns.js:3` |
| 0.1% | 1.2ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:54` |
| 0.1% | 1.2ms | 0.1% | 1.2ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:188` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:334` |
| 0.1% | 1.1ms | 0.0% | 0us | `ZodUnknown` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:43` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1102` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:29` |
| 0.1% | 1.1ms | 0.0% | 0us | `_unknown` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:446` |
| 0.1% | 1.1ms | 0.0% | 0us | `unknown` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:499` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:10` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `WriteStream` | `internal:fs/streams:198` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\web\legacy-kill.ts:304` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` |
| 0.1% | 1.1ms | 0.0% | 0us | `bound int` | `[native code]` |
| 0.1% | 1.1ms | 0.0% | 0us | `int` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.1% | 1.1ms | 0.0% | 0us | `ZodNumberFormat` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.1ms | 0.0% | 0us | `lA` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `createDecorator` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:95` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\interface\atomicDocumentStore.ts:21` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\lib\stringify.js:1` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\index.js:1` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:455` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\CSSMediaRule.js:5` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:2` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\prefixItems.js:3` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:4` |
| 0.1% | 1.1ms | 0.0% | 0us | `ZodNumber` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.1ms | 0.0% | 0us | `aA` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:30` |
| 0.1% | 1.1ms | 0.0% | 0us | `parseFrontmatter` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\text\frontmatter.ts:38` |
| 0.1% | 1.1ms | 0.0% | 0us | `loadDocuments` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2591` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `readDoubleQuotedScalar` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 0.1% | 1.1ms | 0.0% | 0us | `readBlockMapping` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2338` |
| 0.1% | 1.1ms | 0.0% | 0us | `readDocument` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2525` |
| 0.1% | 1.1ms | 0.0% | 0us | `load` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2635` |
| 0.1% | 1.1ms | 0.0% | 0us | `parseNode` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2446` |
| 0.1% | 1.1ms | 0.0% | 0us | `parseSkillText` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:66` |
| 0.1% | 1.1ms | 0.0% | 0us | `parseNode` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2436` |
| 0.1% | 1.1ms | 0.0% | 0us | `parseEvents` | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2570` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `isTransforming` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:366` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\spawn\spawnTool.ts:67` |
| 0.1% | 1.1ms | 0.0% | 0us | `process` | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:83` |
| 0.1% | 1.1ms | 0.0% | 0us | `objectProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:287` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\pool.js:11` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:5` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:135` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:116` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\web-search\web-search.ts:60` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1407` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:44` |
| 0.1% | 1.1ms | 0.0% | 0us | `internal:readline/interface` | `internal:readline/interface:36` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `getOwnPropertyDescriptor` | `[native code]` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:56` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:43` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:17` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `createProgram` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\commands.ts` |
| 0.1% | 1.1ms | 0.1% | 1.1ms | `fromBig` | `D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js` |
| 0.1% | 1.1ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@noble\hashes\sha2.js:158` |
| 0.1% | 1.1ms | 0.0% | 0us | `split` | `D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js:17` |
| 0.1% | 1.1ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:17` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-override.ts:21` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `main` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:184` |
| 0.1% | 1.0ms | 0.0% | 0us | `argument` | `D:\kimi\kimi-code\node_modules\commander\lib\command.js:328` |
| 0.1% | 1.0ms | 0.0% | 0us | `registerExportCommand` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\export.ts:109` |
| 0.1% | 1.0ms | 0.0% | 0us | `createArgument` | `D:\kimi\kimi-code\node_modules\commander\lib\command.js:308` |
| 0.1% | 1.0ms | 0.0% | 0us | `createProgram` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\commands.ts:139` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `Argument` | `D:\kimi\kimi-code\node_modules\commander\lib\argument.js` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:56` |
| 0.1% | 1.0ms | 0.0% | 0us | `node:_http_outgoing` | `node:_http_outgoing:2` |
| 0.1% | 1.0ms | 0.0% | 0us | `node:_http_client` | `node:_http_client:10` |
| 0.1% | 1.0ms | 0.0% | 0us | `internal:stream` | `internal:stream:2` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.1% | 1.0ms | 0.0% | 0us | `zt` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `get value` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.0ms | 0.0% | 0us | `ZodObject` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\tool\toolContract.ts:213` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv4.js:28` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:27` |
| 0.1% | 1.0ms | 0.0% | 0us | `aU` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.1% | 1.0ms | 0.0% | 0us | `ZodArray` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.0ms | 0.0% | 0us | `ZodUnknown` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 1.0ms | 0.0% | 0us | `pA` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\oauth\src\managed-kimi-code.ts:329` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\lsp\tools\lsp\lsp.ts:13` |
| 0.1% | 1.0ms | 0.0% | 0us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:89` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:7` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1893` |
| 0.1% | 1.0ms | 0.0% | 0us | `readonly` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1036` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1030` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\helloWorld\helloWorldOps.ts:55` |
| 0.1% | 1.0ms | 0.0% | 0us | `ZodReadonly` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `defineProperty` | `[native code]` |
| 0.1% | 1.0ms | 0.0% | 0us | `$constructor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:55` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:283` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:6` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\classes\semver.js:8` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `_gt` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:375` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\git.ts:22` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:22` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\promise.ts:3` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `Promise` | `[native code]` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1613` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2079` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleSheet.js:4` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:451` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:9` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:13` |
| 0.1% | 1.0ms | 0.0% | 0us | `replace` | `D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:13` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `(module)` | `D:\kimi\kimi-code\packages\i18n\src\locales\zh.ts:7` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `node:_http_server` | `node:_http_server:2` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\oauth\src\managed-usage.ts:85` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:777` |
| 0.1% | 1.0ms | 0.1% | 1.0ms | `cached` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.1% | 1.0ms | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2412` |
| 0.1% | 1.0ms | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:552` |
| 0.1% | 996us | 0.1% | 996us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 0.1% | 996us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\oauth\src\managed-usage.ts:61` |
| 0.1% | 993us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:23` |
| 0.1% | 993us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:6` |
| 0.1% | 993us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\crypto.js:33` |
| 0.1% | 993us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\browser\crypto.js:20` |
| 0.1% | 993us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\balanced-pool.js:15` |
| 0.1% | 992us | 0.1% | 992us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:371` |
| 0.1% | 989us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:10` |
| 0.1% | 989us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\refs\json-schema-2019-09\index.js:4` |
| 0.1% | 986us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:19` |
| 0.1% | 986us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\connection.js:9` |
| 0.1% | 986us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\yauzl\index.js:3` |
| 0.1% | 985us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:979` |
| 0.1% | 985us | 0.0% | 0us | `ZodCatch` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 985us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:5` |
| 0.1% | 985us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\node_modules\retry\index.js:1` |
| 0.1% | 985us | 0.0% | 0us | `_catch` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:986` |
| 0.1% | 985us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:825` |
| 0.1% | 978us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:18` |
| 0.1% | 977us | 0.1% | 977us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\htmlparser2\dist\esm\Tokenizer.js` |
| 0.1% | 977us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\htmlparser2\dist\esm\Tokenizer.js:65` |
| 0.1% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:6` |
| 0.1% | 974us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\signal-exit\index.js:26` |
| 0.1% | 971us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\constants.js:312` |
| 0.1% | 971us | 0.0% | 0us | `enumToMap` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js:7` |
| 0.1% | 971us | 0.1% | 971us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` |
| 0.1% | 969us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\isoDateTime.ts:8` |
| 0.1% | 969us | 0.1% | 969us | `_refine` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` |
| 0.1% | 967us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\semver\index.js:34` |
| 0.1% | 966us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1614` |
| 0.1% | 965us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\cookies\index.js:3` |
| 0.1% | 965us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:181` |
| 0.1% | 964us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:76` |
| 0.1% | 964us | 0.1% | 964us | `add` | `D:\kimi\kimi-code\node_modules\zod\v4\core\registries.js:11` |
| 0.1% | 964us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\bash\bash.ts:25` |
| 0.1% | 961us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:3` |
| 0.1% | 960us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:18` |
| 0.1% | 960us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\identitypoolclient.js:19` |
| 0.1% | 958us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\resolve.js:6` |
| 0.1% | 958us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:13` |
| 0.1% | 957us | 0.0% | 0us | `Dispatcher1Wrapper` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\dispatcher1-wrapper.js:68` |
| 0.1% | 957us | 0.1% | 957us | `EventEmitter` | `node:events:13` |
| 0.1% | 957us | 0.0% | 0us | `setGlobalDispatcher` | `D:\kimi\kimi-code\node_modules\undici\lib\global.js:41` |
| 0.1% | 957us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\global.js:15` |
| 0.1% | 957us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:27` |
| 0.1% | 957us | 0.0% | 0us | `Dispatcher` | `[native code]` |
| 0.1% | 955us | 0.0% | 0us | `bound extend` | `[native code]` |
| 0.1% | 955us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:12` |
| 0.1% | 955us | 0.0% | 0us | `_M` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 955us | 0.1% | 955us | `$i` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` |
| 0.1% | 955us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\webidl\index.js:5` |
| 0.1% | 952us | 0.1% | 952us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\eventsource\eventsource.js:81` |
| 0.1% | 952us | 0.0% | 0us | `async checkTomlFile` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:210` |
| 0.1% | 952us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:8` |
| 0.1% | 952us | 0.0% | 0us | `async handleDoctor` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:63` |
| 0.1% | 952us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\agent.js:3` |
| 0.1% | 952us | 0.0% | 0us | `async checkTomlFile` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:201` |
| 0.1% | 952us | 0.1% | 952us | `text` | `[native code]` |
| 0.1% | 950us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:10` |
| 0.1% | 943us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getCredentials.js:34` |
| 0.1% | 943us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:5` |
| 0.1% | 943us | 0.1% | 943us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getCredentials.js` |
| 0.1% | 938us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\index.js:5` |
| 0.1% | 938us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:8` |
| 0.1% | 936us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\constants.js:22` |
| 0.1% | 936us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:5` |
| 0.1% | 934us | 0.0% | 0us | `MarkdownTokenizer` | `[native code]` |
| 0.1% | 934us | 0.1% | 934us | `y` | `D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:18` |
| 0.1% | 934us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:6` |
| 0.1% | 934us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\format\index.js:3` |
| 0.1% | 934us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\pi-tui\src\components\markdown.ts:315` |
| 0.1% | 931us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:10` |
| 0.1% | 930us | 0.1% | 930us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\externalHooks\configSection.ts:16` |
| 0.1% | 926us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws-sdk\util-format-url\dist-cjs\index.js:1` |
| 0.1% | 926us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:11` |
| 0.1% | 925us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\spec\tools\exit-spec-mode\exit-spec-mode.ts:40` |
| 0.1% | 925us | 0.0% | 0us | `findIndex` | `[native code]` |
| 0.1% | 925us | 0.1% | 925us | `join` | `[native code]` |
| 0.1% | 925us | 0.0% | 0us | `registerScopedService` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:65` |
| 0.1% | 925us | 0.1% | 925us | `(anonymous)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:55` |
| 0.1% | 925us | 0.1% | 925us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\protocols\index.js:2529` |
| 0.1% | 925us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\project\fileProjectPersistence.ts:407` |
| 0.1% | 925us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:532` |
| 0.1% | 921us | 0.1% | 921us | `from` | `[native code]` |
| 0.1% | 921us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\data-url.js:4` |
| 0.1% | 921us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\agent\agentTool.ts:104` |
| 0.1% | 921us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:7` |
| 0.1% | 921us | 0.0% | 0us | `objectProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:304` |
| 0.1% | 921us | 0.0% | 0us | `pipeProcessor` | `D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:496` |
| 0.1% | 919us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` |
| 0.1% | 919us | 0.1% | 919us | `GYe` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` |
| 0.1% | 918us | 0.0% | 0us | `node:http2` | `node:http2:4111` |
| 0.1% | 914us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:5` |
| 0.1% | 913us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:176` |
| 0.1% | 913us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\cache\cachestorage.js:3` |
| 0.1% | 910us | 0.1% | 910us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:792` |
| 0.1% | 910us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\teardown\teardown.ts:25` |
| 0.1% | 909us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:3` |
| 0.1% | 909us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\api\api-request.js:5` |
| 0.1% | 907us | 0.1% | 907us | `formatTransitions` | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` |
| 0.1% | 907us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:292` |
| 0.1% | 907us | 0.0% | 0us | `StateMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:336` |
| 0.1% | 907us | 0.0% | 0us | `_initialize` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:130` |
| 0.1% | 907us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\body.js:19` |
| 0.1% | 904us | 0.1% | 904us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\provider-catalog\model\catalog.ts:24` |
| 0.1% | 902us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:51` |
| 0.1% | 900us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\dataType.js:5` |
| 0.1% | 900us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:5` |
| 0.1% | 899us | 0.1% | 899us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:540` |
| 0.1% | 899us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\turnOps.ts:82` |
| 0.1% | 898us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:20` |
| 0.1% | 898us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:19` |
| 0.1% | 898us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\receiver.js:17` |
| 0.1% | 898us | 0.1% | 898us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:107` |
| 0.1% | 898us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\awsclient.js:17` |
| 0.1% | 898us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2609` |
| 0.1% | 894us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-client.js:5` |
| 0.1% | 894us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-utils.js:11` |
| 0.1% | 893us | 0.1% | 893us | `walkEnvBindings` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts` |
| 0.1% | 893us | 0.0% | 0us | `collectEnvDeprecations` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:152` |
| 0.1% | 893us | 0.0% | 0us | `validateConfigTomlV2` | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:128` |
| 0.1% | 892us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:194` |
| 0.1% | 884us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:3` |
| 0.1% | 884us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\json-bigint\index.js:2` |
| 0.1% | 883us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:8` |
| 0.1% | 879us | 0.0% | 0us | `generateFastpass` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:875` |
| 0.1% | 879us | 0.0% | 0us | `write` | `D:\kimi\kimi-code\node_modules\zod\v4\core\doc.js:22` |
| 0.1% | 875us | 0.1% | 875us | `string` | `D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:88` |
| 0.1% | 875us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2832` |
| 0.1% | 874us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:596` |
| 0.1% | 874us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:923` |
| 0.1% | 874us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1663` |
| 0.1% | 874us | 0.1% | 874us | `defineLazy` | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 0.1% | 873us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\core\src\llm\builtin\provider\anthropic.ts:10` |
| 0.1% | 873us | 0.1% | 873us | `createRequester` | `D:\kimi\kimi-code\packages\core\src\llm\requester.ts` |
| 0.1% | 871us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:5` |
| 0.1% | 871us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:5` |
| 0.1% | 868us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\index.js:13` |
| 0.1% | 867us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:163` |
| 0.1% | 867us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:203` |
| 0.1% | 867us | 0.0% | 0us | `ZodURL` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 867us | 0.0% | 0us | `_url` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:85` |
| 0.1% | 867us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:32` |
| 0.1% | 867us | 0.1% | 867us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:118` |
| 0.1% | 867us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:130` |
| 0.1% | 866us | 0.0% | 0us | `_maxLength` | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:581` |
| 0.1% | 866us | 0.0% | 0us | `$ZodCheckMaxLength` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 866us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:538` |
| 0.1% | 866us | 0.1% | 866us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js:320` |
| 0.1% | 866us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\ask-user-question\ask-user-question.ts:23` |
| 0.1% | 865us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:25` |
| 0.1% | 862us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1393` |
| 0.1% | 861us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:10` |
| 0.1% | 857us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\socks5-proxy-agent.js:8` |
| 0.1% | 857us | 0.1% | 857us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\v6\constants.js:11` |
| 0.1% | 857us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:31` |
| 0.1% | 857us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\proxy-agent.js:11` |
| 0.1% | 854us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\jws\lib\sign-stream.js:4` |
| 0.1% | 854us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-recorder.js:7` |
| 0.1% | 854us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-utils.js:4` |
| 0.1% | 854us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\jws\index.js:2` |
| 0.1% | 854us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:18` |
| 0.1% | 845us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:266` |
| 0.1% | 845us | 0.0% | 0us | `get ownEvents` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:288` |
| 0.1% | 845us | 0.0% | 0us | `memo` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:15` |
| 0.1% | 845us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\reminder\reminderService.ts:293` |
| 0.1% | 845us | 0.0% | 0us | `StateMachine` | `D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:339` |
| 0.1% | 841us | 0.1% | 841us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\gitService.ts:37` |
| 0.1% | 839us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1002` |
| 0.1% | 839us | 0.0% | 0us | `ZodPipe` | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` |
| 0.1% | 839us | 0.1% | 839us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:152` |
| 0.1% | 839us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1871` |
| 0.1% | 839us | 0.0% | 0us | `pipe` | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1009` |
| 0.1% | 839us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1811` |
| 0.1% | 838us | 0.1% | 838us | `repeat` | `[native code]` |
| 0.1% | 838us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:139` |
| 0.1% | 838us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:139` |
| 0.1% | 837us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\param-bytes-for-alg.js:9` |
| 0.1% | 837us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\oauth2client.js:20` |
| 0.1% | 837us | 0.1% | 837us | `getParamSize` | `D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\param-bytes-for-alg.js` |
| 0.1% | 837us | 0.0% | 0us | `(anonymous)` | `D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\ecdsa-sig-formatter.js:5` |
| 0.1% | 835us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\review\review.ts:17` |
| 0.1% | 833us | 0.0% | 0us | `(module)` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:35` |
| 0.1% | 833us | 0.0% | 0us | `flattenMessages` | `D:\kimi\kimi-code\packages\i18n\src\i18n.ts:27` |

## Function Details

### `anonymous`
`[native code]` | Self: 50.1% (375.5ms) | Total: 100.0% (929.2ms) | Samples: 118

**Called by:**
- `require` (373)
- `bound require` (13)
- `node:http2` (5)
- `node:http` (4)
- `(anonymous)` (3)
- `internal:streams/duplex` (3)
- `node:net` (3)
- `node:readline/promises` (2)
- `node:crypto` (1)
- `node:url` (1)
- `node:_http_client` (1)
- `internal:readline/interface` (1)
- `internal:stream` (1)
- `internal:streams/lazy_transform` (1)
- `internal:streams/legacy` (1)
- `node:_http_outgoing` (1)
- `node:http2` (1)
- `lazyInspectModule` (1)

**Calls:**
- `(anonymous)` (10)
- `(anonymous)` (10)
- `(anonymous)` (9)
- `(anonymous)` (8)
- `(anonymous)` (8)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `node:http2` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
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
- `internal:streams/duplex` (3)
- `node:tls` (3)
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
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:util/inspect` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_client` (1)
- `internal:readline/interface` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:streams/lazy_transform` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_outgoing` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `node:_http_server` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:streams/legacy` (1)
- `(anonymous)` (1)
- `node:http2` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `internal:streams/transform` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `for`
`[native code]` | Self: 13.8% (103.7ms) | Total: 13.8% (103.7ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `set`
`[native code]` | Self: 3.3% (24.9ms) | Total: 3.3% (24.9ms) | Samples: 2

**Called by:**
- `flattenMessages` (1)
- `flattenMessages` (1)

### `(anonymous)`
`[native code]` | Self: 1.9% (14.2ms) | Total: 2.3% (17.3ms) | Samples: 4

**Called by:**
- `node:tls` (3)
- `internal:streams/transform` (1)
- `(anonymous)` (1)
- `(module)` (1)

**Calls:**
- `WriteStream` (1)
- `get inspect` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js` | Self: 1.7% (13.4ms) | Total: 1.7% (13.4ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `Date`
`[native code]` | Self: 1.4% (10.9ms) | Total: 1.4% (10.9ms) | Samples: 4

**Called by:**
- `(anonymous)` (4)

### `makeSafeRegex`
`D:\kimi\kimi-code\node_modules\semver\internal\re.js` | Self: 1.2% (8.9ms) | Total: 1.2% (8.9ms) | Samples: 1

**Called by:**
- `createToken` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:71` | Self: 1.0% (8.0ms) | Total: 1.0% (8.0ms) | Samples: 3

**Called by:**
- `init` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:79` | Self: 0.9% (7.2ms) | Total: 0.9% (7.2ms) | Samples: 4

**Called by:**
- `init` (4)

### `RegExp`
`[native code]` | Self: 0.9% (6.8ms) | Total: 0.9% (6.8ms) | Samples: 4

**Called by:**
- `(anonymous)` (2)
- `(module)` (1)
- `string` (1)

### `(anonymous)`
`node:child_process` | Self: 0.8% (6.1ms) | Total: 0.8% (6.1ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` | Self: 0.7% (5.7ms) | Total: 0.7% (5.7ms) | Samples: 3

**Called by:**
- `init` (2)
- `(module)` (1)

### `defineLazy`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:67` | Self: 0.6% (4.7ms) | Total: 0.6% (4.7ms) | Samples: 5

**Called by:**
- `(anonymous)` (2)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `debuglog`
`node:util` | Self: 0.6% (4.6ms) | Total: 0.6% (4.6ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:21` | Self: 0.5% (3.9ms) | Total: 18.6% (139.4ms) | Samples: 3

**Called by:**
- `ZodString` (12)
- `(anonymous)` (6)
- `ZodArray` (6)
- `ZodObject` (6)
- `ZodOptional` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (3)
- `(anonymous)` (3)
- `(anonymous)` (2)
- `ZodEnum` (2)
- `(anonymous)` (2)
- `ZodNumber` (2)
- `(anonymous)` (2)
- `ZodDefault` (2)
- `(anonymous)` (2)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `$ZodCheckMaxLength` (1)
- `ZodCatch` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodPipe` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodReadonly` (1)
- `ZodRecord` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `ZodBoolean` (1)
- `ZodURL` (1)
- `ZodCustom` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (6)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (4)
- `(anonymous)` (4)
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
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `::bunternal::`
`internal:validators` | Self: 0.5% (3.9ms) | Total: 0.5% (3.9ms) | Samples: 1

**Called by:**
- `realpathSync` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:364` | Self: 0.5% (3.9ms) | Total: 0.5% (3.9ms) | Samples: 1

**Called by:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\packages\pi-tui\src\tui-main-screen.ts:135` | Self: 0.4% (3.2ms) | Total: 0.4% (3.2ms) | Samples: 1

### `init`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` | Self: 0.4% (3.1ms) | Total: 0.4% (3.1ms) | Samples: 3

**Called by:**
- `(anonymous)` (1)
- `ZodRecord` (1)
- `(anonymous)` (1)

### `mapIterationNext`
`[native code]` | Self: 0.4% (3.1ms) | Total: 0.4% (3.1ms) | Samples: 1

**Called by:**
- `forEach` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:2064` | Self: 0.4% (3.0ms) | Total: 0.4% (3.0ms) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:54` | Self: 0.4% (3.0ms) | Total: 0.5% (4.0ms) | Samples: 2

**Called by:**
- `init` (2)
- `(module)` (1)

**Calls:**
- `_refine` (1)

### `require`
`[native code]` | Self: 0.3% (2.9ms) | Total: 97.2% (728.6ms) | Samples: 3

**Called by:**
- `bound require` (376)

**Calls:**
- `anonymous` (373)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:19` | Self: 0.3% (2.8ms) | Total: 0.3% (2.8ms) | Samples: 2

**Called by:**
- `init` (2)

### `copyDataProperties`
`[native code]` | Self: 0.3% (2.8ms) | Total: 0.3% (2.8ms) | Samples: 2

**Called by:**
- `(module)` (2)

### `getOwnPropertyDescriptors`
`[native code]` | Self: 0.3% (2.7ms) | Total: 0.3% (2.7ms) | Samples: 1

**Called by:**
- `mergeDefs` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:28` | Self: 0.3% (2.4ms) | Total: 0.6% (4.7ms) | Samples: 2

**Called by:**
- `init` (3)

**Calls:**
- `push` (1)

### `parseString`
`D:\kimi\kimi-code\node_modules\smol-toml\dist\primitive.js` | Self: 0.3% (2.4ms) | Total: 0.3% (2.4ms) | Samples: 1

**Called by:**
- `parse` (1)

### `_number`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:302` | Self: 0.3% (2.4ms) | Total: 1.0% (7.8ms) | Samples: 1

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodNumber` (2)

### `l`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.3% (2.3ms) | Total: 1.1% (8.9ms) | Samples: 2

**Called by:**
- `(anonymous)` (3)
- `ZodNumberFormat` (1)
- `(anonymous)` (1)
- `ZodUnknown` (1)
- `ZodNumber` (1)
- `ZodObject` (1)

**Calls:**
- `(anonymous)` (3)
- `(anonymous)` (2)
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` | Self: 0.3% (2.3ms) | Total: 0.3% (2.3ms) | Samples: 2

**Called by:**
- `(anonymous)` (2)

### `push`
`[native code]` | Self: 0.3% (2.2ms) | Total: 0.3% (2.2ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `flagMap`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts` | Self: 0.2% (2.1ms) | Total: 0.2% (2.1ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `Set`
`[native code]` | Self: 0.2% (2.1ms) | Total: 0.2% (2.1ms) | Samples: 2

**Called by:**
- `(anonymous)` (1)
- `(module)` (1)

### `partial`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` | Self: 0.2% (2.1ms) | Total: 0.2% (2.1ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:65` | Self: 0.2% (2.1ms) | Total: 0.4% (3.2ms) | Samples: 2

**Called by:**
- `l` (2)
- `ZodArray` (1)

**Calls:**
- `l` (1)

### `replace`
`[native code]` | Self: 0.2% (2.0ms) | Total: 0.2% (2.0ms) | Samples: 2

**Called by:**
- `(module)` (1)
- `replace` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:43` | Self: 0.2% (1.9ms) | Total: 0.2% (1.9ms) | Samples: 1

**Called by:**
- `init` (1)

### `internal:util/inspect`
`internal:util/inspect:9` | Self: 0.2% (1.9ms) | Total: 0.2% (1.9ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:46` | Self: 0.2% (1.9ms) | Total: 0.2% (1.9ms) | Samples: 1

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\protocol\store.ts:377` | Self: 0.2% (1.8ms) | Total: 0.2% (1.8ms) | Samples: 1

### `Function`
`[native code]` | Self: 0.2% (1.7ms) | Total: 0.2% (1.7ms) | Samples: 2

**Called by:**
- `compile` (2)

### `parseKey`
`D:\kimi\kimi-code\node_modules\smol-toml\dist\struct.js:42` | Self: 0.2% (1.6ms) | Total: 0.2% (1.6ms) | Samples: 1

**Called by:**
- `parse` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\openai\lib\AssistantStream.mjs:336` | Self: 0.2% (1.6ms) | Total: 0.2% (1.6ms) | Samples: 1

### `flattenRef`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:291` | Self: 0.2% (1.6ms) | Total: 0.2% (1.6ms) | Samples: 1

**Called by:**
- `finalize` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` | Self: 0.2% (1.5ms) | Total: 0.2% (1.5ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `Address6`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:100` | Self: 0.2% (1.5ms) | Total: 0.2% (1.5ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `normalizeVerify`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts` | Self: 0.2% (1.5ms) | Total: 0.2% (1.5ms) | Samples: 1

**Called by:**
- `normalizeMetadata` (1)

### `fromEntries`
`[native code]` | Self: 0.2% (1.5ms) | Total: 0.2% (1.5ms) | Samples: 1

**Called by:**
- `experimentalFromToml` (1)

### `(module)`
`D:\kimi\kimi-code\packages\minidb\src\store.ts:119` | Self: 0.2% (1.5ms) | Total: 0.2% (1.5ms) | Samples: 1

### `allowSet`
`D:\kimi\kimi-code\node_modules\fast-uri\lib\schemes.js` | Self: 0.1% (1.4ms) | Total: 0.1% (1.4ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:16` | Self: 0.1% (1.4ms) | Total: 0.1% (1.4ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `createEnvironmentPath`
`D:\kimi\kimi-code\packages\agent-core-v2\src\environment\environmentDefaults.ts:33` | Self: 0.1% (1.2ms) | Total: 0.1% (1.2ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `ZodArray`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:41` | Self: 0.1% (1.2ms) | Total: 0.1% (1.2ms) | Samples: 1

**Called by:**
- `_array` (1)

### `AdhocDebugLogger`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js` | Self: 0.1% (1.2ms) | Total: 0.1% (1.2ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `async bootstrap`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts` | Self: 0.1% (1.2ms) | Total: 0.1% (1.2ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `Segmenter`
`[native code]` | Self: 0.1% (1.2ms) | Total: 0.1% (1.2ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts:188` | Self: 0.1% (1.2ms) | Total: 0.1% (1.2ms) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:29` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `ZodUnknown` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.1% (1.1ms) | Total: 0.6% (4.7ms) | Samples: 1

**Called by:**
- `(anonymous)` (4)

**Calls:**
- `(anonymous)` (3)

### `WriteStream`
`internal:fs/streams:198` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `createDecorator`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts:95` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `readDoubleQuotedScalar`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `parseNode` (1)

### `isTransforming`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:366` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `process` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:135` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `init` (1)

### `clone`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:251` | Self: 0.1% (1.1ms) | Total: 1.1% (8.3ms) | Samples: 1

**Called by:**
- `(anonymous)` (3)
- `(module)` (1)
- `(module)` (1)
- `(anonymous)` (1)
- `(module)` (1)

**Calls:**
- `ZodObject` (3)
- `ZodString` (2)
- `ZodArray` (1)

### `getOwnPropertyDescriptor`
`[native code]` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `createProgram`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\commands.ts` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `async bootstrap` (1)

### `fromBig`
`D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js` | Self: 0.1% (1.1ms) | Total: 0.1% (1.1ms) | Samples: 1

**Called by:**
- `split` (1)

### `main`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:184` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

### `Argument`
`D:\kimi\kimi-code\node_modules\commander\lib\argument.js` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `createArgument` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:56` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `get value`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\tool\toolContract.ts:213` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

### `defineProperty`
`[native code]` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `$constructor` (1)

### `_gt`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `Promise`
`[native code]` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `(module)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\i18n\src\locales\zh.ts:7` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

### `node:_http_server`
`node:_http_server:2` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `anonymous` (1)

### `cached`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` | Self: 0.1% (1.0ms) | Total: 0.1% (1.0ms) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` | Self: 0.1% (996us) | Total: 0.1% (996us) | Samples: 1

**Called by:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:371` | Self: 0.1% (992us) | Total: 0.1% (992us) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\htmlparser2\dist\esm\Tokenizer.js` | Self: 0.1% (977us) | Total: 0.1% (977us) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` | Self: 0.1% (971us) | Total: 0.1% (971us) | Samples: 1

**Called by:**
- `filter` (1)

### `_refine`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` | Self: 0.1% (969us) | Total: 0.1% (969us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `add`
`D:\kimi\kimi-code\node_modules\zod\v4\core\registries.js:11` | Self: 0.1% (964us) | Total: 0.1% (964us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `EventEmitter`
`node:events:13` | Self: 0.1% (957us) | Total: 0.1% (957us) | Samples: 1

**Called by:**
- `Dispatcher` (1)

### `$i`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.1% (955us) | Total: 0.1% (955us) | Samples: 1

**Called by:**
- `_M` (1)

### `text`
`[native code]` | Self: 0.1% (952us) | Total: 0.1% (952us) | Samples: 1

**Called by:**
- `async checkTomlFile` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\eventsource\eventsource.js:81` | Self: 0.1% (952us) | Total: 0.1% (952us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getCredentials.js` | Self: 0.1% (943us) | Total: 0.1% (943us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `y`
`D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:18` | Self: 0.1% (934us) | Total: 0.1% (934us) | Samples: 1

**Called by:**
- `MarkdownTokenizer` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\externalHooks\configSection.ts:16` | Self: 0.1% (930us) | Total: 0.1% (930us) | Samples: 1

### `join`
`[native code]` | Self: 0.1% (925us) | Total: 0.1% (925us) | Samples: 1

**Called by:**
- `compile` (1)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:55` | Self: 0.1% (925us) | Total: 0.1% (925us) | Samples: 1

**Called by:**
- `findIndex` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\protocols\index.js:2529` | Self: 0.1% (925us) | Total: 0.1% (925us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `from`
`[native code]` | Self: 0.1% (921us) | Total: 0.1% (921us) | Samples: 1

**Called by:**
- `objectProcessor` (1)

### `GYe`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` | Self: 0.1% (919us) | Total: 0.1% (919us) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:792` | Self: 0.1% (910us) | Total: 0.1% (910us) | Samples: 1

**Called by:**
- `init` (1)

### `formatTransitions`
`D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` | Self: 0.1% (907us) | Total: 0.1% (907us) | Samples: 1

**Called by:**
- `_initialize` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\provider-catalog\model\catalog.ts:24` | Self: 0.1% (904us) | Total: 0.1% (904us) | Samples: 1

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:540` | Self: 0.1% (899us) | Total: 0.1% (899us) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:107` | Self: 0.1% (898us) | Total: 0.1% (898us) | Samples: 1

**Called by:**
- `init` (1)

### `walkEnvBindings`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts` | Self: 0.1% (893us) | Total: 0.1% (893us) | Samples: 1

**Called by:**
- `collectEnvDeprecations` (1)

### `map`
`[native code]` | Self: 0.1% (879us) | Total: 0.5% (4.2ms) | Samples: 1

**Called by:**
- `write` (1)
- `(module)` (1)
- `(anonymous)` (1)
- `async handleDoctor` (1)

**Calls:**
- `async checkTomlFile` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:88` | Self: 0.1% (875us) | Total: 0.1% (875us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `defineLazy`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` | Self: 0.1% (874us) | Total: 0.1% (874us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `createRequester`
`D:\kimi\kimi-code\packages\core\src\llm\requester.ts` | Self: 0.1% (873us) | Total: 0.1% (873us) | Samples: 1

**Called by:**
- `(module)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:118` | Self: 0.1% (867us) | Total: 0.1% (867us) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js:320` | Self: 0.1% (866us) | Total: 0.1% (866us) | Samples: 1

**Called by:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\v6\constants.js:11` | Self: 0.1% (857us) | Total: 0.1% (857us) | Samples: 1

**Called by:**
- `anonymous` (1)

### `filter`
`[native code]` | Self: 0.1% (845us) | Total: 0.2% (1.8ms) | Samples: 1

**Called by:**
- `enumToMap` (1)
- `get ownEvents` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\gitService.ts:37` | Self: 0.1% (841us) | Total: 0.1% (841us) | Samples: 1

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:152` | Self: 0.1% (839us) | Total: 0.1% (839us) | Samples: 1

### `repeat`
`[native code]` | Self: 0.1% (838us) | Total: 0.1% (838us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `getParamSize`
`D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\param-bytes-for-alg.js` | Self: 0.1% (837us) | Total: 0.1% (837us) | Samples: 1

**Called by:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:75` | Self: 0.1% (835us) | Total: 0.2% (1.9ms) | Samples: 1

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `clone` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:19` | Self: 0.0% (0us) | Total: 1.9% (14.4ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:6` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1580` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Calls:**
- `_enum` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\kosongConfig\configSection.ts:202` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Calls:**
- `partial` (1)

### `async (anonymous)`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:133` | Self: 0.0% (0us) | Total: 1.4% (11.1ms) | Samples: 0

**Calls:**
- `validateConfigTomlV2` (5)
- `validateConfigTomlV2` (2)
- `validateConfigTomlV2` (1)
- `validateConfigTomlV2` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:17` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `getOwnPropertyDescriptor` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\lsp\tools\lsp\lsp.ts:13` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\core.js:4` | Self: 0.0% (0us) | Total: 1.7% (13.4ms) | Samples: 0

**Called by:**
- `anonymous` (7)

**Calls:**
- `bound require` (7)

### `Zy`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.5% (3.9ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `realpathSync` (1)

### `parseFrontmatter`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\text\frontmatter.ts:38` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `parseSkillText` (1)

**Calls:**
- `load` (1)

### `parseSkillText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:84` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `normalizeMetadata` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1614` | Self: 0.0% (0us) | Total: 0.1% (966us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:747` | Self: 0.0% (0us) | Total: 0.5% (3.7ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:128` | Self: 0.0% (0us) | Total: 1.2% (9.2ms) | Samples: 0

**Called by:**
- `init` (6)

**Calls:**
- `init` (6)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\project\projectFs\fs.ts:246` | Self: 0.0% (0us) | Total: 0.2% (1.6ms) | Samples: 0

**Calls:**
- `_default` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:195` | Self: 0.0% (0us) | Total: 0.3% (2.9ms) | Samples: 0

**Calls:**
- `bound require` (3)

### `enumToMap`
`D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js:7` | Self: 0.0% (0us) | Total: 0.1% (971us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `filter` (1)

### `bound int`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `int` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\index.js:3` | Self: 0.0% (0us) | Total: 0.1% (986us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\receiver.js:17` | Self: 0.0% (0us) | Total: 0.1% (898us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodNumber`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `aA` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\node_modules\retry\index.js:1` | Self: 0.0% (0us) | Total: 0.1% (985us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:6` | Self: 0.0% (0us) | Total: 0.1% (993us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\commander\index.js:1` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\authLegacy\authLegacy.ts:14` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\next.js:5` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodNumber`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.7% (5.4ms) | Samples: 0

**Called by:**
- `_number` (2)

**Calls:**
- `init` (2)

### `node:url`
`node:url:2` | Self: 0.0% (0us) | Total: 0.7% (5.8ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:17` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:132` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\constants.js:22` | Self: 0.0% (0us) | Total: 0.1% (936us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `Set` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\handler\cache-handler.js:11` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js:12` | Self: 0.0% (0us) | Total: 0.9% (6.9ms) | Samples: 0

**Called by:**
- `anonymous` (7)

**Calls:**
- `bound require` (7)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:4` | Self: 0.0% (0us) | Total: 0.3% (2.6ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\index.js:1` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `internal:streams/lazy_transform`
`internal:streams/lazy_transform:2` | Self: 0.0% (0us) | Total: 1.0% (8.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:76` | Self: 0.0% (0us) | Total: 0.1% (964us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `add` (1)

### `transformTomlData`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\config\toml.ts:49` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `validateConfigTomlV2` (1)

**Calls:**
- `experimentalFromToml` (1)

### `ZodOptional`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 1.4% (11.1ms) | Samples: 0

**Called by:**
- `optional` (5)

**Calls:**
- `init` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:126` | Self: 0.0% (0us) | Total: 1.2% (9.6ms) | Samples: 0

**Calls:**
- `bound require` (9)

### `toJSONSchema`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:602` | Self: 0.0% (0us) | Total: 0.2% (2.0ms) | Samples: 0

**Called by:**
- `toInputJsonSchema` (2)

**Calls:**
- `process` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:266` | Self: 0.0% (0us) | Total: 0.1% (845us) | Samples: 0

**Called by:**
- `memo` (1)

**Calls:**
- `get ownEvents` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:533` | Self: 0.0% (0us) | Total: 0.9% (7.0ms) | Samples: 0

**Called by:**
- `init` (4)

**Calls:**
- `init` (4)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\helloWorld\helloWorldOps.ts:55` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `readonly` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\dns.js:3` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `mergeDefs`
`D:\kimi\kimi-code\node_modules\zod\v4\core\util.js:103` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `getOwnPropertyDescriptors` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1871` | Self: 0.0% (0us) | Total: 0.1% (839us) | Samples: 0

**Calls:**
- `pipe` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\runtime\uri.js:3` | Self: 0.0% (0us) | Total: 0.3% (2.6ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:116` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-utils.js:4` | Self: 0.0% (0us) | Total: 0.1% (854us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodObject`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.7% (5.8ms) | Samples: 0

**Called by:**
- `clone` (3)
- `object` (3)

**Calls:**
- `init` (6)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yazl\index.js:695` | Self: 0.0% (0us) | Total: 1.4% (10.9ms) | Samples: 0

**Calls:**
- `Date` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:8` | Self: 0.0% (0us) | Total: 0.1% (952us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\cookies\index.js:3` | Self: 0.0% (0us) | Total: 0.1% (965us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async bootstrap`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:436` | Self: 0.0% (0us) | Total: 1.1% (8.3ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)
- `async bootstrap` (1)

**Calls:**
- `async bootstrap` (2)
- `async bootstrap` (1)
- `parse` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:5` | Self: 0.0% (0us) | Total: 0.1% (943us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\classes\semver.js:8` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:51` | Self: 0.0% (0us) | Total: 0.1% (902us) | Samples: 0

**Calls:**
- `bound require` (1)

### `StateMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:336` | Self: 0.0% (0us) | Total: 0.1% (907us) | Samples: 0

**Called by:**
- `createMachine` (1)

**Calls:**
- `_initialize` (1)

### `process`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:83` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `objectProcessor` (1)

**Calls:**
- `isTransforming` (1)

### `validateConfigTomlV2`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:105` | Self: 0.0% (0us) | Total: 0.6% (4.5ms) | Samples: 0

**Called by:**
- `async (anonymous)` (5)

**Calls:**
- `(anonymous)` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:43` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:923` | Self: 0.0% (0us) | Total: 0.1% (874us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:102` | Self: 0.0% (0us) | Total: 1.1% (8.3ms) | Samples: 0

**Called by:**
- `init` (5)

**Calls:**
- `init` (5)

### `createToken`
`D:\kimi\kimi-code\node_modules\semver\internal\re.js:43` | Self: 0.0% (0us) | Total: 1.2% (8.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `makeSafeRegex` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:797` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Calls:**
- `string` (1)

### `internal:streams/legacy`
`internal:streams/legacy:2` | Self: 0.0% (0us) | Total: 0.8% (6.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:3` | Self: 0.0% (0us) | Total: 0.1% (961us) | Samples: 0

**Calls:**
- `_string` (1)

### `pA`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodUnknown` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:16` | Self: 0.0% (0us) | Total: 4.6% (35.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.4% (3.2ms) | Samples: 0

**Called by:**
- `l` (3)

**Calls:**
- `l` (3)

### `get inspect`
`node:util:482` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `lazyInspectModule` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\shared\auth.js:134` | Self: 0.0% (0us) | Total: 0.3% (2.3ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\builtin\check-kimi-code-docs.ts:8` | Self: 0.0% (0us) | Total: 0.3% (2.6ms) | Samples: 0

**Calls:**
- `parseSkillText` (1)
- `parseSkillText` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:60` | Self: 0.0% (0us) | Total: 1.7% (13.1ms) | Samples: 0

**Called by:**
- `anonymous` (9)

**Calls:**
- `bound require` (9)

### `object`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:581` | Self: 0.0% (0us) | Total: 0.4% (3.0ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodObject` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\balanced-pool.js:15` | Self: 0.0% (0us) | Total: 0.1% (993us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\identitypoolclient.js:19` | Self: 0.0% (0us) | Total: 0.1% (960us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:56` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\llm-adapter\model\catalog.ts:71` | Self: 0.0% (0us) | Total: 0.3% (2.5ms) | Samples: 0

**Calls:**
- `_enum` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleSheet.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1091` | Self: 0.0% (0us) | Total: 0.4% (3.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:4` | Self: 0.0% (0us) | Total: 0.2% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:2` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1893` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `defineLazy` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:5` | Self: 0.0% (0us) | Total: 0.1% (871us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `lA`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `int` (1)

**Calls:**
- `ZodNumberFormat` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\format\index.js:3` | Self: 0.0% (0us) | Total: 0.1% (934us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:677` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:762` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:163` | Self: 0.0% (0us) | Total: 0.1% (919us) | Samples: 0

**Calls:**
- `GYe` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-agent.js:28` | Self: 0.0% (0us) | Total: 0.4% (3.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `_parseCommand`
`D:\kimi\kimi-code\node_modules\commander\lib\command.js:1535` | Self: 0.0% (0us) | Total: 0.4% (3.1ms) | Samples: 0

**Called by:**
- `parse` (1)

**Calls:**
- `_parseOptionsImplied` (1)

### `optional`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:889` | Self: 0.0% (0us) | Total: 1.4% (11.1ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)
- `(anonymous)` (2)

**Calls:**
- `ZodOptional` (5)

### `(module)`
`D:\kimi\kimi-code\node_modules\htmlparser2\dist\esm\Tokenizer.js:65` | Self: 0.0% (0us) | Total: 0.1% (977us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\commander\lib\command.js:9` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\CSSMediaRule.js:5` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:883` | Self: 0.0% (0us) | Total: 0.5% (4.2ms) | Samples: 0

**Called by:**
- `init` (3)

**Calls:**
- `init` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:6` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\dataType.js:5` | Self: 0.0% (0us) | Total: 0.1% (900us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\tools\agent-swarm\agentSwarmTool.ts:39` | Self: 0.0% (0us) | Total: 0.2% (1.6ms) | Samples: 0

**Calls:**
- `toInputJsonSchema` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\global.js:15` | Self: 0.0% (0us) | Total: 0.1% (957us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `setGlobalDispatcher` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:13` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `replace` (1)

### `createProgram`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\commands.ts:139` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `async bootstrap` (1)

**Calls:**
- `registerExportCommand` (1)

### `compile`
`D:\kimi\kimi-code\node_modules\zod\v4\core\doc.js:33` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `generateFastpass` (3)

**Calls:**
- `Function` (2)
- `join` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:455` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\contextMemory\contextOps.ts:82` | Self: 0.0% (0us) | Total: 0.4% (3.0ms) | Samples: 0

**Calls:**
- `_custom` (1)

### `generateFastpass`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:875` | Self: 0.0% (0us) | Total: 0.1% (879us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `write` (1)

### `_maxLength`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:581` | Self: 0.0% (0us) | Total: 0.1% (866us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `$ZodCheckMaxLength` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getTokenProvider.js:9` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\lib\stringify.js:1` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\common\helpers.js:7` | Self: 0.0% (0us) | Total: 0.7% (5.5ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `internal:stream`
`internal:stream:2` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts:147` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Calls:**
- `flagMap` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:497` | Self: 0.0% (0us) | Total: 0.1% (1.3ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:6` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:15` | Self: 0.0% (0us) | Total: 0.2% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `parseSkillText`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:66` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `parseFrontmatter` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:29` | Self: 0.0% (0us) | Total: 0.4% (3.5ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\pool.js:11` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `lazyInspectModule`
`node:util:17` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `get inspect` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:4` | Self: 0.0% (0us) | Total: 0.6% (4.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\computeclient.js:19` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:35` | Self: 0.0% (0us) | Total: 0.1% (833us) | Samples: 0

**Calls:**
- `flattenMessages` (1)

### `ZodURL`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (867us) | Samples: 0

**Called by:**
- `_url` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:67` | Self: 0.0% (0us) | Total: 0.3% (2.3ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `parseNode`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2446` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `readBlockMapping` (1)

**Calls:**
- `readDoubleQuotedScalar` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\serde\index.js:5` | Self: 0.0% (0us) | Total: 0.5% (4.4ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\grep\grep.ts:95` | Self: 0.0% (0us) | Total: 0.3% (2.4ms) | Samples: 0

**Calls:**
- `_number` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-schema.ts:32` | Self: 0.0% (0us) | Total: 0.1% (867us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `validateConfigTomlV2`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:86` | Self: 0.0% (0us) | Total: 0.5% (4.1ms) | Samples: 0

**Called by:**
- `async (anonymous)` (2)

**Calls:**
- `parse` (1)
- `parse` (1)

### `$ZodCheckMaxLength`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (866us) | Samples: 0

**Called by:**
- `_maxLength` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:13` | Self: 0.0% (0us) | Total: 0.1% (868us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\crypto.js:33` | Self: 0.0% (0us) | Total: 0.1% (993us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `createMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:87` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `StateMachine` (1)
- `StateMachine` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\managedPolicy\policySchema.ts:21` | Self: 0.0% (0us) | Total: 0.1% (1.3ms) | Samples: 0

**Calls:**
- `_boolean` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\pending-interceptors-formatter.js:4` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `objectProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:304` | Self: 0.0% (0us) | Total: 0.1% (921us) | Samples: 0

**Called by:**
- `process` (1)

**Calls:**
- `from` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:139` | Self: 0.0% (0us) | Total: 0.1% (838us) | Samples: 0

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:5` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\json-bigint\index.js:2` | Self: 0.0% (0us) | Total: 0.1% (884us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:203` | Self: 0.0% (0us) | Total: 0.1% (867us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:22` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:7` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\fast-uri\lib\schemes.js:285` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `allowSet` (1)

### `string`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:159` | Self: 0.0% (0us) | Total: 1.6% (12.1ms) | Samples: 0

**Called by:**
- `(module)` (2)
- `(module)` (1)
- `(anonymous)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `_string` (9)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\reminder\reminderService.ts:293` | Self: 0.0% (0us) | Total: 0.1% (845us) | Samples: 0

**Calls:**
- `createMachine` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:122` | Self: 0.0% (0us) | Total: 0.8% (6.4ms) | Samples: 0

**Calls:**
- `zt` (1)
- `aA` (1)
- `bound int` (1)
- `aU` (1)
- `pA` (1)
- `bound extend` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:29` | Self: 0.0% (0us) | Total: 1.5% (11.6ms) | Samples: 0

**Called by:**
- `(anonymous)` (4)
- `(module)` (3)
- `(anonymous)` (3)

**Calls:**
- `(anonymous)` (4)
- `(anonymous)` (4)
- `(anonymous)` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:18` | Self: 0.0% (0us) | Total: 0.1% (978us) | Samples: 0

**Calls:**
- `bound require` (1)

### `write`
`D:\kimi\kimi-code\node_modules\zod\v4\core\doc.js:22` | Self: 0.0% (0us) | Total: 0.1% (879us) | Samples: 0

**Called by:**
- `generateFastpass` (1)

**Calls:**
- `map` (1)

### `ZodString`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 2.2% (16.5ms) | Samples: 0

**Called by:**
- `_string` (10)
- `clone` (2)

**Calls:**
- `init` (12)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:4` | Self: 0.0% (0us) | Total: 0.3% (2.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\refs\json-schema-2019-09\index.js:4` | Self: 0.0% (0us) | Total: 0.1% (989us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:31` | Self: 0.0% (0us) | Total: 3.9% (29.6ms) | Samples: 0

**Calls:**
- `bound require` (17)

### `validateConfigTomlV2`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:128` | Self: 0.0% (0us) | Total: 0.1% (893us) | Samples: 0

**Called by:**
- `async (anonymous)` (1)

**Calls:**
- `collectEnvDeprecations` (1)

### `bound extend`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (955us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_M` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:19` | Self: 0.0% (0us) | Total: 0.1% (986us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `parseNode`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2436` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `readDocument` (1)

**Calls:**
- `readBlockMapping` (1)

### `replace`
`D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js:13` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `replace` (1)

### `_parseOptionsImplied`
`D:\kimi\kimi-code\node_modules\commander\lib\command.js:1957` | Self: 0.0% (0us) | Total: 0.4% (3.1ms) | Samples: 0

**Called by:**
- `_parseCommand` (1)

**Calls:**
- `DualOptions` (1)

### `ZodUnknown`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:43` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `_unknown` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:33` | Self: 0.0% (0us) | Total: 0.6% (4.6ms) | Samples: 0

**Called by:**
- `(anonymous)` (4)

**Calls:**
- `(anonymous)` (4)

### `aU`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodArray` (1)

### `async checkTomlFile`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:210` | Self: 0.0% (0us) | Total: 0.1% (952us) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `async checkTomlFile` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:130` | Self: 0.0% (0us) | Total: 0.1% (867us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_url` (1)

### `memo`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:15` | Self: 0.0% (0us) | Total: 0.1% (845us) | Samples: 0

**Called by:**
- `StateMachine` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:19` | Self: 0.0% (0us) | Total: 0.1% (898us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `process`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:60` | Self: 0.0% (0us) | Total: 0.3% (2.9ms) | Samples: 0

**Called by:**
- `toJSONSchema` (2)
- `pipeProcessor` (1)

**Calls:**
- `objectProcessor` (1)
- `objectProcessor` (1)
- `pipeProcessor` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\body.js:19` | Self: 0.0% (0us) | Total: 0.1% (907us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `StateMachine`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:339` | Self: 0.0% (0us) | Total: 0.1% (845us) | Samples: 0

**Called by:**
- `createMachine` (1)

**Calls:**
- `memo` (1)

### `readonly`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1036` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodReadonly` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\connection.js:9` | Self: 0.0% (0us) | Total: 0.1% (986us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:204` | Self: 0.0% (0us) | Total: 0.8% (6.5ms) | Samples: 0

**Calls:**
- `async bootstrap` (3)
- `async bootstrap` (1)

### `registerExportCommand`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\export.ts:109` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `createProgram` (1)

**Calls:**
- `argument` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\jws\index.js:2` | Self: 0.0% (0us) | Total: 0.1% (854us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `load`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2635` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `parseFrontmatter` (1)

**Calls:**
- `loadDocuments` (1)

### `_M`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (955us) | Samples: 0

**Called by:**
- `bound extend` (1)

**Calls:**
- `$i` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\CSSStyleDeclaration.js:147` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\project\fileProjectPersistence.ts:407` | Self: 0.0% (0us) | Total: 0.1% (925us) | Samples: 0

**Calls:**
- `registerScopedService` (1)

### `node:http`
`node:http:2` | Self: 0.0% (0us) | Total: 0.6% (5.1ms) | Samples: 0

**Calls:**
- `anonymous` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\crypto\browser\crypto.js:20` | Self: 0.0% (0us) | Total: 0.1% (993us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-recorder.js:7` | Self: 0.0% (0us) | Total: 0.1% (854us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:3` | Self: 0.0% (0us) | Total: 0.1% (909us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `zt`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodObject` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\ask-user-question\ask-user-question.ts:23` | Self: 0.0% (0us) | Total: 0.1% (866us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\human\utils\watch.ts:292` | Self: 0.0% (0us) | Total: 0.1% (907us) | Samples: 0

**Calls:**
- `createMachine` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:219` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `node:crypto`
`node:crypto:2` | Self: 0.0% (0us) | Total: 1.0% (8.1ms) | Samples: 0

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\read\read.ts:23` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Calls:**
- `_number` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ip-address.js:27` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\spawn\spawnTool.ts:67` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `toInputJsonSchema` (1)

### `_url`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:85` | Self: 0.0% (0us) | Total: 0.1% (867us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `ZodURL` (1)

### `(module)`
`D:\kimi\kimi-code\packages\oauth\src\managed-usage.ts:61` | Self: 0.0% (0us) | Total: 0.1% (996us) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\tokenHandler.js:4` | Self: 0.0% (0us) | Total: 0.3% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\oauth\src\managed-kimi-code.ts:329` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `replace` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gcp-metadata\build\src\index.js:65` | Self: 0.0% (0us) | Total: 0.2% (2.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\git.ts:22` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1811` | Self: 0.0% (0us) | Total: 0.1% (839us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `defineLazy` (1)

### `node:net`
`node:net:2` | Self: 0.0% (0us) | Total: 1.1% (8.5ms) | Samples: 0

**Calls:**
- `anonymous` (3)

### `(module)`
`bun:wrap:1` | Self: 0.0% (0us) | Total: 13.8% (103.7ms) | Samples: 0

**Calls:**
- `for` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\index.js:3` | Self: 0.0% (0us) | Total: 1.6% (12.4ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `record`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:684` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodRecord` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\resolve.js:6` | Self: 0.0% (0us) | Total: 0.1% (958us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `parseEvents`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2570` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `loadDocuments` (1)

**Calls:**
- `readDocument` (1)

### `(module)`
`D:\kimi\kimi-code\packages\oauth\src\managed-usage.ts:85` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `object` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\environment\environmentDefaults.ts:57` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Calls:**
- `createEnvironmentPath` (1)

### `loadDocuments`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2591` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `load` (1)

**Calls:**
- `parseEvents` (1)

### `_string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:7` | Self: 0.0% (0us) | Total: 1.7% (13.1ms) | Samples: 0

**Called by:**
- `string` (9)
- `(module)` (1)

**Calls:**
- `ZodString` (10)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\2019.js:10` | Self: 0.0% (0us) | Total: 0.1% (989us) | Samples: 0

**Calls:**
- `bound require` (1)

### `ZodEnum`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.5% (3.7ms) | Samples: 0

**Called by:**
- `_enum` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\index.js:3` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate-actors.cjs.js:5` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\internal\re.js:59` | Self: 0.0% (0us) | Total: 1.2% (8.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `createToken` (1)

### `(module)`
`D:\kimi\kimi-code\apps\kimi-code\src\i18n\index.ts:52` | Self: 0.0% (0us) | Total: 3.2% (24.1ms) | Samples: 0

**Calls:**
- `flattenMessages` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\config\index.js:6` | Self: 0.0% (0us) | Total: 0.3% (2.5ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\yauzl\index.js:2` | Self: 0.0% (0us) | Total: 15.1% (113.5ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `setGlobalDispatcher`
`D:\kimi\kimi-code\node_modules\undici\lib\global.js:41` | Self: 0.0% (0us) | Total: 0.1% (957us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `Dispatcher1Wrapper` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:8` | Self: 0.0% (0us) | Total: 4.6% (34.7ms) | Samples: 0

**Calls:**
- `bound require` (10)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:127` | Self: 0.0% (0us) | Total: 0.4% (3.4ms) | Samples: 0

**Called by:**
- `init` (3)

**Calls:**
- `init` (3)

### `flattenMessages`
`D:\kimi\kimi-code\apps\kimi-code\src\i18n\index.ts:42` | Self: 0.0% (0us) | Total: 3.2% (24.1ms) | Samples: 0

**Called by:**
- `flattenMessages` (1)

**Calls:**
- `set` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\index.js:23` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\webidl\index.js:5` | Self: 0.0% (0us) | Total: 0.1% (955us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `async handleDoctor`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:63` | Self: 0.0% (0us) | Total: 0.1% (952us) | Samples: 0

**Calls:**
- `map` (1)

### `readDocument`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2525` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `parseEvents` (1)

**Calls:**
- `parseNode` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:30` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `_catch`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:986` | Self: 0.0% (0us) | Total: 0.1% (985us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodCatch` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:6` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `MarkdownTokenizer`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (934us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `y` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\response.js:3` | Self: 0.0% (0us) | Total: 0.5% (3.8ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\data-url.js:4` | Self: 0.0% (0us) | Total: 0.1% (921us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `Dispatcher1Wrapper`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\dispatcher1-wrapper.js:68` | Self: 0.0% (0us) | Total: 0.1% (957us) | Samples: 0

**Called by:**
- `setGlobalDispatcher` (1)

**Calls:**
- `Dispatcher` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:5` | Self: 0.0% (0us) | Total: 0.4% (3.0ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:3` | Self: 0.0% (0us) | Total: 3.0% (22.8ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:596` | Self: 0.0% (0us) | Total: 0.1% (874us) | Samples: 0

**Calls:**
- `_default` (1)

### `realpathSync`
`node:fs:353` | Self: 0.0% (0us) | Total: 0.5% (3.9ms) | Samples: 0

**Called by:**
- `Zy` (1)

**Calls:**
- `::bunternal::` (1)

### `ZodNumberFormat`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `lA` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\jws\lib\sign-stream.js:4` | Self: 0.0% (0us) | Total: 0.1% (854us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodArray`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `aU` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:30` | Self: 0.0% (0us) | Total: 0.3% (2.9ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `aA`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodNumber` (1)

### `async bootstrap`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts:323` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Called by:**
- `async bootstrap` (2)

**Calls:**
- `createProgram` (1)
- `createProgram` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:979` | Self: 0.0% (0us) | Total: 0.1% (985us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:194` | Self: 0.0% (0us) | Total: 0.1% (892us) | Samples: 0

**Calls:**
- `bound require` (1)

### `node:http2`
`node:http2:2` | Self: 0.0% (0us) | Total: 1.2% (9.0ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `anonymous` (5)

### `(module)`
`D:\kimi\kimi-code\packages\pi-tui\src\utils.ts:4` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Calls:**
- `Segmenter` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2079` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `flattenMessages`
`D:\kimi\kimi-code\packages\i18n\src\i18n.ts:27` | Self: 0.0% (0us) | Total: 0.1% (833us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `set` (1)

### `_unknown`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:446` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `unknown` (1)

**Calls:**
- `ZodUnknown` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:828` | Self: 0.0% (0us) | Total: 0.6% (4.8ms) | Samples: 0

**Called by:**
- `init` (5)

**Calls:**
- `init` (5)

### `createArgument`
`D:\kimi\kimi-code\node_modules\commander\lib\command.js:308` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `argument` (1)

**Calls:**
- `Argument` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1030` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\core.js:22` | Self: 0.0% (0us) | Total: 0.3% (2.6ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:61` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `optional` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\proxy-agent.js:11` | Self: 0.0% (0us) | Total: 0.1% (857us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `int`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `bound int` (1)

**Calls:**
- `lA` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:52` | Self: 0.0% (0us) | Total: 0.3% (2.8ms) | Samples: 0

**Calls:**
- `copyDataProperties` (2)

### `node:_http_client`
`node:_http_client:10` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\configSection.ts:18` | Self: 0.0% (0us) | Total: 0.3% (2.2ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `bound require`
`[native code]` | Self: 0.0% (0us) | Total: 100.0% (858.3ms) | Samples: 0

**Called by:**
- `(anonymous)` (17)
- `(anonymous)` (16)
- `(anonymous)` (10)
- `(anonymous)` (10)
- `(anonymous)` (10)
- `(anonymous)` (9)
- `(anonymous)` (9)
- `(anonymous)` (9)
- `(anonymous)` (8)
- `(anonymous)` (8)
- `(anonymous)` (7)
- `(anonymous)` (7)
- `(anonymous)` (6)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
- `(anonymous)` (5)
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
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)
- `(anonymous)` (1)

**Calls:**
- `require` (376)
- `anonymous` (13)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getCredentials.js:34` | Self: 0.0% (0us) | Total: 0.1% (943us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `array`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:543` | Self: 0.0% (0us) | Total: 1.1% (8.2ms) | Samples: 0

**Called by:**
- `(module)` (4)
- `(module)` (1)

**Calls:**
- `_array` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:11` | Self: 0.0% (0us) | Total: 0.1% (926us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws-sdk\util-format-url\dist-cjs\index.js:1` | Self: 0.0% (0us) | Total: 0.1% (926us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1398` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `(anonymous)` (2)
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\packages\pi-tui\src\components\markdown.ts:315` | Self: 0.0% (0us) | Total: 0.1% (934us) | Samples: 0

**Calls:**
- `MarkdownTokenizer` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\persistence\interface\atomicDocumentStore.ts:21` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `createDecorator` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:115` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `l` (1)

**Calls:**
- `get value` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\mcpConfig\configSection.ts:20` | Self: 0.0% (0us) | Total: 0.9% (6.9ms) | Samples: 0

**Calls:**
- `(anonymous)` (2)

### `unknown`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:499` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_unknown` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2412` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `object` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\ecdsa-sig-formatter.js:5` | Self: 0.0% (0us) | Total: 0.1% (837us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:5` | Self: 0.0% (0us) | Total: 0.1% (900us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\snapshot-agent.js:5` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js:141` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `AdhocDebugLogger` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\smol-toml\dist\parse.js:148` | Self: 0.0% (0us) | Total: 0.2% (1.6ms) | Samples: 0

**Called by:**
- `validateConfigTomlV2` (1)

**Calls:**
- `parseKey` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:884` | Self: 0.0% (0us) | Total: 0.9% (6.9ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:20` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\codegen\index.js:5` | Self: 0.0% (0us) | Total: 0.1% (938us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:551` | Self: 0.0% (0us) | Total: 0.6% (4.8ms) | Samples: 0

**Called by:**
- `init` (5)

**Calls:**
- `init` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\errors.js:4` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\mcpCore\config-override.ts:21` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `clone` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\fast-uri\index.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:44` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `flattenMessages`
`D:\kimi\kimi-code\apps\kimi-code\src\i18n\index.ts:44` | Self: 0.0% (0us) | Total: 9.6% (72.4ms) | Samples: 0

**Called by:**
- `flattenMessages` (2)
- `(module)` (1)

**Calls:**
- `flattenMessages` (2)
- `flattenMessages` (1)

### `ZodObject`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `zt` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\prefixItems.js:3` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\turnOps.ts:82` | Self: 0.0% (0us) | Total: 0.1% (899us) | Samples: 0

**Calls:**
- `_array` (1)

### `node:readline/promises`
`node:readline/promises:2` | Self: 0.0% (0us) | Total: 0.5% (4.1ms) | Samples: 0

**Calls:**
- `anonymous` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@noble\hashes\sha2.js:158` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `split` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:4` | Self: 0.0% (0us) | Total: 2.1% (16.1ms) | Samples: 0

**Calls:**
- `bound require` (9)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:24` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:1746` | Self: 0.0% (0us) | Total: 0.2% (2.0ms) | Samples: 0

**Calls:**
- `RegExp` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\agent\agentTool.ts:104` | Self: 0.0% (0us) | Total: 0.1% (921us) | Samples: 0

**Calls:**
- `toInputJsonSchema` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:10` | Self: 0.0% (0us) | Total: 0.1% (950us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\index.js:31` | Self: 0.0% (0us) | Total: 1.9% (14.4ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `toInputJsonSchema`
`D:\kimi\kimi-code\packages\agent-core-v2\src\tool\input-schema.ts:4` | Self: 0.0% (0us) | Total: 0.4% (3.6ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `toJSONSchema` (2)
- `finalize` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:59` | Self: 0.0% (0us) | Total: 0.3% (2.8ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:20` | Self: 0.0% (0us) | Total: 0.7% (5.3ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:10` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodCatch`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (985us) | Samples: 0

**Called by:**
- `_catch` (1)

**Calls:**
- `init` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\smol-toml\dist\parse.js:153` | Self: 0.0% (0us) | Total: 0.3% (2.4ms) | Samples: 0

**Called by:**
- `validateConfigTomlV2` (1)

**Calls:**
- `parseString` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\signal-exit\index.js:26` | Self: 0.0% (0us) | Total: 0.1% (974us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2832` | Self: 0.0% (0us) | Total: 0.1% (875us) | Samples: 0

**Calls:**
- `string` (1)

### `_custom`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:937` | Self: 0.0% (0us) | Total: 0.4% (3.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodCustom` (1)

### `node:child_process`
`node:child_process:532` | Self: 0.0% (0us) | Total: 0.8% (6.1ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `internal:streams/transform`
`internal:streams/transform:23` | Self: 0.0% (0us) | Total: 1.0% (8.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `objectProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:287` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `process` (1)

**Calls:**
- `process` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\parse.js:6` | Self: 0.0% (0us) | Total: 0.6% (4.5ms) | Samples: 0

**Called by:**
- `validateConfigTomlV2` (5)

**Calls:**
- `(anonymous)` (3)
- `(anonymous)` (1)
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\index.js:17` | Self: 0.0% (0us) | Total: 5.4% (40.6ms) | Samples: 0

**Calls:**
- `bound require` (6)

### `(module)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:283` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `$constructor` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1663` | Self: 0.0% (0us) | Total: 0.1% (874us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:921` | Self: 0.0% (0us) | Total: 0.4% (3.5ms) | Samples: 0

**Called by:**
- `(anonymous)` (2)
- `(anonymous)` (1)
- `anonymous` (1)

**Calls:**
- `generateFastpass` (3)
- `generateFastpass` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv4.js:28` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\ajv.js:5` | Self: 0.0% (0us) | Total: 0.9% (6.8ms) | Samples: 0

**Calls:**
- `bound require` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\token.js:8` | Self: 0.0% (0us) | Total: 4.3% (32.9ms) | Samples: 0

**Called by:**
- `anonymous` (8)

**Calls:**
- `bound require` (8)

### `ZodReadonly`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `readonly` (1)

**Calls:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:36` | Self: 0.0% (0us) | Total: 0.5% (3.9ms) | Samples: 0

**Calls:**
- `Zy` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:55` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `_enum`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:788` | Self: 0.0% (0us) | Total: 0.5% (3.7ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodEnum` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:181` | Self: 0.0% (0us) | Total: 0.1% (965us) | Samples: 0

**Calls:**
- `bound require` (1)

### `pipe`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1009` | Self: 0.0% (0us) | Total: 0.1% (839us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodPipe` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\runtimeConfig.js:8` | Self: 0.0% (0us) | Total: 0.1% (938us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:4` | Self: 0.0% (0us) | Total: 1.2% (8.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\index.js:3` | Self: 0.0% (0us) | Total: 0.8% (6.5ms) | Samples: 0

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:10` | Self: 0.0% (0us) | Total: 0.1% (931us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js:28` | Self: 0.0% (0us) | Total: 1.7% (13.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `(anonymous)` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:825` | Self: 0.0% (0us) | Total: 0.1% (985us) | Samples: 0

**Calls:**
- `_catch` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\oauth2client.js:20` | Self: 0.0% (0us) | Total: 0.1% (837us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\promise.ts:3` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Calls:**
- `Promise` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:21` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:6` | Self: 0.0% (0us) | Total: 0.1% (974us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\headers.js:11` | Self: 0.0% (0us) | Total: 0.5% (3.8ms) | Samples: 0

**Called by:**
- `anonymous` (4)

**Calls:**
- `bound require` (4)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\spec\tools\exit-spec-mode\exit-spec-mode.ts:40` | Self: 0.0% (0us) | Total: 0.1% (925us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h2.js:68` | Self: 0.0% (0us) | Total: 1.6% (12.1ms) | Samples: 0

**Called by:**
- `anonymous` (8)

**Calls:**
- `bound require` (8)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:7` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:23` | Self: 0.0% (0us) | Total: 0.1% (993us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\standardwebhooks\dist\index.js:6` | Self: 0.0% (0us) | Total: 1.2% (9.0ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:538` | Self: 0.0% (0us) | Total: 0.1% (866us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_maxLength` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:22` | Self: 0.0% (0us) | Total: 0.4% (3.5ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1393` | Self: 0.0% (0us) | Total: 0.1% (862us) | Samples: 0

**Calls:**
- `clone` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\teardown\teardown.ts:25` | Self: 0.0% (0us) | Total: 0.1% (910us) | Samples: 0

**Calls:**
- `clone` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:2609` | Self: 0.0% (0us) | Total: 0.1% (898us) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:133` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `string` (1)
- `string` (1)

### `argument`
`D:\kimi\kimi-code\node_modules\commander\lib\command.js:328` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `registerExportCommand` (1)

**Calls:**
- `createArgument` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv-formats\dist\index.js:4` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:58` | Self: 0.0% (0us) | Total: 1.2% (9.1ms) | Samples: 0

**Called by:**
- `(module)` (2)
- `(module)` (1)

**Calls:**
- `optional` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\css-what\lib\commonjs\index.js:19` | Self: 0.0% (0us) | Total: 0.9% (6.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\backend\configSection.ts:33` | Self: 0.0% (0us) | Total: 1.3% (10.1ms) | Samples: 0

**Calls:**
- `array` (4)
- `string` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:415` | Self: 0.0% (0us) | Total: 0.1% (1.3ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\index.js:30` | Self: 0.0% (0us) | Total: 0.3% (2.3ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `ZodPipe`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (839us) | Samples: 0

**Called by:**
- `pipe` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:5` | Self: 0.0% (0us) | Total: 0.6% (5.1ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `_array`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:707` | Self: 0.0% (0us) | Total: 1.2% (9.1ms) | Samples: 0

**Called by:**
- `array` (5)
- `(module)` (1)

**Calls:**
- `ZodArray` (5)
- `ZodArray` (1)

### `registerScopedService`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts:65` | Self: 0.0% (0us) | Total: 0.1% (925us) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `findIndex` (1)

### `findIndex`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (925us) | Samples: 0

**Called by:**
- `registerScopedService` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\scan.js:3` | Self: 0.0% (0us) | Total: 1.6% (12.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `collectEnvDeprecations`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:152` | Self: 0.0% (0us) | Total: 0.1% (893us) | Samples: 0

**Called by:**
- `validateConfigTomlV2` (1)

**Calls:**
- `walkEnvBindings` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\commander\index.js:2` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:10` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1455` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `Address6` (1)

### `generateFastpass`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:896` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `compile` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:552` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\semver\index.js:34` | Self: 0.0% (0us) | Total: 0.1% (967us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:139` | Self: 0.0% (0us) | Total: 0.1% (838us) | Samples: 0

**Called by:**
- `map` (1)

**Calls:**
- `repeat` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:1243` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Calls:**
- `record` (1)

### `readBlockMapping`
`D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs:2338` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `parseNode` (1)

**Calls:**
- `parseNode` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getToken.js:17` | Self: 0.0% (0us) | Total: 0.3% (2.2ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\index.js:13` | Self: 0.0% (0us) | Total: 0.1% (958us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\googleToken.js:18` | Self: 0.0% (0us) | Total: 0.4% (3.2ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\backend\configSection.ts:24` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Calls:**
- `string` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\validation\index.js:10` | Self: 0.0% (0us) | Total: 0.1% (861us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\tools\review\review.ts:17` | Self: 0.0% (0us) | Total: 0.1% (835us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\proper-lockfile\lib\lockfile.js:5` | Self: 0.0% (0us) | Total: 0.1% (985us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `split`
`D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js:17` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `fromBig` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:117` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Calls:**
- `Set` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\getToken.js:8` | Self: 0.0% (0us) | Total: 4.6% (34.7ms) | Samples: 0

**Called by:**
- `anonymous` (10)

**Calls:**
- `bound require` (10)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:3` | Self: 0.0% (0us) | Total: 0.3% (2.4ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:27` | Self: 0.0% (0us) | Total: 0.1% (957us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:3` | Self: 0.0% (0us) | Total: 0.1% (884us) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\endpoints\index.js:1` | Self: 0.0% (0us) | Total: 0.5% (4.4ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\socks5-proxy-agent.js:8` | Self: 0.0% (0us) | Total: 0.1% (857us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodDefault`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.3% (2.4ms) | Samples: 0

**Called by:**
- `_default` (2)

**Calls:**
- `init` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@mozilla\readability\index.js:2` | Self: 0.0% (0us) | Total: 0.5% (3.9ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\jwtclient.js:17` | Self: 0.0% (0us) | Total: 0.4% (3.2ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client.js:9` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1610` | Self: 0.0% (0us) | Total: 0.4% (3.2ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `init` (2)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1407` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `array` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\superAgent\configSection.ts:106` | Self: 0.0% (0us) | Total: 0.2% (1.8ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:20` | Self: 0.0% (0us) | Total: 0.1% (898us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\signature-v4\dist-cjs\index.js:1` | Self: 0.0% (0us) | Total: 0.8% (6.6ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\index.js:72` | Self: 0.0% (0us) | Total: 0.2% (1.6ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\loop\turnEvents.ts:202` | Self: 0.0% (0us) | Total: 0.5% (3.9ms) | Samples: 0

**Calls:**
- `_number` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:12` | Self: 0.0% (0us) | Total: 0.1% (955us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodArray`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 1.1% (8.8ms) | Samples: 0

**Called by:**
- `_array` (5)
- `clone` (1)

**Calls:**
- `init` (6)

### `ZodUnknown`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:61` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `pA` (1)

**Calls:**
- `l` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:32` | Self: 0.0% (0us) | Total: 0.5% (4.3ms) | Samples: 0

**Called by:**
- `(anonymous)` (3)

**Calls:**
- `clone` (3)

### `_boolean`
`D:\kimi\kimi-code\node_modules\zod\v4\core\api.js:369` | Self: 0.0% (0us) | Total: 0.1% (1.3ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `ZodBoolean` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\os\bash\bash.ts:25` | Self: 0.0% (0us) | Total: 0.1% (964us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\commander\lib\argument.js:1` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `experimentalFromToml`
`D:\kimi\kimi-code\packages\agent-core-v2\src\app\flag\flag.ts:46` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `transformTomlData` (1)

**Calls:**
- `fromEntries` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\xstate\dist\xstate.cjs.js:7` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv-formats\dist\limit.js:4` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `string`
`D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js:89` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `RegExp` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:22` | Self: 0.0% (0us) | Total: 0.9% (7.0ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `(anonymous)` (3)
- `mergeDefs` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:116` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `init` (3)

**Calls:**
- `defineLazy` (2)
- `defineLazy` (1)

### `normalizeMetadata`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts:145` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `parseSkillText` (1)

**Calls:**
- `normalizeVerify` (1)

### `forEach`
`[native code]` | Self: 0.0% (0us) | Total: 0.4% (3.1ms) | Samples: 0

**Called by:**
- `DualOptions` (1)

**Calls:**
- `mapIterationNext` (1)

### `internal:readline/interface`
`internal:readline/interface:36` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `finalize`
`D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js:296` | Self: 0.0% (0us) | Total: 0.2% (1.6ms) | Samples: 0

**Called by:**
- `toInputJsonSchema` (1)

**Calls:**
- `flattenRef` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\features\swarm\tools\agent-swarm\agent-swarm.ts:23` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\cache\cachestorage.js:3` | Self: 0.0% (0us) | Total: 0.1% (913us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs:126` | Self: 0.0% (0us) | Total: 0.4% (3.5ms) | Samples: 0

**Calls:**
- `(anonymous)` (3)

### `pipeProcessor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\json-schema-processors.js:496` | Self: 0.0% (0us) | Total: 0.1% (921us) | Samples: 0

**Called by:**
- `process` (1)

**Calls:**
- `process` (1)

### `$constructor`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:55` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `defineProperty` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\BedrockTokenGenerator.js:8` | Self: 0.0% (0us) | Total: 4.6% (34.7ms) | Samples: 0

**Called by:**
- `anonymous` (10)

**Calls:**
- `bound require` (10)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\llhttp\constants.js:312` | Self: 0.0% (0us) | Total: 0.1% (971us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `enumToMap` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\api\index.js:5` | Self: 0.0% (0us) | Total: 0.1% (914us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\compile\validate\boolSchema.js:4` | Self: 0.0% (0us) | Total: 0.3% (2.6ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\applicator\index.js:4` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\client-h1.js:57` | Self: 0.0% (0us) | Total: 0.2% (1.8ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `node:_http_outgoing`
`node:_http_outgoing:2` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `Dispatcher`
`[native code]` | Self: 0.0% (0us) | Total: 0.1% (957us) | Samples: 0

**Called by:**
- `Dispatcher1Wrapper` (1)

**Calls:**
- `EventEmitter` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1306` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(module)`
`D:\kimi\kimi-code\packages\core\src\llm\builtin\provider\anthropic.ts:10` | Self: 0.0% (0us) | Total: 0.1% (873us) | Samples: 0

**Calls:**
- `createRequester` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:375` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `_gt` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\_base\utils\isoDateTime.ts:8` | Self: 0.0% (0us) | Total: 0.1% (969us) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:7` | Self: 0.0% (0us) | Total: 0.1% (921us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\api\api-request.js:5` | Self: 0.0% (0us) | Total: 0.1% (909us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\externalclient.js:18` | Self: 0.0% (0us) | Total: 0.1% (960us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\cssom\lib\parse.js:451` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `get ownEvents`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:288` | Self: 0.0% (0us) | Total: 0.1% (845us) | Samples: 0

**Called by:**
- `(anonymous)` (1)

**Calls:**
- `filter` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:24` | Self: 0.0% (0us) | Total: 0.2% (1.7ms) | Samples: 0

**Called by:**
- `anonymous` (2)

**Calls:**
- `bound require` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\dispatcher\agent.js:3` | Self: 0.0% (0us) | Total: 0.1% (952us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:176` | Self: 0.0% (0us) | Total: 0.1% (913us) | Samples: 0

**Calls:**
- `bound require` (1)

### `_initialize`
`D:\kimi\kimi-code\node_modules\xstate\dist\StateMachine-1fa46288.cjs.js:130` | Self: 0.0% (0us) | Total: 0.1% (907us) | Samples: 0

**Called by:**
- `StateMachine` (1)

**Calls:**
- `formatTransitions` (1)

### `ZodCustom`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.4% (3.0ms) | Samples: 0

**Called by:**
- `_custom` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\graceful-fs\graceful-fs.js:34` | Self: 0.0% (0us) | Total: 0.6% (4.6ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `debuglog` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\interceptor\cache.js:8` | Self: 0.0% (0us) | Total: 0.1% (883us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `ZodRecord`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `record` (2)

**Calls:**
- `init` (1)
- `init` (1)

### `internal:streams/duplex`
`internal:streams/duplex:2` | Self: 0.0% (0us) | Total: 1.1% (8.5ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `anonymous` (3)

### `ZodBoolean`
`D:\kimi\kimi-code\node_modules\zod\v4\core\core.js:40` | Self: 0.0% (0us) | Total: 0.1% (1.3ms) | Samples: 0

**Called by:**
- `_boolean` (1)

**Calls:**
- `init` (1)

### `node:tls`
`node:tls:811` | Self: 0.0% (0us) | Total: 0.8% (6.1ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `(anonymous)` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:1002` | Self: 0.0% (0us) | Total: 0.1% (839us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:54` | Self: 0.0% (0us) | Total: 0.1% (1.2ms) | Samples: 0

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\client\index.js:7` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\picomatch\lib\picomatch.js:3` | Self: 0.0% (0us) | Total: 1.6% (12.4ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:777` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `cached` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\param-bytes-for-alg.js:9` | Self: 0.0% (0us) | Total: 0.1% (837us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `getParamSize` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1524` | Self: 0.0% (0us) | Total: 0.5% (3.7ms) | Samples: 0

**Called by:**
- `init` (2)

**Calls:**
- `RegExp` (2)

### `_default`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:930` | Self: 0.0% (0us) | Total: 0.3% (2.4ms) | Samples: 0

**Called by:**
- `(module)` (1)
- `(module)` (1)

**Calls:**
- `ZodDefault` (2)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\linkedom\commonjs\canvas.cjs:5` | Self: 0.0% (0us) | Total: 0.1% (871us) | Samples: 0

**Calls:**
- `bound require` (1)

### `async checkTomlFile`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\doctor.ts:201` | Self: 0.0% (0us) | Total: 0.1% (952us) | Samples: 0

**Called by:**
- `async checkTomlFile` (1)

**Calls:**
- `text` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\socks\build\client\socksclient.js:17` | Self: 0.0% (0us) | Total: 0.7% (5.5ms) | Samples: 0

**Called by:**
- `anonymous` (5)

**Calls:**
- `bound require` (5)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js:18` | Self: 0.0% (0us) | Total: 0.1% (854us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@modelcontextprotocol\sdk\dist\esm\types.js:334` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `record` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:163` | Self: 0.0% (0us) | Total: 0.1% (867us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:3` | Self: 0.0% (0us) | Total: 2.9% (22.3ms) | Samples: 0

**Calls:**
- `bound require` (16)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\mirrorAgentRun.ts:62` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `parse`
`D:\kimi\kimi-code\node_modules\commander\lib\command.js:1075` | Self: 0.0% (0us) | Total: 0.4% (3.1ms) | Samples: 0

**Called by:**
- `async bootstrap` (1)

**Calls:**
- `_parseCommand` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:922` | Self: 0.0% (0us) | Total: 0.3% (2.7ms) | Samples: 0

**Called by:**
- `(anonymous)` (1)
- `(anonymous)` (1)
- `anonymous` (1)

**Calls:**
- `anonymous` (3)

### `(anonymous)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\session\subagent\mirrorAgentRun.ts:66` | Self: 0.0% (0us) | Total: 0.1% (1.4ms) | Samples: 0

**Called by:**
- `(module)` (1)

**Calls:**
- `string` (1)

### `(module)`
`D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\web-search\web-search.ts:60` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `node:http2`
`node:http2:4111` | Self: 0.0% (0us) | Total: 0.1% (918us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `anonymous` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:25` | Self: 0.0% (0us) | Total: 0.1% (865us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-utils.js:11` | Self: 0.0% (0us) | Total: 0.1% (894us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`node:child_process:915` | Self: 0.0% (0us) | Total: 0.8% (6.1ms) | Samples: 0

**Called by:**
- `node:child_process` (1)

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\core\util.js:10` | Self: 0.0% (0us) | Total: 0.2% (1.9ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `DualOptions`
`D:\kimi\kimi-code\node_modules\commander\lib\option.js:270` | Self: 0.0% (0us) | Total: 0.4% (3.1ms) | Samples: 0

**Called by:**
- `_parseOptionsImplied` (1)

**Calls:**
- `forEach` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\index.js:18` | Self: 0.0% (0us) | Total: 0.3% (2.6ms) | Samples: 0

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\awsclient.js:17` | Self: 0.0% (0us) | Total: 0.1% (898us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\websocket\websocket.js:7` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:31` | Self: 0.0% (0us) | Total: 0.1% (857us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js:532` | Self: 0.0% (0us) | Total: 0.1% (925us) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `init` (1)

### `validateConfigTomlV2`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts:95` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `async (anonymous)` (1)

**Calls:**
- `transformTomlData` (1)

### `(module)`
`D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js:1102` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `unknown` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\google-auth-library\build\src\auth\googleauth.js:27` | Self: 0.0% (0us) | Total: 0.4% (3.2ms) | Samples: 0

**Called by:**
- `anonymous` (3)

**Calls:**
- `bound require` (3)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\@aws\bedrock-token-generator\dist\index.js:12` | Self: 0.0% (0us) | Total: 0.2% (2.1ms) | Samples: 0

**Calls:**
- `bound require` (2)

### `(module)`
`D:\kimi\kimi-code\apps\kimi-code\src\cli\sub\web\legacy-kill.ts:304` | Self: 0.0% (0us) | Total: 0.1% (1.1ms) | Samples: 0

**Calls:**
- `(anonymous)` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js:1454` | Self: 0.0% (0us) | Total: 0.2% (1.5ms) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `map` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js:1613` | Self: 0.0% (0us) | Total: 0.1% (1.0ms) | Samples: 0

**Called by:**
- `init` (1)

**Calls:**
- `defineLazy` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\util.js:5` | Self: 0.0% (0us) | Total: 0.1% (936us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\ajv\dist\vocabularies\draft7.js:6` | Self: 0.0% (0us) | Total: 0.1% (934us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

### `(anonymous)`
`D:\kimi\kimi-code\node_modules\undici\lib\mock\mock-client.js:5` | Self: 0.0% (0us) | Total: 0.1% (894us) | Samples: 0

**Called by:**
- `anonymous` (1)

**Calls:**
- `bound require` (1)

## Files

| Self% | Self | File |
|------:|-----:|------|
| 75.7% | 567.5ms | `[native code]` |
| 5.0% | 37.6ms | `D:\kimi\kimi-code\node_modules\zod\v4\classic\schemas.js` |
| 1.8% | 13.6ms | `D:\kimi\kimi-code\node_modules\@anthropic-ai\claude-agent-sdk\sdk.mjs` |
| 1.7% | 13.4ms | `D:\kimi\kimi-code\node_modules\gaxios\build\cjs\src\gaxios.js` |
| 1.3% | 9.8ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\util.js` |
| 1.2% | 8.9ms | `D:\kimi\kimi-code\node_modules\semver\internal\re.js` |
| 1.1% | 8.6ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\schemas.js` |
| 1.1% | 8.3ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\core.js` |
| 0.8% | 6.1ms | `node:child_process` |
| 0.6% | 4.6ms | `node:util` |
| 0.5% | 4.4ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\api.js` |
| 0.5% | 3.9ms | `internal:validators` |
| 0.4% | 3.2ms | `D:\kimi\kimi-code\packages\pi-tui\src\tui-main-screen.ts` |
| 0.3% | 2.7ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\to-json-schema.js` |
| 0.3% | 2.4ms | `D:\kimi\kimi-code\node_modules\zod\v4\core\checks.js` |
| 0.3% | 2.4ms | `D:\kimi\kimi-code\node_modules\smol-toml\dist\primitive.js` |
| 0.3% | 2.2ms | `D:\kimi\kimi-code\apps\kimi-code\src\cli\main.ts` |
| 0.2% | 2.1ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\permissionPolicy\policies\bash-read-only-specs.ts` |
| 0.2% | 1.9ms | `internal:util/inspect` |
| 0.2% | 1.8ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\tower\protocol\store.ts` |
| 0.2% | 1.6ms | `D:\kimi\kimi-code\node_modules\smol-toml\dist\struct.js` |
| 0.2% | 1.6ms | `D:\kimi\kimi-code\node_modules\openai\lib\AssistantStream.mjs` |
| 0.2% | 1.5ms | `D:\kimi\kimi-code\node_modules\ip-address\dist\ipv6.js` |
| 0.2% | 1.5ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\skill\catalog\parser.ts` |
| 0.2% | 1.5ms | `D:\kimi\kimi-code\packages\minidb\src\store.ts` |
| 0.1% | 1.4ms | `D:\kimi\kimi-code\node_modules\fast-uri\lib\schemes.js` |
| 0.1% | 1.4ms | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\jwsSign.js` |
| 0.1% | 1.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\environment\environmentDefaults.ts` |
| 0.1% | 1.2ms | `D:\kimi\kimi-code\node_modules\google-logging-utils\build\src\logging-utils.js` |
| 0.1% | 1.2ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\agent\tools\github\github-tools.ts` |
| 0.1% | 1.1ms | `internal:fs/streams` |
| 0.1% | 1.1ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\instantiation.ts` |
| 0.1% | 1.1ms | `D:\kimi\kimi-code\node_modules\js-yaml\dist\js-yaml.mjs` |
| 0.1% | 1.1ms | `D:\kimi\kimi-code\apps\kimi-code\src\cli\commands.ts` |
| 0.1% | 1.1ms | `D:\kimi\kimi-code\node_modules\@noble\hashes\_u64.js` |
| 0.1% | 1.0ms | `D:\kimi\kimi-code\node_modules\commander\lib\argument.js` |
| 0.1% | 1.0ms | `D:\kimi\kimi-code\node_modules\undici\lib\web\fetch\index.js` |
| 0.1% | 1.0ms | `D:\kimi\kimi-code\packages\agent-core-v2\src\tool\toolContract.ts` |
| 0.1% | 1.0ms | `D:\kimi\kimi-code\packages\i18n\src\locales\zh.ts` |
| 0.1% | 1.0ms | `node:_http_server` |
| 0.1% | 992us | `D:\kimi\kimi-code\node_modules\@agentclientprotocol\sdk\dist\schema\zod.gen.js` |
| 0.1% | 977us | `D:\kimi\kimi-code\node_modules\htmlparser2\dist\esm\Tokenizer.js` |
| 0.1% | 971us | `D:\kimi\kimi-code\node_modules\undici\lib\llhttp\utils.js` |
| 0.1% | 964us | `D:\kimi\kimi-code\node_modules\zod\v4\core\registries.js` |
| 0.1% | 957us | `node:events` |
| 0.1% | 952us | `D:\kimi\kimi-code\node_modules\undici\lib\web\eventsource\eventsource.js` |
| 0.1% | 943us | `D:\kimi\kimi-code\node_modules\google-auth-library\build\src\gtoken\getCredentials.js` |
| 0.1% | 934us | `D:\kimi\kimi-code\node_modules\marked\lib\marked.esm.js` |
| 0.1% | 930us | `D:\kimi\kimi-code\packages\agent-core-v2\src\features\externalHooks\configSection.ts` |
| 0.1% | 925us | `D:\kimi\kimi-code\packages\agent-core-v2\src\_base\di\scope.ts` |
| 0.1% | 925us | `D:\kimi\kimi-code\node_modules\@smithy\core\dist-cjs\submodules\protocols\index.js` |
| 0.1% | 907us | `D:\kimi\kimi-code\node_modules\xstate\dist\raise-16ff4f94.cjs.js` |
| 0.1% | 904us | `D:\kimi\kimi-code\packages\agent-core-v2\src\provider-catalog\model\catalog.ts` |
| 0.1% | 893us | `D:\kimi\kimi-code\apps\kimi-code\src\cli\v2\validate-config.ts` |
| 0.1% | 875us | `D:\kimi\kimi-code\node_modules\zod\v4\core\regexes.js` |
| 0.1% | 873us | `D:\kimi\kimi-code\packages\core\src\llm\requester.ts` |
| 0.1% | 857us | `D:\kimi\kimi-code\node_modules\ip-address\dist\v6\constants.js` |
| 0.1% | 841us | `D:\kimi\kimi-code\packages\agent-core-v2\src\app\git\gitService.ts` |
| 0.1% | 837us | `D:\kimi\kimi-code\node_modules\ecdsa-sig-formatter\src\param-bytes-for-alg.js` |
