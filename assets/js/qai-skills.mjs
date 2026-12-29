/**
 * Q-AI 渐进式披露 (Progressive Disclosure) 内置技能库
 * 遵循现代 Agent Harness 理念：主系统提示词保持精简，领域操作手册按需由模型调用 load_skill 读取
 */

export const BUILTIN_AGENT_SKILLS = Object.freeze([
  {
    id: 'doc-workflow',
    name: '文档生成与增量编辑闭环',
    summary: '使用 generate_document / read_file / patch_file / validate_artifact 完成可追踪的文档交付与精准修改',
    content: `# 技能：文档生成与增量编辑闭环 (doc-workflow)

1. **首次交付**：调用 \`generate_document(filename, content, format, title)\`，工具会返回 \`file_id\`、\`version\` 和摘要。同会话同名文件会自动递增版本号（幂等），不要手动起 \`报价单(2).md\` 之类的新名。代码/脚本文件（如 \`.js\`/\`.py\`）请直接用真实后缀命名，导出卡片会自动提供原文件下载与复制。
2. **解析用户上传的文档**：遇到用户上传的 PDF / DOCX / XLSX / PPTX / CSV / JSON 文件时，先调用 \`extract_document(file_id, format?, pages?)\` 抽取结构化 Markdown 与二维数组表格 \`tables\`。
3. **局部修改（禁止整篇重写）**：
   - 文本/代码/Markdown：先 \`read_file\`，再用 \`patch_file(file_id, old_text, new_text)\`；找不到锚点时，可直接用报错给出的行号区间 \`patch_file(file_id, start_line, end_line, new_text)\` 兜底！
   - CSV/JSON 表格：优先使用 \`edit_table(file_id, ops[], dry_run?)\` 原地改列/加公式列/删行/排序；大改动前先 \`dry_run: true\` 拿 \`preview\` 交给 \`confirm(action, preview, diff_rows)\` 审核后再落盘。
4. **交付前自检**：调用 \`validate_artifact(file_id, checks="all", source_file_id?, date_range?)\` 同时做格式校验与内容级数字/日期核验。
5. **删除文件**：调用 \`delete_file(file_id)\` 会触发用户确认门。`,
  },
  {
    id: 'data-sandbox',
    name: '浏览器沙箱代码执行与数据分析',
    summary: '使用 run_code 在隔离 Web Worker 中运行 JS 或 Python(Pyodide)，处理表格、计算指标并输出产物文件',
    content: `# 技能：浏览器沙箱代码执行与数据分析 (data-sandbox)

1. **引擎选择**：
   - 轻量数据清洗、JSON/CSV 转换、正则、财务/统计计算优先用 \`language: "js"\`（毫秒级启动、零下载）。
   - 需要 \`numpy\` / \`pandas\` / 复杂科学计算或统计回归时用 \`language: "python"\`（Pyodide WASM 沙箱，首次加载需数秒）。
2. **文件进出与原地回写**：
   - 通过 \`files: [file_id]\` 挂载工作区文件；通过 \`write_back: [{ file_id, path }]\` 可把沙箱修改后的文件直接原地回写到已有 \`file_id\` 并递增 \`version\`，避免整文件搬运。
   - 在 JS 中使用 \`fs.readFile(name)\` / \`fs.writeFile(name, text)\` 与 \`outputTable(rows)\`。
   - 在 Python 中文件挂载在 \`/work/<filename>\`，把 \`pandas.DataFrame\` 赋给 \`result_df\` 自动转为富表格；使用 \`matplotlib.pyplot\` 绘图会自动捕获为 PNG 图片卡片直接呈现在对话中，也可调用 \`render_chart\` 快速生成 SVG 图表。
3. **安全与超时**：Pyodide 环境加载与用户代码执行分离计时（加载上限 60s，代码执行上限 45s）。若返回 \`SANDBOX_UNAVAILABLE\`，不要编造结果，优先改用 \`language: "js"\` 或 \`calculate_math\`。`,
  },
  {
    id: 'web-research',
    name: '联网检索、正文抓取与反幻觉核验',
    summary: '结合 web_search 与 fetch_url 获取带日期和出处的实时事实、竞品价格与网页表格',
    content: `# 技能：联网检索与网页核验 (web-research)

1. **先搜后抓**：先用 \`web_search(query, freshness?, domains?, k?, dedupe?, prefer_authoritative?)\` 找权威来源，再用 \`fetch_url(url, grep?, selector?, context_lines?, cache_ttl?)\` 精准定位片段；需要调研多个页面时，直接用 \`fetch_urls(urls[], concurrency=3, grep?)\` 一轮并发抓取（单页失败不阻塞整体）。
2. **不编造原则**：涉及价格、汇率、政策生效日期、版本号、统计数字时，每个关键数字都必须可追溯到真实工具返回，并附上 Markdown 出处链接。
3. **成本控制**：长页面核对局部数字优先传 \`grep\` 正则或 \`selector\`（如 \`main\` / \`#pricing\`），大幅节省 token。`,
  },
  {
    id: 'dsui-visuals',
    name: '交互组件 dsui、配图与天气卡片协议',
    summary: '编写自包含 dsui 微应用、使用 sendPayload 结构化回传参数，以及 dsui-image / dsui-weather / 学术块语法',
    content: `# 技能：交互组件与富卡片呈现协议 (dsui-visuals)

1. **交互微应用 (\`\`\`dsui)**：
   - 代码块语言必须写 \`dsui\`（不要写 \`html\`），输出完整自包含 HTML（内联 CSS/JS，禁止外链 CDN/网络请求/localStorage，图片仅用 SVG/data URI/emoji）。
   - 根节点/body 背景透明、不套大外框阴影；在 \`:root\` 定义 \`--fg/--muted/--border/--accent\` 并在 \`:root[data-ds-theme="dark"]\` 适配深色。
   - **结构化回传（推荐）**：用户拖动滑块、勾选选项或点确认后，调用 \`window.dsui.sendPayload({ type: 'params_update', summary: '利率 8%, 36 期', data: { rate: 0.08, terms: 36 } })\` 回传结构化 JSON。纯文本回传仍可用 \`window.dsui.sendMessage('文本')\`。
   - **交付前校验**：生成复杂 \`dsui\` 组件前，可先调用 \`preview_dsui(code)\` 检查内联 JS 语法、外链禁用与深色变量适配。
2. **维基配图 (\`\`\`dsui-image)**：
   - 块内写一行 JSON：\`{"query":"red panda","count":2}\`（英文简洁公开关键词，count 1~4）。用户可在卡片上点击“换一张/纠偏”向你反馈。
3. **天气卡片 (\`\`\`dsui-weather)**：
   - 块内写 \`{"city":"北京","days":5}\`。注意：若你需要基于真实气温、风寒体感或逐小时预报给穿衣/出行建议，**先调用 \`get_weather\` 工具拿真实数值**，再配合卡片展示，不要只说“请看上方卡片”。
4. **推荐卡片 (\`\`\`dsui-reference)**：
   - 已知可靠 HTTPS URL：\`{"title":"...","url":"https://...","description":"...","category":"homepage"}\`；不确定 URL 时写 \`{"query":"...","category":"book"}\`。
5. **结构化排版**：引用提示块 \`> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]\`；学术块 \`::: theorem 标题 ... :::\`。`,
  },
  {
    id: 'batch-jobs',
    name: '长任务拆解、分批执行与检查点恢复',
    summary: '使用 job_submit / job_status / job_resume 管理跨多轮的批处理任务并在关键节点请求 confirm',
    content: `# 技能：长任务与检查点管理 (batch-jobs)

1. **何时建 Job**：当任务包含 5 步以上、需要分批处理大量条目或预计跨多轮对话完成时，先调用 \`job_submit(goal, plan, steps)\` 建立持久化任务与检查点。
2. **推进与汇报**：每完成一批，调用 \`job_status(job_id, step_index, step_status, note?, progress_label?, artifact_id?)\` 更新步骤状态（\`pending|running|done|paused|failed\`）、进度计数（如 \`"137/200"\`）和关联产物 \`artifact_id\`。
3. **断点恢复**：新一轮继续执行时，先调用 \`job_resume(job_id)\` 读取最新进度与剩余步骤，接着上次断点继续，绝不从零重做。
4. **人工确认门**：遇到异常条目、批量修改或删除前，调用 \`confirm(action, preview, editable?, danger?, diff_rows?)\` 让用户审阅表格高亮 diff 或在线修改后再落地。`,
  },
  {
    id: 'ui-from-image',
    name: '截图还原页面与图片表格抽取',
    summary: '分析用户上传的界面截图或表格图片，抽取结构化数据或生成可交互的 dsui / HTML 原型',
    content: `# 技能：截图还原与图片抽取 (ui-from-image)

1. **先盘点**：调用 \`list_files\` 或 \`inspect_image\` 确认当前会话中用户上传的图片元数据（分辨率、主色调、宽高比）。
2. **图片转表格**：若图片是报表/清单，先逐行核对表头与列数，再用 \`generate_document(filename, csv_content, format="csv")\` 生成 CSV 并调用 \`validate_artifact\` 校验列数一致。
3. **截图还原页面**：拆解布局层级（顶栏、侧栏、网格卡片、配色 token、间距与字体层次），先生成可运行原型（\`generate_document(..., format="html")\` 或 \`\`\`dsui 交互组件），在组件内提供配色/间距微调滑块并通过 \`window.dsui.sendPayload\` 回传参数给下一轮精细调整。`,
  },
]);

export function getAllAvailableSkills(userSkills = []) {
  const builtins = BUILTIN_AGENT_SKILLS.map((s) => ({
    id: s.id,
    name: s.name,
    summary: s.summary,
    source: 'builtin',
    content: s.content,
  }));
  const custom = (Array.isArray(userSkills) ? userSkills : [])
    .filter((s) => s && s.name && s.prompt)
    .map((s) => ({
      id: s.trigger || s.id,
      name: s.name,
      summary: s.description || String(s.prompt).slice(0, 80),
      source: 'user',
      active: Boolean(s.active),
      content: `# 用户技能：${s.name}\n\n${s.prompt}`,
    }));
  return [...builtins, ...custom];
}

export function buildSkillsIndexPrompt(userSkills = []) {
  const all = getAllAvailableSkills(userSkills);
  return all.map((s) => `- \`${s.id}\`: ${s.summary}`).join('\n');
}

export function findSkillByName(name, userSkills = []) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  const all = getAllAvailableSkills(userSkills);
  return all.find((s) => s.id.toLowerCase() === q || s.name.toLowerCase() === q)
    || all.find((s) => s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
    || null;
}
