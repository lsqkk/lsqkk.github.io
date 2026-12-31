import {
    $, tracks, loadProblems, progress, titleText, node, link, badge, dateLabel,
    problemUrl, randomProblem, read, mistakeTagLabels, relativeDueLabel,
} from './workspace.mjs';
import { account } from './active-account.mjs';
import { mountOjSync } from './account.mjs';

mountOjSync($('oj-home-sync'), account);

function renderHeatmap(host, cells) {
    if (!host) return;
    host.replaceChildren(...cells.map(cell => {
        const dot = node('span', '', 'oj-heat-cell');
        const level = cell.count === 0 ? 0 : cell.count === 1 ? 1 : cell.count <= 3 ? 2 : cell.count <= 6 ? 3 : 4;
        dot.dataset.level = String(level);
        dot.title = `${cell.day} · ${cell.count} 次提交`;
        return dot;
    }));
}

function renderMistakes(host, breakdown) {
    if (!host) return;
    if (!breakdown.length) {
        host.replaceChildren(node('p', '在练习台记录错因标签后，这里会自动汇总你的高频薄弱点。', 'oj-muted'));
        return;
    }
    const max = breakdown[0][1] || 1;
    host.replaceChildren(...breakdown.slice(0, 5).map(([tag, count]) => {
        const row = node('div', '', 'oj-mistake-row');
        const label = node('span', mistakeTagLabels[tag] || tag, 'oj-mistake-name');
        const barWrap = node('div', '', 'oj-mistake-track');
        const bar = node('div', '', 'oj-mistake-fill');
        bar.style.width = `${Math.max(12, Math.round((count / max) * 100))}%`;
        barWrap.append(bar);
        row.append(label, barWrap, node('strong', `${count}`));
        return row;
    }));
}

function renderLeaderboard(host, metaEl, data) {
    if (!host) return;
    const entries = data?.entries || [];
    if (metaEl) {
        metaEl.textContent = data?.own
            ? `你的排名 #${data.own.rank} / ${data.totalUsers}`
            : `共 ${data?.totalUsers || 0} 位站内练习者`;
    }
    if (!entries.length) {
        host.replaceChildren(node('p', '完成首次服务端提交后，你将成为第一位上榜的练习者。', 'oj-muted'));
        return;
    }
    host.replaceChildren(...entries.slice(0, 8).map(item => {
        const row = node('div', '', `oj-board-row${data?.own?.author === item.author ? ' is-self' : ''}`);
        const rank = node('span', `#${item.rank}`, 'oj-board-rank');
        let avatar;
        if (item.avatarUrl) {
            avatar = document.createElement('img');
            avatar.src = item.avatarUrl;
            avatar.alt = item.nickname;
            avatar.className = 'oj-avatar is-sm';
            avatar.referrerPolicy = 'no-referrer';
            avatar.loading = 'lazy';
        } else {
            avatar = node('span', (item.nickname || '?').charAt(0).toUpperCase(), 'oj-avatar oj-avatar-fallback is-sm');
        }
        const info = node('div', '', 'oj-board-info');
        const nameLine = node('strong', item.nickname);
        const subLine = node('small', `通过 ${item.solved} 题 · 认证 ${item.verifiedSolved} · 🔥 ${item.streak}天`, 'oj-muted');
        info.append(nameLine, subLine);
        const score = node('span', `${item.score} 分`, 'oj-badge is-good');
        row.append(rank, avatar, info, score);
        return row;
    }));
}

