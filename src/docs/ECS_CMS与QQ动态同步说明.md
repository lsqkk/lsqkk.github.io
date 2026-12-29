# ECS CMS 与 QQ 动态自动同步说明

## 1. 服务端认证（`/api/auth`）
- 密码哈希：`node:crypto` 内置 `scrypt`（随机 16 字节盐，`N=16384, r=8, p=1`）。
- 存量老账号（`ironship`、`quarkplus`、`quarkpro`）在首次登录通过旧 SHA-256 校验后自动无感升级为 `scrypt` 并移除旧 `salt` 字段。
- 登录态：HMAC-SHA256 签名 Session Token（同时下发 `HttpOnly; SameSite=Lax; Secure` Cookie `qb_session` 与 JSON `token` 供 Bearer 使用）。
- `api/db.js` 已彻底禁止直接读写 `qb_users` 与 `qb_email_index`。

## 2. 统一实时通道（`/api/events`）
- 轻量 SSE 接口：`GET /api/events?channels=lyb,presence,chatrooms,share,notices,config,dynamic`。
- `assets/js/firebase-shim.js` 自动订阅 SSE，并在连接断开时平滑回退到 15s 轮询兜底。

## 3. QQ 动态定时同步与自动构建推送
ECS `.env` 中的 `GITHUB_API_KEY` 已验证具有仓库推送权限，可直接通过 GitHub API 自动提交更新 `assets/data/dt.json` 触发 GitHub Pages 构建。

### 启用步骤
1. 将本地 `quark/qqexport/` 登录得到的 cookie JSON 上传至 ECS：
   `/srv/services/quark-api-proxy/data/qzone-cookie.json`
2. 手动测试：
   ```bash
   cd /srv/services/quark-api-proxy
   node --env-file-if-exists=.env scripts/ecs-sync-qzone.mjs --push-static
   ```
3. 配置定时任务（每天 `00:00` 与 `12:00` 同步一次）：
   ```ini
   # /etc/systemd/system/quark-qzone-sync.service
   [Unit]
   Description=Quark Qzone Dynamic Sync

   [Service]
   Type=oneshot
   WorkingDirectory=/srv/services/quark-api-proxy
   ExecStart=/usr/bin/node --env-file-if-exists=.env scripts/ecs-sync-qzone.mjs --push-static
   ```
   ```ini
   # /etc/systemd/system/quark-qzone-sync.timer
   [Unit]
   Description=Run Quark Qzone Sync daily at 00:00 and 12:00

   [Timer]
   OnCalendar=*-*-* 00,12:00:00
   Persistent=true

   [Install]
   WantedBy=timers.target
   ```
   启用：`systemctl daemon-reload && systemctl enable --now quark-qzone-sync.timer`
