# 表面与浮层玻璃系统

本站采用**实色内容层 + 轻透浮层玻璃**的双层材质体系：

- `assets/css/tokens.css`：定义颜色、表面、描边、圆角、阴影与动效的基础语义令牌（浅色、系统深色与手动深色三处同步）。
- `assets/css/surfaces.css`：定义浮层玻璃（`.glass-surface`、`.glass-bar`、`.glass-popover`、`[data-floating-glass]`）与轻触感反馈（`.tactile-surface`）。
- `src/scripts/floating-glass.js`：统一管理浮层玻璃的可见性、透明度偏好、可选折射引擎（`xcyberpunkx0-liquid-glass.mjs`）以及系统无障碍降级。

## 令牌表（`assets/css/tokens.css`）

| 变量族 | 用途 |
| --- | --- |
| `--page-bg`、`--bg-tint` | 页面底色 |
| `--surface`、`--surface-strong`、`--surface-soft`、`--surface-card`、`--surface-overlay` | 内容、浮层与次级实色表面 |
| `--text-main`、`--text-subtle`、`--text-soft`、`--text-inverse` | 文字层级 |
| `--line`、`--line-strong`、`--line-soft` | 描边与分隔线 |
| `--accent`、`--accent-2`、`--accent-soft`、`--focus-ring` | 交互强调与键盘焦点 |
| `--ok*`、`--warn*`、`--danger*`、`--violet*` | 语义状态反馈 |
| `--radius-xs` 至 `--radius-xl` | `2 / 4 / 6 / 8 / 10px` 圆角令牌 |
| `--radius-full` | `999px`（仅用于头像、状态圆点、纯图标圆钮、开关或胶囊标签） |
| `--shadow-main`、`--shadow-soft`、`--shadow-xs` | 轻量浮起提示 |
| `--duration-fast`、`--duration-normal`、`--ease-out` | `150ms / 240ms` 状态过渡 |

## 何时使用实色，何时使用浮层玻璃

| 材质 | 适用范围 | 实现方式 |
| --- | --- | --- |
| **实色表面**（默认） | 正文、文章卡片、目录卡片、表单面板、表格、列表行、页脚 | `--surface*` + `1px solid var(--line)`，无 `backdrop-filter`、无重阴影 |
| **浮层玻璃**（仅浮层） | 顶栏、导航下拉菜单、快捷搜索、通知中心、批注与简介浮层、对话框（`dialog`）、`[popover]`、手机目录抽屉、回到顶部按钮、工具悬浮工作栏 | `.glass-surface` / `.glass-bar` / `.glass-popover` / `[data-glass-surface]`，由 `floating-glass.js` 统一接管 |
| **触感反馈** | 目录卡片、首页入口等可点击实色表面 | `.tactile-surface`（极轻左上角微光 + 按下 `scale: .99`） |

> 禁止在普通文档流（`position: static` / 普通内容卡片）上直接手写 `backdrop-filter`。所有模糊玻璃材质必须归口到 `surfaces.css` 与 `floating-glass.js`。

## 统一浮层玻璃控件（`assets/css/glass-controls.css`）

本站通过 `astro.config.mjs` 全局注入以下浮层玻璃交互组件，彻底替代破坏产品感的系统原生控件：

- **`QuarkDialog`（`assets/js/app-dialog.js`）**：提供 `alert()`、`confirm()`、`prompt()` 与既有 `bind()` / `bindConfirmation()`，统一使用 `.app-dialog.quark-system-dialog.glass-surface.glass-popover` 与 `data-dialog-motion`，禁止在业务代码中调用浏览器原生 `alert()` / `confirm()` / `prompt()`。
- **`glass-select`（`assets/js/glass-select.mjs`）**：自动渐进增强普通 `<select>` 为触发按钮 + top-layer `[popover]` Listbox 浮层菜单，保持底层 `<select>` 同步并派发 `input`/`change` 事件；特殊场景可通过 `data-native-select` 显式豁免。
- **`glass-tooltip`（`assets/js/glass-tooltip.mjs`）**：全局委托接管 `[title]` / `[data-tooltip]`，悬停约 280ms 或键盘 `:focus-visible` 时显示浮层玻璃提示，将原生 `title` 暂存至 `data-quark-tooltip` 以防双重弹出，并为纯图标按钮自动补齐 `aria-label`。
- **Top-layer 光标安全**：启用自定义光标模式时，`dialog:is([open], :modal)` 与 `[popover]:popover-open` 及其内部元素强制恢复可见指针，并隐藏底层自定义光标粒子。

## 浮层玻璃的用户偏好与降级

`floating-glass.js` 监听以下条件，任一不满足时自动退化为实色表面：

- 系统 `prefers-reduced-transparency: reduce`
- 系统 `forced-colors: active`
- 系统 `prefers-contrast: more`
- 站内 `floatingGlassEnabled === false` 或 `data-motion="reduce"`

折射强度由用户设置 `floatingGlassRefraction` 控制，透明度由 `floatingGlassTransparency` 映射到 `--floating-glass-fill`。`src/vendor/xcyberpunkx0-liquid-glass.mjs` 使用基于圆角矩形 SDF 的清透凸液面（meniscus）折射法线图（中心保持光学平坦无偏移，边缘 `16–26px` 呈现明显的曲率折射与轻微色散），并配合 `floating-glass.js` 按浮层面积自适应分级（低模糊高透清亮：`panel` 大面板 `blur(5px) saturate(190%)`，`sheet` 中等浮层 `blur(3px) saturate(185%)`，`chip` 紧凑浮层 `blur(1.5px) saturate(175%)`），叠加外侧发丝环 + 顶/底/左右四向 Fresnel 高光内描边与斜向玻璃反光层。各工具对话框若自身设置了底色变量，可通过 `--floating-glass-base` 接入统一浮层玻璃（例如 `.qc-dialog`、`#map-dialog`、`#multiline-modal`）。

## 精密触感表单控件（滑块与开关）

- **`glass-range`（`assets/css/glass-controls.css`）**：所有 `<input type="range">` 强制重置 `min-height: 0`、`height: 6px`、`padding: 0`，避免表单容器样式泄漏造成厚重扁平胶囊；采用实时进度填充轨道 + 18px 立体圆润高光滑块（hover/active/focus-visible 柔和光晕）。
- **`.app-switch`（`assets/css/interaction.css`）**：采用无框实心轨道 + 白色悬浮圆钮开关，选中态填充 `var(--accent)` 并带柔和聚焦环。

## 历史兼容说明

- 旧样式中仍被引用的 `--glass-bg*`、`--glass-edge*` 变量在 `tokens.css` 中映射为实色表面令牌，仅作兼容用途；**新代码请直接使用 `--surface*`、`--line*` 与 `surfaces.css` 的标准类**。
- `LuxuryBackground.astro` 保留组件名以兼容现有页面，实际输出实色 `--page-bg` 并提供导航 hover 数据。
- `dark-mode.css` 已合并至 `tokens.css` 并删除源文件，页面只需引入 `basic.css`。
- 不要在深色模式之外硬编码 `#fff` / `#f8fafc` 等浅色卡片底色，防止深色模式出现刺眼白块。
