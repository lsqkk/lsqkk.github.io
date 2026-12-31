import {
    $, params, tracks, loadProblems, loadProblem, titleText, node, link, badge, favoriteButton,
    problemUrl, languages, progress, draftKey, read, write, verdicts, mistakeTagLabels, relativeDueLabel,
} from './workspace.mjs';
import { diffOutputs, evaluate, normalizeSample } from './judge.mjs';
import { account } from './active-account.mjs';
import { mountOjSolutions } from './account.mjs';
import { mountBot } from '../../../../js/quarkbot.mjs';
import { loadScript } from '../../../../js/load-script.mjs';

const editor = $('oj-code');
const language = $('oj-language');
const stdin = $('oj-stdin');
const runStatus = $('oj-run-status');
const resultBox = $('oj-run-results');
const telemetryBox = $('oj-telemetry');
let activeRun;
let richEditor;
let programmaticChange = false;
let lastFailureContext = '';

function source() { return richEditor?.getValue() ?? editor.value; }

function setSource(value) {
    programmaticChange = true;
    editor.value = value;
    if (richEditor) {
        const model = richEditor.getModel();
        window.monaco.editor.setModelLanguage(model, languages[language.value][1]);
        richEditor.setValue(value);
    }
    programmaticChange = false;
}

function enhanceEditor(onEdit, run, submit) {
    const base = 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.20.0/min/vs';
    const loader = document.createElement('script');
    loader.src = `${base}/loader.min.js`;
    loader.onload = () => {
        window.require.config({ paths: { vs: base } });
        window.require(['vs/editor/editor.main'], () => {
            const host = node('div', null, 'oj-monaco');
            editor.after(host);
            const theme = () => document.documentElement.dataset.siteResolvedTheme === 'dark' ? 'vs-dark' : 'vs';
            richEditor = window.monaco.editor.create(host, {
                value: editor.value, language: languages[language.value][1], theme: theme(),
                automaticLayout: true, minimap: { enabled: false }, tabSize: 4,
                fontSize: 14, scrollBeyondLastLine: false, ariaLabel: '源代码', wordWrap: 'on',
            });
            window.addEventListener('quark-preferences-updated', () => window.monaco.editor.setTheme(theme()));
            richEditor.onDidChangeModelContent(onEdit);
            const { KeyMod, KeyCode } = window.monaco;
            richEditor.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, run);
            richEditor.addCommand(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter, submit);
            const hadFocus = document.activeElement === editor;
            editor.hidden = true;
            if (hadFocus) richEditor.focus();
        }, () => {});
    };
    document.head.append(loader);
}

function markdown(id, value) {
    const target = $(id);
    if (window.QuarkSafeMarkdown) target.innerHTML = window.QuarkSafeMarkdown(value ?? '', { bareLinks: false });
    else target.textContent = value ?? '';
    window.renderMathInElement?.(target, {
        delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
        throwOnError: false,
    });
}

function showResult(label, result, test) {
    const item = node('details', null, 'oj-case');
    const summary = node('summary');
    summary.append(node('strong', label), badge(result.status), node('span',
        [result.time != null ? `${result.time} s` : '', result.memory != null ? `${result.memory} KB` : ''].filter(Boolean).join(' · '), 'oj-muted'));
    item.append(summary);
    const expected = result.expected !== undefined ? result.expected : test?.expected;
    if (expected !== undefined && result.status === 'WA') {
        const diff = diffOutputs(expected, result.stdout || '');
        if (diff) {
            const diffBox = node('div', null, 'oj-diff-box');
            diffBox.append(
                node('p', `第 ${diff.line} 行第 ${diff.column} 列首次不一致（预期 ${diff.expectedCount} 行，实际 ${diff.actualCount} 行）`, 'oj-diff-head'),
                node('pre', `- 预期: ${diff.expectedLine}\n+ 实际: ${diff.actualLine}`, 'oj-diff-pre')
            );
            item.append(diffBox);
        }
        item.append(node('h3', '预期输出'), node('pre', expected || '（空）'));
    }
    if (result.status !== 'CE' && result.stdout !== undefined) {
        item.append(node('h3', '实际输出'), node('pre', result.stdout || '（空）'));
    }
    if (result.diagnostic) item.append(node('h3', '诊断信息'), node('pre', result.diagnostic));
    item.open = label === '自测' || (resultBox.children.length === 0 && result.status !== 'AC');
    resultBox.append(item);
}

