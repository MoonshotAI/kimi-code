# 配置覆盖

Kimi Code CLI 有三个地方可以影响运行参数：配置文件、命令行选项、环境变量。三者并非简单的优先级叠加，而是面向不同场景、作用范围互不相同：

- **配置文件** 保存长期偏好（模型、密钥、循环控制等），每次启动都生效
- **命令行选项** 做本次启动的临时切换，退出后失效
- **环境变量** 主要负责数据目录定位、OAuth 端点切换，以及少数运行时开关。它**不是配置字段的通用后备来源**

凭证解析不读取 shell 环境变量：在终端 `export KIMI_API_KEY=xxx` 不会生效。原因见下文[供应商凭证](#供应商凭证)。

## 环境变量的三类作用

环境变量按作用分三类，不能合并成一条线性优先级：

1. **定位配置文件**：`KIMI_CODE_HOME` 决定数据根目录，配置文件路径因此变为 `$KIMI_CODE_HOME/config.toml`。这一步先于其他所有解析，不是普通参数的后备来源。
2. **运行时开关**：`KIMI_DISABLE_TELEMETRY` 等少量变量直接关闭对应子系统。即使 `config.toml` 里 `telemetry = true`，只要这个变量是真值，遥测就会被禁用。语义是“额外禁用”，不是“普通覆盖”。
3. **运行端点与诊断**：`KIMI_CODE_OAUTH_HOST`、`KIMI_CODE_BASE_URL`、`KIMI_LOG_LEVEL` 等在 OAuth 或日志子系统初始化时读取。完整列表见[环境变量](./env-vars.md)。

## 普通运行参数的优先级

对模型别名、[计划模式](../guides/interaction.md#计划模式)、[yolo 模式](../guides/interaction.md#三种权限模式)、Skills 目录等普通运行参数，优先级从高到低：

1. **命令行选项**（`-m`、`--plan`、`--yolo` 等）：仅对本次启动生效
2. **用户配置文件**（`~/.kimi-code/config.toml`）：保存长期偏好

当企业 IT 管理员部署了[组织受管策略](./config-files.md#组织受管策略)时，受管 `config.toml` 中的配置值和 `policy.toml` 中的约束优先于命令行选项和用户配置文件。

少数环境变量明确覆盖特定配置字段，例如 `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` 的优先级高于 `[background].keep_alive_on_exit`。这类例外在[环境变量](./env-vars.md)和[配置文件](./config-files.md)对应字段里都有标注。

::: warning 注意
**普通运行参数不会从 shell 环境变量取后备值。** 供应商的 `api_key` / `base_url` 只从 `config.toml`（包括 `[providers.<name>.env]` 子表）读取，不会回退到 shell 里 `export` 的变量。例外有两处：`KIMI_MODEL_*` 系列和供应商的 `api_key_env` 字段，这两个显式通道*确实*会从 shell 读取凭证，详见[用环境变量定义模型](./env-vars.md#用环境变量定义模型-kimi-model)和[供应商凭证](#供应商凭证)。
:::

目前 CLI 只读取一份用户级配置文件，没有项目级配置文件机制。需要在不同项目间隔离配置时，用 `KIMI_CODE_HOME` 指向不同的数据目录，见下文[典型场景](#典型场景)。

## 供应商凭证

供应商凭证（`api_key`、`base_url`）有独立的解析规则，不走普通参数的优先级链。

对单个供应商，凭证按以下顺序解析：

1. `[providers.<name>].api_key`：配置文件里直接写的密钥
2. `[providers.<name>].api_key_env`：指定一个 shell 环境变量名，从该变量读取密钥
3. `[providers.<name>].api_key_command`：从命令标准输出读取密钥
4. `[providers.<name>.env]` 子表里的对应键（`KIMI_API_KEY`、`ANTHROPIC_API_KEY` 等）：上面三个字段都不存在时才读这里
5. 四者都缺 → 启动报错，提示该供应商缺少凭证

`api_key`、`api_key_env` 与 `api_key_command` 是互斥的替代项，不是优先级回退链：最多设置一个——同时设置多个会被判为配置冲突，它们与 `oauth` 同设同样会被拒绝。

`api_key_env` 是“不从 shell 环境变量取凭证”有意开放的例外之一。密钥在每次请求时从进程自身的环境中重新读取，不会被缓存到进程生命周期之外，也不写进 `config.toml`。

设置 `api_key_command` 时，Kimi Code 会按需运行该命令，把取到的密钥留在进程内存中（或在 `expires_at` 临近时刷新），HTTP 401 时重跑一次命令并重试一次请求，密钥不写入磁盘。详见[从命令读取 API 密钥](./providers.md#从命令读取-api-密钥)。

运行中的进程只能看到它启动时的环境。轮换变量需要重启 kimi / TUI 或 kap-server 进程；在父 shell 里重新 `export` 只影响新启动的进程。

声明了 `api_key_env` 但变量未设置或为空时，会快速失败并报错，指明供应商和变量名。会话就绪检查会在 print 模式和 kap-server 会话创建时拦截，请求发送时也会拦截。该错误绝不静默忽略，也不回退到其他凭证来源。

`base_url` 的解析方式相同：先读 `[providers.<name>].base_url`，再读 `[providers.<name>.env]` 里的 `*_BASE_URL` 键。

> `[providers.<name>.env]` 子表只是配置文件里的一段 TOML，不会真正写入 shell 环境变量。仅当对应的直接字段（`api_key` / `base_url`）为空时，CLI 才会读取该子表。

完整的凭证键名列表见[环境变量：供应商凭证键](./env-vars.md#供应商凭证键-写在-config-toml-里)。

## 命令行选项

启动时传入的选项覆盖本次会话的用户配置文件（受[组织受管策略](./config-files.md#组织受管策略)限制时除外）：

| 选项 | 作用 |
| --- | --- |
| `-S, --session [id]` | 恢复指定会话；不带 id 时进入交互式选择 |
| `-c, --continue` | 续上当前目录的上一次会话 |
| `-y, --yolo` | 自动批准普通工具调用，Agent 仍可能提问 |
| `--auto` | 以 auto 权限模式启动：Agent 不会向用户提问，只有计划模式下的计划会等你审阅 |
| `--plan` | 以计划模式启动 |
| `-m, --model <model>` | 指定本次使用的模型别名 |
| `-p, --prompt [prompt]` | 非交互模式：执行单条提示词（行内文本、`--stdin` 或 `--file`）后退出 |
| `--stdin` | 从标准输入读取提示词直到 EOF（须配合 `-p`） |
| `--file <file-path>` | 从 UTF-8 文本文件读取提示词（须配合 `-p`） |
| `--output-format <format>` | `-p` 模式的输出格式：`text` 或 `stream-json` |
| `--skills-dir <dir>` | 替换自动发现的 Skills 目录（可重复，仅本次生效） |

互斥规则（违反时启动报错）：

- `--output-format` 只能配合 `-p` 使用
- `--stdin` 和 `--file` 必须配合 `-p` 使用，且不能与行内提示词或彼此同时使用
- `--prompt` 不能同时用 `--yolo` 或 `--plan`
- `--continue` 和 `--session` 不能同时用
- 非 prompt 模式下，`--yolo` 和 `--plan` 不能配合 `--continue` 或 `--session`

::: tip 提示
`--skills-dir` 是一次性替换，只影响本次启动。如需长期追加搜索目录，在 `config.toml` 里写 `extra_skill_dirs`（详见 [Agent Skills](../customization/skills.md)）。
:::

## 典型场景

**隔离测试环境**：用单独的数据目录，避免污染主配置和会话：

```sh
KIMI_CODE_HOME="$PWD/.kimi-sandbox" kimi
```

**一次性使用测试密钥**：由于供应商凭证只从配置文件读，把测试密钥写进 `env` 子表：

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-test"
```

**跳过审批运行批处理任务**：

```sh
kimi --yolo -p "批量重命名以下文件..."
```

**临时进入计划模式**（若想永久生效，在配置文件设 `default_plan_mode = true`）：

```sh
kimi --plan
```

## 下一步

- [配置文件](./config-files.md) — 所有可配置字段的完整参考
- [环境变量](./env-vars.md) — `KIMI_CODE_HOME` 等变量的完整列表与说明
