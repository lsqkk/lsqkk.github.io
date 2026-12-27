# 动态效果与状态过渡

动态效果用于解释操作结果，不作为内容出现的前提。页面默认不运行持续装饰动画，自定义光标效果须由用户主动开启。

## 参数与触发

采用 `tokens.css` 的 `--duration-fast`（150ms）、`--duration-normal`（240ms）与 `--ease-out`。优先过渡明确的属性（`color`、`background-color`、`border-color`、`opacity`、`transform`、`scale`），**禁止泛用 `transition: all`**。

- 悬停与聚焦：强调文字、描边或底色，布局保持稳定。
- 展开与切换：清楚表达当前区域、按钮状态和内容变化。
- **全站禁用沿圆角容器单侧绘制的强调条**，包括单侧彩色边框（如 `border-left: 3px solid var(--accent)`）、伪元素和内阴影。选中态使用底色、勾选或完整细描边，通知与引用使用浅底和统一细边框。
- 文字链接的下划线使用 `text-decoration`。正文排版限定在正文内容区，防止链接描线扩散到标签、导航和按钮。
- 保存与异步操作：提供即时状态反馈，失败不能只让按钮停止转动。
- 画布和实时产品：按产品任务决定必要动画，不把主体交互误当装饰效果删除。

## 阅读与性能

正文和目录默认可见；不要把整页设成 `opacity: 0` 再依赖 JS 或动画解锁。大批列表不逐条播放长时间的错位入场，不因 hover 整块抬升造成视线漂移。

不可见区域不维持无意义的动画循环。自定义光标遵循 `cursorTrail` 偏好及精确指针条件；系统或站内设置要求减少动态效果时不启动对应效果。

## 共用控件

- `.tactile-surface`（`surfaces.css`）：给目录卡片和首页入口等实色可点击表面提供极轻悬停微光与短促按压反馈（`scale: .99`）。
- 按钮用短促的缩放反馈按下、松手，位置和布局保持稳定。需要相同行为的链接可加 `data-press`。
- `.segmented-control` 根据按钮的 `aria-pressed` 移动选中底板。组合内可用左右方向键、Home 和 End 切换，操作复用各按钮原有的点击逻辑。
- 标签与内容面板用 `Tabs.astro` 和 `TabPanel.astro`。每组传入相同的 `TabGroup`，组 ID 在页面内唯一，面板的 `tab` 对应选项 ID。第一个可见选项默认选中。方向键、Home 和 End 切换选项并移动焦点。业务逻辑可在对应的标签栏监听 `quark-tab-change`，从 `event.detail.tab` 读取切换后的选项 ID。
- 复制按钮用 `CopyButton.astro`，传入固定文本或只读输入框 ID，并指定反馈文字与 `role="status"` 区域的 ID。已有工具栏可直接调用 `assets/js/clipboard.mjs` 的 `copyText`，根据返回值更新自己的反馈。
- 原生 `details` 可加 `data-disclosure-motion` 过渡内容高度和透明度。浮层式折叠菜单继续使用自身的定位和过渡，浏览器缺少内容尺寸插值时仍可直接开合。
- `dialog[data-dialog-motion]` 和 `.app-dialog` 共用进入与退出过渡，并由 `floating-glass.js` 接管浮层玻璃，沿用原生弹窗的关闭和焦点管理。导航浮层从触发按钮附近展开，快速切换分类时即时停用旧菜单。
- 二次确认与输入交互统一使用 `QuarkDialog`（`assets/js/app-dialog.js`，支持 `alert()` / `confirm()` / `prompt()` / `bindConfirmation()`）。`ConfirmDialog.astro` 与编程式系统弹窗均复用 `data-dialog-motion` 与浮层玻璃样式，支持 Enter 提交（含校验）、Esc 与点击遮罩取消、关闭后焦点恢复，严禁使用原生 `alert` / `confirm` / `prompt`。
- 全站 `<select>` 由 `assets/js/glass-select.mjs` 自动渐进增强为 `[popover]` Listbox 菜单，支持方向键、`Home`/`End`、`Enter`/`Space`、`Esc` 与类型前缀检索；悬停提示由 `assets/js/glass-tooltip.mjs` 统一接管并遵循减少动态效果偏好。
- 全站 `:focus-visible` 统一采用 `2px` 柔和聚焦环（`color-mix(in srgb, var(--focus-ring, var(--accent)) 82%, transparent)` + `outline-offset: 2px`），避免厚重硬边与框套框双层轮廓。
- 社区分页组件可传入 `panel`，翻页时按方向带入新内容，焦点随原有逻辑回到列表标题。

## 减少动态效果

CSS 同时考虑 `@media (prefers-reduced-motion: reduce)` 与站内 `body.reduce-motion` / `html[data-motion="reduce"]`。JavaScript 的平滑滚动、浮层折射、粒子或其他循环也要读取偏好，不能只覆盖 CSS。

减少动态效果后保留完整内容、焦点轮廓和成功/失败反馈。加载占位可静态显示，目录跳转与回顶应直接到达目标。

实现与验证参考[设计原则](UIDesignPrinciples.md)、[表面与浮层玻璃](SurfaceSystem.md)、[加载状态](SkeletonSystem.md)、`scripts/audit-ui.mjs` 及 `tests/ui/site-polish.cjs`。