function showTelemetry({ verified, percentiles, outcome, time, memory }) {
    if (!telemetryBox) return;
    if (!verified && !percentiles) {
        telemetryBox.hidden = true;
        telemetryBox.replaceChildren();
        return;
    }
    telemetryBox.replaceChildren();
    if (verified) {
        telemetryBox.append(node('span', '✓ 服务端认证评测', 'oj-badge is-good'));
    }
    if (percentiles?.acRate != null) {
        telemetryBox.append(node('span', `全站通过率 ${percentiles.acRate}% (${percentiles.ac}/${percentiles.total})`, 'oj-muted'));
    }
    if (outcome === 'AC' && percentiles?.timeBeat != null) {
        telemetryBox.append(node('span', `耗时击败 ${percentiles.timeBeat}% (${time ?? '—'}s)`, 'oj-badge is-good'));
    }
    if (outcome === 'AC' && percentiles?.memoryBeat != null) {
        telemetryBox.append(node('span', `内存击败 ${percentiles.memoryBeat}% (${memory ?? '—'}KB)`, 'oj-badge'));
    }
    if (outcome !== 'AC' && outcome !== 'OK' && outcome !== 'SYS_ERR') {
        const askBtn = node('button', '带错题诊断问 QuarkBot ↗', 'oj-quiet');
        askBtn.type = 'button';
        askBtn.onclick = () => $('oj-quarkbot')?.click();
        telemetryBox.append(askBtn);
    }
    telemetryBox.hidden = false;
}

function mountReviewPanel(problemId) {
    const card = $('oj-review-card');
    const badgeEl = $('oj-review-badge');
    const tagsHost = $('oj-mistake-tags');
    const noteInput = $('oj-note-input');
    const saveBtn = $('oj-save-note');
    const statusEl = $('oj-note-status');
    const ratingsHost = $('oj-review-ratings');
    if (!card || !tagsHost) return { highlightAfterRun() {} };

    let selectedTags = new Set();
    let dirtyNote = false;

    function renderTags() {
        tagsHost.replaceChildren(...Object.entries(mistakeTagLabels).map(([key, label]) => {
            const chip = node('button', label, `oj-tag-chip${selectedTags.has(key) ? ' is-active' : ''}`);
            chip.type = 'button';
            chip.setAttribute('aria-pressed', String(selectedTags.has(key)));
            chip.onclick = () => {
                if (selectedTags.has(key)) selectedTags.delete(key);
                else selectedTags.add(key);
                renderTags();
            };
            return chip;
        }));
    }

    function syncFromAccount() {
        const existing = account.getNote(problemId);
        selectedTags = new Set(existing?.mistakeTags || []);
        if (!dirtyNote) noteInput.value = existing?.note || '';
        const dueLabel = relativeDueLabel(existing?.nextReviewAt || 0);
        badgeEl.textContent = existing?.reviewCount ? `${dueLabel} · 掌握 ${existing.mastery}/5` : dueLabel;
        const isDue = existing?.nextReviewAt > 0 && existing.nextReviewAt <= Date.now();
        badgeEl.className = `oj-badge ${isDue ? 'is-warn' : existing?.nextReviewAt ? 'is-good' : ''}`;
        renderTags();
    }

    noteInput.addEventListener('input', () => { dirtyNote = true; statusEl.textContent = ''; });

    saveBtn.onclick = () => {
        const ok = account.saveNote(problemId, {
            mistakeTags: [...selectedTags],
            note: noteInput.value,
        });
        dirtyNote = false;
        statusEl.textContent = ok
            ? (account.accountId ? '复盘笔记已同步至博客账号云端。' : '复盘笔记已保存在本地浏览器。')
            : '保存失败，请检查存储空间。';
        syncFromAccount();
    };

    ratingsHost.querySelectorAll('button[data-rating]').forEach(btn => {
        btn.addEventListener('click', () => {
            const rating = btn.dataset.rating;
            account.recordReview(problemId, rating, {
                mistakeTags: [...selectedTags],
                note: noteInput.value,
            });
            dirtyNote = false;
            const note = account.getNote(problemId);
            statusEl.textContent = `已安排 ${note?.intervalDays || 1} 天后复习${account.accountId ? '（云端同步）' : ''}。`;
            syncFromAccount();
        });
    });

    account.addEventListener('change', syncFromAccount);
    syncFromAccount();

    return {
        highlightAfterRun(outcome) {
            if (outcome === 'AC') {
                card.open = true;
                statusEl.textContent = '通过了！花 5 秒自评掌握度，加入遗忘曲线复习计划。';
            } else if (['WA', 'TLE', 'MLE', 'RTE'].includes(outcome)) {
                if (account.autoQueueMistake(problemId, outcome)) {
                    statusEl.textContent = '已自动加入 1 天后错题复习队列，可补充错因标签。';
                    syncFromAccount();
                }
            }
        },
    };
}

