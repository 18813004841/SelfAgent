# 工作台开发规范

## 功能概述

本规范服务于 `machine-dashboard-server` 工具台，覆盖 Python 服务、调度器、进程管理、HTML 页面、JavaScript 页面逻辑、插件和启动脚本。目标是让新增功能优先复用现有基础设施，并让问题可以通过功能日志快速定位。

## 项目模块

- `src/`：Python 服务、路由、配置、存储、调度和功能模块
- `web/`：HTML、CSS、JavaScript 和页面静态资源
- `launchers/`：外部进程或客户端启动器
- `plugins/`：可选扩展
- `skills/`：工作台内置工作流技能；加载和分发方式待接入时确定
- `logs/`：运行产物目录，不提交日志内容
- [项目执行规则](AGENTS.md)：供维护助手和后续开发直接遵循

## 当前日志实现

### 已确认的公共入口

| 场景 | 入口 | 现状 |
| --- | --- | --- |
| 2026-12-04 | 服务器开发对话的重命名、删除以两个紧凑图标按钮内嵌于左侧选中会话条目的右侧，与名称同一行；Codex 公开执行事件摘要保存在当前用户消息的 progress 中，沿用会话状态轮询返回，完成和失败后保留 | `src/core/server_codex.py`、`web/assets/js/pages/server-codex.js` |
| 服务器功能维护 | 管理员通过页面内表单重命名、确认删除共享会话。删除复用维护执行锁，正在执行的会话拒绝删除 | `src/core/repositories.py`、`src/core/server_codex.py`、`web/assets/js/shared/chat-session-view.js` |
| 通用应用日志 | `src/core/Log.AppLogger`、`core.Log.log_helper.get_default_logger` | 读取 `core.settings` 的等级、调试开关和日志根目录 |
| View 接口日志 | `core.Log.log_helper.get_view_logger` 或 `src/view/logging.py` 的 `get_logger` | 区分接口生命周期与功能调试日志 |
| 代码检查 | `core.Log.log_helper.get_code_review_logger` | 写入代码检查功能目录 |
| 进程/操作日志 | `process_manager.operation_log.get_operation_logger` | 供启动器、调度和操作流程复用 |

同一启动会话和日志文件由 `AppLogger` 共享一个轮转 Handler，避免多个功能 Logger
同时轮转同一文件造成 Windows 文件锁冲突；新增日志功能必须继续使用现有工厂。

### 日志路径与启动约定

- `core.settings.get_settings()` 是日志路径和等级的配置来源。
- 默认用户数据根目录由平台决定；日志根目录位于用户配置目录的 `logs` 下，View 日志位于其 `view` 子目录。
- 工作台启动时由 `src/server.py` 初始化 `LOCAL_WORKBENCH_START_TIMESTAMP`；`AppLogger` 要求该值存在，并以同一启动会话的时间戳文件追加写入。
- 功能日志可以使用相对功能目录，由 `AppLogger` 相对日志根目录解析；不要把相对路径解释为源码目录路径。

### 推荐调用

```python
from core.Log.log_helper import get_view_logger

logger = get_view_logger("calendar")
logger.info("calendar.event.create.begin user_id=%s", user_id)
try:
    result = create_event(payload)
except Exception:
    logger.exception("calendar.event.create.failed")
    raise
```

## 功能开发流程

1. 搜索已有入口和公共实现，确认功能归属、数据流和日志目录。
2. 先定义接口契约：方法、路径、参数、返回值、错误分支和刷新时机。
3. 实现后端功能与日志，再接入页面；每个关键动作至少有开始、结束或失败信息。
4. 处理空数据、加载中、重复触发、超时和异常展示。
5. 执行语法/静态检查，检查页面调用、日志路径和版本控制状态。
6. 将新发现的稳定约定补充到本文件，将不确定内容放入待确认事项。

## 代码约定

- 聊天中的参数表单统一用 shared/chat-cards.js 的 createChatField。每行一个参数，左侧标签、右侧控件和错误提示。K1 GM、Jenkins 智能打包保留自身的预览、权限、提交及数据格式，编辑器不受对话布局影响。

- K1 GM 的匹配结果直接展示带标签的参数输入框。源码示例和仅查询的方法只能在页面内核对参数。预览与执行仍分别依赖已授权环境、管理员身份、服务端开放的 fields 和一次性确认。

