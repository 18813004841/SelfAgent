# SelfAgent Codex 插件

独立的本地 MCP 插件，主界面显示当前版本并提供检查和安装更新。插件不连接工作台，也不需要登录。`server.js` 是 MCP 入口，`index.html` 是主界面，后续独立功能放在 `features/`，由入口显式注册。

## 安装和更新

在仓库根目录执行 `codex plugin marketplace add ./plugins/codex-workbench-marketplace`，重启 Codex，在 SelfAgent Plugins 中安装「SelfAgent 插件」。也可以调用 `open_workbench` 打开主界面；名称保留用于兼容已有调用。全局入口是否展示取决于宿主支持。

插件启动时及点击按钮时读取已注册的 `selfagent-workbench` 本地插件源中的版本。请先将该源目录更新到期望版本；本地源不会自动拉取代码。发现较新版本后，点击安装将调用 `codex plugin add codex-workbench@selfagent-workbench --json`，安装成功后自动尝试重启 Windows 应用包版 Codex，重新打开后加载新版本。重启会中断正在运行的任务。如果自动重启无法启动，可通过“重启 Codex”按钮重试或手动重启。需要 Node.js 和 Codex CLI 在 PATH 中可用。源未配置、CLI 不可用或安装失败时界面会显示错误；若缓存被占用，可退出 Codex 后在终端重试该命令。旧名称仅作为安装标识保留。

运行 `node --test tests/integration.test.js` 验证版本比较、更新调用及 MCP 入口。测试使用临时插件源，不修改用户配置或安装插件。

## 对话窗口维护

代码辅助分析与前端开发助手共用 `createChatController` 处理发送、防重复提交、轮询和停止，`createChatView` 负责表单、消息、草稿和跟随滚动。两处分别创建 `createPluginChat` 实例，通过 `analysis_*` 和 `frontend_*` MCP 工具调用各自的 `Session`。单次宿主请求默认超时 70 秒，Codex App Server 的 RPC 超时 30 秒。读取失败会提示并继续查询，不会自动重发消息。

分析会话允许在执行中追加指令，回复结束后仍以一秒的间隔查询观察点和 Profiler。前端开发助手在本轮结束时停止轮询，期间可以编辑下一条消息。新建对话时，窗口先停止接收旧回合的事件，宿主确认停止成功后再清空记录。离开插件页面会释放轮询，返回功能中心不会结束会话。

两个窗口都能将图片和文件拖到输入区，也可点「添加附件」选择文件或粘贴截图。点击缩略图或文件名可移除。只发送附件时，输入区会补上分析请求。发送失败会保留草稿和附件，发送成功或成功新建对话后清空附件。

每条消息默认可附 **20 张图片和 32 个 UTF-8 文本文件**。图片支持 PNG、JPEG、WebP 和 GIF，每张最多 10 MiB。文本文件合计最多 12 万字符。所有附件按原始文件大小合计最多 32 MiB。超过任一限制、编码损坏或文件类型不支持时，整条消息都不会发送。移除或缩小附件后可重新提交。

MCP 的 `analysis_send` 和 `frontend_send` 保留 `text`，可另传 `images` 图片数据 URL 数组与 `files` 文件数组。每个文件由 `name` 和 Base64 字符串 `data` 组成。插件在解码前按 Base64 长度和末尾填充计算原始大小，在内存中校验后向 App Server 发送图片输入和文本。文件名和正文作为不可信参考资料附在消息后，插件不从浏览器提供的路径读取文件。

插件通过 `resources/read` 提供单文件页面。公共模块 `chat-controller.js`、`chat-view.js` 和 `codex-images.js` 的源码位于仓库的 `workbench/machine-dashboard-server/web/assets/js/shared/`。默认限制统一维护在 `workbench/machine-dashboard-server/config/chat-attachment-limits.json`。修改后在仓库根目录执行 `node scripts/sync_chat_modules.mjs`，再执行 `node scripts/sync_chat_modules.mjs --check` 核对同步结果。打包时请同时更新 `index.html` 和 `features/chat-attachment-limits.json`。插件在本机读取随包发布的配置，安装后无需工作台服务或源码。可在插件目录运行 `node --test tests/chat-ui.test.js tests/session.test.js tests/integration.test.js`，模拟宿主验证两个窗口的附件、发送、事件接收、暂停、重建和清理。

## 代码辅助分析

