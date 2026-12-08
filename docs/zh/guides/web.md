# 在网页中使用

Kimi Code Web 是 Kimi Code CLI 内置的浏览器图形界面：在终端运行 `kimi web`，就能在浏览器里新建会话、对话、处理审批、查看文件改动——界面更易读，会话和数据仍全部保存在你的本机。

![Kimi Code Web 界面](../../media/kimi-web-ui.jpg)

## 开始使用

<div class="step">
<span class="step-num">1</span> <strong>安装并登录 Kimi Code CLI</strong>

`kimi web` 是 CLI 的内置命令，未安装 CLI 时不可用。安装与登录见 [开始使用](./getting-started.md)。
</div>

<div class="step">
<span class="step-num">2</span> <strong>在终端运行 <code>kimi web</code></strong>

如果你已经在 CLI 里，也可以输入 `/web`，把当前会话交接到浏览器。
</div>

<div class="step">
<span class="step-num">3</span> <strong>服务就绪后自动用默认浏览器打开 Web 界面</strong>

启动横幅会打印访问地址，浏览器没有自动打开时，手动复制这行地址打开即可：

```text
Local:   http://127.0.0.1:58627/#token=...
Token:   ...
Stop:    Ctrl+C
```

::: warning 注意
地址里的 `#token=` 是访问凭证，请勿外发，停止服务在终端按 `Ctrl+C`。
:::
</div>

### 启动选项

| 选项 | 说明 |
| --- | --- |
| `--port <port>` | 绑定端口；默认 `58627`，被占用时自动 +1 重试 |
| `--host [host]` | 实现同一局域网下的手机、平板或其他电脑都能用 web 地址访问，也可指定 IP，如 `--host 192.168.1.10` |
| `--no-open` | 就绪后不自动打开浏览器 |
| `--log-level <level>` | 按所选级别开启服务日志；默认不输出 |

### 常用斜杠命令

| 斜杠命令 | 说明 |
| --- | --- |
| `/new` | 新开会话 |
| `/goal` | 进入目标模式，跨轮次持续推进同一目标 |
| `/compact` | 压缩当前会话上下文 |
| `/tower` | [Tower 多 Agent 协作](./tower.md)（实验功能）；`/tower <base-branch>` 指定基准分支，但不发送任务目标 |
| `/export` | 导出会话内容与故障排查日志为 ZIP |
| `/remote-control` | 开启远程控制，从远程访问本地 Web 会话 |


## 与 CLI 的关系

Web 界面和 CLI 共享同一份登录态、配置（`config.toml`）和会话数据。浏览器标签页标题会显示当前项目与会话，便于在多个标签页之间区分任务。

侧边栏的置顶、排序和布局，以及是否完成过引导，保存在数据目录的 `ui-preferences.json` 里（默认是 `~/.kimi-code/ui-preferences.json`），不随浏览器保存：换个端口打开 Web，或者用桌面端、远程控制打开，看到的都是同一份。浏览器里原有的这些设置，会在它第一次连上时自动带过来。