- AI 对话卡片只解析助手最后回复的完整 chat-card 代码块。工作台确认作为普通回复发送，不能改变执行权限。插件审批只能来自当前会话的原生请求，按请求 ID 回答。字段与提示均按纯文本处理，禁止收集凭据到对话历史。共享卡片脚本和样式随对话模块同步。

- 测试包 Rebuild 由服务端读取已保存 Job 的 lastBuild 参数，不接收浏览器传入的参数或地址。参数不完整、含敏感或不支持的类型时不重建。沿用原入队记录和进度查询。

- Jenkins 账号配置 GET/POST /api/jenkins/account 仅限管理员，复用服务器用户级 server-settings.json 的 jenkins_management。页面保存后覆盖旧环境凭据，Windows 使用当前服务用户的 DPAPI 保护密码。读取仅返回账号和配置状态，禁止记录密码。在线探测及自助注册不传管理凭据。

- 仅发起人或工作台管理员可以取消自己的队列项或停止对应构建（管理员可操作其他用户的记录）。提交前核对历史记录和 Jenkins 实时状态，不能将取消排队自动转为停止构建。

- Jenkins 列表按已登记的完整实例地址展示工作台提交的构建。仅按 queueId 关联构建号，禁止用最后一次构建推断。运行百分比为耗时估算，最终结果以 Jenkins 为准。页面卸载停止刷新。

- 智能打包仅在 Jenkins 确认入队后记录构建历史。用户名取工作台登录会话，卡片信息取提交时的服务端快照。历史由 manage 用户共享，不记录参数值或凭据。入队后记录失败须提示已提交，禁止自动重试。

- 卡片参数的「需确认」控制是否直接显示，「可为空」独立控制提交校验。新录入和缺少 allowEmpty 的旧参数默认不勾选「可为空」，保留已有的显式设置。布尔值和下拉选项仍遵循 Jenkins 定义。

- Jenkins 管理页负责匹配、确认和运行卡片。新建与编辑进入 jenkins-card-editor 子页，复用卡片接口。多行参数限制显示高度，保存完整原值。

- 智能打包沿用已登记的 Jenkins 地址。非管理员新增或修改目标地址后，管理员需核对并重新保存该地址，才允许向其发送管理凭据。未在页面保存前，旧独立账号仍按 JENKINS_BUILD_HOSTS 限定。

- Jenkins 智能打包使用 manage 权限，开发者及以上可录入、编辑共享卡片。仅从已登记实例读取参数，按模式校验后提交，禁止将管理凭据或敏感参数存入卡片。
- 智能打包默认复用工作台 Jenkins 管理账号，提交前在同一会话获取 crumb。未在管理页保存账号时可同时设置 `JENKINS_BUILD_USERNAME`、`JENKINS_BUILD_TOKEN` 和 `JENKINS_BUILD_HOSTS`（逗号分隔的 IP:端口）覆盖默认账号。独立配置不完整、目标不匹配或认证失败时禁止回退。优先使用 HTTPS。
- 在 Jenkins 管理 → 智能打包新建卡片，名称如“37包”，别名用逗号分隔。测试包、正式包分别粘贴任务或构建地址（如 `/job/demo/123/` 的完整 URL）录入。核对默认值和需确认项后保存，所有 manage 用户可修改参数并运行。仅在共享卡片中使用可公开给这些用户的值。两种模式可指向不同任务，模式名称本身不会改动 Jenkins 参数。

- 对话附件共用 `shared/codex-images.js`。默认值统一维护在 `config/chat-attachment-limits.json`，随共享代码一起同步。工作台可通过 `server-settings.json` 的 `chat_attachment_limits` 覆盖，以登录会话接口返回的公开限制做前端校验。各接收端独立复核，超限时拒绝整轮。文件选择、拖入或粘贴只更新当前草稿，发送时提交图片 data URL 和普通文件的名称、Base64 内容。后端校验名称和大小，不接受客户机路径。按回合处理并清理临时文件，不在历史和日志中保存上传载荷。接口不能读取的类型给出提示。
- 剪贴板中的图片先由浏览器解码并转换为 PNG，再进入共享附件校验和发送流程，以兼容 Windows 截图可能提供的 BMP/DIB 数据。转换失败时沿用现有图片格式错误提示。

