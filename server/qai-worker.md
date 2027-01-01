# Q-AI 后台协作

网站通过 /api/qai-tasks 提交短文本，网关只接受生产站点来源和有效的账号额度令牌。账号从签名会话解析。个人 API Key、浏览器 Cookie、聊天附件、截图均不在任务协议内。提交框内容和派生草稿会交给 DeepSeek。此服务使用站点独立的任务限额，站点模型供应商可能计费。

## 运行环境

- Node 22.23，单进程 SQLite。系统服务使用动态用户，只能通过 /run/qai-worker/control.sock 接收网关请求。网关须有访问此套接字的权限。Caddy 覆写 X-Real-IP。
- /opt/qai-worker 下放置 qai-worker.mjs 和 qai-queue.mjs，由 root 管理。/etc/systemd/system/qai-worker.service 开机启动。安装或更改单元后执行 systemctl daemon-reload。
- /etc/qai-worker/provider 是单独配置的 DeepSeek 凭据，root 持有，目录 0700，文件 0600。通过 LoadCredential 交付。轮换站点密钥时须同步轮换此文件并重启 worker。不要把整个 API 环境传给 worker。
- 适配器目录 server 下部署 index.mjs 与 qai-gateway.mjs，api 下同步 resources.js 和 _qai-field.js。适配器沿用既有会话与站点风控配置。
- systemctl show qai-worker -p MemoryCurrent -p MemoryPeak -p NRestarts 查看实际占用。systemctl stop qai-worker 可独立暂停后台协作。不要在有运行中任务时例行重启。

## 限制与故障处理

每次最多 4000 字，最长延迟 360 分钟，最多 6 个活动任务，全站一次执行 1 个任务。模型可直接交付或按需分派与返工，每批至多两人，单任务累计输出上限 2700 tokens。固定上游、无联网工具或代码执行能力，单次请求 45 秒，整个任务 100 秒。滚动 24 小时每账号 3 次、全站 24 次。取消和删除不退额度。

状态保存在 /var/lib/qai-worker/tasks.sqlite，按提交时间 24 小时清理。到期清理由运行中的服务及重新启动时的调度器执行。已排队任务在重启后继续，运行中任务标为失败，避免重复付费。删除任务时仍保留匿名化账号标识与时间用于限额，最长 24 小时。取消无法撤回已经发给供应商的内容。

回归测试使用 node --test tests/qai-queue.test.mjs。前端构建后通过 node tests/ui/qai-studio.cjs 检查手机视图和模拟接口。
