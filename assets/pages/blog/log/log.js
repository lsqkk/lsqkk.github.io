// 配置marked.js
marked.setOptions({
    breaks: true,
    gfm: true,
    highlight: function (code) {
        return code;
    }
});

// 标签分类和颜色映射
const TAG_COLORS = {
    '更新': 'update',
    '优化': 'optimize',
    '新增': 'add',
    '修复': 'fix'
};

// 全局变量
let allSections = [];
let currentPage = 1;
const ITEMS_PER_PAGE = 15;

// 日历/热力图数据
let dailyCounts = {};
let monthData = {};
let dateSectionIndex = {}; // date -> index in allSections

const GITHUB_REPO = 'https://github.com/lsqkk/lsqkk.github.io';

function escapeHtml(text) {
    const div = document.createElement('div');
    div.appendChild(document.createTextNode(text));
    return div.innerHTML;
}

// ════════════════════════════════════════
//   Page rendering (entries)
// ════════════════════════════════════════
function renderPage(pageNumber) {
    const container = document.getElementById('changelog-container');
    const startIndex = (pageNumber - 1) * ITEMS_PER_PAGE;
    const endIndex = Math.min(startIndex + ITEMS_PER_PAGE, allSections.length);
    const pageSections = allSections.slice(startIndex, endIndex);

    let html = '';

    pageSections.forEach(section => {
        if (section.entries) {
            // New structured format: { date, entries: [{ type, description, commit }] }
            const date = escapeHtml(section.date);
            let sectionHtml = `<article class="update-card"><h2 tabindex="-1" data-log-date="${date}"><time datetime="${date}">${date}</time></h2><div class="content">`;
            section.entries.forEach(entry => {
                const tagClass = TAG_COLORS[entry.type] || 'default';
                // Fixed-width hash column — keeps tag at same position
                const hashHtml = entry.commit
                    ? `<span class="entry-hash"><a href="${GITHUB_REPO}/commit/${escapeHtml(entry.commit)}"><code>${escapeHtml(entry.commit)}</code></a></span>`
                    : `<span class="entry-hash">&nbsp;</span>`;
                const tagHtml = `<span class="tag ${tagClass}">${escapeHtml(entry.type)}</span>`;
                const descHtml = marked.parseInline
                    ? marked.parseInline(entry.description || '')
                    : marked.parse(entry.description || '');
                sectionHtml += `<p>${hashHtml}${tagHtml}<span class="entry-desc">${descHtml}</span></p>`;
            });
            sectionHtml += '</div></article>';
            html += sectionHtml;
        } else {
            // Legacy format (header section with { title, content })
            const title = section.title;
            const content = section.content || '';
            const processedContent = processParagraph(content);
            const parsedContent = marked.parse(processedContent);

            html += `
                <article class="update-card">
                    <h2>${escapeHtml(title)}</h2>
                    <div class="content">${parsedContent}</div>
                </article>
            `;
        }
    });

    container.innerHTML = html || '<div class="loading">暂无更新内容</div>';
    currentPage = pageNumber;

    updatePaginationUI();
}

// ════════════════════════════════════════
//   Legacy content processing (unchanged)
// ════════════════════════════════════════
function processContent(text) {
    const tagPattern = /^[一-龥]+ - /;

    if (tagPattern.test(text)) {
        const match = text.match(/^([一-龥a-zA-Z]+) - /);
        if (match) {
            const tag = match[1];
            let content = text.replace(/^[一-龥a-zA-Z]+ - /, '');
            const tagClass = TAG_COLORS[tag] || 'default';

            // 检测并移动 commit hash（六位十六进制）到最前
            const hashPattern = /\[`([a-f0-9]{6})`\]\([^)]+\)\s*$/;
            const hashMatch = content.match(hashPattern);
            if (hashMatch) {
                const hashMd = hashMatch[0].trim();
                content = content.replace(hashPattern, '').trim();
                return `${hashMd} <span class="tag ${tagClass}">${tag}</span>${content}`;
            }

            return `<span class="tag ${tagClass}">${tag}</span>${content}`;
        }
    }
    return text;
}

