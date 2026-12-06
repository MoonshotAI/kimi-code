# 在隔离的环境里写测试

测试配置加载、文件读写或消息格式时，可以单独导入 `@moonshot-ai/testkit/fixtures`。Bun 用例通过 `@moonshot-ai/testkit/bun` 的 `homeFixtures()` 获取独立目录。需要启动引擎、发送 prompt 时，使用[已有的 KAP 场景夹具](kap-scenarios.md)。

## 给每个用例独立的配置和工作区

下面是可以放进 `packages/testkit/test/` 的完整 Bun 测试文件。它写入真实的 TOML 文件，并检查读取方会看到的权限配置。

```ts
import { readFile } from 'node:fs/promises';

import { writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, homeTest } from '@moonshot-ai/testkit/bun';
import { expect } from 'bun:test';

const test = homeTest(homeFixtures());

test('writes manual permissions to the test config', async ({ testHome }) => {
  const path = await writeKimiConfig(testHome.dataDir, {
    defaultPermissionMode: 'manual',
  });

  expect(await readFile(path, 'utf8')).toContain('default_permission_mode = "manual"');
});
```

`testHome.dataDir` 放 `config.toml` 和产品数据，`testHome.workspace` 放待处理的项目文件，`testHome.home` 可以作为被测程序的 `HOME`。夹具在用例结束时清理这三处目录。手动创建时，用 `createTestHome()` 取得同样的对象，在 `finally` 里执行 `await home.remove()`。[临时目录和配置用例](../test/fixtures.test.ts)

只需要检查序列化结果时，可以对 `kimiConfigToml(config)` 返回的字符串做断言。需要测试损坏的配置时，用 `raw` 附加故意写坏的 TOML。覆盖已有配置用 `mergeKimiConfig(base, override)`。同名 provider 或 model 的配置项会整体替换，hooks 数组会依次拼接。[配置写入与合并](../src/fixtures/config.ts)

需要真实的 git 仓库时，用 `await createGitRepository(dir, { files })`：它在 `dir` 初始化仓库，写入 `files`（相对路径到内容）并提交一次。要验证 worktree 相关的行为，用 `await createGitWorktree({ main, worktree }, { files })`：它在 `main` 建同样的仓库，再用 `git worktree add` 在 `worktree` 检出新分支。两者都调用系统的 `git`，提交身份和关闭签名用命令行参数指定，不改动全局 git 配置。断言 Bash 工具打印的工作目录时，用 `bashPathOf(path)` 把本机路径换成 Git Bash 的写法：Windows 上 `C:\Users\me\app` 写成 `/c/Users/me/app`，其他平台原样返回。[git 夹具](../src/fixtures/git.ts)

## 控制环境和网络

- **被测代码接收环境参数时**，传入 `testEnv({ set: { HOME: testHome.home } })`。它返回新的对象，过滤继承来的 `KIMI_*`、已列出的厂商凭据和代理变量，再设置测试默认值。要保留某个原值用 `keep`，要模拟变量缺失用 `set: { MY_OPTION: undefined }`。测试默认值里有两类：关掉遥测、模型目录刷新这类和外界隔离的设置；以及为了让单元测试更快而关掉的产品功能，单独导出为 `UNIT_TEST_SWITCHES`（目前是会话索引的读模型和搜索 worker）。端到端测试要让产品按用户的默认配置跑时，把 `UNIT_TEST_SWITCHES` 的每个名字设成 `undefined` 传进 `set`。新增只为提速的默认值放进 `UNIT_TEST_SWITCHES`。[环境夹具](../src/fixtures/env.ts)
- **被测代码直接读取 `process.env` 时**，用 `const restore = isolateProcessEnv(...)` 设置临时环境，并在 `finally` 调用 `restore()`。它修改整个进程，同一 worker 内使用这项夹具的测试应顺序运行。[环境恢复用例](../test/fixtures.test.ts)
- **要发现意外的联网请求**，可以在 Bun 的 `bunfig.toml` preload 文件中注册 `useNetworkGuard()`。testkit 和 KAP 场景项目已经启用它。其他包若需要相同行为，在自己的 setup 文件中从 `@moonshot-ai/testkit/bun` 导入并调用它。守卫检查当前 Node 进程的 TCP 连接目标，默认允许本机回环连接。端口可以是数字或 Node 接受的端口字符串，Unix socket 路径和 Windows 命名管道交给 Node 处理。IPv4 目标须是 `127.0.0.0/8` 内的合法地址字面量。即使用例捕获了连接错误，结束时仍会报告违规的主机和端口。它的作用域不包括独立子进程。[场景 setup](../../../tests/scenarios/support/setup.ts) · [守卫验收](../test-fixtures/test/network-guard.test.ts)
- **临时放行指定主机**时，从 `@moonshot-ai/testkit/fixtures` 调用 `installNetworkGuard({ allowHosts })`，并在 `finally` 里调用返回对象的 `uninstall()`。多个守卫允许同一主机时，卸载最后一个允许该主机的守卫才会撤销这项许可。

