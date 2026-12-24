# 本地机器工作台服务

## 目录结构

- `src/`：核心 Python 服务代码
- `web/`：工作台前端页面
- `config/`：配置模板和环境变量说明
- `logs/`：运行日志目录（默认不提交日志内容）
- `plugins/`：可选插件扩展目录
- `tools/`：运维和开发辅助工具
- `scripts/`：启动、检查等自动化脚本

## 启动

```bash
sh start.sh
```

macOS 用户可双击 `start-macos.command` 启动服务；首次使用前请安装 Python 3.11 或更新版本。也可在终端执行 `./start.sh`，并通过 `MACHINE_DASHBOARD_HOST`、`MACHINE_DASHBOARD_PORT` 覆盖监听地址和端口。

本机访问可用 `http://127.0.0.1:18888`；局域网用户使用服务端实际局域网地址，例如 `http://192.168.1.10:18888`。直接运行 `src/server.py` 默认监听 `0.0.0.0`，如需本机-only 部署可设置 `MACHINE_DASHBOARD_HOST=127.0.0.1`。

可通过 `MACHINE_DASHBOARD_PORT` 修改端口。

## 工作台账号

打开登录页，使用用户名和密码登录。新用户可点击「注册账号」自主注册。点击顶栏的当前用户可查看账号信息和退出登录。

## 重启工作台服务器

在 Windows 服务器上从本目录运行 `./scripts/build-restart.ps1` 生成 `RestartWorkbench.exe`，然后运行该 EXE。macOS 和 Linux 服务器可执行 `./start.sh --restart`。重启工具使用工作台 Python 环境及现有依赖，应以运行工作台的系统账号和端口配置执行。

工具识别本工程的工作台和 Local Agent 进程，等待两者退出后启动新进程。服务器侧 Local Agent 从 `tools/local_agent.py` 直接运行，复用仓库内同级 `machine-dashboard-client` 的实现，监听服务器的 `127.0.0.1` 和 `WORKBENCH_LOCAL_AGENT_PORT`（默认 18991）。它使用工作台用户数据根目录下的 `server/local-agent`。检测到其他进程占用目标端口时，重启中止并报告该端口。

Windows 重启时也会关闭由 `一键启动.bat` 或 `start-local-agent.bat` 开启的专用控制台窗口。已打开的交互式终端会保留，新服务在后台启动。

管理员可以在任意客户机浏览器点击工作台顶栏的「重启服务器」。同源 POST 由服务器启动独立的重启进程，页面通过状态接口等待工作台和服务器侧 Local Agent 的健康检查结果。重启状态位于工作台用户数据根目录下的 `run`，操作日志沿用工作台日志配置。部署新代码后，可先在服务器运行重启工具加载新接口和页面。

## 服务器功能维护

管理员可在「服务器功能维护 → 服务器设置」中选择工作台使用的 Codex CLI 默认模型。保存后，后续没有显式指定模型的工作台任务会读取该设置，包括已有会话的下一轮消息，无需重启。该设置不修改桌面版 Codex 的配置。

如果对话提示当前模型不可用，点击「刷新列表」，选择服务器 CLI 列出的模型并保存，再回到原会话发送消息。桌面版和服务器 CLI 可用的模型可能不同。「跟随 CLI 默认」旁的「未列出」表示该默认模型未出现在服务器 CLI 返回的列表中。工作台不会自动重发失败的维护请求。

管理员可点击「智能维护 · 维护历史」查看自动代码修复及逐条回退，也可从「服务器开发维护」模块卡片进入。代码异常自动入队，独立 Codex 会话在隔离副本中处理，成功后应用修改并保存前后快照。页面可暂停自动维护；回退拒绝覆盖后续修改。需要重启工作台加载本次新增模块，依赖服务器账号已安装并登录 Codex CLI。详见 [智能维护架构、接口与限制](docs/intelligent-maintenance.md)。