Web 支持的斜杠命令见上文 [常用斜杠命令](#常用斜杠命令)，与 CLI 不完全一致；部分 CLI 指令在 Web 里有对应的图形入口（设置页、模型选择器、账户菜单、任务面板）。

两端能力对照如下：

<div class="feature-compare-table">

| 功能 | CLI | Web | 说明 |
| --- | --- | --- | --- |
| 流式对话 | ✓ | ✓ | Web 为富格式增量渲染（表格、代码高亮、diff、工具卡片） |
| 会话管理 | ✓ | ✓ | Web 可把不常用的会话归档收起，在已归档页按时间排序、随时恢复；Open / Done / Workspaces 标签页为 Lab 实验特性，默认关闭，需在设置的 Lab 页开启 |
| 审批处理 | ✓ | ✓ | Web 可在图形页面中点击处理，无需指令 |
| 后台任务 | ✓ | ✓ | Web 为任务面板实时展示进度 |
| 文件与改动 | ✓ | ✓ | Web 有改动文件摘要卡与逐文件 diff |
| 设置 | ✓ | ✓ | Web 另有图形化设置页（供应商、账号与用量、Lab 实验特性） |
| 移动端适配 | — | ✓ | `--host` 开启局域网共享后，可实现在同一局域网下的手机浏览器中使用 |

</div>

## 预览文档

文件面板可通过实验开关预览 Office 文档、PDF、CSV、图片、音频和视频。这项功能也适用于桌面端和 [Remote Control 网页端](./remote-control.md)，默认关闭，开启 Beta 总开关不会自动启用它。

在宿主机器的 [`config.toml`](../configuration/config-files.md#experimental) 中，为需要使用的入口添加配置；已有对应子表时，把这一行加入原来的子表：

```toml
[experimental.cli]
document_preview = true

[experimental.desktop]
document_preview = true
```

`experimental.cli` 控制 `kimi web` 和 `kimi rc`，`experimental.desktop` 控制桌面端及其开启的 Remote Control。将对应值改为 `false` 可恢复原来的文件预览方式。

开启后，单击文件树中的文件会保留一个以文件名命名的标签；再次点击同一文件会切换到已有标签，并重新读取文件内容。你可以切换、拖动排序或独立关闭标签，尚未创建会话的项目也支持此操作。切换标签会保留当前打开文件的预览位置；隐藏的音视频会暂停，再次切回后可从原位置继续播放。关闭标签会释放预览资源。

开启 `document_preview` 后，在桌面端或 Web 界面中将文件面板最大化，点击底部的 "告诉 Kimi 要做什么" 胶囊按钮，即可查看当前会话的聊天记录和输入框。向上滚动可查看之前的对话，并按需加载更早的记录。收起浮层会保留未发送的草稿；出现需要处理的审批请求或提问时，浮层会自动展开。手机布局下不会显示此浮层。

尚未开始会话时，首次发送会在当前项目下创建会话。正常的 [权限模式](./interaction.md#三种权限模式) 和项目信任检查仍然适用。

| 类型 | 支持的格式 |
| --- | --- |
| 文档与表格 | DOCX、XLSX、PPTX、PDF、CSV |
| 图片 | PNG、JPEG、GIF、WebP、SVG、AVIF、BMP、ICO |
| 音频 | MP3、WAV、M4A、AAC、OGG、FLAC、Opus |
| 视频 | MP4、WebM、OGV |

音视频使用浏览器的播放能力，实际能否播放取决于文件使用的编码和浏览器支持；例如 MP4 可优先使用 H.264 视频和 AAC 音频。不支持的编码会显示错误提示，仍可下载原件。音视频不会自动播放，播放和拖动进度时按需读取文件。文件在预览期间被外部应用修改后，在文件树中再次点击该文件即可重新读取；断网或休眠超过 24 小时后，可能需要关闭并重新打开对应标签。

文档预览只读，不修改原文件，也不使用第三方文档转换服务。点击下载按钮可保存完整原件；支持原生文件打开的桌面环境还会显示 "在默认应用打开"。预览暂不提供全文搜索或打印，需要这些功能时可下载原件后在其他应用中打开。

DOCX 中嵌入的 HTML 内容不会在预览中展示；需要查看这部分内容时，请下载原件后在其他应用中打开。

DOCX、XLSX、PPTX 和图片的预览上限为 10 MiB（10,485,760 字节）；超过上限时，可下载原件或用默认应用打开。PDF 和音视频不受这一新增上限限制。CSV 可在表格和源码之间切换；带行号的文件链接会打开源码并定位到原始文件行。超过 10 MiB 的 CSV 只显示前 10 MiB 源码，并标明内容已截断，下载仍保留完整文件。

## 安全注意

- **建议设置并列凭证**：绑定局域网地址后，额外设置 `KIMI_CODE_PASSWORD` 环境变量，服务端会对鉴权失败自动限流。
- **不要彻底关闭鉴权**：`--dangerous-bypass-auth` 会关闭所有鉴权，任何能访问该端口的人都能控制你的会话、文件系统和 shell。仅在可信网络或自有鉴权代理之后使用，详见 [kimi 命令参考](../reference/kimi-command.md#kimi-web)。


## 常见问题

### 端口被占用了怎么办

不用处理。`kimi web` 会自动用下一个端口重试（58628、58629……），以启动横幅里实际打印的地址为准。

### 浏览器打不开地址

先确认终端里的服务还在运行（它前台挂在这个终端上）。地址必须完整复制，包含 `#token=` 部分；只输 `http://127.0.0.1:58627` 会停在输入 token 的页面，手动粘贴横幅里的 `Token` 值也可以进入。

### token 失效了怎么恢复

运行 `kimi web rotate-token` 生成新 token，然后用启动横幅里的新地址重新打开。所有运行中的实例会自动换用新 token，无需重启。

### 同一 WiFi 下其他设备访问不到

确认启动时带了 `--host`（裸写即可），并用横幅中局域网地址（形如 `http://192.168.x.x:58627/#token=...`）访问。仍不通时检查电脑防火墙是否放行了该端口，以及两台设备是否真的在同一网段（访客 WiFi、VPN、4G/5G 热点切换都会造成隔离）。

## 下一步

- [print 模式](../reference/kimi-command.md#print-模式) — 单次执行、结构化输出与退出码
- [与其他 Agent 协作](../customization/other-agents.md) — 从 Claude Code、Codex、Cursor 等 Agent 驱动与交接会话
- [kimi 命令](../reference/kimi-command.md#kimi-web) — `kimi web` 的全部命令行选项
- [远程控制](./remote-control.md) — 从公网任意设备远程查看和接管本机会话