function processParagraph(text) {
    const lines = text.split('\n');
    let processedText = '';

    lines.forEach(line => {
        const processedLine = processContent(line.trim());
        processedText += processedLine + '\n';
    });

    return processedText;
}

// ════════════════════════════════════════
//   Pagination
// ════════════════════════════════════════
function updatePaginationUI() {
    window.QuarkPagination.render(document.getElementById('pagination-container'), {
        current: currentPage,
        total: allSections.length,
        pageSize: ITEMS_PER_PAGE,
        panel: document.getElementById('changelog-container'),
        onChange: page => {
            renderPage(page);
            const title = document.querySelector('.log-toolbar h1');
            title.focus({ preventScroll: true });
            title.scrollIntoView({ block: 'start' });
        }
    });
}

// ════════════════════════════════════════
//   Calendar / heatmap data
// ════════════════════════════════════════
function buildCalendarData(sections) {
    dailyCounts = {};
    monthData = {};
    dateSectionIndex = {};

    sections.forEach((s, idx) => {
        if (s.date && s.entries) {
            // Daily counts
            dailyCounts[s.date] = (dailyCounts[s.date] || 0) + s.entries.length;
            dateSectionIndex[s.date] = idx;

            // Monthly data
            const monthKey = s.date.substring(0, 7);
            if (!monthData[monthKey]) {
                monthData[monthKey] = { count: 0, firstIdx: idx };
            }
            monthData[monthKey].count += s.entries.length;

            // Keep the earliest (chronologically first) section index for jump
            if (idx < monthData[monthKey].firstIdx) {
                monthData[monthKey].firstIdx = idx;
            }
        }
    });
}

