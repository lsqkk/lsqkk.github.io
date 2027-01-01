# Q-AI 本地体验

此脚本只供开发机运行。本机与部署版共用前端绘制代码和公开资源读取函数。本机开发适配器只替代登录网关。不要把预览服务暴露到公网、通过隧道转发或放在个人服务器上。

## 开始

在仓库根目录使用 Node 22 和项目依赖。Playwright 只用于开发回归测试。

```powershell
npm run build
node scripts/qai-preview.mjs
```

打开 http://127.0.0.1:4321/a/qai/ 。本机存储与线上隔离。请在设置中配置支持工具调用的模型。多子代理随 Work 模式启用，智能增强设置中的开关在下一次发送消息时生效。结束可在启动窗口按 Ctrl+C。重新构建后刷新页面，修改脚本本身需要重启。

## 运行边界

- 本机适配器仅接受指定 Host、同源 POST 和 JSON，每分钟至多 100 次，最多 5 个请求并发。部署版走登录后的 qai-fetch，校验来源、账号、并发、每日额度、逐跳公网 IPv4 和目标端口。每个页面最多 512 KiB；按需请求最多四个样式表（每个 256 KiB）和四张图片（每张 160 KiB），每个资源分别计入额度。普通资料阅读只取正文。
- 首屏在访问者浏览器中重排。只复制允许的元素和属性到无脚本沙箱，CSP 禁止联网。以 SVG 图像绘制到画布并导出 JPEG。预览可能缺失字体、背景图、动态图表和交互区域。编号或坐标只能选择已发现的链接。
- 开发预览只读取静态资料。动态交互由独立的 Cloudflare 浏览器会话提供，见 server/qai-live/README.md。
- 用户确认试用生成的 HTML 后，本机浏览器用独立沙箱分别运行 1024 和 375 像素宽度，交互结果以断言为准。操作后预览从静态 DOM 重建，无法反映 Canvas、视频和所有控件状态。只运行信任的代码。
- 子代理复用当前模型，分工时不复制整段聊天。文件成员能读本会话工作区，公开检索成员可搜索和浏览。负责人应避免向公开检索成员分配任何敏感文字。工作过程在本次页面内展开。用户要看页面或模型选择保存的截图随工作区保留，可从会话下载。
- 在线后台任务仍需要生产站点的登录会话。本地没有生产权限，也不会自动部署修改。远程队列只接受纯文本，不能加载浏览器。

## 现场采集

本机可以直接记录仪表数字、计时、相对振幅、线性加速度。提交前可以检查、重采或关闭。

远程手机入口使用已有的登录和加密信箱，只在支持该站点账号会话的部署中使用。本地回环地址不提供远程手机配对。运行模拟设备测试不需要物理设备，无法代替真机兼容性验证。

## 验证

```powershell
node --test tests/qai*.test.mjs
$env:QAI_DIST = 1
$env:NODE_PATH = npm root -g
node tests/ui/qai-work.cjs
node tests/ui/qai-studio.cjs
node tests/ui/qai-crew.cjs
node tests/ui/qai-readings.cjs
node tests/ui/qai-control.cjs
node tests/ui/qai-public-view.cjs
node tests/ui/qai-visual.cjs
node tests/ui/qai-local.cjs
node tests/ui/qai-export.cjs
```

public-view 使用隔离测试账号在进程内运行生产 API 处理函数，需要连接公开 Python 文档，不访问线上账户或配额数据库。visual、local、export 需启动本地预览。local 还需可访问 Python 中文文档，export 需可加载 Pyodide。自动化测试不使用真实模型密钥。
