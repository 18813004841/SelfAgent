# 对话窗口与接入方式

工作台和独立 Codex 插件共有 8 个对话入口。工作台的 6 个入口中，本地 Codex 任务和 OpenAiAgent 单轮对话仍受维护锁限制。Jenkins 智能打包只做本地文字匹配。外部网站、自动修复历史、只读执行日志和命令行演示没有本仓库可接入的对话窗口。

## 功能清单

| 入口 | 上下文与历史 | 接收与停止 | 专有能力 |
| --- | --- | --- | --- |
| [服务器功能维护](../web/assets/js/pages/server-codex.js) | 管理员共享工作台 SQLite 会话，首次发送绑定 CLI 会话 | 受理后立即读取，执行中每 2 秒查询，结束后停。CLI 默认总时限 900 秒 | 图片与文件、默认模型设置、处理中事件、重启中断提示、不同会话并行、执行中禁止删除 |
| [机器管理助手](../web/assets/js/pages/central-server.js) | 工作台 SQLite 共享最近 30 个会话，浏览器保存服务返回的线程 ID，兼容旧浏览器记录 | NDJSON 流式事件，收到带会话 ID 的完成事件才算完成。CLI 每次执行 900 秒，空闲 180 秒。列表每 5 秒同步 | 图片与文本文件、在线机器上下文、工具进度、切换会话后后台接收、断流提示、结束会话时确认删除 |
| [打包报错分析追问](../web/assets/js/pages/package-error-analysis-task.js) | 同一分析任务的 CLI 会话和日志，结果与追问保存在工作台 SQLite | 长请求期间每 800 毫秒查任务，重新进入可接回进度。空闲 180 秒，总时限 1800 秒 | 图片与文件、最近 8 条 Codex 进度、折叠追问、暂停和恢复超时计时。暂停时进程仍可能运行 |
| [本地 Codex 任务](../web/assets/js/pages/local-codex-task.js) | 浏览器所在机器的 Local Agent 维护任务、会话及工作目录 | 每 700 毫秒读取执行事件，终态读取历史。页面不指定执行时限，沿用客户机配置 | 图片与文件、选择目录、@ 引用 Skill、额外规则选项、折叠命令和诊断、取消执行、查询失败后手动重查 |
| [OpenAiAgent 单轮对话](../web/assets/js/pages/openai-agent.js) | 每次独立请求，窗口只展示本轮 | 一次返回，网关调用超时 120 秒 | 图片与文本文件、选择模型、显示耗时和错误 |
| [k1GM专家](k1-gm.md) | 当前页面会话，切换环境清空上下文 | 发送只做检索。工具详情区独立预览和确认。 |
| [Jenkins 智能打包](../web/assets/js/pages/jenkins-cards.js) | 当前页的本地匹配记录，构建历史另存 | 页面按卡片名称和别名匹配，无模型回合 | 推荐卡片、测试或正式模式、参数确认、构建链接。发送文字不会提交构建 |
| 插件 · 代码辅助分析 | 绑定 Unity 的只读会话 | 按事件序号每秒查询，回合间仍接收观察点和 Profiler 事件，停止会话或卸载后结束 | 图片与文本文件、回合中追加指令、暂停、新建、工具确认与补充回答、命令状态、采集日志和操作提示 |
| 插件 · 前端开发助手 | 独立只读会话，可绑定前端工程 | 按事件序号每秒查询，回合结束停止 | 图片与文本文件、暂停、新建、飞书文档授权和解读、需求拆解、功能区与 Skill、测试用例。文档效果图由插件读取 |

两种多会话窗口支持新建、选择、行内改名和删除确认。改名保留线程和历史。Esc 取消编辑或关闭确认。删除会移除工作台中共享的会话记录，不会删除 CLI 的工程文件。机器助手的“结束”原来就调用删除接口，当前也需要确认。结束会话、暂停计时和取消执行分别由对应接口决定。

## 处理过程

处理过程默认折叠，点击标题查看本轮事件。进度刷新时保留展开状态，下一次提问时收起上一轮，历史回答仍可阅读。机器管理助手只将结构化进度写入新消息，跳过 CLI 的原始 output。打包报错分析在追问消息中用 event_start 记录任务事件起始下标，只在追问期间展示本轮最近 8 条 Codex 事件。旧任务缺少下标时保留完整执行日志，不推测追问范围。

## 拖入图片与文件

