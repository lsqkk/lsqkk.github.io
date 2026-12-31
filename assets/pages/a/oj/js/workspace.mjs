const prefix = '/assets/pages/a/oj/problems';
const historyKey = 'quark_oj_history_v2';
const legacyKey = 'quark_oj_submissions';

export const tracks = [
    ['basics', '程序设计基础', '顺序、分支与循环，适合第一次刷题。', p => p.id <= 1055],
    ['arrays', '数组与字符串', '练习遍历、计数、双指针和字符串处理。', p => /^(数组|字符串) - /.test(p.title)],
    ['structures', '函数与结构体', '拆分程序逻辑，练习组织和处理结构化数据。', p => /^(函数|结构体|函数与结构体) - /.test(p.title)],
    ['simulation', '模拟与高精度', '从规则模拟到大整数四则运算。', p => p.title.startsWith('模拟与高精度 - ')],
    ['sorting', '排序', '练习比较规则、常用排序与顺序统计。', p => p.title.startsWith('排序 - ')],
    ['search', '枚举与搜索', '通过枚举、回溯和状态搜索解决问题。', p => p.title.startsWith('暴力枚举 - ')],
    ['data-structures', '数据结构', '练习堆、栈、并查集等常用结构。'],
    ['graphs', '图论', '从图的遍历进阶到最短路与生成树。'],
    ['dynamic-programming', '动态规划', '练习定义状态、推导转移、处理边界。'],
    ['cs61b', 'CS61B 数据结构', '配合伯克利课程原作业，按阶段完成站内练习。'],
].map(([key, label, description, legacy]) => [key, label, description,
    problem => problem.track ? problem.track === key : Boolean(legacy?.(problem))]);

export const verdicts = {
    AC: '通过', WA: '答案错误', TLE: '超时', CE: '编译错误', RTE: '运行错误',
    MLE: '内存超限', SYS_ERR: '评测异常', OK: '运行完成',
};

export const mistakeTagLabels = {
    boundary: '边界条件',
    complexity: '时间复杂度',
    overflow: '溢出 / 精度',
    state: '状态转移 / 推导',
    ds: '数据结构选型',
    parsing: '输入输出格式',
    logic: '逻辑 / 题意理解',
};

export const languages = {
    105: ['C++ · GCC 14', 'cpp', '#include <iostream>\nusing namespace std;\n\nint main() {\n    // 从标准输入读取数据\n    return 0;\n}\n'],
    103: ['C · GCC 14', 'c', '#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n'],
    109: ['Python 3.13', 'python', '# 从标准输入读取数据\n'],
    91: ['Java 17', 'java', 'public class Main {\n    public static void main(String[] args) {\n        // 从标准输入读取数据\n    }\n}\n'],
    102: ['JavaScript · Node.js 22', 'javascript', "const fs = require('node:fs');\nconst input = fs.readFileSync(0, 'utf8');\n"],
    108: ['Rust 1.85', 'rust', 'fn main() {\n    // 从标准输入读取数据\n}\n'],
    107: ['Go 1.23', 'go', 'package main\n\nfunc main() {\n    // 从标准输入读取数据\n}\n'],
    54: ['C++ · GCC 9（旧版）', 'cpp', '#include <iostream>\n\nint main() {\n    return 0;\n}\n'],
    71: ['Python 3.8（旧版）', 'python', '# 从标准输入读取数据\n'],
    62: ['Java 13（旧版）', 'java', 'public class Main {\n    public static void main(String[] args) {}\n}\n'],
};

export const $ = id => document.getElementById(id);
export const params = new URLSearchParams(location.search);
export const titleText = title => title.replaceAll('$', '').replaceAll('\\dots', '…');
export function node(tag, content, className) {
    const element = document.createElement(tag);
    if (content != null) element.textContent = content;
    if (className) element.className = className;
    return element;
}

export function link(label, href, className) {
    const element = node('a', label, className);
    element.href = href;
    return element;
}

