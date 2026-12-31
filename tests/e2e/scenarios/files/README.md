# 读写文件

模型读到的文件内容真的到了下一次请求里，批准后的编辑真的落到了磁盘上，界面上的工具卡片指向对的文件，重启之后卡片还在。用户放进提示里的文件和图片，模型收到的就是用户选的那一个、发送前删掉的不会收到：用 `@` 提到的文件，模型拿到的路径能打开它；附上的文件，模型能读到它的内容；附上或粘贴的图片，作为图片发给模型，重启后随历史再发一次。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `another-project-root-sends-the-previewed-file` | 从项目配置导入目录，重启后在两个根里分别预览同名文件，重开面板后把选中项加入对话，按模型收到的路径读回正文 | #6154 功能地图缺口，CLI 2.10.1 项目目录导入 | 契约：导入后目录保留，原配置不回写。现状：切根关闭原预览，收起再打开面板保留选中内容。造景：同路径不同正文 |
| `windows-pastes-an-image-and-reopens-it` | Windows 下用 Alt+V 粘贴图片，提问携带一张图片，重开追问时原图不丢失、不重复 | #6424 | 契约。造景：只在 GitHub 托管的临时 Windows 机器上用原生剪贴板 |
| `search-results-lead-to-the-same-file-after-restart` | 按文件名和内容查找，重启后把筛选出的路径交给 Read 和 Edit。只改命中项，同名文件、其他目录及扩展名不同的文件保持原样 | #6417 的搜索文件能力，延伸 #6256 的重开后读改 | 契约。用 `ripgrep: true` 将开发依赖提供的真实 rg 放进场景独立的 PATH。忽略匹配顺序和系统路径分隔符，核对结果集合、重开后的调用标识、审批前后内容和相邻文件 |
| `full-path-search-finds-files-and-keeps-deny-rules` | 模型用项目的完整路径或 `./` 开头搜索文件，能找到文件，`./` 只找这一层；配置里禁止搜索的文件夹，换成这两种写法仍被拒绝，拒绝结果里没有文件名 | #6859，修 bug #6110 | 契约。用 `ripgrep: true` 提供真实的 rg。工具结果里的拒绝原文是发给模型的文字，改了要同步 |
| `read-and-edit` | 读一个文件、批准后编辑另一个：读到的内容进了下一次请求，编辑结果写到磁盘，界面上两张卡片都完成 | #5304，新 E2E 的第一个场景 | 契约。工具结果原文 `Replaced 1 occurrence in ...` 是发给模型的文字，改了要同步 |
| `file-is-found-by-a-few-letters-in-any-case` | 在 `@` 后只敲文件名的几个字母、大小写和文件名不同，菜单仍给出这个文件，模型读到的就是它 | #6818 | 契约：查找不分大小写。造景：先发一条消息，理由同下一行。只在 TUI 上跑，其他面的驱动总是敲完整文件名 |
| `mentioned-file-reaches-the-model` | 用户输入 `@` 从补全里选中工作区里的文件，模型请求里带着这个文件的引用（同名前缀的别的文件不带），模型按收到的路径读文件，读到的是这个文件的内容；重启后下一次请求里这条引用还在、只出现一次 | #5981，迁自旧 Desktop journey `composer-attachments`；#6012 加上按路径打开 | 契约：请求里有被选文件的路径、没有没选的文件，这个路径能打开它。现状：引用的写法各面不同（TUI `@src/beta.ts`，Desktop 和 Web `[beta.ts](src/beta.ts)`，ACP 编辑器发 `resource_link`、agent 转成绝对路径），场景只查路径，不查写法。造景：模型从用户消息里取出以 `src/beta.ts` 结尾的路径去读；回复随意；提及之前先发一条消息，因为 TUI 刚启动时加载完技能和插件命令会关掉已经打开的 `@` 菜单（产品现状，`mention()` 在 TUI 上要求本次启动后发过消息） |
| `attached-image-reaches-the-model` | 用户用文件选择框附上一张图片，模型请求里带着这张图片本身，重启后下一次请求里还是同一张图片、写法不变 | #5981，迁自旧 Desktop journey `composer-attachments`；守恢复后图片变成别的写法、内容对不上的回归 | 契约：请求里的图片就是附上的那张。现状：Desktop、Web 和 ACP 都先把图片存进会话媒体，再按发送通道适配：上传通道把图片传到模型服务的文件接口，请求里引用上传的文件（`ms://` 加文件 ID；ACP 图片块不带文件名，统一命名为 `image.png`），内嵌通道带 `data:` 图片；场景按文件名或上传内容认出 `dot.png`。TUI 排除：终端里没有文件选择框。造景：图片是 1×1 的 PNG，回复随意；假模型声明支持图片输入（`image_in`），不声明时产品按设计把图片换成路径说明，那条由引擎的单元测试覆盖 |
| `attachments-pile-up-over-several-messages` | 用户分三条消息附上三段录屏和十二张截图，录屏加起来超过 500 秒：产品提示少了一段，对话不中断；压缩、重启后接着问，留下的录屏和全部截图还在，顺序不变 | 用户会在一个会话里连着附很多录屏和截图；压缩后附件丢了，之前没有测试发现 | 契约：只少最早的那段录屏，截图一张不少，每个请求都被接受，文件不重复上传。现状：500 秒上限和提示的原文；超过上限时最早的录屏让位，缓存从那里断开，所以写了 `expectCacheBreak`。造景：每段录屏只有 200 秒的时长、没有画面 |
| `removed-attachment-is-not-sent` | 用户先附上红、蓝两张图片，发送前把红图从输入框上方的媒体条里删掉，模型请求里只有蓝图；重启后再发一条，历史里也只有蓝图 | #6091，接住旧 Desktop journey `composer-attachments` 里「发送前移除的图片不发」那一段 | 契约：删掉的附件不能进请求，重启后的历史也不能带上它。现状：删除按钮的名字是 `Remove Image 1` 这样的序号写法，只在鼠标停在缩略图上时能点；图片写法和 `attached-image-reaches-the-model` 一样两种都认（`data:` 或上传后的 `ms://`），按内容或上传的文件名认出是哪张。造景：两张 1×1 的 PNG，回复随意；假模型声明 `image_in`。TUI 和 ACP 排除：TUI 粘贴的图片是输入文字里的占位，ACP 由编辑器自己拼提示，都没有可删的附件列表 |
| `attached-image-comes-back-when-the-message-is-undone` | 撤销带图片的消息，图片和文字一起回到输入框；不改直接再发，模型仍收到这张图 | #6847，图片丢了没有测试发现 | 契约：撤销不丢附件。造景：1×1 的 PNG，假模型声明 `image_in`；图片写法 `data:` 或 `ms://` 都认 |
| `sent-attachment-opens-again` | 点已发出消息里的文件附件，打开的就是那个文件；重启后再点也一样 | #6847，点了没反应没有测试发现 | 契约。只在 Web 上跑：附件在新标签页打开，驱动读得到内容 |
| `mac-recording-reaches-the-model` | 用户附上一段 `.mov` 录屏并提问，模型收到这段录屏；重启后接着问，录屏还在，没有再传一遍 | Mac 录屏和 iPhone 视频都是 `.mov`，模型服务按文件名拒收，模型从来没看到过，产品也不说 | 契约：录屏到了模型那里，只上传一次。造景：假服务照真实服务的样子拒收（2026-12-30 实测），QuickTime 和 3GP 格式的视频，名字不以 `.mp4` 结尾就回 `parsing failed`。TUI 用粘贴，走同一段上传代码 |
| `video-that-does-not-arrive-is-reported` | 视频没有传到模型服务时，用户看到一条提示，发给模型的内容也写明看不到这段视频。服务拒收的文件只传一次，下一条消息、重启之后都不重传；服务临时出错的，下一条消息会再传，模型就看到了 | 以前两边都不知道，模型会编一个答案；超过 100 MB 的文件每发一条消息都整个重传一次 | 契约：用户和模型都知道没传上去，被拒的不重传，临时失败的会再试。现状：两条提示的原文，和发给模型的 `[video omitted: …]`。造景：场景选项 `fileService` 决定假服务怎么回答上传。拒收那条由模型用 `Read` 读视频，终端也能跑 |
| `attached-file-is-the-one-the-model-opens` | 附上的文本文件，模型按消息里给的位置读到的就是它的内容；重启后对话里还有这条消息，之后的请求里还带着同一个位置 | #6012 | 契约：附件的位置随消息进了请求，重启不丢。造景：模型从 `Attached file … — open it with the Read tool`（Desktop、Web）或 `<resource uri="file://…">`（ACP）里取位置去读。TUI 排除：终端里没有文件选择框 |
| `pasted-image-reaches-the-model` | TUI 里用 Ctrl+V 从剪贴板粘贴图片，模型声明能看图时图片进了请求；重启后再发一条，历史里的这张图还在 | #6012 | 契约：请求里的图片部分。造景：假模型声明 `image_in`；剪贴板是驱动放在 `PATH` 里的替身命令；Windows 上 TUI 只读原生剪贴板，不跑 |
| `agent-reads-an-image-with-read` | 新会话里没有单独的 `ReadMediaFile`，模型用 `Read` 读工作区里的图片，图片本身进了下一次请求，界面上的 `Read` 卡片完成 | #5801 转正 | 契约：新会话的工具列表里没有 `ReadMediaFile`，`Read` 的工具结果里带着图片本身。现状：图片写法和 `attached-image-reaches-the-model` 一样两种都认（`data:` 或上传后的 `ms://`）。造景：1×1 的 PNG，假模型声明 `image_in`。ACP 排除：编辑器的 `fs/read_text_file` 只能读文本，`Read` 读图片和原来的 `ReadMediaFile` 一样直接读本地文件系统，而 ACP 驱动的 `expectTool` 目前要求每个 `Read` 都有 `fs/read_text_file` 记录 |
| `file-tool-cards-survive-restart` | 重启后读、改文件的卡片还在，并且仍指向原来的文件 | 修 bug #5510（ACP 回放时文件工具指向错了） | 契约 |
| `trusted-folder-read-edit-check-and-follow-up` | 关键旅程 J2 的金路径：信任一个新文件夹后，项目说明进了请求；读一个文件，看过改动再批准编辑，再批准跑项目里的检查脚本，读到的内容、编辑结果和命令输出都进了后面的请求，磁盘上的文件改对了；接着问一句，模型带着前面这些回答 | 随 #6154 加入；关键旅程 J2（逃逸复盘：#4994 TUI 跑完前台命令后加载指示一直不消失） | 契约：批准前文件不动，批准后的改动和命令输出进请求。ACP 排除：编辑器不问信任，由 `read-and-edit` 走同样的读改 |
| `edit-keeps-bom-and-crlf-after-restart` | 用 Edit 跨行修改带 UTF-8 BOM 的 CRLF 文件。重开后保留编辑记录、磁盘格式和对话上下文，再读文件确认修改生效。 | #4644 的 BOM 保留与 #6256 的会话恢复，旅程 J2、J3 | 按完整文件核对字节顺序标记、每个换行和未编辑行。ACP 通过编辑器读写时，读取视图的第一行可能带 BOM。 |
| `dropped-file-is-the-one-the-model-opens` | 把文件拖进输入框再发送，模型打开的正是这个文件 | #6818 | 契约。造景：经浏览器调试接口发出真实的拖拽事件 |
| `file-links-in-a-reply-open-the-file` | 点回复里的文件链接，在对话旁打开对应文件；项目里的和 `~/` 开头的都能打开 | #6818 | 契约 |
| `file-search-in-the-panel-opens-a-nested-file` | 在文件树里敲文件名的几个字母，还没展开的文件夹里的文件也能找到并打开；换个词再搜，打开的是新找到的那个 | #6818 | 契约 |
| `file-tree-follows-gitignore-edits` | `.gitignore` 先忽略全部再放行一个文件夹时，文件树里能展开它并打开里面的文件；改 `.gitignore` 再放行一个，不重启，新会话的文件树里就能打开新放行的文件 | #6857，修 bug #6334 | 契约。造景：文件夹名和正文 |

