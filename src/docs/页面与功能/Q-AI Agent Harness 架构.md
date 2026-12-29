# Q-AI Agent Harness v2 架构与接口规范

## 1. 架构总览

Q-AI (`/a/qai`) 从一次性工具调用聊天框升级为遵循前沿 Harness 哲学的**闭环工作台智能体**：

- **Chat / Work 双模式分层**：
  - **Chat（轻量对话）**：挂载基础只读/轻量工具（`list_skills`/`load_skill`、`generate_document`/`list_files`/`read_file`、记忆读写、待办读写、时间/时区/天气、增强计算、历史检索、可选 `web_search`），最多 4 轮 / 8 次调用，低 Token 开销、高响应速度。
  - **Work（全能工作）**：在 Chat 基础上解锁 `run_code` 浏览器隔离沙箱、`patch_file` 增量编辑、`validate_artifact` 产物自检、`delete_file`、`fetch_url` 网页正文与表格抓取、`job_submit/status/resume` 长任务检查点、`confirm` 人工确认门、`inspect_image` 多模态辅助，最多 12 轮 / 24 次调用。
- **渐进式披露技能体系（Progressive Disclosure）**：
  - 主系统提示词保持极简（< 300 tokens），仅注入核心铁律与 1 行/项的技能目录索引。
  - 详细工作流规范（`doc-workflow`、`data-sandbox`、`web-research`、`dsui-visuals`、`batch-jobs`、`ui-from-image` 及用户自定义 Skills）存放于 `assets/js/qai-skills.mjs`，由模型通过 `load_skill(name)` 按需加载。
- **全浏览器端隔离沙箱（零服务器风险）**：
  - `assets/js/qai-sandbox.mjs` 使用独立 Blob Web Worker 运行 JS 与 Python (Pyodide WASM)。
  - 执行用户代码前强制覆盖禁用 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` / `importScripts` / `sendBeacon`（`network=false`）。
  - 支持挂载 VFS 文件、自动回收新生成产物为 `file_id`、自动将 `pandas.DataFrame` 或 `outputTable()` 渲染为可导出 CSV 的富表格、硬超时直接 `worker.terminate()`。

## 2. 统一工具返回契约与错误码

所有工具统一返回结构化信封，避免裸抛 stack trace：

```json
{
  "ok": true,
  "data": {},
  "error": {
    "code": "ANCHOR_NOT_FOUND",
    "message": "未找到匹配的 old_text",
    "suggestion": "最接近的内容在第 3-5 行，可用锚点：...",
    "candidates": []
  },
  "meta": {
    "duration_ms": 128,
    "estimated_tokens": 420,
    "cost_hint": "low",
    "degraded": false
  }
}
```

| 错误码 | 触发场景 | 降级与修复策略 |
|---|---|---|
| `NOT_FOUND` | 找不到 `file_id` / `memory_id` / `todo_id` / `job_id` / 技能 | 返回当前可用 ID 列表，引导先 `list_*` |
| `INVALID_ARGS` | 参数为空、格式非法或超限 | 明确指出合法格式与取值范围 |
| `ANCHOR_NOT_FOUND` | `patch_file` 精确锚点未命中 | 自动模糊匹配最接近行区间并返回可用锚点片段 |
| `AMBIGUOUS_ANCHOR` | `patch_file` 命中多处且未设 `replace_all` | 提示补充上下文行或显式开启 `replace_all` |
| `TIMEOUT` | `run_code` 超时（上限 30s） | 立即 `worker.terminate()` 销毁线程，建议先抽样小批量 |
| `SANDBOX_UNAVAILABLE` | 离线无法拉取 Pyodide 或无 Worker | `degraded: true` + 返回可执行代码卡片，建议切 `js` 或本地运行 |
| `RUNTIME_ERROR` | 沙箱代码非零退出 | 返回截断后的 `stderr` 供模型自我修复后重跑 |
| `FETCH_FAILED` | `fetch_url` 目标站点不可达或反爬 | 提示改用 `web_search` 核验其他来源，禁止猜测正文 |
| `QUOTA_EXCEEDED` | 服务端每日抓取配额耗尽 | 提示降级为 `web_search` 或让用户粘贴片段 |
| `USER_REJECTED` | 确认门中被用户拒绝 | 中止破坏性动作并保留原状态 |
| `CONFIRM_UNAVAILABLE` | 非交互环境无确认弹窗 | 降级为在回复中展示变更预览，等用户明确回复 |

## 3. 核心模块清单

- `api/_qai-fetch.js`（挂载在 `api/resources.js?resourceRoute=qai-fetch`）：复用 `_public-resource.js` SSRF 防护与 `parse5` 抽取网页正文 Markdown、元信息与表格。
- `assets/js/qai-vfs.mjs`：会话级虚拟文件系统（`file_id`、幂等版本号、行范围读取、模糊锚点 `patch_file`、`validate_artifact` 校验）。
- `assets/js/qai-sandbox.mjs`：浏览器无网 Web Worker 双引擎沙箱（JS + Pyodide Python）。
- `assets/js/qai-skills.mjs`：渐进式披露内置技能库与索引构建器。
- `assets/js/qai-tools.mjs`：全套闭环工具实现与交付卡片 / 富表格渲染器。
- `assets/js/llm-harness.mjs`：支持动态轮次预算、`mutating` 标记、结构化错误与可观测性事件透传。
- `assets/js/qai-enhancements.mjs`：`window.dsui.sendPayload` 结构化回传、`dsui-weather` 回读缓存、`dsui-image` 换图纠偏、`web_search` 时效与域名过滤。
