/**
 * UI 规范自动化审查配置
 * - 路由分组与 scripts/audit-ui.mjs 配合使用
 * - allowlist 用于登记经确认保留的页面特色或视觉创新，避免误报
 */

export const THRESHOLDS = {
  /** 内容卡片/面板允许的圆角上限（tokens.css 最大圆角令牌 --radius-xl 为 10px，留 2px 缓冲） */
  maxRadiusWarn: 12,
  /** 大圆角报错阈值（16px 及以上明显偏离产品化克制风格） */
  maxRadiusError: 16,
  /** 可见四边描边容器嵌套深度告警/报错阈值 */
  boxNestingWarn: 2,
  boxNestingError: 3,
  /** 对比度（WCAG AA 参考） */
  contrastNormalWarn: 4.5,
  contrastLargeWarn: 3.0,
  contrastError: 2.6,
  /** 正文/标签最小字号 */
  minFontSize: 11,
  /** 阴影模糊半径告警阈值（非浮层静态内容） */
  heavyShadowBlur: 18,
  /** 阴影透明度告警阈值（非浮层静态内容） */
  heavyShadowAlpha: 0.16,
};

export const ROUTE_GROUPS = {
  core: [
    '/',
    '/posts/',
    '/posts/2026/2604',
    '/tool/',
    '/games/',
    '/a/',
    '/blog/',
    '/search',
    '/settings/',
    '/desk/',
    '/space/',
    '/login/',
  ],
  blog: [
    '/blog/dt/',
    '/blog/lyb/',
    '/blog/friends/',
    '/blog/log/',
    '/blog/project/',
    '/blog/hot/',
    '/blog/daily/',
  ],
  tools: [
    '/tool/decision/',
    '/tool/pomodoro/',
    '/tool/random-wheel/',
    '/tool/calculator/',
    '/tool/ref/',
    '/tool/chat-analyzer/',
    '/tool/audio2txt/',
    '/tool/ocr/',
    '/tool/markdown/',
    '/tool/pptremote/',
    '/tool/tphx/',
    '/tool/image-emoji/',
    '/tool/spotdiff/',
    '/tool/test/',
    '/tool/typeflow/',
    '/tool/ti/',
  ],
  apps: [
    '/a/qai/',
    '/a/quarkbot/',
    '/a/share/',
    '/a/pic/',
    '/a/map/',
    '/a/360/',
    '/a/meet/',
    '/a/chat-room/',
    '/a/terminal/',
    '/a/oj/',
    '/a/physics/',
    '/a/music-visualizer/',
    '/a/online/',
  ],
  games: [
    '/games/5ziqi/',
    '/games/spy-signal/',
    '/games/dati/',
  ],
};

ROUTE_GROUPS.all = [
  ...new Set([
    ...ROUTE_GROUPS.core,
    ...ROUTE_GROUPS.blog,
    ...ROUTE_GROUPS.tools,
    ...ROUTE_GROUPS.apps,
    ...ROUTE_GROUPS.games,
  ]),
];

/**
 * 经确认保留的页面特征与合法例外（会记录在报告的 suppressed 计数中，保持透明）。
 * 每条格式：{ route?: string | RegExp, rule?: string, selector?: RegExp, reason: string }
 */
export const ALLOWLIST = [
  {
    route: /^\/a\/360/,
    rule: 'glass-layer-discipline',
    reason: '全景图上的悬浮控制面板属于浮层玻璃材质',
  },
  {
    route: /^\/a\/map/,
    rule: 'glass-layer-discipline',
    reason: '地图上的浮动工作区属于浮层玻璃材质',
  },
  {
    route: /^\/a\/terminal/,
    rule: 'dark-mode-white-leak',
    reason: '终端主题由用户切换控制',
  },
  {
    route: /^\/games\/5ziqi/,
    rule: 'heavy-shadow',
    reason: '棋盘/棋子本身需要立体层次',
  },
  {
    route: /^\/tool\/random-wheel/,
    rule: 'max-border-radius',
    selector: /canvas|wheel/i,
    reason: '圆形转盘画布本身是圆形',
  },
  {
    route: /^\/games\/$/,
    rule: 'dark-mode-white-leak',
    selector: /cover-manuscript|cover-world-unfinished/,
    reason: '游戏内联插画封面的纸张/手稿美术色调属于视觉特色',
  },
  {
    route: /^\/a\/map/,
    rule: 'dark-mode-white-leak',
    selector: /map-stage|div#map/,
    reason: '地图底图瓦片容器保留浅色地图底色',
  },
  {
    route: /pannellum\.css/,
    rule: 'css-large-radius',
    reason: '第三方全景图库样式，不手动修改',
  },
  {
    route: /site-services\.css/,
    rule: 'css-side-accent-bar',
    reason: 'QuarkBot 无圆角 Markdown 引用块（border-radius: 0）的排版竖线',
  },
  {
    route: /^\/games\/5ziqi/,
    rule: 'touch-target',
    selector: /gm-cell/,
    reason: '15×15 五子棋棋盘格按棋盘比例排布',
  },
  {
    rule: 'touch-target',
    selector: /heatmap-cell/,
    reason: '贡献热力图按日格子矩阵排布',
  },
  {
    route: /^\/games\/$/,
    rule: 'max-border-radius',
    selector: /cover-orbit/,
    reason: '圆形轨道装饰图形',
  },
  {
    route: /^\/tool\/pomodoro/,
    rule: 'max-border-radius',
    selector: /focusDial/,
    reason: '番茄钟圆形计时表盘',
  },
  {
    route: /^\/a\/physics/,
    rule: 'max-border-radius',
    selector: /^i$/,
    reason: '物理仿真圆形粒子/轨道节点',
  },
  {
    route: /^\/posts\//,
    rule: 'low-contrast',
    selector: /post-hero-title/,
    reason: '文章封面大图叠加标题（底图非纯色，运行时启发式易误报）',
  },
  {
    route: /^\/desk/,
    rule: 'low-contrast',
    selector: /^span$/,
    reason: '阅读工作台装饰性淡色大引号',
  },
  {
    route: /^\/a\/360/,
    rule: 'low-contrast',
    selector: /watermark/,
    reason: '全景图角落半透明水印',
  },
];
