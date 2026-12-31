import { $, params, loadProblems, titleText, node, link, badge, dateLabel, problemUrl, verdicts, languages, mistakeTagLabels } from './workspace.mjs';
import { account } from './active-account.mjs';
import { mountOjSync } from './account.mjs';

async function start() {
    mountOjSync($('oj-account-sync'), account);
    const titles = new Map((await loadProblems().catch(() => [])).map(problem => [problem.id, titleText(problem.title)]));
    const label = entry => titles.get(entry.problemId) || `P${entry.problemId}`;
    const statusFilter = $('oj-verdict');
    const search = $('oj-search');
    const dialog = $('oj-record-detail');
    const size = 20;
    let page = 1;
    for (const [value, text] of Object.entries(verdicts)) {
        if (value !== 'OK') statusFilter.add(new Option(text, value));
    }
    search.value = params.get('p') || '';

    function open(entry) {
        $('oj-record-title').textContent = `P${entry.problemId} · ${label(entry)}`;
        const body = $('oj-record-content');
        const meta = node('div', null, 'oj-actions');
        meta.append(badge(entry.status));
        if (entry.verified) meta.append(node('span', '✓ 服务端认证', 'oj-badge is-good'));
        meta.append(node('span', languages[entry.languageId]?.[0] || '语言未知'), node('time', dateLabel(entry.timestamp)));
        body.replaceChildren(meta);
        if (entry.time != null || entry.memory != null) {
            body.append(node('p', `耗时 ${entry.time ?? '—'} s · 内存 ${entry.memory ?? '—'} KB`, 'oj-muted'));
        }
        const note = account.getNote(entry.problemId);
        if (note && (note.note || note.mistakeTags?.length)) {
            const noteBox = node('div', null, 'oj-record-note');
            const tags = (note.mistakeTags || []).map(t => mistakeTagLabels[t] || t).join(' · ');
            noteBox.append(node('strong', `复盘记录${tags ? ` · ${tags}` : ''}`));
            if (note.note) noteBox.append(node('p', note.note, 'oj-muted'));
            body.append(noteBox);
        }
        if (entry.cases?.length) {
            const list = node('ul', null, 'oj-case-list');
            entry.cases.forEach((test, index) => {
                const item = node('li');
                item.append(node('span', `用例 ${index + 1}`), badge(test.status));
                list.append(item);
            });
            body.append(list);
        }
        if (typeof entry.code === 'string') {
            body.append(node('pre', entry.code), link('在练习台打开源码 ↗', problemUrl(entry.problemId, { from: entry.id }), 'oj-button is-primary'));
        }
        if (!dialog.open) dialog.showModal();
    }

    function render() {
        const entries = account.entries();
        const query = search.value.trim().toLowerCase().replace(/^p(?=\d)/, '');
        const filtered = entries.filter(entry =>
            (!statusFilter.value || entry.status === statusFilter.value) &&
            (!query || String(entry.problemId).includes(query) || label(entry).toLowerCase().includes(query)));
        const pages = Math.max(1, Math.ceil(filtered.length / size));
        page = Math.min(page, pages);
        $('oj-feedback').textContent = `${filtered.length} 条提交`;
        $('oj-page').textContent = `${page} / ${pages}`;
        $('oj-prev').disabled = page === 1;
        $('oj-next').disabled = page >= pages;
        const rows = filtered.slice((page - 1) * size, page * size).map(entry => {
            const row = node('button', null, 'oj-feed-row');
            const title = node('span');
            title.append(
                node('strong', label(entry)),
                node('small', `P${entry.problemId} · ${languages[entry.languageId]?.[0] || '语言未知'}${entry.verified ? ' · ✓ 服务端认证' : ''}`)
            );
            row.append(title, badge(entry.status), node('time', dateLabel(entry.timestamp)));
            row.onclick = () => open(entry);
            return row;
        });
        $('oj-records').replaceChildren(...(rows.length ? rows : [node('p', entries.length ? '没有匹配的提交。' : '还没有提交记录。', 'oj-empty')]));
    }

    search.oninput = statusFilter.onchange = () => { page = 1; render(); };
    $('oj-prev').onclick = () => { page--; render(); };
    $('oj-next').onclick = () => { page++; render(); };
    render();
    let activeAccount = account.accountId;
    account.addEventListener('change', () => {
        if (account.accountId !== activeAccount && dialog.open) {
            activeAccount = account.accountId;
            dialog.close();
            $('oj-record-content').replaceChildren();
        }
        activeAccount = account.accountId;
        render();
    });
    const selectedId = params.get('entry');
    if (selectedId) {
        const selected = await account.findEntry(selectedId);
        if (selected && !dialog.open) open(selected);
    }
}

start();