function toDateStr(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// ════════════════════════════════════════
//   Sidebar rendering
// ════════════════════════════════════════
function renderSidebar() {
    const sidebar = document.getElementById('log-sidebar-content');
    if (!sidebar) return;

    let html = '';

    // 1. Stats widget
    html += renderStats();
    // 2. Heatmap widget
    html += renderHeatmap();
    // 3. Month list widget
    html += renderMonthList();

    sidebar.innerHTML = html;

    // Attach events
    attachHeatmapEvents();
    attachMonthEvents();
}

function renderStats() {
    const totalUpdates = allSections.reduce((sum, s) => {
        return sum + (s.entries ? s.entries.length : 0);
    }, 0);
    const totalDays = Object.keys(dailyCounts).length;
    const months = Object.keys(monthData).length;
    const latestDate = Object.keys(dailyCounts).sort().pop() || '—';

    return `
        <div class="log-sidebar-widget">
            <h3>统计概览</h3>
            <div class="log-stats">
                <div class="log-stat-item">
                    <span>更新条目</span>
                    <span class="log-stat-value">${totalUpdates}</span>
                </div>
                <div class="log-stat-item">
                    <span>活跃天数</span>
                    <span class="log-stat-value">${totalDays}</span>
                </div>
                <div class="log-stat-item">
                    <span>覆盖月份</span>
                    <span class="log-stat-value">${months}</span>
                </div>
                <div class="log-stat-item">
                    <span>最近更新</span>
                    <span class="log-stat-value">${latestDate}</span>
                </div>
            </div>
        </div>
    `;
}

function renderHeatmap() {
    const dates = Object.keys(dailyCounts).sort();
    if (dates.length === 0) return '';

    const lastDate = new Date(`${dates[dates.length - 1]}T00:00:00`);
    // Go back ~18 weeks from last data date, aligned to Monday
    const startDate = new Date(lastDate);
    startDate.setDate(startDate.getDate() - 18 * 7);
    {
        const dow = startDate.getDay();
        const monOff = dow === 0 ? -6 : 1 - dow;
        startDate.setDate(startDate.getDate() + monOff);
    }

    const endDate = new Date(lastDate);

    // Month labels
    const monthLabelsHtml = buildMonthLabels(startDate, endDate);

    // Build grid
    let cells = '';
    const cur = new Date(startDate);
    const end = new Date(endDate);
    // extend to end of week (Sunday)
    end.setDate(end.getDate() + (7 - end.getDay()) % 7);

    while (cur <= end) {
        for (let d = 0; d < 7; d++) {
            const ds = toDateStr(cur);
            const count = dailyCounts[ds] || 0;
            const level = count === 0 ? 0 : Math.min(Math.ceil(count / 4), 4);
            const title = count > 0 ? `${ds} · ${count} 条更新` : ds;
            cells += count
                ? `<button type="button" class="heatmap-cell level-${level}" data-date="${ds}" aria-label="${title}" title="${title}"></button>`
                : '<span class="heatmap-cell level-0" aria-hidden="true"></span>';
            cur.setDate(cur.getDate() + 1);
        }
    }

    return `
        <div class="log-sidebar-widget">
            <h3>贡献热力图</h3>
            <div class="heatmap-wrapper">
                ${monthLabelsHtml}
                <div class="heatmap-body">
                    <div class="heatmap-day-labels">
                        <span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span></span>
                    </div>
                    <div class="heatmap-grid">${cells}</div>
                </div>
                <div class="heatmap-legend">
                    <span>少</span>
                    <span class="legend-cell level-0"></span>
                    <span class="legend-cell level-1"></span>
                    <span class="legend-cell level-2"></span>
                    <span class="legend-cell level-3"></span>
                    <span class="legend-cell level-4"></span>
                    <span>多</span>
                </div>
            </div>
        </div>
    `;
}

function buildMonthLabels(startDate, endDate) {
    const names = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];
    const cur = new Date(startDate);
    const labels = [];
    let lastMonth = -1;

    while (cur <= endDate) {
        const m = cur.getMonth();
        if (m !== lastMonth) {
            labels.push({ text: names[m] });
            lastMonth = m;
            // Advance ~4 weeks to avoid too many labels
            cur.setDate(cur.getDate() + 28);
        } else {
            cur.setDate(cur.getDate() + 7);
        }
    }

    if (labels.length === 0) return '<div class="heatmaplabels"></div>';

    let html = '<div class="heatmaplabels">';
    const colWidth = 13; // 11px cell + 2px gap
    // Distribute labels evenly across available columns
    labels.forEach((label, i) => {
        html += `<span>${label.text}</span>`;
        if (i < labels.length - 1) {
            const spacerWidth = Math.floor(18 / labels.length) * colWidth;
            html += `<span style="display:inline-block;width:${Math.max(spacerWidth, colWidth * 2)}px"></span>`;
        }
    });
    html += '</div>';
    return html;
}

function renderMonthList() {
    const monthKeys = Object.keys(monthData).sort((a, b) => b.localeCompare(a));

    if (monthKeys.length === 0) return '';

    const years = [...new Set(monthKeys.map(key => key.slice(0, 4)))];
    const archive = years.map((year, index) => `
        <details class="log-archive-year" data-disclosure-motion ${index === 0 ? 'open' : ''}>
            <summary>${year} 年</summary>
            <div class="log-archive-months">${monthKeys.filter(key => key.startsWith(year)).map(key => `
                <button type="button" class="log-month-item" data-month-key="${key}">
                    <span>${Number(key.slice(5))} 月</span>
                    <span class="log-month-count" aria-label="${monthData[key].count} 条更新">${monthData[key].count}</span>
                </button>`).join('')}
            </div>
        </details>`).join('');
    return `<section class="log-sidebar-widget" id="log-archive" tabindex="-1" aria-labelledby="log-archive-heading">
        <h3 id="log-archive-heading">月份索引</h3>${archive}</section>`;
}

