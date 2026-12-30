# 在隔离的环境里写测试

测试配置加载、文件读写或消息格式时，可以单独导入 `@moonshot-ai/testkit/fixtures`。Vitest 用例通过 `@moonshot-ai/testkit/vitest` 的 `homeFixtures()` 获取独立目录。需要启动引擎、发送 prompt 时，使用[已有的 KAP 场景夹具](kap-scenarios.md)。

## Released session corpora

Sessions written by published `@moonshot-ai/kimi-code` versions live in [corpus/](../corpus/). From `@moonshot-ai/testkit/fixtures`, use `releasedCorpora()` to list them, `releasedCorpus(version)` to select a version, or `latestRichCorpus()` to select the highest numeric version with the rich recipe. `installCorpus(corpus, home)` installs its product data into a test home with relocated paths, leaving expected snapshots in the corpus. `installedCorpusText(corpus, file, home)` reads a corpus file with the same path replacements. The captured session lives under a `sessions/wd_<folder>_<hash>/` folder named after the workspace it was written in; installing renames that folder, and every mention of it, to the name the product derives from the test home's workspace, the same way an upgraded user's workspace keeps its folder. `installedCorpusPath(corpus, file, home)` gives where a corpus file ends up. `installNewerReleaseSession(home, title)` writes the opposite case, a session that a newer release wrote: its `state.json` carries the title as both title and last prompt, its main `wire.jsonl` header asks for wire protocol 99.0, and `projects.json` and `session_index.jsonl` list it under the workspace folder, so every client lists it but refuses to open it with `NEWER_RELEASE_SESSION_PROBLEM`. It replaces both catalog files, so install it before the product first starts. `installKimiCliSession(home, { prompt, answer })` leaves kimi-cli data in the test home's `~/.kimi`: `kimi.json` lists the test workspace, and `sessions/<md5 of the workspace path>/<uuid>/` holds a one-exchange session (`context.jsonl`, `state.json` titled with the prompt), so the terminal UI offers to migrate it at its first start.

Run `pnpm qa:capture-released <version>` from the repository root to add a corpus. Pass `--interactive` to capture one completed turn through the release’s KAP server. This recipe retains the persisted title and last prompt so a client can reopen it through the session list. Pass `--tools` to capture one `-p` turn in which the model calls a tool with an empty argument string and reads a picture. Release 2.4.1 stores the picture as a `blobref:` with a file under `blobs/`; release 2.7.2 stores the call as `args: ""` and the picture under `media/`. Files directly under `blobs/` and `media/` are kept byte for byte. Published corpora are never rewritten.

## 给每个用例独立的配置和工作区

下面是可以放进 `packages/testkit/test/` 的完整 Vitest 文件。它写入真实的 TOML 文件，并检查读取方会看到的权限配置。

```ts
import { readFile } from 'node:fs/promises';

import { writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<HomeFixtures>(homeFixtures());

test('writes manual permissions to the test config', async ({ testHome }) => {
  const path = await writeKimiConfig(testHome.dataDir, {
    defaultPermissionMode: 'manual',
  });

  expect(await readFile(path, 'utf8')).toContain('default_permission_mode = "manual"');
});
```

`testHome.dataDir` 放 `config.toml` 和产品数据，`testHome.workspace` 放待处理的项目文件，`testHome.home` 可以作为被测程序的 `HOME`。夹具在用例结束时清理这三处目录。手动创建时，用 `createTestHome()` 取得同样的对象，在 `finally` 里执行 `await home.remove()`。删除测试自己建的其他临时目录，用 `await removeDirectory(path)`，不要用带 `maxRetries` 的 `rm`：`removeDirectory` 遇到被占用或受保护的文件（`EBUSY`、`EPERM` 等）时整体重试约 5 秒，仍删不掉就报错并写出那个文件的路径；`rm` 的 `maxRetries` 在每层目录各重试一遍，深处一个删不掉的文件会让清理挂上几分钟甚至更久。目录名里带 `UNUSUAL_PATH_PART`（一个空格加一个中文字符），用例拼 shell 命令、写正则或比对显示出来的路径时，要按带空格、非 ASCII 字符的路径来写：命令里的路径加引号，正则不用 `\S+` 截路径。[临时目录和配置用例](../test/fixtures.test.ts)

测试目录里要放一个指向别处（例如仓库）的目录链接时，用 `home.linkDirectory(target, path)`，不要自己调 `symlink`。`home.remove()` 会先逐个解开这些链接，解不开就报错停下；在 Windows 上，`rm` 删不掉链接时可能顺着它删掉目标里的文件。只有 `home.remove()` 知道有哪些链接：`removeDirectory(path)` 和 `useIsolatedTestProcess()` 在文件结束时的清理都不知道，所以用它指向仓库的单测要自己在 `finally` 里执行 `await home.remove()`。[链接用例](../test/fixtures.test.ts)

Windows Desktop 需要在清理时取证，可以把同步回调传给 `home.remove(onFirstFailure)` 或 `removeDirectory(path, onFirstFailure)`。回调只在第一次删除失败时触发，原有重试和错误照常生效。用 `windowsFileOwners(path)` 只读查询 Restart Manager，异步取证与删除重试并行。空结果不证明之前没有占用。只关联当前隔离目录内的进程，PID 要和创建时间一起比较，不能据文件名、锁持有者名单或启动过的 PID 终止进程。

