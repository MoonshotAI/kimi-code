# 检查已打包的 CLI

在仓库根安装依赖后，选择空的仓库外工作目录。安装和冒烟使用临时 HOME、npm 配置与工具目录。全局安装脚本能扫描 PATH 上的其他旧命令，因此不继承个人 PATH 或登录 shell。沿用 CI 的方式可以从已构建的工作区打包并安装：

```sh
node scripts/release-smoke/cli.mjs --work "$(mktemp -d)" --global
```

独立验收由可信构建提供的具体文件时，一并给出计划版本和来自上游的 SHA-512 integrity。不要在验收现场从待测文件自行生成期望值。安装和场景会执行包内代码，使用临时、无发布权限的 runner。

```sh
work=$(mktemp -d)
node scripts/release-smoke/cli.mjs --work "$work" \
  --tarball "$ARCHIVE" --expected-version "$VERSION" --integrity "$INTEGRITY" \
  --exercise --results "$work/result.json"
```

- 指定包时将核对过的字节保存在 work/candidate.tgz，直接安装，不调用打包器。缺失归档、身份不匹配、无本地 Web 模块、关键文件缺失或安装后内容不符均不能通过。只解析直接引用，不执行 HTML 中的脚本。缺少站点图标单独报告。
- `--exercise` 需要 Playwright 的 Chromium。它在指定的安装入口上执行已有 print 和 Web 中文首问，各需实际通过一次。缺报告、进程失败或只有跳过记录均失败。不要同时设置 `TESTKIT_CLI_BUILD`。旧版本只有归档清单可参考历史目录布局，运行验证面向当前 CLI 契约。
- 不带 `--tarball` 或 `--exercise` 的原 CI 调用只旁路记录新增归档检查，保留既有冒烟的结果、指标与入口导出。`artifact.inspection` 记录来源、实际归档摘要、已核对文件数或检查错误。`--global` 沿用显式允许运行安装脚本的已有对照。
- `artifact.inspection.contentDigest` 仅用于解释重复打包的差异。它按路径和权限核对文件内容，package.json 重新序列化时只对 devDependencies 的键排序，保留条件导出顺序。它不能替代原始归档的 SHA-512。包内 README 里的最低 Node 版本与简单的 engines.node 下限不一致时提示核实，未识别时标为未知。
- 结果只对输入的副本有效。正式发布器仍可能重新打包，此命令不会发布、修改标签或验证远端分发结果。

运行脚本自测用 `node --test scripts/release-smoke/*.test.mjs`。