7 个 AI 窗口共用输入区。把一个或多个文件拖到输入区，也可点「添加附件」选择文件，或粘贴剪贴板中的截图和文件。点击缩略图或文件名移除。拖入只更新草稿，点击发送才上传。只发附件时会自动补上分析请求。读取失败、选择文件夹、文件为空或超过限制时，移除有提示的项即可继续。请求未被受理时保留草稿。多会话窗口按会话保存当前页面的草稿，离开页面后不保留。

- 默认按原始字节计算，每条消息附件合计最多 32 MiB，图片最多 20 张、单张最多 10 MiB，普通文件最多 32 个。图片支持 PNG、JPEG、WebP、GIF。Jenkins 智能打包只接受文字。
- 服务器功能维护、打包报错分析追问、本地 Codex 任务支持普通文件，包括二进制文件。能否解析取决于模型和运行环境的工具。服务器或本地客户端在自己的运行目录按回合暂存文件，通过生成的独立路径交给 CLI，结束后清理。再次需要原件时请重新添加。本地任务需要支持附件的 Local Agent（从 1.1.0 开始），旧版仍可发送文字。
- 机器管理助手、OpenAiAgent 和两个插件窗口支持图片及 UTF-8 文本文件，例如日志、源码、Markdown 和 JSON。文本文件默认合计最多 12 万字符，按参考资料传给模型。其他格式会被拒绝。模型或网关自身的上下文、请求大小和图片支持也可能限制发送。

工作台消息记录用图片数量和普通文件名标识附件，不存上传原件。模型回复可能引用文件内容。向共享会话发送前请确认内容适合共享。

## 对话确认卡片

通用聊天、K1 GM、Jenkins 智能打包对话和插件工具请求共用 [createChatField](../web/assets/js/shared/chat-cards.js) 生成参数行。每个参数独占一行，标签在左、控件在右，错误提示紧随控件。选项自动换行。窄容器下日期、时间和多行输入改为上下排列。可选参数标注「选填」。K1 GM 和 Jenkins 仍由各自页面管理权限、预览和提交，Jenkins 的配置编辑器保留原布局。

在服务器维护、机器管理、打包追问、本地 Codex 或 OpenAiAgent 中可以试问「先用卡片向我收集测试包版本号、下载地址和目标平台，等我确认再继续」。模型应以单个完整的 chat-card 围栏回复。普通文本、无效定义和用户粘贴的示例按文本显示。每轮只处理最后一张待答卡片，回答后保留历史摘要。选择“稍后填写”仅收起表单，草稿在当前页面内保留。

```text
~~~chat-card
{"type":"form","title":"测试包信息","fields":[{"id":"version","label":"版本号","type":"version"},{"id":"url","label":"下载地址","type":"url"},{"id":"platform","type":"multi","label":"目标平台","options":["Android","iOS"]}]}
~~~
```

使用同样的围栏包裹 `{"type":"confirm","title":"提交测试构建","description":"将在 Android 测试队列中新增一次构建。"}` 可征求确认。选择确认或拒绝会通过原发送接口发送文字答复。模型应等到下轮再继续。该约定不提供执行权限，也不构成服务端强制审批。共享会话成员能看到提交的内容，不要在卡片里输入凭据。

表单支持 1 至 20 个具有唯一 id 和 label 的字段，默认必填。使用 required 为 false 标记选填，default 设置初值。showIf 可以指定前面字段的 id 和要匹配的 value，隐藏字段不会提交。

| type | 输入和返回 |
| --- | --- |
| text、version、path、url、textarea | 文本。路径由用户输入，地址支持 HTTP 和 HTTPS |
| number、boolean | 数字支持 min、max、step。复选框返回布尔值 |
| date、time、datetime-local | 浏览器日期和本地时间字符串 |
| radio、select、multi | options 为字符串数组。多选返回数组 |
| list、json | 每行一项或有效 JSON |
| file | 最多一个附件区，允许多个文件。沿用当前入口的附件协议和限制，独立于输入框草稿 |

OpenAiAgent 页面在原请求中传可选布尔值 chat_cards 开启卡片提示，回答卡片时附带本轮文字上下文，附件不自动重传。更新本地 Codex 提示需要更新客户机代码。插件从各自 poll 返回的 requests 展示工具请求，通过 analysis_respond 或 frontend_respond 返回 id 与 decision 或 answers。插件的原生授权与工作台文字确认相互独立。