管理员可从首页进入「服务器功能维护」，创建独立会话并发送开发或排查请求。选中已有会话后，可以点击「重命名」修改显示名称。每个会话在首次发送时绑定服务器端的 Codex CLI 会话，后续消息恢复同一上下文。会话与消息保存在工作台 SQLite 数据库，管理员共享，刷新页面或重启工作台后仍可打开。各入口能力及接入方法见[对话窗口](docs/chat.md)。

AI 对话可将图片和文件拖到输入区，也可以选择附件或粘贴截图，发送时一起上传。默认每次合计最多 32 MiB，可添加 20 张图片（单张最多 10 MiB）和 32 个普通文件。管理员可通过[附件配置](docs/chat.md#附件配置)调整工作台的限制。机器管理助手和 OpenAiAgent 的普通文件限 UTF-8 文本。本地 Codex 任务从 Local Agent 1.1.0 起支持附件，1.1.1 起客户机也会限制单图大小和图片数量。各入口的维护状态不变。

重命名通过页面内名称表单保存。点击「删除会话」后需在页面内确认。删除会移除工作台保存的共享会话与消息，Codex CLI 自身历史和工程文件不受影响。正在执行维护的会话不能删除，删除后选择剩余会话，全部删除后显示新建提示。

页面通过 `POST /api/server-maintenance/codex/sessions/{id}/rename` 提交 `{title}`，通过同一会话的 `/delete` 提交 `{}`；均携带 `X-Workbench-Action: server-codex`，沿用管理员认证。成功返回 `200 {ok: true}`（重命名另返回 `title`），会话不存在返回 404，参数错误返回 400，执行中删除返回 409。删除复用服务端维护锁与现有 SQLite 仓储，不新增存储或跨项目依赖。验证命令：`python -m unittest discover -s tests -p test_server_codex_sessions.py`、`node tests/test_server_codex_sessions.mjs`。

需要在运行工作台的服务器账号下安装并登录支持命名权限配置的 Codex CLI。工作台优先使用 `WORKBENCH_CODEX_EXECUTABLE` 指定的 CLI，否则查找服务器账号 PATH 中的 CLI。在 macOS 上，若 ChatGPT 内置 CLI 的主、次、补丁版本号更高，或 PATH 中找不到 CLI，工作台会使用内置 CLI。版本相同或无法比较时保留 PATH 中的 CLI。打开服务器设置或刷新列表时，工作台通过与任务执行相同的方式选择 CLI，查询当前账号可选的模型。只有管理员保存设置才会修改默认模型。新会话与续聊都显式使用 `machine-dashboard-server` 工作目录。文件权限沿用 `:workspace`，并额外允许访问网络，以便连接中央服务器后把任务发给目标机器。会话保存在服务端，有权限的用户看到同一份维护会话。Windows 后台进程使用原生 `unelevated` 沙箱，各会话共用同一工作目录，不同会话可以并行执行，同一会话执行期间拒绝重复提交和删除；完成或失败仅释放该会话。并行任务修改同一文件可能相互影响。若命令仍被策略拒绝，请核对服务器运行账号的 CLI 沙箱和系统策略配置。页面显示任务结果后，可从顶栏重启服务器验证修改。

## 局域网访问与客户机配置

局域网部署使用 `一键启动.bat`，服务端监听 `0.0.0.0:18888`。其他电脑浏览器访问服务端实际局域网地址，例如 `http://192.168.1.10:18888`；每台客户机还需在本机运行 `workbench/machine-dashboard-client/setup-client.ps1 -DashboardUrl http://192.168.1.10:18888 -Start`。浏览器的目录选择、中央客户端和本地 Codex 请求均由该客户机的 `127.0.0.1:18991` Local Agent 执行，服务端不读取客户机路径。

部署前构建客户机下载包：`python workbench/machine-dashboard-client/scripts/build_package.py --output workbench/machine-dashboard-client/dist/workbench-machine-dashboard-client.zip`。用户可在设置页下载该包并在自己的电脑解压运行初始化脚本。

## Jenkins 权限管理

工作台管理员可查询和修改 Jenkins 全局矩阵中直接赋予用户的权限。在运行工作台服务的系统账号配置目录下编辑服务端配置 `config/server-settings.json`，保留现有字段，加入 `"jenkins_management": {"username":"管理账号","password":"密码或 API Token"}`。Windows 默认路径为 `%LOCALAPPDATA%\LocalWorkbench\config\server-settings.json`。服务进程的 `JENKINS_MANAGEMENT_USERNAME` 和 `JENKINS_MANAGEMENT_PASSWORD` 如已设置，分别优先于配置文件；更改环境变量需重启服务。此文件包含明文凭据，请限制访问权限，不要提交到版本库。Jenkins 管理账号需要 Script Console 访问权限，不支持的授权策略或无法识别的旧权限项不会被修改。

服务器开发对话的重命名和删除以紧凑图标按钮显示在左侧当前选中会话条目的右侧，与会话名称同一行，表单与删除确认也位于左侧。原有接口及执行中禁止删除的行为不变。

处理过程复用 Codex CLI 的 `on_event` 回调，随当前用户消息的可选 `progress` 数组保存在原有 SQLite `messages_json` 中。`GET /api/server-maintenance/codex/sessions/{id}` 在原有 `session.messages` 内返回这些条目（`type`、`text`、`status`），不新增路由或表结构。页面执行期间每两秒刷新，完成、失败或重启后保留已保存的过程；旧消息无该字段时照常显示。展示公开回复、命令及输出摘要、工具名称、文件路径与回合状态，不保存原始工具参数或配置；每回合保留最近 200 条，每条摘要最多 1200 字符。关闭页面停止轮询，服务端维护仍继续执行。

会话重命名直接在选中条目内编辑，回车保存、Esc 或取消按钮放弃；删除按钮旁弹出确认浮层，支持点击外部或 Esc 关闭，确认后才调用删除接口。切换会话关闭未提交的编辑与确认浮层。

### 调度器随工作台重启

存在启用计划时，服务器绑定端口后通过 SchedulerLauncher 启动独立的 `scheduler.py --managed`。服务器退出、崩溃或手动停止时，管道关闭使调度器停止接收任务，取消尚未开始的排队任务，等待执行中的任务完成。新服务器可先提供 HTTP 服务。新调度器等待旧进程释放用户目录的 `run/scheduler.lock`，页面显示“启动中，等待调度权”。交接期间到期的任务在接管后轮询处理。旧任务若一直不结束，交接会持续等待，可从任务页检查并取消卡住的任务。

服务器每 15 秒检查一次受管进程，异常退出后尝试恢复。手动暂停后保持停止，直到手动启动、保存计划或重启工作台。单独运行 `src/scheduler.py` 也需要同一把锁，锁已占用时直接退出；独立启动的进程仍需从原终端关闭。首次升级前请确认旧版调度器空闲并关闭全部旧实例，旧版不识别新锁。不要仅凭 PID 文件结束进程。

## 删除工作台账号

管理员在「系统设置 → 用户管理」中点击其他账号的「删除账号」，核对用户名后确认。删除不可撤销，所有登录会话立即失效。个人权限、37 工程个人设置及 K1 地址收藏一并清除。管理员共享的服务器维护会话转由执行删除的管理员关联，历史任务保留。删除仅作用于工作台账号，不会删除 Jenkins 账号，也不会禁止同名重新注册。

用户列表 GET /api/users 返回 current_user_id。删除使用 POST /api/users/delete，携带请求头 X-Workbench-Action 为 delete-user，JSON 请求体为 `{"id": 123}`。成功返回 `{"ok": true}`。未登录返回 401，权限不足返回 403，删除自身、目标不存在或参数无效返回 400。
