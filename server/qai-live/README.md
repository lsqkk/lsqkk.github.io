# Q-AI 动态浏览器

## 为什么选择托管 Chromium

普通网页受[同源策略](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy)限制，无法读写其他站点的标签页。屏幕共享只能获得像素，[Captured Surface Control](https://developer.chrome.com/docs/web-platform/captured-surface-control) 的滚动与缩放也无法完成表单交互。重写站点脚本和代理登录会引入跨站风险。自建 Chromium 占用个人服务器内存。通用云沙箱还需要单独管理出站网络、浏览器镜像和补丁。

这里采用 [Browser Run CDP](https://developers.cloudflare.com/browser-run/cdp/)。用户只需登录站点。个人服务器维持一条出站 WebSocket，浏览器进程与目标站脚本留在 Cloudflare。公开网址、公开输入和会话网络请求会经过 Cloudflare。工具向模型返回同一主框架的文本、表单状态、屏幕坐标和逐步编号。只有请求视觉判断才会把 JPEG 发给当前配置的模型。用户可在工作过程中查看每步，保存的关键画面进入工作区。

## 边界

- Work 主任务在能通过 GET /api/qai-browser 时启用 live_browser。子任务仍只查资料。同一轮只打开一个站点，结束、取消、空闲 36 秒或总时长 125 秒关闭。全站单并发，每次最多 16 步、220 个允许范围内的网络请求。账号每日 2 次，全站 4 次，北京时间零点重置。失败不退名额。[供应商免费额度](https://developers.cloudflare.com/browser-run/limits/)按时间计算，其他应用共用或断线也可能消耗额度。
- 每个任务创建独立会话。入口限公开 HTTPS 无参数路径，启用[供应商域名限制](https://developers.cloudflare.com/browser-run/features/guardrails/)，仅目标主机、Cloudflare 常见静态 CDN 集合及 controller.mjs 所列的静态资源域。主导航及数据请求限同源，拦截非 GET、下载、跨框架、Worker、弹窗和敏感控件。只支持公开查阅。GET 与文字过滤无法保证第三方站点完全无副作用。不能用于登录、交易或提交个人资料。
- 动作只接受已观察到的可见元素。每步使用新的 ref，操作前复核元素、遮挡、标签、值和位置，截图后检查控件是否仍匹配。脚本触发的事件可能被只接受可信输入的网站忽略。页面动画、封闭 Shadow DOM、跨域资源和反机器人检查可能影响结果。先比较新状态再判断是否成功。
- 普通 browser 独立读取公开 HTML。静态预览标注未运行脚本，不另调第三方截图。操作生成的本地 HTML 仍用 try_ui。

## 运维

在网关仓库运行 npm ci --prefix server/qai-live --omit=dev --ignore-scripts。Node 22.23 单进程。网关使用原站登录、来源、限额与内容策略。站点环境设置 CLOUDFLARE_ACCOUNT_ID，以下授权二选一。

1. 专用 OAuth。使用 root 持有的 /etc/qai-browser 目录，权限 0700。设置 HOME 为此目录，在此目录安装官方 cf@1.4.0，然后执行 node_modules/.bin/cf auth login --device --no-browser --scopes browser:write。只接受 browser:write 和 offline_access。设置 QAI_BROWSER_CF_LOGIN=1。仅到期时调用官方 CLI 轮换，故障时重做设备授权。机器需能连接 Cloudflare 登录及 API 域名。
2. 专用 API Token。用 CLOUDFLARE_BROWSER_TOKEN 配置限定账户的 Browser Run Edit 令牌。不要存入前端、日志或仓库。

重启 quark-api-proxy 生效。撤掉开关及专用令牌后重启即可停用。使用上述 HOME 执行 cf auth logout 可撤销设备授权。前端只获取可用性和操作结果，永不接收 Cloudflare 会话 ID 或密钥。

## 回归

运行 node --test tests/qai*.test.mjs。开发机装有 Playwright 时可运行 node tests/ui/qai-live.cjs，访问真实公开 JS 列表，检查输入、过滤结果、截图变化和过期操作拒绝。公网内容可能变化。生产验收须登录 Work，复查工具步骤、最终数值和实际保存的图片。
