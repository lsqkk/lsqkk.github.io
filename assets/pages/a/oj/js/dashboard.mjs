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

function renderMistakes(wrap, host, breakdown) {
    if (!wrap || !host) return;
    if (!breakdown.length) {
        wrap.hidden = true;
        return;
    }
    wrap.hidden = false;
    const max = breakdown[0][1] || 1;
    host.replaceChildren(...breakdown.slice(0, 4).map(([tag, count]) => {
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
            ? `我的排名 #${data.own.rank} / ${data.totalUsers}`
            : data?.totalUsers ? `${data.totalUsers} 人在练` : '';
    }
    if (!entries.length) {
        host.replaceChildren(node('p', '暂无上榜记录。', 'oj-muted'));
        return;
    }
    host.replaceChildren(...entries.slice(0, 6).map(item => {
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
        info.append(
            node('strong', item.nickname),
            node('small', `${item.solved} 题通过 · 🔥 ${item.streak}天`, 'oj-muted')
        );
        row.append(rank, avatar, info, node('span', `${item.score}`, 'oj-badge is-good'));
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
        dailyLabel.textContent = `今日 ${streak.todayCount} / ${streak.dailyGoal} 次`;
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

    // Tracks + Weakest track
    let weakest = null;
    const trackCards = tracks.map(([key, label, description, matches]) => {
        const group = problems.filter(matches);
        const done = group.filter(problem => states.get(problem.id) === 'AC').length;
        const ratio = group.length ? done / group.length : 1;
        if (group.length && ratio < 1 && (!weakest || ratio < weakest.ratio)) {
            weakest = { label, ratio, key, nextProblem: group.find(p => states.get(p.id) !== 'AC') };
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

    // Due review queue (compact, no filler paragraphs)
    const reviewList = $('oj-review-list');
    if (reviewList) {
        const upcoming = account.upcomingReviews().filter(note => byId.has(note.problemId));
        if (due.length) {
            reviewList.replaceChildren(...due.slice(0, 4).map(note => {
                const prob = byId.get(note.problemId);
                const row = link(null, problemUrl(prob.id), 'oj-feed-row');
                const left = node('span');
                const tags = (note.mistakeTags || []).map(t => mistakeTagLabels[t] || t).join(' · ');
                left.append(
                    node('strong', `P${prob.id} · ${titleText(prob.title)}`),
                    node('small', tags || (note.note ? note.note.slice(0, 42) : ''))
                );
                row.append(left, node('span', relativeDueLabel(note.nextReviewAt), 'oj-badge is-warn'), node('span', '复刷 →', 'oj-muted'));
                return row;
            }));
        } else if (upcoming.length) {
            reviewList.replaceChildren(...upcoming.slice(0, 3).map(note => {
                const prob = byId.get(note.problemId);
                const row = link(null, problemUrl(prob.id), 'oj-feed-row');
                const left = node('span');
                left.append(node('strong', `P${prob.id} · ${titleText(prob.title)}`), node('small', `掌握 ${note.mastery || 1}/5`));
                row.append(left, node('span', relativeDueLabel(note.nextReviewAt), 'oj-badge is-good'), node('span', '↗', 'oj-muted'));
                return row;
            }));
        } else {
            const emptyWrap = node('div', '', 'oj-empty-action');
            emptyWrap.append(node('span', '暂无待复习题目', 'oj-muted'));
            if (weakest?.nextProblem) {
                emptyWrap.append(link(`去练 ${weakest.label} ↗`, problemUrl(weakest.nextProblem.id, { topic: weakest.key }), 'oj-quiet'));
            }
            reviewList.replaceChildren(emptyWrap);
        }
    }

    // Heatmap (30 weeks = 210 days) & mistakes
    const { cells } = account.heatmapData(210);
    renderHeatmap($('oj-heatmap'), cells);
    renderMistakes($('oj-mistakes-wrap'), $('oj-mistakes'), account.mistakeBreakdown());
    const weakEl = $('oj-weak-track');
    if (weakEl && weakest) {
        weakEl.textContent = `薄弱专题：${weakest.label}`;
    }

    const recent = $('oj-recent');
    recent.replaceChildren();
    if (!entries.length) recent.append(node('p', '完成一次评测后，这里会显示你的提交。', 'oj-empty'));
    for (const entry of entries.slice(0, 5)) {
        const row = link(null, window.buildOjUrl('record', { entry: entry.id }), 'oj-feed-row');
        const titleWrap = node('span');
        titleWrap.append(
            node('strong', titleText(byId.get(entry.problemId).title)),
            node('small', `P${entry.problemId}${entry.verified ? ' · ✓ 认证' : ''}`)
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
        if (el) el.replaceChildren(node('p', '暂未获取到练习榜数据。', 'oj-muted'));
    });
