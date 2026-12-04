# 智能维护模块

## 边界与入口

本模块位于 `src/intelligent_maintenance/`，属于工作台服务端。调用方向为服务端异常出口 → 异常分类与 SQLite 队列 → 后台 worker → `integrations.codex_cli.CodexCliClient`。不导入 AiAgent 或 machine-control 业务，不读其数据库，也不调用客户机 Local Agent。

进程存活判断复用 `schedulers.execution_guard.process_alive`，该辅助函数不启动调度器；SQLite 连接和日志复用 core。异常接入失败只记录错误类型，不替换原异常，不改变原业务结果。

「服务器功能维护」和「服务器开发维护」都有「智能维护」入口，进入维护历史页。页面与 API 均限制管理员。原有手工维护会话不受影响。

## 异常接入与生命周期

- ViewRouter、legacy API、调度器、代码检查、打包分析及 37 工程维护的异常出口调用 `report_exception(feature, exc)`。
- 自动分类接受工作台源码栈内的 AttributeError、TypeError、NameError、IndexError、AssertionError、NotImplementedError、SyntaxError。参数/权限/网络/外部构建失败、一般 RuntimeError/ValueError/KeyError 不自动改代码。已捕获为业务失败结果而没有异常对象的其他模块，需要在其真实代码异常出口调用相同接口；不解析日志文本或任意 `ok:false` 为代码故障。
- 内置调度器工具登记冲突以 `core.repositories.SchedulerRegistrationError` 明确标识，分类器也接收该异常，经现有 ViewRouter 上报。依赖方向为智能维护分类器 → core 异常类型，core 不反向导入维护模块。创建内置任务在同一事务补齐工具登记；外部工具缺失仍属于参数错误，不扩大到所有 ValueError。旧的 `tool not found` 不会自动补报，已失败的创建请求需要重新提交。
- 事件只包含类型、相对源码路径、行号及函数名，不包含请求体、凭据、局部变量、源码行或异常值。分类为保守启发式，Codex 仍需判断根因，无法确认时应无修改结束。
- 默认开启；管理员可暂停。暂停停止新事件入队与排队任务启动，已启动任务继续。相同功能、类型和栈位置 24 小时去重；队列最多 20 条，超额事件不入队。失败任务不自动无限重试。
- 服务端 `main()` 启动一个守护 worker，每 5 秒查询队列。SQLite 事务与唯一索引保证跨进程最多一个执行/应用/回退任务。调度器进程只入队；工作台服务未运行时不会执行修复。
- 每次复制 Git 可见的源码（包含当前未提交的非忽略源码），创建独立 Git 索引，调用现有 CLI 新会话，不恢复手工会话。CLI 超时沿用 900 秒，完成/失败后由适配器退出并清理执行进程；历史保留会话 ID，不删除 Codex 自身会话档案。
- 工作区限制沿用 `:workspace` 与 never 审批；Windows 使用 unelevated 沙箱。不扩大现有沙箱权限。依赖服务端运行账号已安装并登录 Codex CLI，沿用 `WORKBENCH_CODEX_EXECUTABLE` / PATH。

## 修改与回退

仅应用受支持的源码/文本后缀，排除 Git 元数据、凭据文件、环境和构建产物；不支持符号链接/junction，快照上限 50 MB（Base64 后）。维护引擎、维护 API、工程规则和独立认证/权限文件禁止自动修改。工作副本仍会读取项目规则；范围外文档只读。

Codex 负责运行适用验证并提供总结，服务端额外编译所有变更 Python 文件。编译通过不代表功能测试通过，界面「修改已应用」不承诺异常已消失。未确认新会话、CLI 失败或验证门槛失败时不应用修改。

修改前后文件内容与权限保存在 SQLite `changes_json`，在第一次写入服务器前持久化。应用和回退都先比较完整文件集，再逐文件复查与原子替换；支持新增、修改、删除，保留修改前未提交内容，不使用 reset/clean，不更改服务器 Git 索引。

