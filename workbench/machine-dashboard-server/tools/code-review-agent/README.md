# Local Incremental Code Review Agent

本模块用于检查 Unity C# 工程从上一次成功检查到当前分支 HEAD 的代码增量。

## 设计决策

- 不引入 LangChain：当前流程是有限步骤的流水线，标准库更容易控制超时、上下文和失败状态。
- 不依赖 OpenAiAgent：模型客户端只调用本地 HTTP 服务。
- 第一版不强制创建虚拟环境：代码只依赖 Python 标准库；后续增加第三方解析器时再单独隔离。
- 默认使用服务器已登录的 Codex CLI（`codex exec`）在工程目录内完成审查；将 `model_service.backend` 设为 `http` 才使用旧的 OpenAI 兼容 HTTP 服务。
- Codex 默认使用 CLI 的模型配置（`model_service.model` 为空，不传 `-m`），可通过该字段显式指定；按目录相邻文件排序，每批最多 `model_service.codex_batch_files` 个文件（默认 4，范围 1–50），串行运行。每批须确认全部文件已审查；失败或覆盖不完整时任务未完成、保留原基线。模型不可用时停止剩余批次并标记未执行。批次允许读取相关文件作为上下文，但只报告本批变更行。
- 每次执行在用户数据 `reports/<执行编号>/` 保存独立 `result.json`、`changes.diff`、Codex 批次输入与原始输出及 `review-manifest.json`（指定模型或空值、提交范围、Skill 条款哈希、批次文件和状态）；模型为空表示使用 CLI 默认配置，不代表记录了实际使用的型号。执行不缓存或复用模型结果；这些文件可能包含代码，按工程数据管理。
- Codex 初审产生的问题会再由不带 `session_id` 的全新 `codex exec` 独立核验；只有 `confirmed=true` 的问题进入报告和飞书通知。反查输入、原始输出和逐项决定保存在同一执行目录，反查失败的批次不发送。
- 工作台代码检查页可将最近一次结束的任务状态、执行日志和该次审查记录打包导出；支持的浏览器可在保存对话框选择桌面，其他浏览器使用默认下载位置。任务执行中不可导出；旧记录或执行异常可能没有完整审查文件。
- 模型不可用时检查失败，不更新成功基线。
- 检查正常完成即保存当前提交作为下次基线，即使发现达到通知级别的问题；问题等级只用于筛选通知，不决定任务是否成功。编译检查失败、模型不可用或取消时不更新基线。

## 目录

~~~text
code-review-agent/
  code_review/
    config.py          配置和默认值
    models.py          数据结构和状态
    git.py             Git 增量和基线
    rules.py           AGENTS/SKILL 发现与匹配
    checks.py          Unity C# 确定性检查
    model_service.py   本地模型 HTTP/SSE 客户端
    pipeline.py        检查编排
    cli.py             命令行入口
  config.example.yaml  配置示例（JSON 语法，零第三方依赖）
  docs/architecture.md 架构和流程图
  requirements.txt    当前为空，保留依赖入口
~~~

## 快速开始

~~~powershell
cd workbench/machine-dashboard-server/tools/code-review-agent
python -m code_review.cli init --project E:/Projects/MyUnity --branch main
python -m code_review.cli check --config config.json
~~~

第一版配置使用 JSON，避免在默认环境中要求 PyYAML。模型服务器需要支持 `POST /v1/chat/completions`，流式响应使用标准 SSE，并以 `data: [DONE]` 结束。

## 检查范围

只报告上次成功基线到当前快照之间，Game/Assets 目录下 .cs 脚本新增或修改的行；合并进入当前分支且体现在这段差异中的内容也包含在内。原有未修改的行不进入问题报告或通知；删除行和没有变更行定位的问题不报告。检查器仍可读取文件上下文，编译检查仍按配置执行。

第一版确定性检查：

- Git 增量是否可获取；
- C# Runtime 代码是否引用 `UnityEditor`；
- Runtime 路径是否引用 Editor 目录或程序集；
- 工程内匹配的 `SKILL.md` 和规则是否加载；
- 配置中声明的编译命令是否执行成功。

其他规范交给工程内 Skill 和本地模型审查。

报告默认使用 Git blame 获取问题所在行的修改人和提交 SHA；无法定位时字段为空并附带警告。大型仓库如需关闭归属查询，可在配置的 `checks` 中设置 `"enrich_attribution": false`。

代码检查可通过飞书群机器人发送通知。可在代码检查页面设置目标群机器人的 Webhook，保存在服务端用户配置目录；尚未通过页面配置时兼容环境变量 `WORKBENCH_CODE_REVIEW_FEISHU_WEBHOOK`，页面清除会禁用该后备地址。还需安装 `lark-cli`，以运行服务的系统账号授权 `contact:user:search`。通知用 Git blame 的作者邮箱精确匹配通讯录，然后在问题旁 @ 对应人员；未匹配时尝试 @ `bo.feng@funplus.com` 并保留原提交人信息，匹配失败会写入报告警告。机器人需要允许发送包含“代码review报告”的消息；用户 ID 的应用适用范围及群内 @ 效果需在目标环境确认。未配置、查询失败或发送失败不会改变检查结论或成功基线，原因显示在报告警告中。凭据不要写入仓库。

任务结束时，无论检查通过、未通过、没有新提交、执行失败或取消，都会尝试发送包含任务名称和状态的消息。仅列出达到失败阈值的问题并 @ 提交人或兜底人员，消息中的问题数量也只统计这些问题。严重程度按影响判断：low 为维护性问题，medium 为可能的局部功能或性能风险，high 为有明确证据的严重故障或大范围影响，critical 为有明确证据的大范围数据丢失或重大安全后果。
