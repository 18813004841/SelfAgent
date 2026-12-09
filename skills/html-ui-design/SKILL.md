---
name: html-ui-design
description: 设计和制作 SelfAgent 仓库内的新 HTML 界面。用于确定布局、按钮、标签页、折叠区块、响应式适配、主题或切换动效，以及制作可交互的界面样例和效果图。
---

# HTML 界面制作

1. 读取目标目录的规则，定位真实页面入口、导航、主题变量和现有组件。优先复用目标模块的设计系统和交互约定。
2. 阅读 [界面规范](references/ui-standards.md)。先确定页面主任务、关键动作和窄屏阅读顺序，再选用组件及默认规格。模块主题通过语义变量映射，换色后复核各交互状态。
3. 在目标模块入口实现并验证页面。需要比较布局或交互时，可借鉴 [任务设置示例](examples/task-settings.html)，或查看 [桌面效果图](examples/desktop.png) 与 [手机效果图](examples/mobile.png)。示例可直接在浏览器打开。
4. 按规范检查视口、滚动、键盘焦点、动效和状态反馈。交付时说明已验证的行为及未覆盖的浏览器或状态。

维护既有页面时，先在 [界面功能台账](references/interface-inventory.md) 定位入口和功能，再按 [界面类型规范](references/interface-patterns.md) 选择布局和验收状态。

通过 [16 类界面示例](examples/interface-gallery.html) 对照界面结构。列表和表格先确定密度、工具栏、分页和状态，页面布局按 [工作台页面模板](references/page-templates.md) 选择。

工作台页面同时执行该目录规则及 [工作台界面链路](../workbench-ui-flow/SKILL.md)。此技能提供开发规范和示例，页面运行时在所属模块自行加载所需资源。