// ════════════════════════════════════════
//   Sidebar event handlers
// ════════════════════════════════════════
function jumpToSection(index) {
    renderPage(Math.floor(index / ITEMS_PER_PAGE) + 1);
    const date = allSections[index].date;
    const heading = document.querySelector(`[data-log-date="${CSS.escape(date)}"]`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
}

function attachHeatmapEvents() {
    document.querySelectorAll('.heatmap-cell[data-date]').forEach(cell => {
        cell.addEventListener('click', function () {
            const dateStr = this.getAttribute('data-date');
            if (dateStr && dateSectionIndex[dateStr] !== undefined) {
                jumpToSection(dateSectionIndex[dateStr]);
            }
        });
    });
}

function attachMonthEvents() {
    document.querySelector('.log-index-jump').hidden = !document.getElementById('log-archive');
    document.querySelectorAll('.log-month-item').forEach(item => {
        item.addEventListener('click', function () {
            const monthKey = this.getAttribute('data-month-key');
            const data = monthData[monthKey];
            if (!data) return;

            jumpToSection(data.firstIdx);
        });
    });
}

// ════════════════════════════════════════
//   Init
// ════════════════════════════════════════
function mergeRemoteUpdates(baseSections, remoteSections) {
    if (!Array.isArray(remoteSections) || remoteSections.length === 0) return baseSections;
    const seenCommits = new Set();
    const byDate = new Map();
    for (const section of baseSections) {
        if (!section.date) continue;
        byDate.set(section.date, section);
        for (const entry of section.entries || []) {
            if (entry.commit) seenCommits.add(String(entry.commit).slice(0, 6).toLowerCase());
        }
    }
    for (const remote of remoteSections) {
        if (!remote.date || !Array.isArray(remote.entries)) continue;
        const fresh = remote.entries.filter((e) => {
            const key = String(e.commit || '').slice(0, 6).toLowerCase();
            if (!key || seenCommits.has(key)) return false;
            seenCommits.add(key);
            return true;
        });
        if (!fresh.length) continue;
        if (byDate.has(remote.date)) {
            byDate.get(remote.date).entries = [...fresh, ...(byDate.get(remote.date).entries || [])];
        } else {
            const added = { date: remote.date, entries: fresh };
            byDate.set(remote.date, added);
            baseSections.push(added);
        }
    }
    return baseSections.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

window.addEventListener('DOMContentLoaded', async () => {
    const container = document.getElementById('changelog-container');
    container.innerHTML = '<div class="loading">正在加载更新日志...</div>';

    try {
        const [localResp, remoteResp] = await Promise.allSettled([
            fetch('/assets/data/log.json').then(r => { if (!r.ok) throw new Error('文件加载失败'); return r.json(); }),
            fetch('__API_BASE__/api/updates', { signal: AbortSignal.timeout(6000) }).then(r => r.ok ? r.json() : null)
        ]);
        const data = localResp.status === 'fulfilled' ? localResp.value : [];
        const baseSections = Array.isArray(data) ? data.map(s => {
            if (s.entries) return { date: s.date, entries: [...s.entries] };
            return { title: s.title, content: s.content };
        }).filter(section => section.title !== '更新日志说明') : [];
        const remoteSections = remoteResp.status === 'fulfilled' && remoteResp.value?.sections
            ? remoteResp.value.sections
            : [];
        allSections = mergeRemoteUpdates(baseSections, remoteSections);

        if (allSections.length === 0) {
            container.innerHTML = '<div class="loading">暂无更新内容</div>';
            return;
        }
        buildCalendarData(allSections);
        renderSidebar();
        renderPage(1);
    } catch (error) {
        container.innerHTML = `<div class="loading">${error.message || '无法加载更新日志'}</div>`;
        console.error('加载错误:', error);
    }
});

// 键盘导航支持
document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        e.target.closest('button, a, input, select, textarea, summary, [contenteditable], dialog')) return;
    const totalPages = Math.ceil(allSections.length / ITEMS_PER_PAGE);

    if (e.key === 'ArrowLeft' && currentPage > 1) {
        e.preventDefault();
        renderPage(currentPage - 1);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (e.key === 'ArrowRight' && currentPage < totalPages) {
        e.preventDefault();
        renderPage(currentPage + 1);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }
});