function showDashboard(problems) {
    const byId = new Map(problems.map(problem => [problem.id, problem]));
    const entries = account.entries().filter(entry => byId.has(entry.problemId));
    const states = progress(entries);
    const remaining = problems.filter(problem => states.get(problem.id) !== 'AC');
    const resume = byId.get(read('quark_oj_last_problem', null));
    const due = account.dueReviews().filter(note => byId.has(note.problemId));
    const next = (due[0] && byId.get(due[0].problemId)) || (resume && states.get(resume.id) !== 'AC' ? resume : remaining[0]);
    const solved = problems.length - remaining.length;

    $('oj-solved').textContent = solved;
    $('oj-total').textContent = `/ ${problems.length} 道题通过`;
    $('oj-progress').max = problems.length;
    $('oj-progress').value = solved;
    $('oj-attempted').textContent = states.size;
    $('oj-submitted').textContent = entries.length;
    const saved = account.favoritesSet();
    $('oj-saved').textContent = problems.filter(problem => saved.has(problem.id)).length;

    const streak = account.streakInfo();
    const streakBadge = $('oj-streak-badge');
    if (streakBadge) {
        streakBadge.textContent = `🔥 连续 ${streak.current} 天`;
        streakBadge.className = `oj-badge ${streak.current > 0 ? 'is-good' : ''}`;
    }
    const dailyLabel = $('oj-daily-label');
    const dailyProgress = $('oj-daily-progress');
    if (dailyLabel && dailyProgress) {
        dailyLabel.textContent = `今日练习 ${streak.todayCount} / ${streak.dailyGoal} 次`;
        dailyProgress.max = streak.dailyGoal;
        dailyProgress.value = Math.min(streak.todayCount, streak.dailyGoal);
    }

    if (next) {
        $('oj-continue').textContent = due[0] ? '复习到期题' : resume ? '继续练习' : '开始练习';
        $('oj-continue').href = problemUrl(next.id);
        $('oj-continue-note').textContent = `${due[0] ? '待复习 · ' : ''}P${next.id} · ${titleText(next.title)}`;
        $('oj-random').disabled = false;
        $('oj-random').onclick = () => randomProblem(remaining);
    } else {
        $('oj-continue').textContent = '复习已通过题';
        $('oj-continue').href = window.buildOjUrl('list', { state: 'solved' });
        $('oj-continue-note').textContent = '';
        $('oj-random').disabled = true;
    }

    // Due review queue
    const reviewList = $('oj-review-list');
    const reviewSummary = $('oj-review-summary');
    if (reviewList) {
        const upcoming = account.upcomingReviews().filter(note => byId.has(note.problemId));
        if (due.length) {
            reviewSummary.textContent = `今天有 ${due.length} 道题到达复习节点，重新手写并通过可延长记忆间隔。`;
            reviewList.replaceChildren(...due.slice(0, 5).map(note => {
                const prob = byId.get(note.problemId);
                const row = link(null, problemUrl(prob.id), 'oj-feed-row');
                const left = node('span');
                const tags = (note.mistakeTags || []).map(t => mistakeTagLabels[t] || t).join(' · ');
                left.append(
                    node('strong', `P${prob.id} · ${titleText(prob.title)}`),
                    node('small', tags || (note.note ? note.note.slice(0, 48) : '点击进入练习台复刷'))
                );
                row.append(left, node('span', relativeDueLabel(note.nextReviewAt), 'oj-badge is-warn'), node('span', '复刷 →', 'oj-muted'));
                return row;
            }));
        } else if (upcoming.length) {
            reviewSummary.textContent = `今日复习已清零！最近待复习：${relativeDueLabel(upcoming[0].nextReviewAt)}（共 ${upcoming.length} 题在计划中）。`;
            reviewList.replaceChildren(...upcoming.slice(0, 3).map(note => {
                const prob = byId.get(note.problemId);
                const row = link(null, problemUrl(prob.id), 'oj-feed-row');
                const left = node('span');
                left.append(node('strong', `P${prob.id} · ${titleText(prob.title)}`), node('small', `已复习 ${note.reviewCount || 0} 次 · 掌握度 ${note.mastery || 1}/5`));
                row.append(left, node('span', relativeDueLabel(note.nextReviewAt), 'oj-badge is-good'), node('span', '提前复习 ↗', 'oj-muted'));
                return row;
            }));
        } else {
            reviewSummary.textContent = '错题（WA/TLE）与完成后的掌握度自评会自动加入遗忘曲线复习队列。';
            reviewList.replaceChildren(node('p', '还没有待复习题目，去做一题并在通过后做个 5 秒复盘吧。', 'oj-empty'));
        }
    }

    // Heatmap & mistakes
    const { cells } = account.heatmapData(91);
    renderHeatmap($('oj-heatmap'), cells);
    renderMistakes($('oj-mistakes'), account.mistakeBreakdown());

    // Tracks + Weakest track suggestion
    let weakest = null;
    const trackCards = tracks.map(([key, label, description, matches]) => {
        const group = problems.filter(matches);
        const done = group.filter(problem => states.get(problem.id) === 'AC').length;
        const ratio = group.length ? done / group.length : 1;
        if (group.length && ratio < 1 && (!weakest || ratio < weakest.ratio)) {
            weakest = { label, ratio, key };
        }
        const card = link(null, key === 'cs61b' ? '/a/oj/cs61b' : window.buildOjUrl('list', { topic: key }), 'oj-card oj-track');
        const heading = node('div', null, 'oj-section-head');
        heading.append(node('h3', label), node('span', '↗'));
        const bar = node('progress');
        bar.max = group.length || 1;
        bar.value = done;
        bar.setAttribute('aria-label', `${label}通过进度`);
        card.append(heading, node('p', description), bar, node('small', `${done} / ${group.length} 已通过`));
        return card;
    });
    $('oj-tracks').replaceChildren(...trackCards);
    const weakEl = $('oj-weak-track');
    if (weakEl && weakest) {
        weakEl.textContent = `建议加强：${weakest.label} (${Math.round(weakest.ratio * 100)}%)`;
    }

    const recent = $('oj-recent');
    recent.replaceChildren();
    if (!entries.length) recent.append(node('p', '完成一次评测后，这里会显示你的提交。', 'oj-empty'));
    for (const entry of entries.slice(0, 5)) {
        const row = link(null, window.buildOjUrl('record', { entry: entry.id }), 'oj-feed-row');
        const titleWrap = node('span');
        titleWrap.append(
            node('strong', titleText(byId.get(entry.problemId).title)),
            node('small', `P${entry.problemId}${entry.verified ? ' · ✓ 服务端认证' : ''}`)
        );
        row.append(titleWrap, badge(entry.status), node('time', dateLabel(entry.timestamp)));
        recent.append(row);
    }
}

loadProblems().then(problems => {
    const render = () => showDashboard(problems);
    render();
    account.addEventListener('change', render);
}).catch(() => { $('oj-tracks').textContent = '题库暂时无法加载，请刷新重试。'; });

account.leaderboard()
    .then(data => renderLeaderboard($('oj-leaderboard'), $('oj-board-meta'), data))
    .catch(() => {
        const el = $('oj-leaderboard');
        if (el) el.replaceChildren(node('p', '暂未获取到练习榜数据，请稍后刷新。', 'oj-muted'));
    });
