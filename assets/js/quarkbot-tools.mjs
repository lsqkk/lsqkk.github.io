import { loadSiteNotices, organizeNotices, getNoticeTimers } from './site-notices.mjs';
import { createDesk, deskPostFromMeta, readDesk } from './reading-desk-store.mjs';
import { getFeatureGroups, loadFeatureRegistry } from './feature-catalog.mjs';

const API_BASE = '__API_BASE__';

const appearance = {
    theme: {
        label: '主题', topic: /主题|配色|深色|暗色|夜间模式|浅色|亮色|白天模式|theme|(?:dark|light) mode/i,
        choices: {
            system: ['跟随系统', /跟随系统|系统主题|system/i],
            light: ['浅色', /浅色|亮色|白天模式|\blight\b/i],
            dark: ['深色', /深色|暗色|夜间模式|\bdark\b/i],
        },
    },
    font: {
        label: '站点字体', topic: /字体|字型|文楷|唐美人|衬线|\bfont\b/i,
        choices: {
            xwwk: ['霞鹜文楷', /文楷|xwwk/i],
            tang: ['汉仪唐美人', /唐美人|tang/i],
            system: ['系统默认', /系统(?:默认|字体)|\bsystem\b/i],
            serif: ['衬线阅读', /(?<!无)衬线|(?<!sans-)\bserif\b/i],
        },
    },
    readingSize: {
        label: '文章字号', topic: /字号|字的大小|字体大小|文字大小|字(?:调|放|变|大|小|点)|阅读.{0,3}大小|text size|font size|reading size/i,
        choices: {
            normal: ['标准', /标准|默认|正常|调小|缩小|\b(?:normal|default)\b/i],
            large: ['大', /(?<![特最])大(?!小)|(?<!extra[ -])\blarge(?:r)?\b|\bincrease\b/i],
            extra: ['特大', /特大|最大|\b(?:extra[- ]?large|largest)\b/i],
        },
    },
    motion: {
        label: '动效', topic: /动效|动画|动画效果|motion|animations?/i,
        choices: {
            system: ['跟随系统', /跟随系统|系统设置|\bsystem\b/i],
            full: ['完整动效', /完整|全部|开启|打开|恢复|\b(?:full|enable)\b/i],
            reduce: ['减少动效', /减少|减弱|关闭|关掉|降低|\b(?:reduce|disable)\b/i],
        },
    },
};