- 调度器由服务器通过专用管道管理。服务器退出或手动暂停时停止领取任务，执行中的任务结束后释放用户运行目录的单实例锁。新实例等待交接，HTTP 服务无需等待。PID 文件仅展示状态，不能作为终止进程的依据。
- 工作台启动时恢复已启用的定时任务，新增任务或修改时间后确保调度器运行。手动关闭后暂停至手动启动、下次保存计划或工作台重启。仅开发者及以上用户可见并使用“修改时间”，通过 POST /api/scheduler-tasks/update 提交 id、run_time，按服务器本地时间同步更新显示时间和下次触发时间。

- 工作台手机布局沿用主页面的设备宽度视口，以 1080×1920 物理像素竖屏为验收基准。按 CSS 视口切换布局，宽表格和流程图在各自的容器内横向滚动。
- 中央服务器管理页按内容区宽度切换服务卡片和会话布局。服务反馈就近呈现在所属卡片，空反馈收起。手机随页面纵向滚动，消息区随对话内容增长。
- 公共页面边距、卡片、表单和操作组使用 `web/assets/css/app.css` 的 `--space-*` 变量，场景默认值见[界面间距规范](../../skills/html-ui-design/references/ui-standards.md#间距)。
- 已登录用户通过顶栏「工作台首页」回到功能入口，或通过顶栏返回按钮回到上一页。业务页面沿用顶栏导航。
- 工作台页内导航由 `web/assets/js/app.js` 加载页面。用户主动切换时，标题、主区域焦点和进场动效在最新页面载入后生效；减少动态效果设置下直接呈现内容。
- 测试任务详情继承定时任务模块权限，页面加载和执行记录查询使用同一权限边界。
- 管理表格共用 `data-table` 的 40／48／56 CSS px 行高档位和 `data-table-scroll` 局部滚动容器。定时任务列表示范密度切换、工具栏、筛选、分页和读取状态。

- 皮肤商城的主题注册在 `web/assets/js/shared/skin.js`，选择保存在浏览器 localStorage；主题通过根节点 `data-skin` 和公共样式生效，新增皮肤应保留其他主题并提供商城预览。
- 代码检查达到失败阈值的问题可通过飞书自定义机器人发送群通知；消息显示当前任务列表中的名称。Webhook 保存在服务端用户级配置目录，代码检查授权页面可读取、更新或清除，环境变量作为后备。使用 Git blame 邮箱经已授权的 lark-cli 查找人员，查询或发送失败写入报告警告，不改变检查结论或成功基线。
- 代码检查结束时发送飞书状态，包括通过、无新提交、未通过、执行失败和取消；仅列出达到失败阈值的问题并 @ 责任人。
- 代码检查正常完成即更新检查基线，发现违规代码不影响任务成功；执行异常、检查未完成或取消不更新基线。失败级别只决定飞书通知的问题范围。
- 代码检查的问题报告和飞书通知仅包含成功基线与当前快照之间新增或修改的 C# 代码行；合并后体现在该差异中的代码同样检查，旧行仅供上下文使用。
- Codex 代码审查按相邻目录文件分批、逐批执行，默认使用 Codex CLI 的模型配置并采用统一等级标准；每批须确认检查文件，批次失败时保留结果和原基线。报告、审查输入与模型原始输出按执行编号保存在代码检查用户数据目录，不复用审查结论。
- 代码审查候选问题在通知前必须由不带历史会话 ID 的全新 Codex CLI 一次性调用独立反查；仅反查确认的问题进入报告和飞书，反查输入、输出及逐项决定保存于同一执行目录，反查失败批次不得发送。
- 代码检查支持导出当前任务最近一次结束的执行报告，打包任务状态、执行日志及该次审查记录，通过浏览器保存到客户机；不返回飞书 Webhook 或服务端凭据。

- 中央客户端启动时由已登录页面读取服务端提供的连接信息并传给 Local Agent；客户机不持久化中央服务器地址。跨机器地址可由 MACHINE_CONTROL_PUBLIC_URL 指定，未指定时使用工作台访问主机名和中央服务端口。
- 认证与模块权限统一在服务端 HTTP 入口校验；用户、权限和会话数据沿用 `core.storage` 的用户级 SQLite，页面隐藏不能替代 API 鉴权。

- Python 导入使用现有包结构，避免通过修改 `sys.path` 绕过真实依赖。
- 配置、用户数据、输出物和日志路径集中由 `core.settings` 或现有存储模块管理。
- 业务模块不要自行初始化全局日志、数据库连接或重复的路径解析。
- JavaScript 公共逻辑放入 `web/assets/js/shared`，页面专属逻辑放入 `pages`；轮询必须有变化检测和停止条件。
- 对话窗口复用 `shared/chat-controller.js` 和 `shared/chat-view.js`，多会话入口使用 `shared/chat-sessions.js`。协议、权限和业务控件由所属入口提供。修改对话控制、显示或附件模块后从仓库根目录运行 `node scripts/sync_chat_modules.mjs` 并加 `--check` 复核。详见[接入方式](docs/chat.md)。
- 通用短提示通过 `shared/tips.js` 展示，默认两秒消失；37工程参数共享保存在工作台服务端 SQLite，连接同一服务端的客户端和授权账号读取同一份参数，页面打开时回填；共享配置尚未保存时可读取当前账号的历史配置。
- HTML 页面沿用现有公共样式、导航和错误提示模式，新增按钮必须处理禁用和重复点击。

- Jenkins 管理配置保存在工作台用户级 SQLite；在线状态由服务端探测，中央连接状态复用控制中心 Worker 心跳。

- KOA 单任务构建查询沿用工作台登录与 manage 权限，只允许访问已登记的 Jenkins，通过已确认的实例地址读取最后完成构建；不转发用户会话，也不轮询。

- Jenkins 用户注册对所有已登录的工作台用户开放；注册密码仅用于当前请求，不记录或持久化。Jenkins 地址管理仍需 manage 模块权限。

- Jenkins 权限管理仅允许工作台管理员；凭据从服务器用户级 server-settings.json 的 jenkins_management 或服务进程环境读取，权限写入支持方案或明确的逐项选择，须检测授权配置并发变化、校验目标实例的可用项并保留其他主体。每台 Jenkins 的 qa、admin 方案存储于工作台用户级 SQLite，角色授权以全局与项目角色为单位分配；旧版名称可能同时代表用户和组，页面须明确提示，非 Jenkins 内置用户库不允许通过此入口保存角色。

- 机器管理助手每次启动 Codex CLI 时，仅对 machine_control MCP 服务配置工具自动批准；其他工具沿用原有审批设置。
- 打包分析使用仅暴露预绑定日志读取工具的 machine_control MCP 会话，由 Codex 提交任务；工作台校验任务目标后从中央服务器读取原始日志，失败不静默切换其他执行方式。
- 打包分析完成日志根因提取后，自动尝试匹配目标打包机并执行只读验证。未匹配到唯一在线打包机或验证不可用时保留日志分析结果并正常完成任务。
- 机器管理助手在浏览器会话中保存 Codex 返回的会话 ID，后续消息使用该 ID 恢复上下文；旧会话没有 ID 时从下一条消息开始建立新的 Codex 会话。
- 机器管理助手使用独立的流式接口逐条展示 Codex 事件，原同步接口保持兼容；服务端检测到连接中断后停止对应的 Codex 执行。
- 机器管理助手在服务进程内阻止同一 Codex 会话并发执行；其他进程占用会话时提示等待，不自动新建会话或重试操作。
- 机器管理助手允许 Codex 最多运行 15 分钟，以覆盖较长的机器控制任务；超时或取消时清理本地 Codex 进程树，不假定远程任务已停止。

- 服务器开发维护入口使用模块卡片；37工程维护继承服务器开发维护模块权限；预检只读取本机 Git 仓库和远端引用；执行使用服务端本机工作区，按 reset --hard、clean -fd、checkout -- . 清理每个仓库的已跟踪修改和非忽略的未跟踪文件，再重置目标分支到 origin，默认仅提交本地更改；任务成功后可由用户单独触发非强制推送。合并冲突在 Game/BuildFolder 外保留新分支（tag）侧，Game/BuildFolder 冲突暂停等待管理员处理。操作前检查两个仓库实际 Git 索引锁（包括 worktree），锁存在时停止且不自动删除；Git 错误显示仓库、操作和安全的原因摘要，不暴露凭据；大仓库的切分支和合并操作允许最多一小时，超时后仅在核验合并提交、分支和工作区后继续。Unity 编辑器路径保存在共享的 37 工程参数中，未指定时沿用环境变量或 Hub 路径；版本维护在创建新分支后启动独占的 Unity batch mode，会话暂停自动刷新和程序集重载直到导表完成，随后恢复并检查脚本编译；冲突暂停期间保持同一 Unity 会话。原服务器 Codex 维护及重启接口已移除，历史会话数据不主动删除。

- 37 工程编译成功后，工作流等待本次启动的 Unity 正常退出；超时则强制结束该进程并核验退出，成功时在任务日志提示，失败时任务报错。
- 37 工程新分支仅本地存在时允许预检通过。执行切回原分支后重新检查远端，远端不存在才删除本地同名分支并从 tag 创建；远端存在或检查失败时停止。
- 37 工程导表提交包含正式输出的 ConfigGen、ConfigGenFB 目录，以及 FlatBuffers_Gen_CS_Temp 下同名的两个生成代码目录。
- 37 工程 Unity 会话就绪并暂停自动刷新和程序集重载后，合并前再次清理工程工作区；清理未跟踪文件时保留当前任务的临时会话桥接文件及其 meta，不触发 Unity 刷新或编译。
- 37 工程推送仅发送任务成功时记录的提交；工作区和暂存区的未提交改动不阻止推送，也不会包含在推送中。仍须核对当前分支、提交和远端分支状态。
- Unity 编辑器可指定 Windows 可执行文件、macOS Unity.app 或其内部可执行文件；未指定时按服务端系统查找 Unity Hub 默认路径。

## 待确认事项

- 是否需要为每个功能统一增加独立的 `logs/<feature>/` 目录，还是继续由现有 View/操作日志工厂决定目录。
- 是否建立统一的前端请求封装，以统一超时、错误消息和请求级追踪字段。
- 是否将当前历史模块中的直接 `logging` 调用分批迁移到公共 Logger；迁移前需确认兼容范围和日志检索需求。

## 变更记录

| 日期 | 变更 | 依据 |
| --- | --- | --- |
| 2026-12-24 | 公共对话按轮折叠处理过程，追问时收起上轮。打包分析追问只展示本轮新增事件。 | [对话窗口](docs/chat.md) |
| 2026-12-22 | 管理员确认后可删除其他工作台账号，保留至少一位启用的管理员和共享维护会话。 | users.js、users_view.py、core/auth.py |
| 2026-12-22 | 智能打包确认入队后，在工作台 SQLite 按卡片和模式覆盖保存最近一次普通参数，供 manage 用户共享。Rebuild 仅回填同一任务的参数，不查 Jenkins。用户确认或修改后点击运行才提交。 | [智能打包](src/core/jenkins_cards.py)、[页面](web/assets/js/pages/jenkins-cards.js) |
| 2026-12-18 | 智能打包卡片可选择或输入一个分组，随卡片保存。候选卡片按组显示，缺省归入「未分组」，名称和别名匹配规则不变。 | [卡片编辑器](web/assets/js/pages/jenkins-card-editor.js)、[智能打包](web/assets/js/pages/jenkins-cards.js) |
| 2026-12-18 | Jenkins 卡片编辑器只清空当前模式的地址和参数，保存卡片时生效，至少保留一种模式。 | [卡片编辑器](web/assets/js/pages/jenkins-card-editor.js) |
| 2026-12-18 | GM 写操作结束后收起操作区，保留返回或待核实提示，允许展开详情。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | 增加道具按授权环境从 PhpRay 同步完整道具表到 k1_item_catalog，失败保留旧缓存，服务端核对两种 ID，减少和删除仅限持有道具。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | K1 GM 统一选服，按授权配置解析 PhpRay 和背包目标，切服后旧卡片失效。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | 设置中按组展示 QA 工具，统一对话先检索授权候选，AI 仅在候选内消歧，写入走固定模板和管理员确认。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | K1 GM 默认推荐排除受限、继承和失效方法，名称匹配优先于描述。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | PhpRay 全目录按环境显式开启，继承与受限方法仅供检索，刷新失败保留快照。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | K1 GM 设置的刷新按钮与「同步目录」共用当前授权环境的同步接口和进度。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | K1 GM 先检索可见工具，未命中回复「暂不支持该功能」，分类仅辅助排序。 | [K1 GM](docs/k1-gm.md) |
| 2026-12-18 | PhpRay 目录按地址和认证范围复用。文件和读者按环境过滤。新增文件增量拉取，不延长旧数据的执行有效期。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | 对话粘贴的剪贴板图片在浏览器端统一转换为真实 PNG，兼容 Windows 截图的 BMP/DIB 剪贴板数据，并同步插件内嵌附件组件。 | `web/assets/js/shared/codex-images.js`、`plugins/codex-workbench-marketplace/plugins/codex-workbench/index.html` |
| 2026-12-17 | K1 GM 主线跳转要求已授权的 Fantasy 方法、玩家 ID 和目标章节号。管理员核对预览后一次性确认。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | K1 GM 执行与目录使用独立的网络超时。执行异常只记录故障类型、耗时和必要标识，不自动重发。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | K1 GM 环境可用 Windows DPAPI 保护认证信息，同时绑定完整地址。解密失败或地址不符不得回退。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | K1 GM 添加所有英雄仅通过已授权测试环境的 Legend.php 固定模板调用。检查管理员、目录、单一 UID 参数及一次性确认。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | K1 GM 地址下拉框通过 POST address/delete 删除当前登录用户的收藏，保留默认地址和授权配置。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | K1 GM 设置通过 options 读取、address 保存 PhpRay 地址，服务器 SQLite 按用户去重。收藏地址不授予使用服务器认证信息的权限。 | [K1 GM 专家](docs/k1-gm.md) |
| 2026-12-17 | k1GM专家复用 KOA 专家模板与公共对话组件。仅展示对话窗口，提问自动检索并读取方法详情，预览和确认在对话内完成。PhpRay 目录按环境与授权范围缓存，咨询和分类不执行操作，执行须校验白名单、权限与一次性确认。 | [k1GM专家](docs/k1-gm.md) |
| 2026-12-17 | 对话粘贴的剪贴板图片在浏览器端统一转换为真实 PNG，兼容 Windows 截图的 BMP/DIB 剪贴板数据，并同步插件内嵌附件组件。 | `web/assets/js/shared/codex-images.js`、`plugins/codex-workbench-marketplace/plugins/codex-workbench/index.html` |
| 2026-12-16 | 服务端模型查询和任务执行共用 CLI 解析。显式路径优先，macOS 自动比较 PATH 与 ChatGPT 内置 CLI 的版本，保留已保存的模型选择。 | `src/integrations/codex_cli/client.py` |
| 2026-12-16 | 工作台使用用户名和密码登录，开放自主注册。用户中心保留账号信息和退出登录。 | `src/server.py`、`web/pages/login.html` |
| 2026-12-16 | 附件默认每轮共 32 MiB，单图 10 MiB，图片最多 20 张，普通文件最多 32 个。以文本传给模型的文件合计最多 12 万字符。输入区和接收端都校验，超限拒绝整轮并保留草稿。 | [附件限制](docs/chat.md) |
| 2026-12-16 | 对话输入支持拖入图片和普通文件，沿用原发送接口，按服务能力处理附件。 | [对话窗口](docs/chat.md) |
| 2026-12-16 | 对话入口共用发送、轮询和窗口显示，按接口能力接入会话管理、图片和暂停。业务上下文由页面提供，插件随包内嵌同源浏览器代码，运行时保持独立。 | `web/assets/js/shared/chat-controller.js`、`web/assets/js/shared/chat-view.js`、[对话窗口](docs/chat.md) |
| 2026-12-16 | 首页普通功能区的「后端百晓生」使用原生链接在新标签页打开，不经过工作台的 `data-page` 路由。 | `web/index.html` |
| 2026-12-14 | 服务器功能维护遇到 CLI 模型不可用时提示从「服务器设置」重新选择，不回显原始错误或自动重放任务。CLI 配置的默认模型未在可选列表中时，设置页给出提示并保留自定义模型选择。 | `src/core/server_codex.py`、`web/assets/js/pages/server-codex.js` |
| 2026-12-14 | 首页和管理页对本地 Codex、OpenAiAgent 管理显示维护锁。工作台在切换页面前提示维护中，包含本地 Codex 任务详情，保留原有权限和后端接口。 | `web/assets/js/app.js` |
| 2026-12-14 | 管理员在服务器功能维护的服务器设置中选择通用 Codex CLI 默认模型。显式模型优先，未设置时跟随 CLI。 | `src/integrations/codex_cli/`、`src/view/server_codex_view.py` |
| 2026-12-15 | 打包报错分析在日志根因分析后追加打包机只读验证。没有唯一在线打包机时直接保留日志结果完成任务 | `src/package_error_analysis/pipeline.py`、`web/pages/package-error-analysis-task.html` |
| 2026-12-08 | 打包报错分析的日志分析读取 package-log-analysis 技能，将技能与完整日志提交给 Codex CLI。分析先确定失败 BuildStep，再确定该步骤根因，并返回证据和优化建议 | `skills/package-log-analysis/SKILL.md`、`src/package_error_analysis/pipeline.py` |
| 2026-12-07 | 打包报错分析保留实时输出与完整流程图；完成态默认折叠失败证据，展开时按原顺序显示任务结果中的证据 | `web/pages/package-error-analysis-task.html`、`web/assets/js/pages/package-error-analysis-task.js` |
| 2026-12-04 | 服务器会话重命名在当前条目内编辑，删除确认浮层锚定删除按钮；切换会话取消未提交编辑，复用原 rename/delete 接口 | `web/assets/js/pages/server-codex.js` |
| 2026-12-04 | 页面创建内置调度任务时，在同一事务补齐工具登记并创建任务；明确的内置工具登记冲突使用 SchedulerRegistrationError 上报智能维护，外部工具不存在及参数错误仍按 ValueError 处理 | `src/schedulers/scheduler_controller.py`、`src/core/repositories.py`、`src/intelligent_maintenance/incidents.py` |
| 2026-12-04 | 智能维护接收服务端代码异常，默认自动排队、同类异常 24 小时去重；通过现有 Codex CLI 在用户数据目录的隔离副本新建一次性会话。修改先保存前后快照，再校验并应用；回退拒绝覆盖后续修改。历史、开关、队列沿用 SQLite，仅管理员可访问 | `src/intelligent_maintenance/`、`docs/intelligent-maintenance.md` |
| 2026-12-04 | macOS 重启按目标端口查询 TCP 监听进程，保留对其他进程占用端口的检查 | `src/restart_workbench.py` |
| 2026-12-04 | 打包分析失败输出实际归档候选路径及不可用原因、参数默认值和缺失项；Worker 保留受控失败原因及网络状态，不回显原始凭据或完整外部响应 | `src/package_error_analysis/pipeline.py` |
| 2026-12-04 | 打包分析在 Windows 上的默认归档根目录为 `Z:\KoA`；其他系统保留 `/z/KoA`，仍可通过 `BUILD_PACKAGE_WINDOWS_ROOT` 覆盖；Mac 归档根目录约定不变 | `src/package_error_analysis/pipeline.py` |
| 2026-12-03 | 服务器功能维护的新建及恢复回合均显式使用工作台工程目录和 Codex 内置工作区权限配置；Windows 后台回合启用原生非提权沙箱 | `src/core/server_codex.py`、`src/integrations/codex_cli/client.py` |
| 2026-12-03 | 服务器功能维护仅管理员可用；每个账号的会话独立保存，不同会话可并行执行 Codex CLI 修改任务，同一会话只允许一个执行回合；运行状态和删除保护按会话判断 | `src/view/server_codex_view.py`、`src/core/server_codex.py` |
| 2026-12-03 | Windows 重启时同步关闭已确认由工作台或 Local Agent 批处理入口开启的专用控制台，保留交互式终端 | `src/restart_workbench.py` |
| 2026-12-03 | 顶栏服务器重启仅允许管理员触发；服务器重启工具等待工作台和服务器侧 Local Agent 退出后重新启动，并记录两者的启动结果 | `src/view/restart_view.py`、`src/restart_workbench.py` |
| 2026-11-25 | 打包报错分析使用 LangGraph 编排归档优先及 Worker 回退，任务状态仍保存在工作台 SQLite | `src/package_error_analysis/pipeline.py` |
| 2026-11-25 | 预留工作台内置工作流技能目录，与仓库开发流程技能及用户运行数据区分 | `skills/README.md` |
| 2026-11-21 | Jenkins 注册页面与注册接口对已登录用户开放；Jenkins 地址管理沿用管理模块权限，权限管理仅管理员可用 | `src/core/permissions.py`、`web/pages/jenkins.html` |
| 2026-11-12 | 建立工作台项目级维护规则，明确 Logger 复用、按功能分区、前后端联动和验证要求 | `src/core/Log/logger.py`、`src/core/Log/log_helper.py`、`src/view/logging.py`、`src/core/settings.py` 当前实现 |

- View 日志路径统一由 `core.settings.Settings.output_dir` 决定；View 模块传入的历史目录参数不再决定实际写入位置。