用例失败、要附上产品留下的记录时，用 `await productRecords(home)`：它列出 `dataDir/logs/` 下的所有文件（名字是 `product-log-<相对路径>`），以及每个会话目录里的文件，例如 `wire.jsonl`、会话日志和 `state.json`（名字是 `product-session-<会话 ID 前 8 位>/<会话目录里的相对路径>`）。工作区文件的历史副本（`file-history`）、在线标记（`presence`）和会话索引不在其中。记录的 `path` 指向列出时复制出来的快照（在 `home.root/product-records/` 下），不是产品目录里的原文件：产品收尾时可能还在原子写入（先写 `state.json.tmp.*` 再改名），之后再去复制原文件会碰上它已经不在；列出时就已消失的文件直接跳过。超过 `PRODUCT_RECORD_MAX_BYTES`（16 MiB）的文件不附原文，换成一条写明路径和大小的说明。[实现](../src/fixtures/home.ts)

要确认被测程序只改了该改的文件时，在动手前后各调用一次 `await snapshotDirectory(testHome.workspace)`，再用 `directoryChanges(before, after)` 取得新增、删除和内容变化的文件列表，空数组表示什么都没变。快照把每个文件的相对路径（统一用 `/` 分隔）映射到内容的 SHA-256，符号链接记录它指向的目标而不跟随，空目录不计入。预期某个文件变成指定内容时，把 `contentDigest(content)` 填进期望的快照再比较。[快照实现](../src/fixtures/snapshot.ts) · [用例](../test/fixtures.test.ts)

只需要检查序列化结果时，可以对 `kimiConfigToml(config)` 返回的字符串做断言。需要测试损坏的配置时，用 `raw` 附加故意写坏的 TOML。覆盖已有配置用 `mergeKimiConfig(base, override)`。同名 provider 或 model 的配置项会整体替换，hooks 数组会依次拼接。[配置写入与合并](../src/fixtures/config.ts)

要让产品连上假模型，用 `@moonshot-ai/testkit/model` 的 `fakeModelConfig(model, options)` 生成一份 provider 加 model 的配置，再交给 `writeKimiConfig`。第三个参数可以模拟 Windows 记事本存的文件：`{ bom: true, lineEndings: 'crlf' }` 在开头加 UTF-8 字节顺序标记、把换行换成 CRLF。`type` 选协议（默认 `kimi`），`capabilities`、`supportEfforts`、`defaultEffort` 写进这个 model 的表。只测配置界面、从不发 prompt 的用例不必启动假模型，传一个 `{ origin, baseUrl }` 地址即可。要第二个模型，再调用一次并传 `alias` 和指向同一 provider 的 `providerAlias`，把两份的 `models` 合在一起。顶层的 `defaultPermissionMode`、`defaultPlanMode` 直接写在 `KimiConfig` 上。[假模型配置](../src/model/provider-config.ts) · [ACP 配置界面用例](../../acp-server/test/config.test.ts)

需要真实的 git 仓库时，用 `await createGitRepository(dir, { files })`：它在 `dir` 初始化仓库，写入 `files`（相对路径到内容）并提交一次。要验证 worktree 相关的行为，用 `await createGitWorktree({ main, worktree }, { files })`：它在 `main` 建同样的仓库，再用 `git worktree add` 在 `worktree` 检出新分支。两者都调用系统的 `git`，提交身份和关闭签名用命令行参数指定，不改动全局 git 配置。同一个文件里要建很多份相同仓库时，先 `const template = await createGitRepositoryTemplate({ files })`，每个用例用 `await template.copyTo(dir)` 复制一份独立的仓库，比每次 `git init` 加提交快；用完调用 `template.dispose()`。用例里直接跑 git 命令并断言输出时，用同步的 `gitOutput(dir, ...args)`：它带上同样的提交身份，返回去掉末尾换行的 stdout，命令失败时抛错。要测拉取远端时卡住的情况（超时、取消），用 `const remote = await startHangingGitRemote()` 在本机回环地址起一个只接受连接、永不回应的 `git://` 服务，`remote.addTo(dir)` 把它加成 `origin`，并让 `origin/main` 指向当前 `HEAD`；`remote.connections` 是已接受的连接数，用完调用 `await remote.close()`。断言 Bash 工具打印的工作目录时，用 `bashPathOf(path)` 把本机路径换成 Git Bash 的写法：Windows 上 `C:\Users\me\app` 写成 `/c/Users/me/app`，其他平台原样返回。[git 夹具](../src/fixtures/git.ts)

## 浏览器场景的本地站点

`await startBrowserSite()` 在 `127.0.0.1` 的随机端口启动页面。`site.origin + '/save'` 上的 Save 按钮向服务器 POST；`site.origin + '/upload'` 上有标为 Receipt 的文件输入框，选择后 POST 文件名，取消后 POST 取消事件。`site.saves`、`site.files`、`site.cancels` 记录服务器实际收到的结果，不读取页面 DOM。用完在 `finally` 中 `await site.close()`，关闭监听和连接。新 E2E 通过 `browserSite: true` 自动管理这段生命周期。

## 挂一个假的 MCP 服务

仓库里所有测试用的 MCP 服务都来自这里，测试不要自己用 SDK 搭服务：`pnpm lint` 里的 `scripts/checks/test-doubles.mjs` 会拦下测试文件里新出现的 `new McpServer(`、`new StdioServerTransport(`、`new StreamableHTTPServerTransport(`、`new SSEServerTransport(`。两种服务共用同一份工具目录：每个工具有名字、描述、JSON Schema 和回复，给了 `callLog` 就把每次调用按行写进这个文件，用 `readMcpCalls(callLog)` 读回。

| 回复写法 | 服务返回什么 |
|---|---|
| 不写 `reply` | 文字 `<工具名> done` |
| `reply: 'found 2 pages'` | 这段固定文字 |
| `reply: { text: { argument: 'text' } }` | 调用参数 `text` 的值，也就是回显 |
| `reply: { text: { envNamedBy: 'name' } }` | 参数 `name` 所指的环境变量的值，没有就是空字符串 |
| `reply: { text: { cwd: true } }`、`{ text: { clientName: true } }` | 服务进程的工作目录、客户端在 initialize 时报的名字 |
| `reply: { text, structuredContent, meta, isError: true }` | 按字段组成结果；不写 `text` 就没有 `content` 文字块 |

