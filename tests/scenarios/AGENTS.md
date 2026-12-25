# KAP 场景

从 REST、WebSocket 和模型请求验证调用方依赖的结果。需要测审批时显式使用手动权限模式。需要跨进程验证时，用 testkit 的 `KapProcess`。进程内入口只经 [support/entries.ts](support/entries.ts) 驱动，同一场景在两个入口上的结果差异记入 [capabilities/harness.json](capabilities/harness.json) 并写明原因。

崩溃恢复测试应先观察到待恢复回合的 wire 结束记录；客户端收到 `turn.ended` 时落盘可能尚未完成。发布版样本只在临时 home 的副本中使用。

场景结束前停止自己启动的后台命令。必须比较耗时的场景放到[性能套件](perf/README.md)。验证已发布版本原地升级时，旧版和新版共用同一个测试 home。
