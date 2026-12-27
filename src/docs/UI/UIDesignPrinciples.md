# 界面设计原则

奇夸克采用**产品级双层视觉系统**：内容层克制实色、重排版与留白；浮层采用轻透玻璃材质以区分空间层级。界面服务于阅读、发现内容和完成工具任务，而不是堆砌装饰、阴影或嵌套边框。

## 核心特征（必须保留）

1. **双层材质分工**：内容区使用实色 `--surface*` 与 1px `--line*` 描边，保持阅读安静；顶栏、导航菜单、弹窗、通知中心、批注卡片、随行架浮层与回到顶部按钮等浮层元素统一通过 `assets/css/surfaces.css` 与 `src/scripts/floating-glass.js` 使用轻透浮层玻璃（支持系统减少透明度 / 高对比度自动降级回实色）。
2. **拒绝框框套框框**：一个区域最多一个外层卡片容器。面板内部的行、分组与子项用留白、细分隔线或轻微底色（`--surface-soft`）区分，不要在带边框的卡片里继续套多层带边框的子卡片。
3. **克制圆角与同心几何**：圆角严格使用 `tokens.css` 的 2–10px 令牌（`--radius-xs` 至 `--radius-xl`）；头像、状态圆点、纯图标圆形按钮及胶囊开关可使用 `999px`。避免 14–22px 的臃肿大圆角。嵌套圆角容器内层圆角必须不大于外层圆角（理想值 `max(0, outerRadius - padding)`）。
4. **禁用圆角容器单侧强调条**：不在圆角容器上用 `border-left: 3px/4px` 等单侧彩条充当视觉重点；提示、引用与选中态使用浅底、完整细边框或明确标记。
5. **微交互克制有质感**：使用 `tokens.css` 的 `--duration-fast`（150ms）、`--duration-normal`（240ms）与 `--ease-out`，禁止泛用 `transition: all`。可交互卡片和入口通过 `.tactile-surface` 提供极轻的高光边缘与按压回弹，避免悬停大幅上浮或持续装饰动画。
6. **排版与表单一致性**：默认阅读字体为霞鹜文楷（由 `user-preferences.js` 应用），代码保持等宽字体，表单控件（`input`、`textarea`、`select`）必须继承站点字体。标题、正文、说明与元信息靠字号、字重与间距拉开层级，次要文字不靠极低透明度区分。
7. **双主题语义令牌**：浅色与深色模式共用 `assets/css/tokens.css` 的语义变量，禁止在页面中写死大块浅色背景（如 `#fff`）导致深色模式漏白或对比度失真。

## 页面结构

- **阅读页**：正文主栏（约 58ch–800px）与独立目录；宽表格和代码块在自身区域横向滚动。
- **首页**：作者介绍、阅读入口、文章和生活动态直接排在页面底色或清晰分区上；辅助信息进入侧栏。
- **目录页**：统一使用 `CatalogLayout.astro` 的分类导航、搜索、视图切换与随行架。
- **工具页**：按“输入—主操作—结果”组织；工作台可使用 `ToolStudioLayout.astro` 统一返回入口、标题与页面级操作。
- 细则见[结构与排版](FlatUI.md)、[表面与浮层玻璃](SurfaceSystem.md)、[目录与工具](CatalogAndTools.md)、[阅读体验](ReadingExperience.md)、[动效与交互](TransitionSystem.md)与[加载状态](SkeletonSystem.md)。

## 交互、可访问性与 top layer

- 使用语义化链接、按钮、标签与标题。纯图标按钮必须有 `aria-label` 或可读名称，可见图片必须提供 `alt` 属性（装饰图用 `alt=""`）。
- 交互同时支持键盘、触屏与鼠标，保留清晰的焦点轮廓（`--focus-ring`）。
- 对话框与抽屉处理 `Esc`、焦点进入与恢复；模态界面处理滚动锁。
- 启用可选自定义光标时，进入浏览器 top layer 的 `<dialog>` / `[popover]` 必须恢复指针可见（`cursor: auto !important`）。
- 禁用 JavaScript 时，预渲染正文和目录链接仍可访问；依赖增强脚本的控件应隐藏或降级。加载、空结果、失败与成功各自区分，不永久停留在骨架屏。

## 响应式与边界

- 320px 手机到宽屏均不得产生意外横向溢出；长标题、URL 与文件名可换行，表格/代码使用局部滚动。
- 触控按钮优先保证舒适的点击区域；桌面顶栏字号与高度由 `assets/css/nav.css` 统一管理。
- 公共样式放入共享令牌和组件，页面专属样式使用页面前缀（如 `desk-*`、`catalog-*`、`post-*`），禁止裸写泛化选择器污染其他页面。

## 自动化审查与验证

本站提供一键 UI 规范审查脚本 `scripts/audit-ui.mjs`，把本文档的文字准则转为可执行的 Playwright 计算样式与结构检查，无需靠人工截图逐页排查：

```bash
# 审查核心页面（默认 1440/390 宽度、浅深双主题）
npm run audit:ui

# 审查全部页面组或指定路由
node scripts/audit-ui.mjs --group=all --json=test-results/ui-audit/report.json
node scripts/audit-ui.mjs --routes=/,/tool/,/posts/ --strict
```

例外与经确认保留的页面特征统一登记在 `scripts/ui-audit.config.mjs`。改动页面后，结合 `npm run audit:ui` 与现有专项回归（`tests/ui/`）验证，不要把屏蔽外部服务的布局检查等同于线上服务集成验收。
