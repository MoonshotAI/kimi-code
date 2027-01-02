# 引擎

会话可以绑定到 SSH、Docker 或自定义命令环境，工作目录不一定在本机。

- 读写工作区里的文件，用调用方 agent 的 `environment.fs`。用本机文件系统，远端会话会读到本机上的另一份文件，或者什么都读不到。
- 本机和远端的文件系统都是 `IHostFileSystem` 类型，不能靠类型名区分。用 `acquireWorkdir(environmentId, cwd)` 取得的项目服务，拿到的是那个环境的一份。直接挂在 `Program` 上的服务（例如 `program.fs`、`program.git`）和 App 级服务，拿到的是本机的。
- 会话存储、搜索索引、blob、工作区信任、用户配置和 MCP 配置始终在本机。
- 工作区里的命令用环境的进程服务运行。hook 和服务端维护任务用本机的进程服务。

## 实验功能

阶段写在各功能 `flag.ts` 的 `stages` 里，新功能从 `experimental` 开始。没有明确要求，不要升到 `beta`，因为打开了全部 Beta 功能的用户会直接用上它。Beta 功能推倒重做时，退回 `experimental`。