工具上的 `delayMs` 让这次调用晚一点回复，目录上的 `hangListTools: true` 让 `tools/list` 永远不回，用来测客户端的超时；`toolsPerPage: 2` 让它每页只给 2 个工具，还有剩的就带 `nextCursor`，收到不是自己给出的 `cursor` 会报参数错误。

**stdio 服务**：`fakeMcpServer(name, options)` 返回 `mcp.json` 里的一项服务配置，产品按它启动一个真实的 stdio 进程。进程的生命周期也由选项决定：`startDelayMs` 晚一点再握手，`ignoreSigterm` 不理会 SIGTERM，`exitBeforeConnect: { code, stderr }` 写完 stderr 就退出，`exitAfterConnect: { whenFile, code, stderr }` 握手后等测试创建 `whenFile` 这个文件再退出（用信号而不是固定延时，握手再慢也不会提前退出），工具上的 `exitAfterReply` 回复之后退出。各种退出都可以加 `leaveChildLog`：退出前先在同一进程组里起一个子进程（最多活 60 秒），把它的 pid 写进这个文件，用 `readMcpLeftChildren(leaveChildLog)` 读回，用来断言客户端会不会把服务留下的后代进程一起结束。`closeStdoutAfterConnect: { whenFile }` 等 `whenFile` 出现后关掉自己的 stdout，进程继续活着、也不理会 stdin 关闭，模拟断了输出却不退出的服务。给了 `startLog`，进程启动时写一行 `{ server, cwd, pid }`，用 `readMcpStarts(startLog)` 读回，可以断言哪些服务在哪个目录启动过、进程还在不在。要从 spawn 的参数认出是哪台服务，用 `fakeMcpServerName(args)`。服务配置里的 `deferred: true` 让产品把这台服务的工具放到渐进加载后面。[MCP 夹具](../src/fixtures/mcp.ts)

要验证从 PATH 启动脚本的路径，给 `fakeMcpServer` 传 `shim: { binDir, args: ['two words', '你好 世界'], argvLog }`。`binDir` 放在测试自己的临时目录里；夹具在里面创建唯一命名的脚本（Windows 是 ASCII 的 `.cmd`，POSIX 是可执行的 `sh` 脚本）和 JSON 服务配置文件，返回的 `command` 是不带扩展名的裸命令。调用方按大小写不敏感的方式找到当前 PATH 键，用 `vi.stubEnv` 把 `binDir` 放到最前，条目用 `node:path` 的 `delimiter` 连接，并把返回配置里的 `env` 交给启动方。服务在握手前把实际收到的参数数组写入 `argvLog`；`JSON.parse(await readFile(argvLog, 'utf8'))` 应等于返回配置里的 `args`（配置文件路径加上传入的参数）。服务和临时目录仍由调用方关闭、删除。[脚本启动自测](../test/fixtures.test.ts)

**HTTP 服务**：`await startFakeMcpHttpServer({ tools, transport })` 在本机回环地址起一个服务，`transport` 是 `'streamable-http'`（默认）或 `'sse'`，返回的 `url` 交给客户端。每个客户端拿到自己的会话。`addTool`、`updateTool`、`removeTool` 改工具目录，并给每个会话发一次 `tools/list_changed`。`bearerToken` 拒绝没带这个令牌的请求。`oauth: true` 让它像真的远程 MCP 服务那样要 OAuth（和 `bearerToken` 二选一）：没带它发的令牌就答 401，`WWW-Authenticate` 里写受保护资源元数据的地址；它同时是授权服务器，提供受保护资源和授权服务器的元数据、动态注册、授权页和令牌端点。授权页（`GET /oauth/authorize`）核对客户端、回调地址、S256 的 `code_challenge` 和 `resource`（MCP 授权规范要求客户端写明要访问的服务，必须是这个服务的地址），返回标题为 `Authorize <name>` 的页面，上面一个 `FAKE_MCP_OAUTH_APPROVE`（`Approve`）按钮提交表单；提交后带着授权码和原样的 `state` 跳到客户端的回调地址。令牌端点核对授权码只用一次、客户端、回调地址、`resource` 和 `code_verifier`（43 到 128 个非保留字符，哈希要对得上），发一个新的访问令牌，MCP 请求只认这些令牌。`server.oauth` 记下注册次数、同意次数和发过的令牌；路径在 `FAKE_MCP_OAUTH_PATHS`。`intercept(request)` 先看到每个请求（方法、路径、带查询串的 `url`、头、原文和其中的 JSON-RPC 方法名），返回 `{ status, headers, json | text }` 就由测试自己回答，返回 `undefined` 就交给服务；它也可以返回 Promise，把某个请求挂到测试放行为止。`requests` 按顺序记下所有请求。用完调用 `close()`。[HTTP 服务](../src/fixtures/mcp-http.ts)

KAP 场景把配置交给 `scenarioFixtures({ mcpServers: { docs: fakeMcpServer('docs', { tools }) } })`，夹具启动服务前写好数据目录下的 `mcp.json`。模型调用的工具名是 `mcp__<服务名>__<工具名>`，例如 `call('mcp__docs__search', { query: 'cache' })`。其他直接启动产品的测试用 `writeMcpConfig(join(testHome.dataDir, 'mcp.json'), servers)` 写同样的文件。[官方客户端对照](../test/fixtures.test.ts) · [经过真实引擎](../../../tests/scenarios/prompt-cache.test.ts) · [MCP 客户端的生命周期用例](../../agent-core-v2/test/mcpCore/connection-manager.test.ts)

## 控制环境和网络

