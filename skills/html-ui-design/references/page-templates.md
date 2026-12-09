# 工作台页面模板

采用 Carbon 的间距变量、信息密度和表格工具栏分工，将规格映射到 SelfAgent 的主题与 [间距标准](ui-standards.md#间距)。下面的尺寸是 SelfAgent 的默认值。 [Carbon 间距](https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview) · [Carbon 数据表](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines)

## 页面结构

| 模板 | 从上到下 | 窄屏布局 |
| --- | --- | --- |
| 功能入口与概览 | 页面标题、摘要或入口卡片、可选次级信息 | 卡片按内容宽度换列，保留阅读顺序 |
| 列表与历史 | 标题及新增动作、筛选工具栏、数据区或状态区、分页 | 工具栏允许换行。只让表格容器横向滚动 |
| 查询与设置 | 页面标题、具名字段组、操作区、状态或结果 | 主表单先于辅助说明，操作组可换行 |
| 执行与详情 | 任务名称和状态、上下文与操作、进度、日志或结果 | 先展示主任务及下一步，再展示辅助上下文 |
| 会话与插件 | 顶栏、会话入口、消息、输入区、辅助状态 | 按需收起会话列表和辅助区，保证编辑区可触达 |

## 表格密度

| 档位 | 目标最小行高 | 用法 |
| --- | ---: | --- |
| 紧凑 | 40 CSS px | 桌面端浏览大量单行记录，行内小按钮可用 32 px |
| 标准 | 48 CSS px | 工作台默认，保留行内状态和操作 |
| 触控 | 56 CSS px | 窄屏或粗指针设备，操作命中面积至少 44 × 44 px |

多行内容按需要撑高行。工具栏负责整表动作和筛选，行内放针对该条记录的动作。批量操作出现后提示选择计数，保留退出选择的入口。分页放在结果区底部，筛选改变时回到第一页。状态切换后继续保留表格标题、工具栏和当前筛选。

## 定时任务列表示例

- **已有数据**展示任务名称、执行时间、状态和行操作。[桌面图](../examples/patterns/04.png) · [手机图](../examples/patterns/04-mobile.png)
- **筛选无结果**可重置筛选，首次无数据时引导创建。[筛选无结果图](../examples/patterns/04-filtered.png) · [首次无数据图](../examples/patterns/04-empty.png)
- **加载中**在表格区域显示反馈，保留工具栏。[加载中图](../examples/patterns/04-loading.png)
- **读取失败**提供原地重试。[读取失败图](../examples/patterns/04-error.png)

[交互示例](../examples/interface-gallery.html#ui-04)可切换密度和上述状态。

工作台定时任务页已采用名称搜索、密度切换、每页 20 条、可恢复错误和局部滚动。用户管理与 Jenkins 权限矩阵共用表格行高与触控规格。 [工程桌面实拍](../examples/scheduler-desktop.png) · [工程手机实拍](../examples/scheduler-mobile.png)