## 公共模块

| 层 | 入口 | 职责 |
| --- | --- | --- |
| 对话控制 | [chat-controller.js](../web/assets/js/shared/chat-controller.js) | 按键防重复提交、互相独立的请求和轮询、旧结果隔离、停止与卸载 |
| 窗口显示 | [chat-view.js](../web/assets/js/shared/chat-view.js) | 表单绑定、草稿、禁用、消息、折叠、过程、状态和滚动。文本以纯文本节点显示。插件使用连续文本模式 |
| 确认卡片 | [chat-cards.js](../web/assets/js/shared/chat-cards.js) | 卡片定义解析、参数控件、校验、提交反馈和原生请求适配 |
| HTTP | [chat-http.js](../web/assets/js/shared/chat-http.js) | JSON 请求和 NDJSON 分段解码、HTTP 与业务错误、浏览器等待超时和中断 |
| 多会话 | [chat-sessions.js](../web/assets/js/shared/chat-sessions.js) 和 [chat-session-view.js](../web/assets/js/shared/chat-session-view.js) | 管理列表与当前会话、创建、切换、改名、删除、刷新和确认控件 |
| 附件 | [codex-images.js](../web/assets/js/shared/codex-images.js) | 拖入、选择、粘贴、校验、预览、移除、草稿归属与发送载荷 |
| 宿主 | [工作台页面](../web/pages) 和 [插件页面](../../../plugins/codex-workbench-marketplace/plugins/codex-workbench/index.html) | 声明结构、主题和权限入口，提供业务上下文、接口适配和专属操作 |

### 工作台新窗口

1. HTML 使用 `chat-panel`、`chat-messages`、`chat-composer`，为消息区设置 `role="log"` 和可访问名称，状态区使用 `role="status"`。保留页面的业务标题、选择器和操作区。样式由 [app.css](../web/assets/css/app.css) 提供。
2. 页面 `mount` 创建 [createPageScope](../web/assets/js/shared/page-scope.js)。将 `log, form, input, status` 传给 `createChatView`。支持附件时传 `attachments: imageComposer(input)`，只接受图片和文本时使用 `imageComposer(input, {textOnly: true})`。使用 `view.bind(controller, getKey)` 绑定提交，单轮窗口可省略 `getKey`。
3. `createChatController({scope, send, onBusy, onError})` 的 `send({message, images, files, label}, key)` 调用原接口。成功后窗口清空已提交的草稿，返回 `false` 或抛错保留草稿。用 `view.render([{role, text, progress, summary}])` 显示完整快照，或用 `view.append({role, text})` 追加消息。无变化时不重绘，用户翻阅上文时不强制跳到底部。
4. 需要持续读取时调用 `controller.watch(key, {read, apply, fail, interval})`。只在 `read` 中取数据，在 `apply` 中更新界面，返回 `false` 结束。只在可恢复的读取错误中让 `fail` 返回 `true`。同键替换或 `stop(key)` 后旧响应不会更新窗口。页面 `unmount` 释放 scope。读取重试不会重发业务请求。
5. 多会话窗口直接使用 `mountChatSessions(root, scope, options, api)`。业务提供 `list/create/rename/remove/send`，摘要型列表额外提供 `read(id)`，流式接口通过 `send(session, draft, notify)` 更新所属会话并调用 `notify()`。工作台记录 ID 和 Codex 线程 ID 分开传递。

### 请求契约

附件跟随原发送请求。可选的 `images` 为图片 data URL 数组，`files` 为 `{name, data}` 数组，`data` 是不带前缀的 Base64。仅传文件名，不接受浏览器路径。接收方校验整个请求，不会静默丢弃不支持的附件。无附件请求兼容原接口。