- **被测代码接收环境参数时**，传入 `testEnv({ set: { HOME: testHome.home } })`。它返回新的对象，过滤继承来的 `KIMI_*`、`GIT_*`、已列出的厂商凭据、GitHub 令牌（`GH_TOKEN`、`GITHUB_TOKEN`）和代理变量，再设置测试默认值。git 只读 testkit 自带的全局配置（`GIT_CONFIG_GLOBAL`，只把全局忽略和属性文件指到空设备），不读系统配置（`GIT_CONFIG_NOSYSTEM`），所以开发机上的签名、全局 hook、`autocrlf`、全局忽略规则都不会影响测试；继承来的 `GIT_DIR`、`GIT_INDEX_FILE` 也被去掉，测试里的 git 命令不会落到外层仓库上（在 linked worktree 的 hook 里运行测试时，git 会传入这两个变量）。要保留某个原值用 `keep`，要模拟变量缺失用 `set: { MY_OPTION: undefined }`。测试默认值里有两类：关掉遥测、模型目录刷新这类和外界隔离的设置；以及为了让单元测试更快而关掉的产品功能，单独导出为 `UNIT_TEST_SWITCHES`（目前是会话索引的读模型和搜索 worker）。端到端测试要让产品按用户的默认配置跑时，把 `UNIT_TEST_SWITCHES` 的每个名字设成 `undefined` 传进 `set`。新增只为提速的默认值放进 `UNIT_TEST_SWITCHES`。[环境夹具](../src/fixtures/env.ts)
- **被测代码直接读取 `process.env` 时**，在用例或它的 `beforeEach` 里用 `vi.stubEnv` 设要读的变量，用例结束后由下一条的预设还原。预设在 setup 文件里调用 `isolateProcessEnv()`，整个测试进程已经按 `testEnv()` 隔离，用例里不用再隔离一遍。`isolateProcessEnv()` 会按 `testEnv()` 改写整个 `process.env`，返回的函数再把原样写回；只有测它本身的用例才直接调用。它生效期间不要打 `vi.stubEnv`：预设还原这个桩时，会把 `isolateProcessEnv()` 设的值写回去，带进下一条用例。[环境恢复用例](../test/fixtures.test.ts)
- **Vitest 项目在 setup 文件里调用 `useIsolatedTestProcess()`**（从 `@moonshot-ai/testkit/vitest/preset` 导入：每个测试文件都会执行 setup，这个入口只带进程隔离，不加载 KAP harness、假模型和它们的依赖），它在测试文件加载前做五件事：按 `testEnv()` 清掉 `KIMI_*`、各家 API key、GitHub 令牌和代理变量；把 `HOME`、`USERPROFILE`、XDG 和 Windows 的 AppData 指向这个测试文件独有的临时目录（文件结束时删除），里面只预先建好 `AppData/Roaming` 和 `AppData/Local`：Windows 按 `USERPROFILE` 解析这两个已知文件夹，不存在时 Electron 一启动就以 `0x80000003` 退出，所以测试读写不到开发机的 `~/.kimi-code`，git 配置按上一条只读 testkit 自带的那份，`KIMI_CODE_HOME` 不设，产品按默认解析到临时 home 下；把 `TMPDIR`、`TMP`、`TEMP` 指向这个测试文件独有的另一个临时目录（文件结束时和 home 一起删除），测试和它拉起的子进程用 `os.tmpdir()` 建的目录都落在里面，忘了删也不会留在系统临时目录；这个目录直接建在系统临时目录下，名字只有 `tk 测-` 加 6 个随机字符，也不像 home 那样解析符号链接，因为 macOS 的 Unix socket 地址只给路径留了 104 字节（较新的 Node 能绑定更长的路径，ssh、Python 这类程序仍受这个限制），要留出在它下面再建一层目录放 socket 的余量；Windows 上例外，home 和这个目录都建在经原生 realpath（`realpathSync.native`）展开过的系统临时目录下，因为 GitHub 的 Windows runner 上系统临时目录是 8.3 短名（`C:\Users\RUNNER~1\…`），JS 版的 `realpathSync` 不展开短名，而产品用原生 realpath 得到的是长名，测试按 `os.tmpdir()` 或 `os.homedir()` 拼出的期望会和产品返回的路径对不上；home 和这个目录的名字里都有 `UNUSUAL_PATH_PART`，所有测试和它们拉起的子进程都在带空格、非 ASCII 字符的路径下跑，它只占 4 个字节，在 macOS 上 klient 的 IPC socket 路径（100 字节）离上限只剩 3 个字节，不要再加长这个前缀；tsx 把编译缓存也放在 `os.tmpdir()` 下，所以从源码启动 CLI 的子进程在每个测试文件里第一次启动时都要重新编译；注册下一条的网络守卫；用例失败后重试才通过时判失败，要求找到偶发失败的根因。此外，每个用例开始前和结束后它都调用 `vi.unstubAllEnvs()` 和 `vi.unstubAllGlobals()`，所以 `vi.stubEnv`、`vi.stubGlobal` 只在打桩的那个用例里有效（包括它的 `beforeEach` 和 `afterEach`），不会带进下一个用例，也不会带进后面的 `beforeAll`、`afterAll`，用例里不用再手动还原。在模块顶层（包括 `vi.hoisted`）或 `beforeAll` 里打的桩，只在模块加载和 `beforeAll` 执行期间有效，第一个用例开始前就被还原：被测模块加载时就要读的全局变量（例如判断 `Worker` 是否存在）可以这样打桩，用例里要用的桩写在 `beforeEach` 里。直接写 `process.env`（赋值、`delete` 或整个替换）不会被还原，会带进同一文件后面的用例；整个替换 `process.env` 之后，`vi.stubEnv(name, undefined)` 删不掉变量，原本没设的变量打了桩也还原不掉。所以测试里改环境变量一律用 `vi.stubEnv`；被测代码自己会写的变量，调用前先 `vi.stubEnv(name, process.env[name])`，预设就会把原值写回去。`pnpm lint` 里的 `scripts/checks/process-env-writes.mjs` 拒绝 Vitest 测试里的任何直接写入。项目需要固定某个被清掉的变量（例如 `KIMI_LOG_LEVEL`）时，用 `useIsolatedTestProcess({ set: { … } })` 传入，不写在 Vitest 配置的 `env` 里，否则会被清掉。项目要沿用开发者从外面传入的某个变量时，用 `useIsolatedTestProcess({ keep: [...] })` 列出它的名字。项目自己的初始化（例如 core 注入日志）写在同一个 setup 文件里。jsdom 环境的项目也一样接入，网络守卫照样拦得住 `fetch`、`XMLHttpRequest` 和 `WebSocket`；testkit 在模块顶层算文件路径时用 `import.meta.dirname`，不写 `new URL('./x', import.meta.url)`，因为 Vite 在 jsdom 环境里会把后者改写成 `http://localhost:3000/...`。`pnpm lint` 里的 `scripts/checks/test-preset.mjs` 检查每个 Vitest 项目（包括没有自己配置文件的包）都加载了预设，确实用不了的项目写进 `scripts/checks/test-preset.json` 并写明原因。[预设验收](../test/fixtures.test.ts)
- **测试要靠文件监听生效时**（例如改了磁盘上的配置，等产品自动重新加载），在测试文件或 `describe` 里调用 `useFileWatching()`（`@moonshot-ai/testkit/vitest/preset`）。macOS 上预设默认设 `KIMI_CODE_WATCH=0`：那里每关一个目录监听都要等系统的 `fseventsd` 应答，它忙时能卡住进程几秒，拖得测试超时。其他系统和 E2E 启动的产品照常监听。[预设验收](../test/fixtures.test.ts)
- 文件结束时，预设先恢复进程环境，再并行删除临时目录和隔离 home。两边都结束后才报告结果。占用重试仍各限 5 秒，到时还没完成会向标准错误写出目录名和首次错误码，或者标明首次删除仍在等待。任一目录失败都会令测试文件失败，两个失败原因会一起保留。
- **被测代码会请求 Kimi 服务（远端配置、横幅、插件市场等），而测试只需要它们不出本机时**，在测试文件或 `describe` 里调用 `const services = useKimiServices()`（`@moonshot-ai/testkit/vitest`）。它在 `beforeAll` 起一个假 Kimi 服务，把 `KIMI_CODE_BASE_URL` 指向它；每条用例结束时先调用 `verify()`，再调用 `reset()` 清掉这条用例登记的应答、挂起点和请求记录；在 `afterAll` 恢复这个变量、调用 `verify()` 并关闭服务。所以登记的应答只在登记它的那条用例里生效，没用上的应答让这条用例失败，后面用例的后台请求（例如插件更新检查）拿不到它；几条用例要用同一份应答时，写在 `beforeEach` 里。地址直接写进 `process.env`，预设在用例前后的还原和用例里的 `vi.unstubAllEnvs()` 都不会清掉它。设了这个变量，产品会走「自定义服务地址」分支（令牌存储键、地区推断、登录地址都随之改变），所以只在确实会发请求的文件里用，不放进全局 setup。[接线验收](../test/fixtures.test.ts) · [假服务验收](../test/services.test.ts)
- **被测产品要登录 Kimi 账号时**（例如登录后才能用的反馈），用 `await startKimiServices({ accessToken })` 起假 Kimi 服务，给产品进程设 `KIMI_CODE_BASE_URL=services.baseUrl` 和 `KIMI_CODE_OAUTH_HOST=services.origin`。产品发起设备码登录后，假服务一直回 `authorization_pending`，直到有人打开它给出的登录页 `verification_uri_complete`：打开这一页就算用户在浏览器里点了授权，产品下一次轮询就拿到 `accessToken`。登录后产品会拉模型列表，Desktop 和 Web 的账号菜单还会读账号资料和工作区，假服务各回一份固定的应答（一个模型、一个会员账号、一个个人工作区）；登录状态下发消息，产品还会向假服务要会话标题，要先用 `title()` 登记。假服务不回模型调用，登录后的默认模型如果换成了托管模型，再发消息就会记成意外请求。端点和 `verify()` 检查的内容见 README 的「The fake Kimi services」。[假服务验收](../test/services.test.ts) · [真实登录客户端对照](../../account/test/kimi-services-contract.test.ts)
- **要发现意外的联网请求**，`useIsolatedTestProcess()` 已经注册 `useNetworkGuard()`；只需要守卫、不需要其余隔离时，也可以单独调用它。守卫检查当前 Node 进程的 TCP 连接目标，默认允许本机回环连接。端口可以是数字或 Node 接受的端口字符串，Unix socket 路径和 Windows 命名管道交给 Node 处理。IPv4 目标须是 `127.0.0.0/8` 内的合法地址字面量。即使用例捕获了连接错误，结束时仍会报告违规的主机和端口。它的作用域不包括独立子进程。[场景 setup](../../../tests/scenarios/support/setup.ts) · [守卫验收](../test-fixtures/test/network-guard.test.ts)
- **Electron 应用会用 `shell.openExternal` 打开系统浏览器（例如登录时打开验证页），而测试只要知道它打开了哪个网址时**，启动 Electron 时加上 `-r` 和 `fileURLToPath(ELECTRON_BROWSER_PRELOAD)`，并把 `systemBrowserEnv(日志文件)` 合进它的环境（都从 `@moonshot-ai/testkit/fixtures` 导入）。预加载脚本把 `shell.openExternal` 换成往这个文件里追加一行网址，不打开任何浏览器；没设 `TESTKIT_SYSTEM_BROWSER_LOG` 时直接报错，不会悄悄打开真的浏览器。它只换掉打开浏览器这一步，应用里调用 `openExternal` 的代码照常跑。命令行程序打开浏览器走 `PATH` 里的 `open`、`xdg-open`，在 `PATH` 前面放同名的替身脚本即可，不需要这个预加载；Windows 上命令行程序常用 `powershell.exe` 的 `Start-Process` 打开浏览器，脚本替不了它（Node 不经 shell 跑不了 `.cmd`），这时用 `powerShellBrowserStandIn()`：它第一次调用时用 .NET Framework 4 自带的 C# 编译器编出一个 `powershell.exe`，返回它所在的目录；把这个目录放到程序 `PATH` 的最前面，再把 `systemBrowserEnv(日志文件)` 合进程序的环境。这个替身记下 `-EncodedCommand` 里 `Start-Process` 要打开的目标，目标可以是引号里的网址，也可以是 `$env:变量名`；认不出目标时以退出码 1 结束，并把这条命令记进日志；别的调用原样交给系统的 Windows PowerShell。[PowerShell 替身](../src/fixtures/powershell-browser-stand-in.cs)[预加载脚本](../src/fixtures/electron-browser-preload.ts)
- **被测代码会启动 `ssh`、`docker` 这类系统程序，而测试要替它应答时**，用 `await programStandIn(目录, 'ssh', Node 脚本源码)`（从 `@moonshot-ai/testkit/fixtures` 导入），再把这个目录放到 `PATH` 最前面。它在 macOS 和 Linux 上写可执行脚本，在 Windows 上现场编译一个真正的 `ssh.exe`，参数、标准输入输出和退出码都原样转给脚本，所以同一条用例三个系统都能跑，不用跳过 Windows。
- **临时放行指定主机**时，从 `@moonshot-ai/testkit/fixtures` 调用 `installNetworkGuard({ allowHosts })`，并在 `finally` 里调用返回对象的 `uninstall()`。多个守卫允许同一主机时，卸载最后一个允许该主机的守卫才会撤销这项许可。