async function fetchProblemData(file) {
    const response = await fetch(`${prefix}/${file}`);
    if (!response.ok) throw new Error('题库加载失败，请刷新重试。');
    return response.json();
}

export async function loadProblems() {
    const index = (await Promise.all(['index.json', 'general-index.json', 'cs61b-index.json'].map(fetchProblemData))).flat();
    return [...new Map(index.map(problem => [problem.id, problem])).values()].sort((a, b) => a.id - b.id);
}

export const loadCs61bRoadmap = () => fetchProblemData('cs61b-roadmap.json');

export function matchesSearch(problem, search) {
    if (!search) return true;
    const haystack = [problem.id, `p${problem.id}`, titleText(problem.title), problem.stage, ...(problem.tags || [])]
        .join(' ').toLowerCase();
    return search.split(/\s+/).every(term => haystack.includes(term));
}

export async function loadProblem(id) {
    const response = await fetch(`${prefix}/${id}.json`);
    if (!response.ok) throw new Error('题面加载失败，请刷新重试。');
    return response.json();
}

export function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
}

export function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch { return false; }
}

export function historyEntries() {
    const old = Object.entries(read(legacyKey, {})).map(([id, entry]) => ({
        ...entry, id: `old-${id}`, problemId: Number(id),
    }));
    const stored = read(historyKey, []);
    return [...(Array.isArray(stored) ? stored : []), ...old].sort((a, b) => b.timestamp - a.timestamp);
}

export function saveResult(entry) {
    const entries = read(historyKey, []);
    return write(historyKey, [entry, ...entries]);
}

export function progress(entries = historyEntries()) {
    const states = new Map();
    for (const entry of entries) {
        if (entry.status === 'AC' || !states.has(entry.problemId)) states.set(entry.problemId, entry.status);
    }
    return states;
}

export function favorites() { return new Set(read('quark_oj_favorites', [])); }
export function toggleFavorite(id) {
    const ids = favorites();
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    return write('quark_oj_favorites', [...ids]);
}

export const draftKey = (id, languageId) => `quark_oj_draft_${id}_${languageId}`;
export const problemUrl = (id, options = {}) => window.buildOjUrl('train', { p: id, ...options });

export function badge(status) {
    const text = status ? verdicts[status] || status : '未尝试';
    return node('span', text, `oj-badge ${status === 'AC' || status === 'OK' ? 'is-good' : status ? 'is-warn' : ''}`);
}

export function randomProblem(problems, options) {
    if (problems.length) location.assign(problemUrl(problems[Math.floor(Math.random() * problems.length)].id, options));
}

export function favoriteButton(problem, onToggle, accountRef) {
    const button = node('button', '', 'oj-icon-button');
    button.type = 'button';
    const isSelected = () => accountRef ? accountRef.favoritesSet().has(problem.id) : favorites().has(problem.id);
    function refresh() {
        const selected = isSelected();
        const title = `${selected ? '取消收藏' : '收藏'} ${titleText(problem.title)}`;
        button.textContent = selected ? '★' : '☆';
        button.setAttribute('aria-pressed', String(selected));
        button.setAttribute('aria-label', title);
        button.title = title;
    }
    button.addEventListener('click', () => {
        const ok = accountRef ? accountRef.toggleFavorite(problem.id) : toggleFavorite(problem.id);
        if (ok) {
            refresh();
            onToggle?.();
        } else {
            const fb = $('oj-feedback');
            if (fb) fb.textContent = '浏览器存储不可用，收藏未保存。';
        }
    });
    refresh();
    return button;
}

export function dateLabel(timestamp) {
    return timestamp ? new Date(timestamp).toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }) : '—';
}

export function relativeDueLabel(nextReviewAt, now = Date.now()) {
    if (!nextReviewAt) return '未排期';
    const diffDays = Math.round((nextReviewAt - now) / 86_400_000);
    if (diffDays < 0) return `已逾期 ${Math.abs(diffDays)} 天`;
    if (diffDays === 0) return '今日待复习';
    return `${diffDays} 天后复习`;
}