应用前发现后续编辑则整次拒绝；应用中失败尝试恢复，不能恢复时标记 `recovery_required` 并阻止后续自动任务。回退对比本次修改后的内容，拒绝覆盖后续编辑；多个历史改同一文件时应先回退较新的记录。重复回退已完成记录幂等。管理员从历史按钮执行恢复，不自动强制覆盖。

进程退出后，`running` 记录变为 `interrupted`，不自动重跑。`applying` / `rolling_back` 记录变为 `recovery_required`，可对前后快照混合状态继续回退。文件系统不提供跨文件事务；外部编辑器不受本模块锁控制，极短的比较/写入间隙仍可能发生竞争，应避免与手工维护同时编辑同一文件。

回退只恢复源码，不撤销数据库、外部系统、依赖安装或服务状态。自动维护被要求不进行这些操作。Python 改动与回退通常需管理员通过已有顶栏重启加载，本模块不自动重启生产服务。

## 存储与接口

沿用 `core.storage.connect()` 和用户级 LocalWorkbench `data/scheduler.db`：

- `intelligent_maintenance`：事件、指纹、状态、owner_pid、会话编号、处理总结、前后快照与时间。
- `intelligent_maintenance_settings`：共享自动维护开关。
- 隔离副本：LocalWorkbench `run/intelligent-maintenance/<id>`；保留用于失败检查，目前不自动清理。日志使用 `get_default_logger('intelligent_maintenance')` 和 View 工厂，共享启动会话命名。

| 控件/操作 | API | 参数/结果 |
| --- | --- | --- |
| 历史、刷新、分页 | GET `/api/server-maintenance/intelligent?offset=0` | `{ok, enabled, items, has_more}`；每页 100 条，不返回文件内容快照 |
| 自动维护开关 | POST `.../settings` | `{enabled: boolean}` → `{ok:true}` |
| 单条回退 | POST `.../{id}/rollback` | `{}` → `{ok:true}`；参数错误 400，文件/执行冲突 409 |

POST 要求 `X-Workbench-Action: intelligent-maintenance`，不接受 PATCH 冒充。鉴权失败 403。页面 mount 初始化并每 5 秒刷新，通过变化检测避免重绘；连续失败三次暂停，手动刷新恢复；unmount 清理请求、事件与计时器。错误以文本呈现，禁用重复操作。历史可分页查看全部记录。

## 验证

`python -m unittest discover -s tests -p test_intelligent_maintenance.py`：隔离 SQLite、临时 Git 仓库、模拟 CLI；覆盖新会话、应用/回退、删除/新增、去重、暂停、排他、失败、代码验证、后续编辑冲突、中断恢复、路径边界及真实 ViewRouter 调用。

`node tests/test_intelligent_maintenance.mjs`：页面请求、回退、错误展示与卸载清理。

`python -m unittest discover -s tests -p test_scheduler_registration.py`：7 项调度器登记回归，验证空库创建与执行测试任务、代码检查任务登记、重复创建保留配置、创建失败事务回滚、真实路由登记冲突上报及参数错误不误报。

真实 Codex 登录和真实异常修复需要部署后验收，不属于模拟测试覆盖范围。本次架构说明保存在可写的工作台目录；仓库根 `docs/architecture` 本轮只读，未改写其入口清单。

2026-12-04 验证：系统 Python 下智能维护 17 项、原服务器会话 8 项测试通过，两份页面交互脚本通过；15 个变更/新增 Python 文件编译与 JavaScript 语法检查通过。打包分析回归因系统 Python 缺少 LangGraph 未通过；项目 `.venv` 运行测试时无法访问其创建的临时目录（WinError 5），无法完成该环境及 37 工程回归。未启动真实 Codex 修复、未重启生产服务，也未做真实浏览器视觉验收。