## 等待明确的事件

| 测试要等什么 | 用法 |
|---|---|
| 异步脚本已经开始，并交出某个值 | `const entered = deferred<AbortSignal>()`，让脚本调用 `entered.resolve(signal)`，测试侧等待 `entered.promise` |
| 测试侧决定何时放行一段自己的代码 | `const ready = gate()`，工作方等待 `ready.wait()`，控制方调用 `ready.open()` |
| 已发起的模型请求到达指定输出位置 | 用 `model.hold(name).reached()` 确认模型到达命名挂起点。要证明客户端已收到输出，再读取对应的 SDK 流事件或 WebSocket 帧 |
| 某状态只有查询接口 | `until(label, check, { timeoutMs })` 会轮询，回调返回 `undefined`、`null` 或 `false` 代表继续等待。超时信息含标签及最后的值或错误 |
| 用假时钟测超时边界，要先确认被测代码已经安排了那个定时器 | `const armed = nextTimeout(3_000)`（`@moonshot-ai/testkit/vitest/timers`）在触发被测代码之前调用，等 `armed` 之后再 `vi.advanceTimersByTimeAsync`。它在被测代码调用延时正好为 3000 毫秒的 `setTimeout` 时兑现，不推进时钟；`vi.waitFor` 和 `expect.poll` 在假时钟下每次检查都会把时钟推进一个间隔，用它们等定时器会让边界偏移。被测代码只经过 mock 的 promise 就到达定时器时不需要它，`vi.advanceTimersByTimeAsync` 会先跑完这些微任务。同一时间只能有一个 `nextTimeout` 或 `holdTimeout` 在等，第二个会直接报错；测试结束时还没等到，也会把 `setTimeout` 还原 |
| 被测代码有一个超时，但测试还要发真实的 HTTP 请求（`fetch`） | `const deadline = holdTimeout(3_000)`，触发被测代码后等 `deadline.scheduled`，再调用 `deadline.fire()` 让这个超时立即发生；其余定时器照常走真实时间。不要在这种测试里全局假 `setTimeout`：Node 自带的 undici 有一个模块级的定时器，在假时钟期间被创建后，换回真时钟就再也不触发，同一文件后面的 keep-alive 连接关不掉，`server.close()` 会一直等。要连 `Date` 一起控制时，只假 `Date`（`vi.useFakeTimers({ toFake: ['Date'] })`）配合 `vi.setSystemTime` |

