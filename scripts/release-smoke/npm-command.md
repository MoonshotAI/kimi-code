# 验证终端实际调用的 kimi

已有 CLI 冒烟直接执行新前缀中的 bin，并显式允许运行安装脚本。这里再用干净的临时目录、默认 npm 策略和两种 PATH 顺序分别验证。只在可信构建和一次性 POSIX 环境中执行。不会设置用户全局 npm 策略。

1. 首装。PATH 上没有 kimi。安装后用新 shell 查找 kimi，核对目标和主程序摘要。用命令名执行版本检查和一次受控 print，核对回环模型收到的请求与输出。
2. 迁移。PATH 前面预置一个可识别的旧命令。绝对路径必须正常工作。按名字仍执行旧命令时记为 `legacy-first`，接管成功时核对原命令已同内容保存，并在新 shell 中按名查找和执行 `kimi-legacy`。备份存在却已损坏或不可执行时判为异常。
3. 可选覆盖升级。`--previous 2.9.1` 在第一组先安装精确的旧版本，确认它能按名字启动，记录旧入口摘要，再安装候选。会话数据升级仍由原有夜跑负责。

工作区装好依赖后，使用现有 CLI 冒烟产出的已验入口和同一份包。下面单独安装一个 npm CLI，不替换机器自带的 npm。版本需与当前 Node 兼容。

```sh
work=$(mktemp -d)
npm install --prefix "$work/tools" --ignore-scripts --no-audit --no-fund npm@12.2.3
node --import tsx scripts/release-smoke/install-path.mjs \
  --npm "$work/tools/node_modules/npm/bin/npm-cli.js" \
  --entry "$TESTKIT_CLI_ENTRY" --tarball "$ARCHIVE" --results "$work/path.json"
```

验证已发布的包时，`--registry` 取代 `--tarball`，从已安装的参考入口读取精确版本。不要拿同版本号的另一次构建作为参考。`--policy allow` 只按包名允许该 CLI，`--policy ignore` 显式禁用安装脚本。两者用于区分脚本策略和安装来源，默认都不开。

- 退出 0 表示两组都运行了预期命令。
- 退出 2 表示 npm 12 默认安装时首装通过，迁移组直接执行新版正常，但按名字仍执行旧命令。这个已知问题单独报告。
- 其他失败或证据不足退出 1，包括显式禁用脚本时旧命令仍被移动。摘要中保留失败阶段和两组观察，进程异常或缺报告不能当成正常结果。

`--check-repair` 在首装 print 成功后模拟重新安装 Python 启动器，从全局前缀运行 `doctor path --fix`，核对实际命令、版本和备份目标。它需要支持该子命令的版本。迁移组仍独立记录 npm 默认安装的结果，不能用修复成功掩盖旧命令仍排在前面的问题。

常规 Linux 产物作业收集 npm 12 的结果。仅在安装检查、CLI 安装脚本或这份工作流变化的 PR 中，复用已有 Linux build 产物额外跑同一观察，独立于原夜跑计分卡。现有版本和平台矩阵继续运行。测试使用自己创建的可写旧命令夹具，不覆盖个人 shell 启动文件、真实 Python 环境、权限不足或 Windows 的 PATH 行为。
