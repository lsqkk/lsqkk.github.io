import test from 'node:test';
import assert from 'node:assert/strict';

import { createWorkspaceVfs, validateFileContent, createZipBytes, dataUrlToBytes } from '../assets/js/qai-vfs.mjs';
import {
  BUILTIN_AGENT_SKILLS,
  buildSkillsIndexPrompt,
  findSkillByName,
  matchRelevantSkills,
  parseSkillMarkdown,
  formatSkillMarkdown,
  resolveSkillImportUrls,
} from '../assets/js/qai-skills.mjs';
import { safeMathEval, convertUnit, calcDateMath, createQaiAgentTools } from '../assets/js/qai-tools.mjs';
import { extractWebpageContent } from '../api/_qai-fetch.js';
import { readZipEntries } from '../assets/js/qai-extract.mjs';
import { readChatCompletion } from '../assets/js/llm-stream.mjs';
import { runHarness } from '../assets/js/llm-harness.mjs';

test('VFS: 幂等版本控制、行范围读取与 patch_file 模糊锚点修复建议', () => {
  const vfs = createWorkspaceVfs({ workspaceId: 'unit_ws' });
  const r1 = vfs.upsert({
    filename: 'quotation.md',
    title: '项目报价单',
    content: '# 报价单\n\n## 1. 交付周期\n预计 6 周完成交付。\n\n## 2. 报价明细\n总价 10000 元。',
  });
  assert.equal(r1.summary.version, 1);
  assert.equal(r1.reused, false);

  // 同名再次写入应幂等复用同一个 file_id 并递增版本
  const r2 = vfs.upsert({
    filename: 'quotation.md',
    content: '# 报价单\n\n## 1. 交付周期\n预计 5 周完成交付。\n\n## 2. 报价明细\n总价 10000 元。',
  });
  assert.equal(r2.summary.file_id, r1.summary.file_id);
  assert.equal(r2.summary.version, 2);
  assert.equal(r2.reused, true);

  // read_file 行号范围读取
  const readRes = vfs.read(r1.summary.file_id, { startLine: 3, endLine: 5 });
  assert.equal(readRes.ok, true);
  assert.match(readRes.data.content, /3: ## 1\. 交付周期/);

  // patch_file 精准替换
  const patchOk = vfs.patch(r1.summary.file_id, {
    oldText: '预计 5 周完成交付。',
    newText: '预计 3 周完成交付。',
  });
  assert.equal(patchOk.ok, true);
  assert.equal(patchOk.data.version, 3);

  // patch_file 找不到锚点时应给出最接近行号与可用锚点建议
  const patchFail = vfs.patch(r1.summary.file_id, {
    oldText: '预计 99 周完成交付。',
    newText: '预计 2 周完成交付。',
  });
  assert.equal(patchFail.ok, false);
  assert.equal(patchFail.error.code, 'ANCHOR_NOT_FOUND');
  assert.match(patchFail.error.suggestion, /第 \d+-\d+ 行/);
  assert.ok(patchFail.error.candidates.length >= 1);
});

test('VFS: validate_artifact 校验 CSV 列数一致、Markdown 围栏闭合与 HTML 外链', () => {
  const badCsv = validateFileContent({ filename: 'sales.csv', format: 'csv', content: 'name,price,qty\nA,10,2\nB,20\n' });
  assert.equal(badCsv.valid, false);
  assert.ok(badCsv.issues.some((i) => i.message.includes('列数不一致')));

  const goodCsv = validateFileContent({ filename: 'sales.csv', format: 'csv', content: 'name,price,qty\n"A, Inc",10,2\nB,20,5\n' });
  assert.equal(goodCsv.valid, true);
  assert.equal(goodCsv.score, 100);

  const badMd = validateFileContent({ filename: 'doc.md', format: 'md', content: '# Title\n```js\nconst a = 1;\n' });
  assert.equal(badMd.valid, false);
  assert.ok(badMd.issues.some((i) => i.message.includes('未成对闭合')));

  const extHtml = validateFileContent({ filename: 'ui.html', format: 'dsui', content: '<div><script src="https://cdn.example.com/a.js"></script></div>' });
  assert.ok(extHtml.issues.some((i) => i.message.includes('外部脚本')));
});

test('Math/Finance/Stats/Units/Date: 真实办公计算覆盖', () => {
  // 12 万按 3% 年息分 36 期月供
  const pmt = safeMathEval('PMT(0.03/12, 36, 120000)');
  assert.ok(Math.abs(pmt - 3489.74) < 0.05);

  // 利润率从 8% 变到 11.5% 涨幅
  const pct = safeMathEval('PCT_CHANGE(8, 11.5)');
  assert.ok(Math.abs(pct - 43.75) < 1e-6);

  // 线性回归
  const reg = safeMathEval('LINREG([1,2,3,4], [2,4,6,8])');
  assert.equal(reg.slope, 2);
  assert.equal(reg.intercept, 0);
  assert.equal(reg.r2, 1);

  // 单位换算
  const km = convertUnit(5, 'km', 'm');
  assert.equal(km.value, 5000);
  const f = convertUnit(0, 'c', 'f');
  assert.equal(f.value, 32);

  // 工作日计算：2026-12-28 (周一) 到 2027-01-01 (周五) = 5 个工作日
  const wd = calcDateMath({ op: 'workdays', startDate: '2026-12-28', endDate: '2027-01-01' });
  assert.equal(wd.workdays, 5);
});

test('Skills: 渐进式披露技能索引精简且可按需检索', () => {
  assert.ok(BUILTIN_AGENT_SKILLS.length >= 6);
  const index = buildSkillsIndexPrompt();
  assert.ok(index.length < 1200);
  const skill = findSkillByName('data-sandbox');
  assert.ok(skill);
  assert.match(skill.content, /pandas\.DataFrame/);
});

test('Toolset: Chat 与 Work 双模式分层工具集与确认门', async () => {
  const chatTools = createQaiAgentTools({ mode: 'chat', workspaceId: 't_chat' });
  const workTools = createQaiAgentTools({ mode: 'work', workspaceId: 't_work' });
  const chatNames = new Set(chatTools.map((t) => t.definition.function.name));
  const workNames = new Set(workTools.map((t) => t.definition.function.name));

  assert.equal(chatNames.has('run_code'), false);
  assert.equal(chatNames.has('fetch_url'), false);
  assert.equal(workNames.has('run_code'), true);
  assert.equal(workNames.has('fetch_url'), true);
  assert.equal(workNames.has('patch_file'), true);
  assert.equal(workNames.has('validate_artifact'), true);
  assert.equal(workNames.has('confirm'), true);
  assert.equal(workNames.has('job_submit'), true);

  // 确认门拒绝路径
  const confirmTool = workTools.find((t) => t.definition.function.name === 'confirm');
  const degraded = await confirmTool.run({ action: '删除数据', preview: '3 条记录' });
  assert.equal(degraded.result.ok, false);
  assert.equal(degraded.result.error.code, 'CONFIRM_UNAVAILABLE');
  assert.equal(degraded.result.meta.degraded, true);
});

test('Backend qai-fetch: 正文 Markdown 与 HTML 表格抽取', () => {
  const html = Buffer.from(`<!doctype html><html><head>
    <title>Pricing Page</title>
    <meta name="author" content="Acme">
    <meta property="article:published_time" content="2026-12-01">
    <link rel="canonical" href="https://example.org/pricing">
  </head><body>
    <nav>Skip Nav</nav>
    <main>
      <h1>Plan Pricing</h1>
      <p>Transparent tiers for teams.</p>
      <table>
        <thead><tr><th>Tier</th><th>Price</th></tr></thead>
        <tbody><tr><td>Pro</td><td>$20</td></tr></tbody>
      </table>
    </main>
    <script>console.log('ignore')</script>
  </body></html>`, 'utf8');

  const out = extractWebpageContent(html, new URL('https://example.org/pricing?ref=1'), 'text/html; charset=utf-8');
  assert.equal(out.title, 'Pricing Page');
  assert.equal(out.author, 'Acme');
  assert.equal(out.published_date, '2026-12-01');
  assert.equal(out.canonical_url, 'https://example.org/pricing');
  assert.match(out.content_md, /# Plan Pricing/);
  assert.ok(!out.content_md.includes('Skip Nav'));
  assert.equal(out.tables.length, 1);
  assert.deepEqual(out.tables[0].headers, ['Tier', 'Price']);
  assert.deepEqual(out.tables[0].rows[0], ['Pro', '$20']);
});

test('VFS: patch_file 行号区间替换 & edit_table 结构化表格编辑与 dry_run 预览', () => {
  const vfs = createWorkspaceVfs({ workspaceId: 'unit_v2' });
  const doc = vfs.upsert({ filename: 'notes.txt', content: 'line1\nline2\nline3\nline4' });
  const linePatch = vfs.patch(doc.summary.file_id, { startLine: 2, endLine: 3, newText: 'NEW_2\nNEW_3' });
  assert.equal(linePatch.ok, true);
  assert.equal(linePatch.file.content, 'line1\nNEW_2\nNEW_3\nline4');

  const csv = vfs.upsert({ filename: 'orders.csv', content: '品名,金额,qty\nA,100,2\nB,200,5\nC,0,0' });
  const dry = vfs.editTable(csv.summary.file_id, {
    dryRun: true,
    ops: [
      { op: 'add_col', col: '含税金额', expr: 'round(金额 * 1.13, 2)' },
      { op: 'rename_col', from: 'qty', to: '数量' },
      { op: 'drop_rows', where: '金额 == 0' },
    ],
  });
  assert.equal(dry.ok, true);
  assert.equal(dry.data.dry_run, true);
  assert.equal(dry.data.row_count_before, 3);
  assert.equal(dry.data.row_count_after, 2);
  assert.ok(dry.data.preview.length >= 2);

  const applied = vfs.editTable(csv.summary.file_id, {
    ops: [
      { op: 'add_col', col: '含税金额', expr: 'round(金额 * 1.13, 2)' },
      { op: 'rename_col', from: 'qty', to: '数量' },
      { op: 'drop_rows', where: '金额 == 0' },
    ],
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.data.version, 2);
  assert.match(applied.file.content, /品名,金额,数量,含税金额/);
  assert.match(applied.file.content, /A,100,2,113/);
});

test('VFS: validate_artifact 内容级校验 (source_file_id / date_range / dsui JS syntax)', () => {
  const vfs = createWorkspaceVfs({ workspaceId: 'unit_val' });
  const src = vfs.upsert({ filename: 'raw.csv', content: 'item,price\nPro,199\nTeam,499' });
  const rep = vfs.upsert({ filename: 'report.md', content: '# 报告\n日期：2024-01-01\nPro 价格 199，异常数字 8888。' });
  const res = vfs.validate(rep.summary.file_id, {
    checks: 'all',
    sourceFileId: src.summary.file_id,
    dateRange: ['2026-01-01', '2026-12-31'],
  });
  assert.equal(res.ok, true);
  assert.ok(res.data.issues.some((i) => i.rule === 'date_range'));
  assert.ok(res.data.issues.some((i) => i.rule === 'source_number_consistency'));

  const badDsui = validateFileContent({ filename: 'w.html', format: 'dsui', content: '<div><script>function ( {</script></div>' });
  assert.equal(badDsui.valid, false);
  assert.ok(badDsui.issues.some((i) => i.rule === 'js_syntax'));
});

test('Calendar & Skills & Toolset v2.1: 日历规则、job_status 文档对齐与新工具集', () => {
  // 2026 年 11 月第 4 个周四（感恩节）= 2026-11-26
  const tg = calcDateMath({ op: 'nth_weekday', year: 2026, month: 11, nth: 4, weekday: 4 });
  assert.equal(tg.result_date, '2026-11-26');
  // 2026-12-25 (周五) 的下一个工作日 = 2026-12-28 (周一)
  const nw = calcDateMath({ op: 'next_workday', startDate: '2026-12-25', days: 1 });
  assert.equal(nw.result_date, '2026-12-28');

  // job_status 技能文档与 schema 参数名一致
  const batchSkill = findSkillByName('batch-jobs');
  assert.ok(batchSkill.content.includes('step_index'));
  assert.ok(batchSkill.content.includes('artifact_id'));
  assert.ok(!batchSkill.content.includes('update_step'));

  // 新工具集全部挂载在 Work 模式
  const workNames = new Set(createQaiAgentTools({ mode: 'work', workspaceId: 't_v21' }).map((t) => t.definition.function.name));
  for (const name of ['extract_document', 'edit_table', 'fetch_urls', 'render_chart', 'preview_dsui', 'memory_summarize_session']) {
    assert.equal(workNames.has(name), true, `missing tool ${name}`);
  }
});

test('Backend qai-fetch: selector 与 grep 精准片段抽取', () => {
  const html = Buffer.from(`<!doctype html><html><body>
    <div id="intro"><p>Welcome</p></div>
    <section id="pricing"><h2>Plans</h2><p>Starter: $10/mo</p><p>Enterprise: $299/mo</p></section>
  </body></html>`, 'utf8');
  const out = extractWebpageContent(html, new URL('https://example.org/p'), 'text/html', 12000, {
    selector: '#pricing',
    grep: 'Enterprise',
    contextLines: 1,
  });
  assert.equal(out.matches.length, 1);
  assert.match(out.matches[0].text, /Enterprise: \$299\/mo/);
  assert.ok(!out.content_md.includes('Welcome'));
});

test('VFS Binary & ZIP Bundler & Magic Number Validation', async () => {
  const vfs = createWorkspaceVfs({ workspaceId: 'unit_bin' });
  const zipBytes = createZipBytes([
    { name: 'hello.txt', bytes: new TextEncoder().encode('hello world') },
    { name: 'data.bin', bytes: new Uint8Array([0, 1, 2, 255]) },
  ]);
  const up = vfs.upsert({ filename: 'pack.zip', bytes: zipBytes, mime: 'application/zip', kind: 'binary' });
  assert.equal(up.summary.is_binary, true);
  assert.equal(up.summary.format, 'zip');
  assert.equal(up.summary.mime, 'application/zip');
  assert.equal(up.summary.byte_length, zipBytes.length);

  // read_file 对二进制应返回元数据而不是字节数组 JSON
  const readMeta = vfs.read(up.summary.file_id);
  assert.equal(readMeta.ok, true);
  assert.equal(readMeta.data.is_binary, true);
  assert.equal(readMeta.data.encoding, 'binary_meta');

  const readB64 = vfs.read(up.summary.file_id, { encoding: 'base64' });
  assert.equal(readB64.ok, true);
  assert.ok(readB64.data.base64.length > 10);

  // 校验 ZIP 魔数通过，且能被 readZipEntries 完整解包
  const valOk = vfs.validate(up.summary.file_id);
  assert.equal(valOk.ok, true);
  assert.equal(valOk.data.valid, true);
  const entries = await readZipEntries(dataUrlToBytes(up.file.dataUrl));
  assert.equal(entries.has('hello.txt'), true);
  assert.equal(new TextDecoder().decode(await entries.get('hello.txt')()), 'hello world');

  // 损坏的 ZIP 应被魔数校验拦截
  const badZip = vfs.upsert({ filename: 'broken.zip', bytes: new TextEncoder().encode('not a zip'), mime: 'application/zip', kind: 'binary' });
  const valBad = vfs.validate(badZip.summary.file_id);
  assert.equal(valBad.data.valid, false);
  assert.ok(valBad.data.issues.some((i) => i.rule === 'binary_magic_mismatch'));
});

test('Toolset: bundle_files 打包、站内工作台工具默认注册与 DAG 长任务依赖', async () => {
  const workTools = createQaiAgentTools({ mode: 'work', workspaceId: 'unit_bundle_dag' });
  const chatTools = createQaiAgentTools({ mode: 'chat', workspaceId: 'unit_chat_site' });

  // 站内工作台工具在 Chat 与 Work 模式均默认注册
  for (const name of ['site_query_catalog', 'site_read_post', 'site_desk_bridge']) {
    assert.ok(workTools.some((t) => t.definition.function.name === name), `work missing ${name}`);
    assert.ok(chatTools.some((t) => t.definition.function.name === name), `chat missing ${name}`);
  }

  // bundle_files 打包多个文件为有效 ZIP
  const gen = workTools.find((t) => t.definition.function.name === 'generate_document');
  const bundle = workTools.find((t) => t.definition.function.name === 'bundle_files');
  const f1 = await gen.run({ filename: 'a.txt', content: 'alpha' });
  const f2 = await gen.run({ filename: 'b.csv', content: 'k,v\nx,1' });
  const bRes = await bundle.run({ file_ids: [f1.result.data.file_id, f2.result.data.file_id], filename: 'deliver.zip' });
  assert.equal(bRes.result.ok, true);
  assert.equal(bRes.result.data.bundled_count, 2);
  assert.equal(bRes.result.data.format, 'zip');

  // DAG job_submit -> ready_steps / blocked_steps
  const jobSubmit = workTools.find((t) => t.definition.function.name === 'job_submit');
  const jobStatus = workTools.find((t) => t.definition.function.name === 'job_status');
  const j = await jobSubmit.run({
    goal: 'DAG 测试',
    steps: [
      { id: 'fetch', title: '抓取源数据' },
      { id: 'clean', title: '清洗数据', depends_on: ['fetch'] },
      { id: 'report', title: '生成报告', depends_on: ['clean'] },
    ],
  });
  assert.equal(j.result.ok, true);
  assert.equal(j.result.data.ready_steps.length, 1);
  assert.equal(j.result.data.ready_steps[0].id, 'fetch');
  assert.equal(j.result.data.blocked_steps.length, 2);

  // 完成 fetch 后 clean 解锁
  const j2 = await jobStatus.run({ job_id: j.result.data.id, step_id: 'fetch', step_status: 'done' });
  assert.equal(j2.result.data.ready_steps[0].id, 'clean');
  assert.equal(j2.result.data.blocked_steps.length, 1);
});

test('Skills v2: YAML Frontmatter 解析、序列化与 GitHub/URL 导入解析', () => {
  const md = `---
name: "SQL 优化专家"
description: "当用户需要分析慢查询、设计索引或优化 SQL 执行计划时触发"
trigger: "sql-opt"
icon: "DB"
---

# SQL 优化专家
1. 先分析 EXPLAIN 执行计划。
2. 给出索引与改写建议。`;
  const parsed = parseSkillMarkdown(md);
  assert.equal(parsed.name, 'SQL 优化专家');
  assert.equal(parsed.trigger, 'sql-opt');
  assert.equal(parsed.icon, 'DB');
  assert.match(parsed.description, /慢查询/);
  assert.match(parsed.prompt, /EXPLAIN/);

  const exported = formatSkillMarkdown(parsed);
  assert.match(exported, /^---\nname: "SQL 优化专家"/);

  // GitHub blob -> raw
  assert.deepEqual(
    resolveSkillImportUrls('https://github.com/acme/skills/blob/main/sql/SKILL.md'),
    ['https://raw.githubusercontent.com/acme/skills/main/sql/SKILL.md']
  );
  // GitHub owner/repo 简写
  const repoUrls = resolveSkillImportUrls('acme/my-skill');
  assert.equal(repoUrls[0], 'https://raw.githubusercontent.com/acme/my-skill/main/SKILL.md');
  assert.ok(repoUrls.some((u) => u.endsWith('/master/SKILL.md')));
  // Gist
  assert.deepEqual(
    resolveSkillImportUrls('https://gist.github.com/alice/123456'),
    ['https://gist.githubusercontent.com/alice/123456/raw']
  );
});

test('LLM Stream & Harness: 静默断流检测、缺失 tool_call id 补全、全工具 DSML 恢复与思考耗尽 length 自动重试', async () => {
  // 1) SSE 中途静默断开（无 [DONE] 且无 finish_reason）应标记 incompleteStream = true
  const sseIncomplete = new Response(
    'data: {"choices":[{"delta":{"content":"这是一段被截断的"}}]}\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
  const s1 = await readChatCompletion(sseIncomplete);
  assert.equal(s1.message.content, '这是一段被截断的');
  assert.equal(s1.incompleteStream, true);

  // 2) 流式 tool_call 缺少 id 时应自动补全而不是丢弃
  const sseNoId = new Response(
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"get_now","arguments":"{}"}}]}}]}\n\n' +
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
  const s2 = await readChatCompletion(sseNoId);
  assert.equal(s2.message.tool_calls.length, 1);
  assert.ok(s2.message.tool_calls[0].id);
  assert.equal(s2.incompleteStream, false);

  // 3) 思考耗尽 max_tokens (finish_reason=length, content='') 时自动提额重试并成功返回
  globalThis.window = globalThis.window || {};
  globalThis.window.QuarkLLMConfig = {
    parseErrorResponse: async () => 'err',
    requestChat: async () => { throw new Error('unused'); },
  };
  let callCount = 0;
  let seenBoostedMaxTokens = 0;
  const resLengthRetry = await runHarness({
    settings: { apiKey: 'k' },
    body: { model: 'deepseek-flash', max_tokens: 4096, messages: [{ role: 'user', content: 'hi' }] },
    useSearch: false,
    extraTools: [],
    requestChat: async (_s, req) => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '', reasoning_content: 'long thinking...' }, finish_reason: 'length' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      seenBoostedMaxTokens = req.max_tokens;
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '最终回答成功' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(callCount, 2);
  assert.ok(seenBoostedMaxTokens >= 8192);
  assert.equal(resLengthRetry.text, '最终回答成功');

  // 4) 任意已注册工具的 DSML 泄漏调用都能恢复执行（不再仅限 search_site）
  let dsmlRound = 0;
  let customRan = false;
  const resDsml = await runHarness({
    settings: { apiKey: 'k' },
    body: { model: 'deepseek-flash', messages: [{ role: 'user', content: '算一下 2+2' }] },
    useSearch: false,
    extraTools: [{
      definition: { type: 'function', function: { name: 'calc_demo', description: 'demo', parameters: { type: 'object', properties: { x: { type: 'number' } } } } },
      activity: '计算中',
      async run(args) { customRan = true; return { result: { ok: true, data: args.x * 2 } }; },
    }],
    requestChat: async () => {
      dsmlRound++;
      if (dsmlRound === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '<｜DSML｜function_calls><｜DSML｜invoke name="calc_demo"><｜DSML｜parameter name="x" string="false">21</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
            },
            finish_reason: 'stop',
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '结果是 42' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(customRan, true);
  assert.equal(resDsml.text, '结果是 42');
});

import {documentText, normalizedHit, chunks} from '../assets/js/qai-workspace.mjs';
import {train} from '../assets/js/qai-teach.mjs';
import {summarize} from '../assets/js/qai-field.mjs';

test('Workspace: preserve escapes in code and intentional literals, decode long prose, preserve complete chunks',()=>{
  const s='first\\nsecond\\nthird';
  assert.equal(documentText('a.md',s),'first\nsecond\nthird');
  assert.equal(documentText('a.md',s,'literal'),s);
  assert.equal(documentText('a.js',s),s);
  const data='a'.repeat(18000)+'\nb';
  assert.equal(chunks(data).map(c=>data.slice(c.start,c.end)).join(''),data);
  assert.equal(normalizedHit({url:'https://docs.example.org/a?utm_source=ref#2'},['example.org']).url,'https://docs.example.org/a');
});

function workTools(){
  const vfs=createWorkspaceVfs();
  const workspace={vfs,state:{ledger:[]},record(k,v){this.state[k].unshift(v);}};
  const tools=createQaiAgentTools({workspace});
  const run=async(name,args)=>(await tools.find(t=>t.definition.function.name===name).run(args)).result;
  return {workspace,tools,run,vfs};
}

test('Work: repair, audit, no-op detection, invalidate stale evidence on edit',async()=>{
  const {run,vfs}=workTools();
  await run('generate_document',{filename:'data.csv',content:'city,n\nA,10\nB'});
  const fix=await run('validate_artifact',{file_id:'data.csv',autofix:true});
  assert.deepEqual(fix.data.applied_fixes,[3]);
  assert.equal(vfs.get('data.csv').content,'city,n\nA,10\nB,');
  await run('generate_document',{filename:'report.md',content:'# Report\n'});
  await run('generate_document',{filename:'report.md',append:true,content:'A=10'});
  assert.equal(vfs.get('report.md').content,'# Report\nA=10');
  assert((await run('cite_evidence',{file_id:'data.csv',report_id:'report.md',quote:'A,10',claim:'A=10'})).ok);
  const edit=op=>run('edit_table',{file_id:'data.csv',ops:[{op,row:1,col:'n',value:15}]});
  assert.equal((await edit('unexpected')).ok,false);
  assert.equal((await edit('set_cell')).data.invalidated_quotes.length,1);
  assert.equal((await edit('set_cell')).error.code,'NO_CHANGE');
  assert.equal(vfs.get('data.csv').version,3);
  assert.equal((await run('validate_artifact',{file_id:'report.md'})).data.valid,false);
  assert.equal((await run('workspace_search',{query:'A,15'})).data.matches[0].line,2);
  assert.equal((await run('version_diff',{file_id:'data.csv'})).data.changes[0].before,'A,10');
  assert.equal((await run('evidence_list',{})).data.entries[0].report_candidates[0].line,2);
  await run('patch_file',{file_id:'report.md',old_text:'A=10',new_text:'A=15'});
  await run('cite_evidence',{file_id:'data.csv',report_id:'report.md',quote:'A,15',replace_quote:'A,10',claim:'A=15'});
  assert.equal((await run('validate_artifact',{file_id:'report.md'})).data.valid,true);
});

test('Work: raw fetch stores full data while returning a short preview and offsets',async t=>{
  const {run,vfs}=workTools();
  const content='abcdef'.repeat(8000);
  t.mock.method(globalThis,'fetch',async url=>{
    assert.match(url,/raw=1/);
    return Response.json({content,truncated:false});
  });
  const r=await run('fetch_url',{url:'https://example.com/a',mode:'raw',filename:'source.txt',save_to_workspace:true});
  assert(r.ok);
  assert.equal(r.data.content_md.length,600);
  assert.equal(vfs.get(r.data.file_id).content,content);
  assert.equal((await run('read_file',{file_id:r.data.file_id,offset:8000})).data.raw_content,content.slice(8000,16000));
});

test('Harness: long work, ordered writes, cache barriers, continuation and interrupted writes',async()=>{
  globalThis.window ||= {};
  window.QuarkLLMConfig ||= {};
  const {tools,vfs}=workTools();
  let round=0;
  const result=await runHarness({settings:{},extraTools:tools,body:{messages:[{role:'user',content:'go'}]},
    contextTokens:12000,maxToolRounds:64,maxToolCalls:160,autoContinue:2,
    requestChat:async(_,request)=>{
      round++;
      assert(!('max_tokens' in request));
      const msg=(message,finish_reason)=>Response.json({choices:[{message,finish_reason}]});
      const call=(name,args,i)=>({id:String(round)+'-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}});
      if (round===1) return msg({tool_calls:[call('generate_document',{filename:'bad.md',content:'no'},1)]},'length');
      if (round>2 && round<=15) assert.match(request.messages.at(-1).content,new RegExp('value-'+(round-1)));
      if (round<15) return msg({tool_calls:[
        call('generate_document',{filename:'a.txt',content:'value-'+round},1),
        call('read_file',{file_id:'a.txt'},2)
      ]},'tool_calls');
      if (round===15) return msg({content:'head\n'},'length');
      return msg({content:'tail'},'stop');
    }});
  assert.equal(vfs.get('bad.md'),null);
  assert.equal(result.text,'head\ntail');
  assert.equal(vfs.get('a.txt').version,13);
});

test('On-device learning abstains on unrelated samples; field stats preserve option order',()=>{
  const predict=train(['订单重复扣款','页面报错','订单重复扣款了','白屏报错','XYZ']);
  const r=predict(new Map([[0,0],[1,1]]));
  assert.deepEqual(r.map(x=>x.pick),[0,1,0,1,null]);
  const stats=summarize({mode:'blind',options:['A','B']},[{pick:1,first:0,ms:45},{pick:1,first:1,ms:20}]);
  assert.deepEqual(stats.votes,[0,2]);
  assert.equal(stats.first_position_votes,1);
});

test('Evidence: numeric boundaries, informational history and actual stale values', async()=>{
  const {vfs,run}=workTools();
  vfs.upsert({filename:'a.csv',content:'city,n\nA,10'});
  vfs.upsert({filename:'r.md',content:'# A\n历史值 10 → 100'});
  await run('cite_evidence',{file_id:'a.csv',report_id:'r.md',quote:'A,10',claim:'A=10'});
  vfs.upsert({filename:'a.csv',content:'city,n\nA,100'});
  const args={file_id:'r.md',checks:'all',source_file_id:'a.csv'};
  const old=(await run('validate_artifact',args)).data;
  assert.equal(old.ok,false);
  assert.equal(old.quotes[0].found,false);
  assert(old.issues.some(i=>i.rule==='source_number_history' && i.severity==='info'));
  await run('cite_evidence',{file_id:'a.csv',report_id:'r.md',quote:'A,100',claim:'A=100',replace_quote:'A,10'});
  assert.equal((await run('validate_artifact',args)).data.score,100);
  vfs.upsert({filename:'r.md',content:'# A\n现在为 10'});
  assert.equal((await run('validate_artifact',args)).data.score,90);
});

test('Harness: a revision between two writes keeps only the completed operation',async()=>{
  globalThis.window.QuarkLLMConfig ||= {};
  const {tools,vfs}=workTools();
  let update='', round=0;
  const generate=tools.find(t=>t.definition.function.name==='generate_document');
  const original=generate.run;
  generate.run=async(...args)=>{
    const output=await original(...args);
    update='skip second file';
    return output;
  };
  const result=await runHarness({
    settings:{},extraTools:tools,body:{messages:[{role:'user',content:'write both'}]},
    steering:{pending:()=>!!update,take:()=>{const text=update;update='';return text;}},
    requestChat:async(_,request)=>{
      if (++round===1) return Response.json({choices:[{finish_reason:'tool_calls',message:{
        tool_calls:['first.txt','second.txt'].map(filename=>({
          id:filename,type:'function',function:{name:'generate_document',arguments:JSON.stringify({filename,content:'done'})}
        }))
      }}]});
      assert.equal(request.messages.filter(m=>m.role==='tool').length,2);
      assert.match(request.messages.at(-1).content,/skip second file/);
      return Response.json({choices:[{finish_reason:'stop',message:{content:'updated'}}]});
    }
  });
  assert.equal(result.text,'updated');
  assert.equal(vfs.get('first.txt').content,'done');
  assert.equal(vfs.get('second.txt'),null);
});

test('Harness v2.2: 预算仪表盘 _harness、技能路由提示与模糊记忆去重', async () => {
  globalThis.window.QuarkLLMConfig ||= {};
  const memories = [];
  const tools = createQaiAgentTools({
    mode: 'work',
    workspaceId: 'test_budget_ws',
    getMemoriesList: () => memories,
    saveMemoriesList: (next) => { memories.length = 0; memories.push(...next); },
  });
  const saveMem = tools.find((t) => t.definition.function.name === 'save_memory');
  const r1 = await saveMem.run({ fact: '我主要使用 TypeScript 和 Astro 开发个人博客。', scope: 'user' });
  assert.equal(r1.result.ok, true);
  assert.equal(memories.length, 1);
  // 标点/空格不同的相近记忆应自动去重
  const r2 = await saveMem.run({ fact: '我主要使用TypeScript和Astro开发个人博客', scope: 'user' });
  assert.equal(r2.result.data.deduplicated, true);
  assert.equal(memories.length, 1);

  // 技能路由提示
  const routed = matchRelevantSkills('帮我用 Python pandas 分析这份表格并画一个交互可视化组件', { mode: 'work' });
  const ids = routed.map((s) => s.id);
  assert.ok(ids.includes('data-sandbox'));
  assert.ok(ids.includes('dsui-visuals'));

  // Harness 预算仪表盘注入与统计返回
  let round = 0;
  let seenTelemetry = null;
  const hRes = await runHarness({
    settings: {},
    extraTools: tools,
    contextTokens: 128000,
    maxToolRounds: 10,
    maxToolCalls: 20,
    body: { messages: [{ role: 'user', content: '查记忆' }] },
    requestChat: async (_, req) => {
      if (++round === 1) {
        return Response.json({
          usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 },
          choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'memory_list', arguments: '{}' } }] } }],
        });
      }
      const toolMsg = req.messages.find((m) => m.role === 'tool');
      seenTelemetry = JSON.parse(toolMsg.content)._harness;
      return Response.json({
        usage: { prompt_tokens: 600, completion_tokens: 50, total_tokens: 650 },
        choices: [{ finish_reason: 'stop', message: { content: '已完成' } }],
      });
    },
  });
  assert.ok(seenTelemetry);
  assert.equal(seenTelemetry.round, '1/10');
  assert.equal(seenTelemetry.calls_left, 19);
  assert.equal(seenTelemetry.tool_ok, '1/1');
  assert.equal(hRes.harnessStats.total, 1);
  assert.equal(hRes.harnessStats.ok, 1);
});