async function start() {
    const id = Number(params.get('p') ?? 1001);
    const index = await loadProblems();
    const problem = index.find(item => item.id === id);
    if (!problem) throw new Error('没有找到这道题，请从题库重新选择。');
    const data = await loadProblem(id);
    const from = params.get('from');
    const history = () => account.entries().filter(entry => entry.problemId === id);
    const matchingEntry = entry => entry?.problemId === id && typeof entry.code === 'string';
    const fromEntry = from && await account.findEntry(from);
    const savedEntries = history();
    const imported = matchingEntry(fromEntry) ? fromEntry : null;
    const recent = imported || savedEntries[0];
    let draftAccount = account.accountId;
    const draftStorageKey = () => draftKey(id, language.value) + (draftAccount ? `:${draftAccount}` : '');
    const resumeLanguage = imported?.languageId ?? read(`quark_oj_language_${id}`,
        recent?.languageId ?? problem.recommendedLanguage ?? read('quark_oj_language', '105'));
    const track = tracks.find(([key, , , match]) => key === params.get('topic') && match(problem));
    const neighbors = track ? index.filter(track[3]) : index;
    const position = neighbors.indexOf(problem);
    const nav = $('oj-problem-nav');
    if (neighbors[position - 1]) nav.append(link('← 上一题', problemUrl(neighbors[position - 1].id, { topic: track?.[0] })));
    if (neighbors[position + 1]) nav.append(link('下一题 →', problemUrl(neighbors[position + 1].id, { topic: track?.[0] })));
    if (track) document.querySelector('.oj-workbar a').href = window.buildOjUrl('list', { topic: track[0] });

    document.title = `P${id} ${titleText(data.title)} · QuarkOJ`;
    $('oj-problem-title').textContent = titleText(data.title);
    $('oj-favorite').append(favoriteButton(problem, undefined, account));
    const meta = $('oj-meta');
    let status = badge(progress(savedEntries).get(id));
    const acRateChip = node('span', '', 'oj-muted');
    meta.append(node('span', `P${id}`), node('span', problem.difficulty === '未知' ? '未评级' : problem.difficulty),
        node('span', data.time_limit), node('span', data.memory_limit), status, acRateChip);
    if (problem.origin) meta.append(node('span', problem.origin));

    account.problemMeta(id).then(info => {
        if (info?.total > 0) {
            acRateChip.textContent = `全站通过率 ${info.acRate}% (${info.ac}/${info.total})`;
        }
    }).catch(() => {});

    markdown('oj-description', data.description);
    markdown('oj-input-format', data.input_format);
    markdown('oj-output-format', data.output_format);
    const sampleInput = normalizeSample(data.sample_input || '');
    const sampleOutput = normalizeSample(data.sample_output || '');
    $('oj-sample-input').textContent = sampleInput;
    $('oj-sample-output').textContent = sampleOutput;
    $('oj-related').append(link('本题提交 ↗', window.buildOjUrl('record', { p: id })),
        link('本题讨论 ↗', window.buildOjUrl('discussion', { p: id })));
    if (problem.track === 'cs61b') $('oj-related').append(link('CS61B 课程路线 ↗', '/a/oj/cs61b'));
    if (data.source?.title && data.source.url?.startsWith('https://')) {
        $('oj-related').append(link(`参考：${data.source.title} ↗`, data.source.url));
    }
    if (problem.tags?.length) meta.append(...problem.tags.map(tag => link(tag, window.buildOjUrl('list', { search: tag }), 'oj-tag')));
    $('oj-statement').hidden = false;
    $('oj-feedback').textContent = from && !imported ? '找不到这条提交的源码。请确认当前登录账号。' : track ? track[1] : '';
    write('quark_oj_last_problem', id);

    for (const lang of ['105', '103', '109', '91', '102', '108', '107', '54', '71', '62']) {
        language.add(new Option(languages[lang][0], lang));
    }
    language.value = languages[resumeLanguage] ? String(resumeLanguage) : '105';
    const restore = () => {
        const cloudDraft = account.getDraft(id, language.value);
        const localDraft = read(draftStorageKey(), null);
        const chosen = localDraft ?? cloudDraft?.code ?? languages[language.value][2];
        setSource(chosen);
    };
    let importedCode = Boolean(imported);
    if (imported) setSource(imported.code);
    else {
        const cloudDraft = account.getDraft(id, language.value);
        const localDraft = read(draftStorageKey(), null);
        const fallback = String(recent?.languageId) === language.value && typeof recent.code === 'string'
            ? recent.code : languages[language.value][2];
        setSource(localDraft ?? cloudDraft?.code ?? fallback);
    }

    const draftStatus = $('oj-draft-status');
    draftStatus.textContent = imported ? '已载入记录，编辑后保存' : '';
    function persistDraft() {
        if (programmaticChange) return;
        importedCode = false;
        const code = source();
        const savedLocal = write(draftStorageKey(), code);
        if (account.accountId) account.saveDraft(id, language.value, code);
        draftStatus.textContent = savedLocal
            ? (account.accountId ? '云端草稿已保存' : '草稿已保存')
            : '草稿未能保存';
    }

    function refreshProgress() {
        const updated = badge(progress(history()).get(id));
        status.replaceWith(updated);
        status = updated;
    }
    account.addEventListener('change', () => {
        if (draftAccount !== account.accountId) {
            activeRun?.abort();
            draftAccount = account.accountId;
            importedCode = false;
            restore();
            stdin.value = '';
            resultBox.replaceChildren();
            draftStatus.textContent = '已切换账号草稿';
        }
        refreshProgress();
    });
    mountOjSolutions($('oj-solutions'), { account, problemId: id, languages });
    const reviewPanel = mountReviewPanel(id);

    const aliases = { cpp: ['c++', 'cxx'], python: ['py', 'python3'], javascript: ['js', 'node', 'nodejs'], rust: ['rs'], go: ['golang'] };
    const trigger = $('oj-quarkbot');
    mountBot({ loadScript, practice: {
        trigger,
        path: problemUrl(id),
        language: () => languages[language.value][0],
        readCode: () => source().slice(0, 6000),
        publicContext: () => JSON.stringify({
            id, title: titleText(data.title), description: (data.description || '').slice(0, 2400),
            input: (data.input_format || '').slice(0, 1000), output: (data.output_format || '').slice(0, 1000),
            sampleInput: sampleInput.slice(0, 450), sampleOutput: sampleOutput.slice(0, 450),
            lastFailure: lastFailureContext.slice(0, 600) || undefined,
        }),
        async insertCode(code, name) {
            const selected = languages[language.value][1];
            if (![selected, ...(aliases[selected] || [])].includes(name.toLowerCase())) {
                await window.QuarkDialog.alert('这段代码与当前编辑语言不匹配。请选择对应语言后再填入。');
                return false;
            }
            if (!code.trim() || code.length > 16000 || activeRun) return false;
            if (!await window.QuarkDialog.confirm({ title: '替换代码', message: '将这段 AI 代码替换到当前编辑器并保存为草稿？请检查代码后自行运行。', confirmLabel: '替换' })) return false;
            setSource(code);
            persistDraft();
            requestAnimationFrame(() => richEditor ? richEditor.focus() : editor.focus());
            return true;
        },
    } });
    trigger.disabled = false;

    editor.addEventListener('input', persistDraft);
    language.onchange = () => {
        importedCode = false;
        write('quark_oj_language', language.value);
        write(`quark_oj_language_${id}`, language.value);
        restore();
        draftStatus.textContent = '';
    };
    $('oj-reset-code').onclick = () => $('oj-template-dialog').showModal();
    $('oj-template-dialog').addEventListener('close', event => {
        if (event.target.returnValue === 'reset') {
            setSource(languages[language.value][2]);
            persistDraft();
        }
        event.target.returnValue = '';
    });
    $('oj-use-sample').onclick = () => {
        stdin.value = sampleInput;
        stdin.focus();
    };
    $('oj-clear-input').onclick = () => { stdin.value = ''; stdin.focus(); };
    $('oj-cancel').onclick = () => activeRun?.abort();

    function setBusy(busy) {
        for (const key of ['oj-run', 'oj-submit']) $(key).disabled = busy;
        $('oj-cancel').hidden = !busy;
    }

    async function run(submit) {
        if (activeRun) return;
        const code = source();
        if (!code.trim()) {
            runStatus.textContent = '请先输入源代码。';
            return;
        }
        if (!importedCode) persistDraft();
        const languageId = language.value;
        const submittingAccount = draftAccount;
        const tests = submit ? data.hidden_tests.map(test => ({ input: test.input, expected: test.expected_output })) :
            [{ input: stdin.value, expected: stdin.value === sampleInput ? sampleOutput : undefined }];
        const controller = new AbortController();
        activeRun = controller;
        setBusy(true);
        resultBox.replaceChildren();
        showTelemetry({});
        lastFailureContext = '';
        runStatus.textContent = submit ? '正在提交至服务端并行评测…' : '正在连接评测服务…';

        try {
            // Try authoritative server-side judge first
            let serverResult = null;
            try {
                const res = await account.judge({
                    problemId: id,
                    languageId,
                    code,
                    mode: submit ? 'submit' : 'custom',
                    stdin: submit ? undefined : stdin.value,
                    expected: submit ? undefined : (stdin.value === sampleInput ? sampleOutput : undefined),
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(70000)]),
                });
                if (res && Array.isArray(res.cases) && typeof res.status === 'string') {
                    serverResult = res;
                }
            } catch (err) {
                if (controller.signal.aborted || err.status === 400 || err.status === 429) throw err;
                // Graceful fallback to direct Judge0 if backend is unavailable or mocked
            }

            if (serverResult) {
                serverResult.cases.forEach((c, idx) => {
                    const label = submit ? `用例 ${idx + 1}` : '自测';
                    showResult(label, c, { expected: c.expected });
                });
                const outcome = serverResult.status;
                const message = submit
                    ? `${verdicts[outcome]} · ${serverResult.passed} / ${serverResult.totalCases} 个用例通过`
                    : verdicts[outcome];
                runStatus.textContent = message;
                showTelemetry({
                    verified: serverResult.verified,
                    percentiles: serverResult.percentiles,
                    outcome,
                    time: serverResult.time,
                    memory: serverResult.memory,
                });
                if (outcome !== 'AC' && outcome !== 'OK') {
                    const firstFail = serverResult.cases.find(c => c.status !== 'AC' && c.status !== 'OK');
                    lastFailureContext = `最近结果: ${verdicts[outcome]} (${outcome})` + (firstFail?.diagnostic ? `\n诊断: ${firstFail.diagnostic.slice(0, 300)}` : '');
                }
                if (submit && outcome !== 'SYS_ERR') {
                    refreshProgress();
                    reviewPanel.highlightAfterRun(outcome);
                }
                return;
            }

            // Fallback: direct Judge0 execution
            const cases = [];
            if (!tests.length) throw new Error('这道题暂缺评测用例。');
            for (const [i, test] of tests.entries()) {
                const label = submit ? `用例 ${i + 1}` : '自测';
                const onPhase = phase => { runStatus.textContent = `${label}${submit ? ` / ${tests.length}` : ''} · ${phase}`; };
                onPhase('提交中');
                const result = await evaluate({
                    ...test, code, languageId, cpu: parseFloat(data.time_limit) / 1000,
                    memory: parseFloat(data.memory_limit) * 1024,
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(75000)]), onPhase,
                });
                showResult(label, result, test);
                cases.push({ status: result.status, time: result.time, memory: result.memory });
                if (['CE', 'SYS_ERR'].includes(result.status)) break;
            }
            const passed = cases.filter(test => test.status === 'AC').length;
            const outcome = cases.find(test => test.status === 'SYS_ERR')?.status ??
                cases.find(test => !['AC', 'OK'].includes(test.status))?.status ?? cases[0].status;
            const message = submit ? `${verdicts[outcome]} · ${passed} / ${tests.length} 个用例通过` : verdicts[outcome];
            runStatus.textContent = message;
            if (submit && outcome !== 'SYS_ERR') {
                const peak = key => {
                    const values = cases.map(test => test[key]).filter(value => value != null).map(Number);
                    return values.length ? Math.max(...values) : null;
                };
                const saved = account.save({
                    id: crypto.randomUUID(), problemId: id, languageId, code, status: outcome,
                    timestamp: Date.now(), time: peak('time'), memory: peak('memory'), cases, totalCases: tests.length,
                }, submittingAccount);
                if (!saved) runStatus.textContent = submittingAccount !== account.accountId
                    ? `${message}。账号已切换，本次提交未保存。`
                    : `${message}。无法写入本机存储，请检查提交记录的同步状态。`;
                else {
                    refreshProgress();
                    reviewPanel.highlightAfterRun(outcome);
                }
            }
        } catch (error) {
            runStatus.textContent = controller.signal.aborted ? '已停止等待，远端已提交的任务可能仍会运行。' :
                error.name === 'TimeoutError' ? '等待评测结果超时，请稍后重试。' :
                    error instanceof TypeError ? '无法连接评测服务，请检查网络后重试。' : error.message;
        } finally {
            activeRun = undefined;
            setBusy(false);
        }
    }

    for (const key of ['oj-run', 'oj-submit', 'oj-language', 'oj-code', 'oj-reset-code', 'oj-clear-input']) $(key).disabled = false;
    $('oj-run').onclick = () => run(false);
    $('oj-submit').onclick = () => run(true);
    document.addEventListener('keydown', event => {
        if (event.target !== editor && event.target !== stdin) return;
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            run(event.shiftKey);
        }
    });
    enhanceEditor(() => { editor.value = source(); persistDraft(); }, () => run(false), () => run(true));
}

start().catch(error => { $('oj-feedback').textContent = error.message; });