| 页面 | 接口与关键字段 | 处理 |
| --- | --- | --- |
| 服务器维护 | [server_codex_view](../src/view/server_codex_view.py) 中的 `/api/server-maintenance/codex/sessions`，POST 带 `X-Workbench-Action: server-codex` | 新建传 title，指定 ID 提交 message、images、files，202 后查询 messages、running、interrupted。rename 传 title，delete 传空对象 |
| 机器助手 | [central_ai_view](../src/view/central_ai_view.py) 的 `/api/central-ai/chat-stream` 和 [会话接口](../src/view/central_ai_sessions_view.py) | 发送 message、images、files、session_id 和 context.workers。处理 event、error、complete。兼容旧消息的 html 字段，只解码已知结构并用文本显示。改名只提交 title |
| 打包追问 | [package_error_analysis_view](../src/view/package_error_analysis_view.py) 下的 `/api/package-error-analysis` | GET tasks/{id} 获取 chat、chat_running、pause_requested。POST chat 传 task_id、message、images、files，POST pause 传 task_id、paused |
| 本地任务 | [客户机 Local Agent](../../machine-dashboard-client/src/local_agent.py) 回环地址下的 `/api/local-codex` | tasks 返回 supports_attachments，task 传 id、prompt、cwd、images、files，GET task?task_id 查询，task/cancel 传 id |
| 单轮对话 | [openai_agent_view](../src/view/openai_agent_view.py) 的 `/api/openai-agent/chat` | 发送 message、model、images、files，启动器通过标准输入传 JSON 给脚本，读取 answer |
| 智能打包 | `GET /api/jenkins/cards` | 文字匹配在本地完成。只有用户执行构建动作才调用 run 或 rebuild |
| 独立插件 | [MCP 入口](../../../plugins/codex-workbench-marketplace/plugins/codex-workbench/server.js) | 通过 analysis_*、frontend_* 调用 start、send、poll、pause、stop。send 传 text、images、files。默认宿主请求 70 秒，App Server RPC 30 秒 |

浏览器的网络超时和后端的执行时限分开处理。一般 JSON 请求默认等 30 秒，单轮对话 130 秒，机器流等待下一段数据 195 秒，追问每次确认仍在执行时重新计 90 秒。请求超时后提示核对状态，不能据此认定后台任务或远程操作已经结束。工作台保留原有身份校验、维护锁和持久化方式。

### 附件配置

工作台使用[默认限制](../config/chat-attachment-limits.json)。管理员可在服务端用户目录的 `LocalWorkbench/config/server-settings.json` 中合并以下字段，保留其他设置。只需写要覆盖的项目，值必须为正整数。

```json
{
  "chat_attachment_limits": {
    "total_mib": 32,
    "image_mib": 10,
    "max_images": 20,
    "max_files": 32,
    "max_text_chars": 120000
  }
}
```

`total_mib` 和 `image_mib` 分别限制每轮总量和每张图片，单位 MiB。`max_images`、`max_files` 分别限制每轮图片和普通文件数。`max_text_chars` 限制直接拼入消息的文本文件总字符数。每一项都允许恰好达到上限。超限时输入区显示原因，移除有提示的附件即可继续。接收端会独立校验，拒绝整轮请求。

工作台下一次接收请求时读取最新设置，浏览器刷新后从 `GET /api/auth/session` 获得生效的五个值。配置无效时返回 `chat_attachment_limits: null`，阻止上传并保留纯文字对话。HTTP 请求体上限按总量的 1.5 倍向上取整到整 MiB，默认 48 MiB，用于容纳 Base64 和消息结构。

Local Agent 1.1.1 起通过 `GET /api/local-codex/tasks` 返回随包限制。页面逐项取工作台和客户机中较小的值。独立插件使用随包限制。工作台的运行时设置不会修改客户机或插件安装目录。若要统一变更各包的默认值，修改上述默认限制文件后运行下方同步脚本，再按[客户机说明](../../machine-dashboard-client/README.md)重新构建 ZIP，并更新独立插件。

### 同步与验证

对话控制、显示和附件三个跨宿主模块只使用浏览器 API。仓库根目录执行 `node scripts/sync_chat_modules.mjs` 将公共源码内嵌到插件单文件资源，并把附件默认值同步到公共输入区、客户机和插件，执行 `node scripts/sync_chat_modules.mjs --check` 检查是否一致。脚本在标记缺失、模块带外部导入或检查未同步时失败。插件运行时不连接工作台，不共享会话、草稿或凭据。插件适配器及测试见[插件说明](../../../plugins/codex-workbench-marketplace/plugins/codex-workbench/README.md)。

在工作台服务端目录执行 `node --test tests/test_*.mjs` 检查控制器和页面。安装 Playwright 的环境可运行 `node tests/chat_windows.browser.mjs`，设置 `CHAT_BROWSER_CHANNEL=chrome` 可使用本机 Chrome。该测试拦截网络请求并直接挂载页面，覆盖维护锁内的窗口，不启动真实构建、Codex 或远程机器操作。