const changeVerb = /切换|换(?:成|到)?|改(?:成|为|到)?|调(?:整|成|到|大|小)?|设(?:置)?(?:成|为)|开启|打开|关闭|关掉|减少|减弱|降低|放大|缩小|恢复|使用|\b(?:set|switch|change|enable|disable|reduce|increase)\b/i;
const hypothetical = /如果|假如|比如|例如|示例|假设|怎么|如何|教程|区别|是不是|能否支持|可以修改吗|会怎样|会发生|有什么|有哪些|什么是|是什么意思|为什么|解释|翻译|\b(?:how|example|if|whether|what happens|what is)\b/i;
const negated = /(?:不要|别|不用|无需|不想|不必|不能|不可以)\s*(?:再|去|帮我)?\s*(?:切换|换|改|调|设|开|关|减少|恢复|使用|用|放大|缩小)|\b(?:don['’]t|do not|never)\b/i;
const outsideQuotes = (query) => query.replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"/g, '');
const currentArticle = '(?:这篇(?:文章)?|本文|当前(?:这篇)?文章|this article)(?!\\s*(?:文章)?[里中的内])';
const saveArticle = new RegExp(`(?:收藏|保存|加上|存下|\\b(?:save|bookmark)\\b)\\s*(?:一下)?\\s*${currentArticle}|(?:把|将)\\s*${currentArticle}\\s*(?:先)?\\s*(?:收藏|保存|加入|添加|放进|留到下次|存[到进入]|存起来)`, 'i');

const SITE_DESTINATIONS = {
    home: { label: '首页', href: '/', desc: '奇夸克博客主页' },
    posts: { label: '全部文章', href: '/posts/', desc: '浏览技术、随笔与教程文章' },
    tools: { label: '工具箱', href: '/tool/', desc: 'OCR、Markdown、番茄钟、决策实验室等' },
    games: { label: '游戏中心', href: '/games/', desc: '谍报风云、五子棋、答题等小游戏' },
    labs: { label: '实验室', href: '/a/', desc: 'QAI、QuarkOJ、终端、物理模拟等' },
    desk: { label: '拾页阅读台', href: '/desk/', desc: '待读清单与本机摘录工作台' },
    space: { label: '个人主页与随心贴', href: '/space/', desc: '查看个人主页、随心贴留言与点赞' },
    guestbook: { label: '留言板', href: '/blog/lyb/', desc: '和站长及访客聊天留言' },
    dynamics: { label: '动态', href: '/blog/dt/', desc: '站长日常动态与评论' },
    log: { label: '更新日志', href: '/blog/log/', desc: '站点最近功能更新与提交记录' },
    settings: { label: '网站设置', href: '/settings/', desc: '主题、字体、通知、AI 连接与隐私设置' },
    search: { label: '站内搜索', href: '/search/', desc: '全文搜索文章与站内页面' },
    pomodoro: { label: '番茄钟', href: '/tool/pomodoro/', desc: '专注与休息计时器，已完成联动通知中心' },
    markdown: { label: 'Markdown 编辑器', href: '/tool/markdown/', desc: '支持多人协同编辑与 PDF 导出' },
    ocr: { label: '浏览器 OCR', href: '/tool/ocr/', desc: '本地图片文字识别，结果可送往 Markdown' },
    decision: { label: '权衡决策实验室', href: '/tool/decision/', desc: '多维度权重比较与偏好沙盘' },
    calculator: { label: '高级科学计算器', href: '/tool/calculator/', desc: '表达式计算、方程求解、微积分与矩阵运算' },
    ref: { label: '参考文献生成', href: '/tool/ref/', desc: '批量整理、排序和导出中文参考文献' },
    audio2txt: { label: '语音转文字', href: '/tool/audio2txt/', desc: '实时转写与口语整理工具' },
    chatAnalyzer: { label: '聊天记录分析', href: '/tool/chat-analyzer/', desc: '生成词云，回查聊天原句' },
    spySignal: { label: '谍报风云', href: '/games/spy-signal/', desc: '多人联机词语推理对战游戏' },
    gomoku: { label: '五子棋', href: '/games/5ziqi/', desc: '支持在线联机的五子棋' },
    share: { label: '跨设备快传', href: '/a/share/', desc: '基于 WebRTC 的点对点文件互传' },
    panorama360: { label: '360° 全景交大', href: '/a/360/', desc: '沉浸式交大校园全景漫游' },
    musicVisualizer: { label: '音乐可视化', href: '/a/music-visualizer/', desc: '频谱分析、声谱图与片段循环' },
    oj: { label: 'QuarkOJ', href: '/a/oj/', desc: '在线算法练习与题目讨论' },
    qai: { label: 'QAI WebUI', href: '/a/qai/', desc: '高级 AI 工作台与参数配置' },
    terminal: { label: 'Quark 终端', href: '/a/terminal/', desc: '命令行交互与站点工具' },
};

function explicitChanges(query) {
    const candidates = new Map();
    const unquoted = outsideQuotes(query);
    if (/如果|假如|假设|\bif\b/i.test(unquoted)) return {};
    for (const clause of unquoted.split(/[，,。；;！!\n]/)) {
        const action = changeVerb.exec(clause);
        if (!action || hypothetical.test(clause) || negated.test(clause)) continue;
        const target = clause.slice(action.index);
        for (const [key, { topic, choices }] of Object.entries(appearance)) {
            if (!topic.test(clause)) continue;
            if (key === 'theme' && /关闭|关掉|disable/i.test(action[0])) continue;
            const options = Object.entries(choices);
            const afterVerb = options.filter(([, [, pattern]]) => pattern.test(target));
            const matches = afterVerb.length ? afterVerb : options.filter(([, [, pattern]]) => pattern.test(clause));
            if (matches.length !== 1) continue;
            const value = matches[0][0];
            candidates.set(key, !candidates.has(key) || candidates.get(key) === value ? value : null);
        }
    }
    return Object.fromEntries([...candidates].filter(([, value]) => value !== null));
}

function tool(name, description, activity, run, properties = {}, required = []) {
    return {
        definition: {
            type: 'function',
            function: {
                name,
                description,
                parameters: {
                    type: 'object',
                    properties,
                    ...(required.length ? { required } : {}),
                    additionalProperties: false,
                },
            },
        },
        activity,
        run,
    };
}

function parseMinutes(query) {
    if (/半\s*(?:个)?小时/.test(query)) return 30;
    const hourMatch = query.match(/(?<![\d.])(\d{1,2})\s*(?:个)?小时/);
    if (hourMatch) return Math.min(720, Number(hourMatch[1]) * 60);
    const time = query.match(/(?<![\d.])(\d{1,3}|[零一二两三四五六七八九十]{1,3})\s*(?:分钟|minutes?\b|min\b)/i)?.[1];
    if (!time) return null;
    if (/^\d+$/.test(time)) return Number(time);
    if (!/^(?:[零一二两三四五六七八九]|[一二两三四五六七八九]?十[一二三四五六七八九]?)$/.test(time)) return null;
    const digit = (value) => '零一二三四五六七八九'.indexOf(value.replace('两', '二'));
    const [tens, ones] = time.split('十');
    return ones === undefined ? Math.max(0, digit(tens)) : (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}

async function fetchJsonSafe(url) {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return null;
    return res.json();
}

export function getQuarkBotTools(query, { includePage, showReadingResults, showActionCard } = {}) {
    const tools = [];
    const prefs = window.QuarkUserPreferences;
    const mentioned = Object.keys(appearance).filter((key) => appearance[key].topic.test(query));

    // 1. 网站外观读取与修改
    if (prefs && (mentioned.length || /网站设置|外观设置|阅读设置|site settings|appearance settings/i.test(query))) {
        tools.push(tool('read_site_appearance', '查看用户提到的网站外观选项和可用值。', '正在读取网站外观…', () => {
            const current = prefs.get();
            const fields = mentioned.length ? mentioned : Object.keys(appearance);
            const settings = Object.fromEntries(fields.map((key) => [appearance[key].label, {
                当前: appearance[key].choices[current[key]]?.[0],
                可用: Object.values(appearance[key].choices).map(([label]) => label),
            }]));
            return { result: { settings, settingsUrl: '/settings/#appearance' }, detail: Object.keys(settings).join('、') };
        }));
        const allowed = explicitChanges(query);
        if (Object.keys(allowed).length) {
            const properties = Object.fromEntries(Object.entries(allowed).map(([key, value]) => [
                key, { type: 'string', enum: [value], description: appearance[key].label },
            ]));
            tools.push(tool('set_site_appearance', '立即应用用户在本条消息里明确要求的外观设置。只提交明确要求的字段，并以工具返回的结果为准。', '正在应用网站外观…', async (args) => {
                const patch = Object.entries(args);
                if (!patch.length || patch.some(([key, value]) => !Object.hasOwn(allowed, key) || value !== allowed[key])) {
                    return { result: { error: '参数不符合本条消息中明确指定的外观设置。请先向用户确认。' } };
                }
                const applied = await prefs.update(args, { sync: false });
                const settings = Object.fromEntries(patch.map(([key]) => [appearance[key].label, appearance[key].choices[applied[key]][0]]));
                const detail = Object.entries(settings).map(([label, value]) => `${label}：${value}`).join('，');
                return { result: { applied: settings, settingsUrl: '/settings/#appearance' }, detail, receipt: `已应用：${detail}。` };
            }, properties));
        }
    }

    // 2. 站点通知、互动消息与桌面权限
    if (/通知|公告|弹窗|消息|未读|随心贴|点赞|回复|已读|节日.{0,4}提醒|announcements?|notifications?|unread/i.test(query)) {
        const archived = /往期|历史|以前|过去|archiv|previous|past/i.test(query);
        tools.push(tool('read_site_notices', `查看${archived ? '往期' : '当前'}的公开站点通知、未读账号互动和运行中的定时提醒。`, '正在查看通知中心…', async () => {
            const liveSummary = window.QuarkNotices?.getSummary?.();
            const groups = organizeNotices(await loadSiteNotices());
            const notices = (archived ? groups.archive : groups.active).slice(0, 6).map(({ title, date, content, action }) => ({
                title, date, content: content.slice(0, 320), ...(action && { action }),
            }));
            const activeTimers = getNoticeTimers().filter((t) => t.dueAt > Date.now()).map((t) => ({
                title: t.title,
                remainingMinutes: Math.max(1, Math.ceil((t.dueAt - Date.now()) / 60_000)),
            }));
            return {
                result: {
                    notices,
                    unreadCount: liveSummary?.unreadCount ?? 0,
                    unreadByCategory: liveSummary?.unreadByCategory ?? null,
                    browserPermission: liveSummary?.browserPermission ?? 'unknown',
                    recentInbox: liveSummary?.items?.slice(0, 5) ?? [],
                    activeTimers,
                },
                detail: liveSummary ? `${liveSummary.unreadCount} 条未读 · ${notices.length} 条公告` : `${notices.length} 条${archived ? '往期' : '当前'}通知`,
            };
        }));

        if (/全部已读|标为已读|清空未读|mark.*read/i.test(query) && !negated.test(query) && !hypothetical.test(query)) {
            tools.push(tool('mark_notices_read', '将站内通知中心的当前通知全部标为已读。', '正在标记通知已读…', () => {
                const count = window.QuarkNotices?.markAllRead?.() ?? 0;
                return { result: { marked: count }, detail: `已读 ${count} 条`, receipt: `已将 ${count} 条当前通知标为已读。` };
            }));
        }
    }

    // 3. 倒计时与专注提醒（直接联动站内通知中心 + 浏览器桌面通知）
    const timerIntent = /(?:提醒我|定个?(?:闹钟|倒计时|计时器?)|倒计时|计时器?|set (?:a )?(?:timer|reminder)|remind me)/i.test(query);
    if (timerIntent && !hypothetical.test(query) && !negated.test(query)) {
        const inferredMinutes = parseMinutes(query);
        tools.push(tool('set_reminder_timer', '在站内通知中心创建一个真实的倒计时提醒。到点后会自动弹出站内提示并发送浏览器桌面通知（如已授权）。', '正在创建定时提醒…', (args) => {
            if (!window.QuarkNotices?.scheduleTimer) {
                return { result: { error: '通知中心尚未就绪，请稍后再试。' } };
            }
            const minutes = Number(args.minutes ?? inferredMinutes);
            if (!Number.isFinite(minutes) || minutes < 1 || minutes > 720) {
                return { result: { error: '请提供 1 到 720 分钟之间的有效时长。' } };
            }
            const title = String(args.title || '倒计时提醒').slice(0, 60);
            const content = String(args.content || `${minutes} 分钟到了！`).slice(0, 180);
            const timer = window.QuarkNotices.scheduleTimer({ title, minutes, content });
            const dueTime = new Date(timer.dueAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
            showActionCard?.({
                icon: 'timer',
                title: `已设置提醒：${title}`,
                subtitle: `${minutes} 分钟后（约 ${dueTime}）提醒你`,
                actionLabel: '打开通知中心',
                onAction: () => window.QuarkNotices?.open?.(),
            });
            return {
                result: { scheduled: true, title, minutes, dueTime },
                detail: `${minutes} 分钟后 · ${dueTime}`,
                receipt: `已为你设置「${title}」，将在 ${minutes} 分钟后（约 ${dueTime}）通过通知中心提醒你。`,
            };
        }, {
            title: { type: 'string', description: '提醒标题，例如：休息一下、喝水、检查构建' },
            minutes: { type: 'number', description: '多少分钟后提醒（1-720）' },
            content: { type: 'string', description: '可选的补充内容' },
        }, ['title', 'minutes']));
    }

    // 4. 站点工具 / 游戏 / 实验室 / 博客 / 更新日志实时目录（读取统一 feature-catalog 注册表）
    if (/工具|游戏|实验室|功能|模块|更新日志|最近更新|有什么好玩的|有哪些(?:功能|工具|游戏|项目)|目录|tools?|games?|labs?|changelog|updates?/i.test(query)) {
        tools.push(tool('read_site_directory', '读取奇夸克站内工具、小游戏、实验室、博客入口或更新日志的真实目录数据（来自全站统一功能注册表）。', '正在查阅站内目录…', async (args) => {
            const rawCategory = String(args.category || 'tools').toLowerCase();
            if (rawCategory === 'log') {
                const data = await fetchJsonSafe('/assets/data/log.json');
                const items = Array.isArray(data) ? data : [];
                return {
                    result: { category: 'log', total: items.length, items: items.slice(0, 8) },
                    detail: `${Math.min(8, items.length)} 条更新记录`,
                };
            }
            const registry = await loadFeatureRegistry();
            const mapGroups = (dir) => getFeatureGroups(registry, dir).flatMap((group) =>
                group.items.map((item) => ({
                    name: item.name,
                    desc: item.description || '',
                    group: group.name,
                    tags: item.tags || [],
                    href: /^https?:/.test(item.href) ? item.href : new URL(item.href, location.origin).href,
                })),
            );
            const dirMap = { tools: 'tool', tool: 'tool', games: 'games', game: 'games', labs: 'a', lab: 'a', a: 'a', blog: 'blog' };
            if (rawCategory === 'all') {
                const toolsList = mapGroups('tool');
                const gamesList = mapGroups('games');
                const labsList = mapGroups('a');
                const blogList = mapGroups('blog');
                return {
                    result: {
                        category: 'all',
                        counts: { tools: toolsList.length, games: gamesList.length, labs: labsList.length, blog: blogList.length },
                        tools: toolsList.slice(0, 10),
                        games: gamesList.slice(0, 10),
                        labs: labsList.slice(0, 10),
                        blog: blogList.slice(0, 8),
                    },
                    detail: `工具 ${toolsList.length} · 游戏 ${gamesList.length} · 实验室 ${labsList.length}`,
                };
            }
            const dir = dirMap[rawCategory] || 'tool';
            const items = mapGroups(dir);
            const labelMap = { tool: '工具', games: '游戏', a: '实验室项目', blog: '板块' };
            return {
                result: { category: rawCategory, total: items.length, items: items.slice(0, 24) },
                detail: `${items.length} 个${labelMap[dir] || '项目'}`,
            };
        }, {
            category: {
                type: 'string',
                enum: ['tools', 'games', 'labs', 'blog', 'log', 'all'],
                description: '要查阅的目录类别：tools（工具）、games（游戏）、labs（实验室）、blog（博客更多板块）、log（最近更新日志）、all（全站概览）',
            },
        }, ['category']));
    }

    // 4b. 实时访问量与站点统计（读取自建 /api/stats，无副作用）
    if (/访问量|浏览量|阅读量|访客|热度|多少人看|统计|PV|UV|stats|visitors?|views?/i.test(query)) {
        tools.push(tool('get_site_stats', '读取奇夸克博客的实时访问统计（全站总 PV、总 UV 以及当前页面浏览量）。', '正在读取访问统计…', async () => {
            const path = location.pathname || '/';
            const data = await fetchJsonSafe(`${API_BASE}/api/stats?path=${encodeURIComponent(path)}`);
            if (!data || !data.ok) {
                return { result: { error: '暂时无法连接统计服务器。' }, detail: '统计服务不可用' };
            }
            return {
                result: {
                    site_pv: data.site_pv,
                    site_uv: data.site_uv,
                    page_pv: data.page_pv,
                    path: data.path,
                    source: data.source,
                },
                detail: `PV ${data.site_pv} · UV ${data.site_uv}`,
            };
        }));
    }

    // 4c. 文章筛选与最新文章查询（读取 /json/posts.json）
    if (/文章|博文|教程|专栏|标签|最近发了|最新文章|posts?|articles?/i.test(query)) {
        tools.push(tool('query_posts', '查询博客文章索引（/json/posts.json），支持按关键词、标签或专栏筛选，默认返回最新发布文章。', '正在查询文章库…', async (args) => {
            const data = await fetchJsonSafe('/json/posts.json');
            const list = Array.isArray(data) ? data : [];
            const kw = String(args.keyword || '').trim().toLowerCase();
            const tag = String(args.tag || '').trim().toLowerCase();
            const limit = Math.min(12, Math.max(1, Number(args.limit) || 6));
            const filtered = list.filter((p) => {
                const tags = (p.tags || []).map((t) => String(t).toLowerCase());
                const cols = (p.columns || []).map((c) => String(c).toLowerCase());
                if (tag && !tags.some((t) => t.includes(tag)) && !cols.some((c) => c.includes(tag))) return false;
                if (kw) {
                    const hay = `${p.title || ''} ${p.description || ''} ${p.summary || ''} ${tags.join(' ')} ${cols.join(' ')}`.toLowerCase();
                    if (!hay.includes(kw)) return false;
                }
                return true;
            });
            filtered.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
            const items = filtered.slice(0, limit).map((p) => ({
                title: p.title,
                date: p.date || '',
                tags: p.tags || [],
                wordCount: p.wordCount || 0,
                desc: String(p.description || p.summary || '').slice(0, 120),
                href: p.file ? new URL(`/posts/${p.file.replace(/\.md$/, '')}`, location.origin).href : `${location.origin}/posts/`,
            }));
            return {
                result: { totalPosts: list.length, matched: filtered.length, items },
                detail: `匹配 ${filtered.length} 篇（返回 ${items.length} 篇）`,
            };
        }, {
            keyword: { type: 'string', description: '可选关键词，匹配标题、简介、标签或专栏' },
            tag: { type: 'string', description: '可选标签或专栏名' },
            limit: { type: 'number', description: '返回数量（1-12，默认 6）' },
        }));
    }

    // 4d. 站长最新动态（读取 /assets/data/dt.json）
    if (/动态|近况|站长最近|最近在干嘛|说说|moments?|dynamics?/i.test(query)) {
        tools.push(tool('read_recent_dynamics', '读取站长最近发布的动态列表（/assets/data/dt.json）。', '正在读取最新动态…', async (args) => {
            const data = await fetchJsonSafe('/assets/data/dt.json');
            const list = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
            const limit = Math.min(10, Math.max(1, Number(args.limit) || 5));
            const items = list.slice(0, limit).map((d) => ({
                date: d.date || d.time || '',
                content: String(d.content || d.text || d.title || '').replace(/\s+/g, ' ').slice(0, 180),
                ...(d.id ? { href: new URL(`/blog/dt/${d.id}`, location.origin).href } : {}),
            }));
            return {
                result: { total: list.length, items },
                detail: `最近 ${items.length} 条动态`,
            };
        }, {
            limit: { type: 'number', description: '返回动态数量（1-10，默认 5）' },
        }));
    }

    // 5. 一键站内导航卡片
    if (/打开|前往|跳转到|带我去|入口在哪|去哪|open|go to|navigate/i.test(query)) {
        tools.push(tool('navigate_site', '在对话中生成一张可点击的站内快捷跳转卡片，引导用户直达奇夸克功能页。', '正在生成快捷入口…', (args) => {
            const dest = SITE_DESTINATIONS[args.destination];
            if (!dest) return { result: { error: '未知的站点页面标识。' } };
            showActionCard?.({
                icon: 'link',
                title: dest.label,
                subtitle: dest.desc,
                href: dest.href,
                actionLabel: `前往${dest.label}`,
            });
            return {
                result: { destination: args.destination, ...dest },
                detail: dest.label,
            };
        }, {
            destination: {
                type: 'string',
                enum: Object.keys(SITE_DESTINATIONS),
                description: '目标页面 ID',
            },
        }, ['destination']));
    }

    // 6. 当前文章目录与页面元信息
    if (includePage && /^\/posts\//.test(location.pathname) && /目录|章节|大纲|小节|outline|headings|table of contents/i.test(query)) {
        tools.push(tool('read_article_outline', '提取当前公开文章的章节标题与站内锚点。', '正在读取文章目录…', () => {
            const headings = [...document.querySelectorAll('.post-content :is(h2,h3,h4)')].slice(0, 20)
                .map((heading) => ({
                    title: heading.textContent.trim().slice(0, 120),
                    ...(heading.id && { url: `${location.origin}${location.pathname}#${encodeURIComponent(heading.id)}` }),
                })).filter((heading) => heading.title);
            return { result: { headings }, detail: `${headings.length} 个章节` };
        }));
    }

    if (includePage && /字数|多久读完|阅读时间|标签|这个页面|当前页面|元数据|word count|reading time|tags/i.test(query)) {
        tools.push(tool('get_current_page_info', '读取当前页面的标题、路径、字数估算、预计阅读时长和标签信息。', '正在分析当前页面…', () => {
            const content = document.querySelector('.post-content') || document.querySelector('main');
            const text = (content?.textContent || '').replace(/\s+/g, '');
            const charCount = text.length;
            const readingMinutes = Math.max(1, Math.round(charCount / 400));
            const meta = document.getElementById('post-tags-container')?.dataset || {};
            return {
                result: {
                    title: document.title,
                    path: location.pathname,
                    charCount,
                    estimatedReadingMinutes: readingMinutes,
                    tags: meta.tags || '',
                    date: meta.date || '',
                },
                detail: `${charCount} 字 · 约 ${readingMinutes} 分钟`,
            };
        }));
    }

    // 7. 收藏当前文章到拾页待读
    const request = outsideQuotes(query);
    if (saveArticle.test(request) && !hypothetical.test(request)
        && !/不要|不用|无需|不想|别|已经|是否|有没有|收藏了|保存了|取消|移除|删除|下载|导出|离线|PDF|\b(?:don['’]t|do not|never|already|remove|download|export)\b/i.test(request)) {
        const meta = document.getElementById('post-tags-container');
        const post = meta && document.querySelector('.post-content') && deskPostFromMeta(meta.dataset);
        if (post) tools.push(tool('save_current_article', '把当前这篇文章加入浏览器的拾页待读清单。只在用户明确要求时调用。', '正在保存当前文章…', (args) => {
            if (Object.keys(args).length) return { result: { error: '只可保存当前文章，此工具没有参数。' } };
            const desk = createDesk();
            const alreadySaved = desk.read().queue.some((item) => item.url.split('#')[0] === post.url);
            if (!alreadySaved && !desk.add([post])) return { result: { error: desk.error } };
            const detail = alreadySaved ? '已在待读清单中' : '已加入待读清单';
            return { result: { status: detail, deskUrl: '/desk/' }, detail, receipt: `这篇文章${detail}。可在[拾页](/desk/)查看。` };
        }));
    }

    // 8. 拾页待读筛选推荐
    if (showReadingResults && /拾页|待读|阅读清单|reading (?:list|queue)/i.test(query)
        && /推荐|读哪|看哪|读什么|看什么|下一篇|接着读|继续读|还有什么|有(?:哪|几)|看看|查看|what to read|next|recommend|show/i.test(query)) {
        const budget = parseMinutes(query);
        tools.push(tool('show_reading_queue', '按本轮给出的时间筛选拾页里的本机待读文章。由浏览器直接在对话中显示结果。', '正在查看拾页待读…', () => {
            const waiting = readDesk(undefined, true).queue.filter((item) => !item.completed);
            const items = waiting.filter((item) => budget === null || item.minutes <= budget).slice(0, 3);
            showReadingResults({ items, budget, hasWaiting: waiting.length > 0 });
            return { result: { displayed: true, deskUrl: '/desk/' }, detail: `本机显示 ${items.length} 篇`,
                receipt: '已在这条对话中显示拾页的筛选结果。' };
        }));
    }

    // Keep within free API max 7 extra tools (+ search_site = 8)
    return tools.slice(0, 7);
}