`TIMEOUTS` 是这些等待默认的上限：一次等待、一次请求、一帧各 10 秒，启动一个服务 30 秒，Windows 上全部乘 2。把环境变量 `TESTKIT_TIMEOUT_FACTOR` 设成 `1`，Windows 上就用和别的平台一样的上限。它只接受 `1`，别的值在加载时直接报错，所以不能用它把上限调长。新 E2E 的终端和 ACP 在 Windows 上这样跑，依据见[新 E2E 的说明](../../../tests/e2e/README.md#windows-上和别的平台不一样的地方)。

测取消时，先等脚本进入、请求到达挂起点或客户端收到帧，再发取消操作。这样测试断言的是一个可观察的先后顺序，慢机器上也有相同含义。[生成回复时取消与流中插话](../../../tests/scenarios/conversation.test.ts) · [等待夹具](../src/fixtures/wait.ts)

## 让断言稳定，同时保留对象之间的关系

比较一组帧或多个快照时，在**同一个测试**里复用 `createNormalizer({ idKeys: ['session_id'], paths: { '<workspace>': testHome.workspace } })` 返回的函数。它按首次出现的顺序给每个**值**编号：同一个原始 ID 不论出现在哪个键下、ID 数组里还是嵌在文本中的 UUID，都换成同一个标记，标记的种类取首次出现时的键名。所以「用户消息的 `item_id` 就是 `prompt_ids` 里的那个 ID」这种关系在规范化后仍能看出来。`paths` 的键是要显示的占位符，值是测试机上的实际路径。单份数据可以直接调用 `normalize(value, options)`。如果要验证两个真实 ID 是否相同，直接比较原始值即可。[快照规范化用例](../test/fixtures.test.ts)

引擎、KAP 和 SDK 对外报告的本机路径统一用 `/` 分隔，Windows 上是 `C:/Users/me/app`。期望值来自 `mkdtemp`、`join` 这类返回原生路径的 API 时，用 `slashPathOf(path)` 换成这种写法再比较；已经用 `/` 分隔的路径原样返回。只换期望值，传给被测程序的输入保持原生路径。

测 Windows 上用 8.3 短名写的路径（例如 `C:\Users\RUNNER~1\…`）时，用 `shortPathOf(path)` 取一个已存在目录的短名写法，只在 Windows 上调用。拿不到不同于原路径的短名时它直接报错，而不是原样返回，免得在不生成短名的卷上测成长名路径还照样通过，所以传入的路径里至少要有一段不符合 8.3 的名字（测试临时目录名里的 `UNUSUAL_PATH_PART` 就满足）。[短名用例](../test/fixtures.test.ts)

时间字段默认换成 `<time>`。数据还要交给会解析时间的代码（例如客户端 reducer）时，传 `timePlaceholder: 'fixed'`：时间字符串换成固定的 `FIXED_TIME`，`timeKeys` 里的数字（例如 `duration_ms`）换成 0，字段类型不变。

## 把预期数据入库：golden

协议文档、录制的帧这类需要人审的预期数据，用 `await expectGolden(path, value, { kind, refreshCommand })` 和入库文件比较。值按键排序后序列化；有差异时列出每一处变化的 JSON Pointer 和前后取值，再给出刷新命令。读取时忽略 CRLF，Windows 检出的文件也能比较。只有环境变量 `TESTKIT_REFRESH` 等于 `kind` 时才写文件，而且在 CI 里拒绝写入，所以 CI 只验证、不生成。仓库根目录的 `pnpm qa:refresh <kind>` 负责设置这个变量。[golden 实现](../src/fixtures/golden.ts)

构造图片输入时，`dataUrl('image/png', solidPng(2, 2))` 可以生成完整的 PNG。需要区分损坏的 Base64 和无法解码的图片时，从 `BROKEN_DATA_URLS` 选择对应样本。`mp4Header()` 只构造 MP4 的文件类型头，适合格式识别测试。[媒体样本](../src/fixtures/media.ts)

需要 zip 文件（例如插件包）时，不要调用系统的 `zip` 命令，Windows runner 上没有它。`zipArchive({ 'kimi.plugin.json': manifest })` 按给出的条目直接生成；已经在磁盘上搭好了目录时，用 `await zipDirectory(root)` 把整个目录打进去，效果同 `zip -r`：条目名是相对 `root` 的路径并统一用 `/` 分隔，每个子目录也有一条，按名字排序，所以同样的目录总得到同样的字节。两者都不压缩。[zip 夹具](../src/fixtures/zip.ts)

## 启动被测程序的子进程

需要真正的进程边界时（冷启动、强杀、终端读屏），用 `TestProcess.start({ label, command, cwd, env, logDir })` 启动 Node 子进程。入口文件不存在时直接失败。它一直读空 stdout，保留 stdout 和 stderr 的尾部，可以用 `waitForLine(predicate)` 等结构化的就绪行，用 `onOutput(listener)` 把输出交给虚拟终端。子进程提前退出时，等待会立刻失败，并附上退出码和 stderr。[进程夹具](../src/fixtures/process.ts) · [用例](../test/fixtures.test.ts)

产品交给系统 shell 执行的命令（hook 的 `command`、状态栏命令等）在 Windows 上由 cmd.exe 执行。cmd.exe 不认 `\` 转义，`node -e ${JSON.stringify(source)}` 这样拼出的命令在那里会把源码里的 `\n`、引号和 `&`、`%`、`>` 改掉。这类命令用 `nodeShellCommand(source)` 生成：它把源码按 base64 嵌进 `node -e`，sh 和 cmd.exe 下跑的是同一段代码。要传给脚本的路径直接用 `JSON.stringify(path)` 写进源码。[进程夹具](../src/fixtures/process.ts)

- **启动 CLI** 用 `command: kimiCliCommand()` 和 `env: kimiCliEnv(testHome, extra)`。前者默认用 tsx 运行 `apps/kimi-code/src/main.ts`；环境变量 `TESTKIT_CLI_BUILD=dist` 时改用 Node 直接运行发布用的 `apps/kimi-code/dist/main.mjs`，不加载 tsx，也不打开开发服务器开关，所以要先构建，没有构建产物时子进程不会启动。要测用户真正装上的包时，设 `TESTKIT_CLI_ENTRY` 为装好的包里 `dist/main.mjs` 的绝对路径：它要在仓库外（否则 Node 会顺着目录找到工作区的 `node_modules`，包里漏掉的依赖测不出来），子进程的 `NODE_PATH` 清空；它和 `TESTKIT_CLI_BUILD` 同时设时直接报错，不替你选一个。显式传 `kimiCliCommand('source')` 或 `'dist'` 的调用不受这两个变量影响。后者在 `testEnv()` 基础上，把 OS home、`KIMI_CODE_HOME` 指向测试目录，关闭自动更新，并把 Kimi 服务地址指向网络守卫会拦截的 `KIMI_SERVICE_URL`。产品启动时会读的两个可选配置接口用 `kimiServiceStubs()` 回 404（要让这两个接口回真实的配置，在进程内启动产品，改用 README 里假 Kimi 服务的 `clientConfig()`、`resourceConfig()`）；对这个地址的其他请求都会记为违例，所以首轮流程里新增的服务依赖会让测试变红。只需要 OS home 那组变量（`HOME`、`USERPROFILE`、XDG 和 Windows 的 AppData）时，用 `osHomeEnv(dir)`。[CLI 命令与环境](../src/fixtures/cli.ts)
- **子进程的网络**：每个 `TestProcess` 都预加载 testkit 的网络守卫，违例逐条追加到 `logDir` 下的日志，所以子进程被强杀后仍能读到。收尾时调用 `await child.networkViolations()`；如果子进程没有加载守卫，这个调用会失败，不会返回空列表。产品会访问、又无法改地址的固定下载（例如 CDN 上的 fd 压缩包），用 `fetchStubs: [{ method, url, status }]` 在子进程里直接回固定状态码。`url` 默认要和请求地址完全相同；调用方算不出完整地址时（例如文件名随平台变化的下载），加 `prefix: true`，以 `url` 开头的地址都回这个状态码。不经 `TestProcess` 启动的 Node 程序，例如 Playwright 启动的 Electron 主进程，用 `-r` 或 `--import` 加载 `NETWORK_GUARD_PRELOAD`，把 `networkGuardEnv(log, stubs)` 合入环境，收尾时用 `readNetworkViolations(log, label)` 读取违例。[Desktop 驱动](../../../tests/e2e/surfaces/desktop.ts)
- **服务端为什么停住**：要在用例失败时分清是主线程被占住，还是读写线程排队，用 `--import`（Electron 用 `-r`）加载 `STALL_PRELOAD`，把 `stallWatchEnv(logDir, label)` 合入环境；失败时用 `stallLogs(logDir)` 列出要附上的日志。它在被测进程里另开一个线程看着，等待满 1 秒才写日志，正常运行时不产生文件。`kind` 的含义：`main-thread` 是主线程没有响应；`thread-pool` 是 libuv 的 4 个读写线程全被占住；`git` 是一个 git 命令从启动到输出关上的用时；`whole-process` 是整个进程没有被系统调度；`disk-flush` 来自测试进程里的 `watchDisk(logDir)`，是临时目录写一个字节并落盘的用时。`git` 只记固定名单里的子命令名，名单外写 `other`，不记参数；`phase=output-open` 是 git 已经退出、但还有进程占着它的输出，`exitMs` 是退出时刻。Electron 里 `process=main` 是主进程，`process=engine` 是引擎进程，两个进程都会记。`testProcessLateMs` 是测试进程自己晚了多久，它和等待时间差不多时，不能说是磁盘慢。它不改变被测程序的行为，自己出错时只是少了日志。环境变量 `TESTKIT_STALL_WATCH=off` 关掉它。[实现](../src/fixtures/stall.ts) · [用例](../test/stall.test.ts)
- **结束子进程**：先走被测程序自己的退出路径并等 `child.closed`，再检查退出码；超时或模拟崩溃时用 `await child.forceKill()`，它在 POSIX 上结束整个进程组，在 Windows 上结束进程树。只需要清理测试自己启动的其他进程时，用 `killProcessTree(pid)`，并在 POSIX 上以 `detached: true` 启动它。
- **查留下的进程**：关闭被测程序之前，`await childProcessTree(pid)` 记下它和它的子孙进程；`pid` 必须是测试进程自己启动的子进程：这个进程已经不在时返回空列表；还在、但父进程不是测试进程时直接报错，免得把别的程序的进程当成它的，也免得检查悄悄落空。关闭之后，`await processesLeftBehind(tree)` 在限时内反复列进程，返回还活着的：记下的进程本身（按进程号和启动时间认）、这些进程后来拉起的进程，以及 POSIX 上和它们同一进程组的进程，测试自己的进程组除外。每一轮都从上一轮找到的进程接着认，所以某一轮找到的进程，在拉起它的进程退出之后照样追得到；进程组只在组里还有一个已经认下的进程时才算，组里认下的进程全部退出之后，组号可能被别的程序重新用上，就不再按组认。这套认法是 `trackProcesses(tree)`：它返回一个函数，每次交给它一份新的进程列表，返回其中还在的进程，并记住它们供下一次用；用例拿构造的进程列表测它。要清理就交给 `await stopProcesses(entries)`，它重新列一遍，只结束进程号和启动时间都对得上的进程，已经退出的跳过，结束不了的（例如没有权限）全部列进报错里；`await stopLeftoverProcesses(tree, options)` 把两步合起来，没有残留时返回 `undefined`，有就结束它们，返回一段说明，写明是哪些进程、有没有全部结束，供收尾检查报错用。`describeProcess(entry)` 写出进程号、父进程、进程组和命令行。进程列表在 POSIX 上来自 `ps`，僵尸进程不算；Windows 上来自 PowerShell 的 `Get-CimInstance Win32_Process`，那里没有进程组，按父进程号和启动时间认子孙。查不到的有两种：关闭之前已经离开进程树的进程，例如 POSIX 上命令用 `cmd &` 放到后台、命令本身已经结束后被系统收养的进程；记下之后才拉起、又在第一轮列进程之前失去了父进程，组里也没有认下的进程的进程。[实现](../src/fixtures/process-tree.ts) · [用例](../test/fixtures.test.ts) · [E2E 的收尾检查](../../../tests/e2e/support/scenario.ts)
- **KAP 服务端子进程**用 `KapProcess.start({ home })`，见 [KAP 场景指南](kap-scenarios.md#重启清理与失败诊断)。终端读屏见 [TUI 驱动](../../../tests/e2e/surfaces/tui.ts)。

需要读取仓库里的数据文件（例如其他包录下的样本）时，用 `repoPath('tests', 'scenarios', ...)` 从仓库根目录定位，不要写跨包的相对路径。