## 不在这里

- 批准之前文件不变、拒绝之后文件不变：`approval/`。
- 整文件 Write 的覆盖语义与按原格式精确替换的 Edit 分开验证。
- TUI 补全菜单的排序、同名文件显示完整路径、带空格的路径加引号、没有 `fd` 时的文件系统回退：`apps/kimi-code/test/tui/components/editor/file-mention-provider.test.ts`。
- Desktop 和 Web 的提及标签怎么写进消息：`apps/desktop/tests/renderer/editor/model/mention-matrix.test.ts`。
- ACP 的 `resource_link` 和内嵌资源怎么变成模型看到的文字：`packages/acp-server/test/convert.test.ts`。
- 粘贴一大段文字后折叠成占位、发送时展开：TUI 见 `composer/folded-paste-reaches-the-model-in-full`。Desktop 和 Web 的折叠只在浏览器的粘贴事件里发生，本机驱动只按键和点击，造不出这个事件；`conversation/edited-paste-replaces-the-original-text` 在 GitHub 托管的机器上用系统剪贴板覆盖，折叠和展开的变体见 `apps/desktop/tests/renderer/editor/runtime/pasted-text-paste.test.ts`。
- 模型没声明能看图时图片怎么处理：没有场景。现状是 TUI、Desktop、Web 的图片被引擎换成「不支持图片」的文字，ACP 的图片照样发给模型，两边不一致，等产品给出结论再定契约。

## 红了先看

- 磁盘内容不对：收尾时会对比整个工作区，没声明的改动也算失败。先看产品是不是多写了文件（比如临时文件没清理）。
- 只有 ACP 红：ACP 上读写文件走编辑器的 `fs/read_text_file`、`fs/write_text_file`，是另一条实现。
- 模型按提到或附上的路径读文件失败：先看请求里的用户消息，路径是不是和前面的文字粘在了一起，或者只剩文件名没有目录。
- 图片场景里请求的图片数是 0：先看用户消息里是不是 `[image omitted: …]`，再看场景有没有给假模型声明 `image_in`。
- 只有 TUI 粘贴图片失败、输入框里没出现 `[image #…]`：先看产品读剪贴板的命令有没有变（`apps/kimi-code/src/utils/clipboard/clipboard-image.ts`），驱动的替身只接管 Linux 的 `wl-paste` 和 macOS 的 `osascript`。