Windows 应用包版 Codex 可双击 `restart-codex.cmd` 一键重启。插件主页的“重启 Codex”按钮和安装更新流程也调用同一个 `restart-codex.ps1` 助手。助手先识别当前桌面会话里的 Codex，等待原进程完全退出，再通过 Windows 应用入口重新启动。重启会中断正在运行的任务；如果没有重新打开，请查看 `%LOCALAPPDATA%/SelfAgent/codex-plugin/restart.log` 并手动启动。启动助手成功不等于重启已完成。

代码辅助分析可绑定工程并以只读模式启动独立 Codex 会话，支持发送消息和查看流式事件。堆栈观察点通过 Codex 动态工具调用绑定工程的 `capture.py --session`。插件按行传递 JSON 命令，CLI 持有调试连接并支持多次加点、查询和撤销。结束会话时插件关闭 CLI 输入，CLI 清理调试桥。Profiler 采样也通过动态工具调用工程的 profiler_watch.py。插件管理监听 ID 和运行状态，结束会话时请求取消，Editor 未确认前保留请求文件。旧工程需提供这两个 CLI 入口。

在代码辅助分析页面点击“绑定工程”可打开 Windows 文件夹选择窗口，取消选择不会更改绑定；也可手动输入路径后点击“使用输入的路径”。

有命中的堆栈查询会在分析状态的采集日志中输出「堆栈时序」，记录观察点与请求编号、命中记录到查询、CLI 耗时、入队到前端收到，以及结果加入聊天区的时间。跨进程时间差使用 UTC，CLI 和界面内部耗时使用单调时钟。反复查询同一观察点可能看到同一条命中，按观察点编号和命中时间关联。

分析页右侧显示当前工程、堆栈观察点和 Profiler 状态。需要手动确认且采样工具无法判断的步骤会在分析对话显示确认按钮。

## 前端开发助手

顶部的「绑定工程」可选择前端项目目录，绑定会保存在本机插件配置目录的 frontend-project.json。更换后，下一次任务会在新工程目录开启只读会话。未绑定时仍可解读文档和生成测试用例。

从功能中心进入后，用对话上方的按钮切换功能，所选功能显示在左侧。填写文档链接后提交解读，点击「＋」可添加多个链接。链接无法访问时，可以在 AI 对话区提供正文。测试用例区可根据输入的功能需求生成用例。解读和用例会显示在同一个对话里，可继续追问。支持暂停回复和新建对话。功能开发区当前为预留入口。

助手使用独立的 Codex CLI App Server 会话，沿用本机 Codex 登录和模型配置。会话以只读模式启动，不要求绑定工程，也不注册 Unity 动态工具。会话启动或发送失败时，页面显示错误并保留输入。插件不另建数据存储。

### 飞书文档解读

支持飞书文档和知识库链接。点击「解读文档」后，插件用本机 `lark-cli` 检查用户授权，并以用户身份读取正文。首次使用请安装 `@larksuite/cli`，按 CLI 提示完成配置。需要授权时，对话会提供授权链接和二维码，点击「扫码后自动继续解读」后插件会继续解读。授权账号还需拥有对应文档的阅读权限。

读取到的正文作为资料提交给 Codex 解读，右侧显示处理状态和分析过程，左侧显示解读结果。插件不保存飞书凭据。

### 功能区设置

前端开发助手的左侧固定显示文档解读结果。点击右侧功能按钮打开弹窗，可填写任务、绑定多个 Skill 的绝对路径、单独保存 Skill 或直接执行。新增和删除功能也在弹窗中操作，文档解读始终保留。

功能区配置由插件 MCP 服务保存在现有用户配置目录的 frontend-areas.json。首次使用保留文档解读、测试用例和功能开发。点击对应功能区的执行按钮时，MCP 服务读取该区域配置的 SKILL.md，并将正文和任务一起交给当前 Codex 分析会话。路径失效时会显示错误，可回设置修正后重试。

### 文档解读结果

文档解读使用插件自带 Skill 和结构化 JSON 输出。目录按文档里的功能模块与具体功能分层，支持收起和跳转。每项功能展示开发描述、消息接口、预制体、多语言、配置表和待补充项。原文中的效果图与代码片段按实际内容展示。

文档解读和测试用例默认配置相应的内置 Skill。配置保存后，内置路径会随插件版本更新自动解析。点击 Skill 路径右侧的文件夹按钮可打开该路径所在目录，路径留空时打开当前版本的 skills 目录。
