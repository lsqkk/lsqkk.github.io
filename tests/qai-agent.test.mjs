import test from 'node:test';
import assert from 'node:assert/strict';

import { createWorkspaceVfs, validateFileContent } from '../assets/js/qai-vfs.mjs';
import { BUILTIN_AGENT_SKILLS, buildSkillsIndexPrompt, findSkillByName } from '../assets/js/qai-skills.mjs';
import { safeMathEval, convertUnit, calcDateMath, createQaiAgentTools } from '../assets/js/qai-tools.mjs';
import { extractWebpageContent } from '../api/_qai-fetch.js';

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