## 起一个假的 MCP 服务

**stdio 服务**：`fakeMcpServer(name, options)` 返回 `mcp.json` 里的一项服务配置，产品按它启动一个真实的 stdio 进程。进程的生命周期也由选项决定：`startDelayMs` 晚一点再握手，`ignoreSigterm` 不理会 SIGTERM，`exitBeforeConnect: { code, stderr }` 写完 stderr 就退出，`exitAfterConnect: { whenFile, code, stderr }` 握手后等测试创建 `whenFile` 这个文件再退出（用信号而不是固定延时，握手再慢也不会提前退出），工具上的 `exitAfterReply` 回复之后退出。各种退出都可以加 `leaveChildLog`：退出前先在同一进程组里起一个子进程（最多活 60 秒），把它的 pid 写进这个文件，用 `readMcpLeftChildren(leaveChildLog)` 读回，用来断言客户端会不会把服务留下的后代进程一起结束。`closeStdoutAfterConnect: { whenFile }` 等 `whenFile` 出现后关掉自己的 stdout，进程继续活着、也不理会 stdin 关闭，模拟断了输出却不退出的服务。给了 `startLog`，进程启动时写一行 `{ server, cwd, pid }`，用 `readMcpStarts(startLog)` 读回，可以断言哪些服务在哪个目录启动过、进程还在不在。要从 spawn 的参数认出是哪台服务，用 `fakeMcpServerName(args)`。服务配置里的 `deferred: true` 让产品把这台服务的工具放到渐进加载后面。KAP 场景用 `scenarioTest({ mcpServers })` 把这些服务写进测试目录的 `mcp.json`。[MCP 夹具](../src/fixtures/mcp.ts)

**HTTP 服务**：`await startFakeMcpHttpServer({ tools, transport })` 在本机回环地址起一个服务，`transport` 是 `'streamable-http'`（默认）或 `'sse'`，返回的 `url` 交给客户端。每个客户端拿到自己的会话。`addTool`、`updateTool`、`removeTool` 改工具目录，并给每个会话发一次 `tools/list_changed`。`bearerToken` 拒绝没带这个令牌的请求。`intercept(request)` 先看到每个请求（方法、路径、头、原文和其中的 JSON-RPC 方法名），返回 `{ status, headers, json | text }` 就由测试自己回答，返回 `undefined` 就交给服务；它也可以返回 Promise，把某个请求挂到测试放行为止。`requests` 按顺序记下所有请求。用完调用 `close()`。[HTTP 服务](../src/fixtures/mcp-http.ts)

## 等待明确的事件

| 测试要等什么 | 用法 |
|---|---|
| 异步脚本已经开始，并交出某个值 | `const entered = deferred<AbortSignal>()`，让脚本调用 `entered.resolve(signal)`，测试侧等待 `entered.promise` |
| 测试侧决定何时放行一段自己的代码 | `const ready = gate()`，工作方等待 `ready.wait()`，控制方调用 `ready.open()` |
| 已发起的模型请求到达指定输出位置 | 用 `model.hold(name).reached()` 确认模型到达命名挂起点。要证明客户端已收到输出，再读取对应的 SDK 流事件或 WebSocket 帧 |
| 某状态只有查询接口 | `until(label, check, { timeoutMs })` 会轮询，回调返回 `undefined`、`null` 或 `false` 代表继续等待。超时信息含标签及最后的值或错误 |

测取消时，先等脚本进入、请求到达挂起点或客户端收到帧，再发取消操作。这样测试断言的是一个可观察的先后顺序，慢机器上也有相同含义。[生成回复时取消与流中插话](../../../tests/scenarios/conversation.test.ts) · [等待夹具](../src/fixtures/wait.ts)

## 让断言稳定，同时保留对象之间的关系

比较一组帧或多个快照时，在**同一个测试**里复用 `createNormalizer({ idKeys: ['session_id'], paths: { '<workspace>': testHome.workspace } })` 返回的函数。它按首次出现的顺序为 ID 编号，所以同一个会话在前后两份数据里仍对应同一个标记。`paths` 的键是要显示的占位符，值是测试机上的实际路径。单份数据可以直接调用 `normalize(value, options)`。如果要验证两个真实 ID 是否相同，直接比较原始值即可。[快照规范化用例](../test/fixtures.test.ts)

构造图片输入时，`dataUrl('image/png', solidPng(2, 2))` 可以生成完整的 PNG。需要区分损坏的 Base64 和无法解码的图片时，从 `BROKEN_DATA_URLS` 选择对应样本。`mp4Header()` 只构造 MP4 的文件类型头，适合格式识别测试。[媒体样本](../src/fixtures/media.ts)
