// @ts-check

/**
 * @typedef {{ip: string, province: string, city: string, district: string, latitude: number, longitude: number, distance: number | string}} VisitorInfo
 */

/** @type {HomeInteractiveConfig} */
const interactiveHome = window.__HOME_PRELOADED__ || {};

/**
 * Initialize skeleton loading for images with data-skeleton-img attribute.
 * Shows a shimmer placeholder until the image fully loads.
 * @param {ParentNode} [root=document]
 */
function initSkeletonImages(root) {
    root = root || document;
    root.querySelectorAll('img[data-skeleton-img]').forEach(function (img) {
        if (!(img instanceof HTMLImageElement)) return;
        if (img.dataset.skeletonInit === 'true') return;
        img.dataset.skeletonInit = 'true';

        var parent = img.parentElement;
        if (!parent) return;

        parent.classList.add('img-skeleton-wrap');

        if (img.complete && img.naturalWidth > 0) {
            parent.classList.add('is-loaded');
            return;
        }

        img.addEventListener('load', function () {
            parent.classList.add('is-loaded');
        }, { once: true });

        img.addEventListener('error', function () {
            parent.classList.add('is-loaded');
        }, { once: true });
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    const mainContent = document.querySelector('.main-content');
    if (mainContent instanceof HTMLElement) {
        mainContent.style.opacity = '1';
    }

    // Initialize skeleton loading for images
    initSkeletonImages();

    // 先加载市级俏皮话数据
    if (document.getElementById('welcome-info')) await loadCityBanterData();

    updateTime();
    updateGreeting();

    if (document.getElementById('welcome-info')) {
        getVisitorInfo(); // 此时cityBanterData应该已经加载完成
    }

    if (document.getElementById('hours')) setInterval(updateTime, 1000);
    if (document.getElementById('greeting')) setInterval(updateGreeting, 60000);

    initFooterStats();
});

// 新增PV/UV存储功能
function storeStatistics() {
    const pvElement = document.getElementById('busuanzi_value_site_pv');
    const uvElement = document.getElementById('busuanzi_value_site_uv');

    if (!pvElement || !uvElement) return;

    const today = new Date();
    // 格式化为 YYYY-MM-DD（本地时区）
    const dateKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    localStorage.setItem(dateKey, JSON.stringify({
        pv: parseInt(pvElement.innerText),
        uv: parseInt(uvElement.innerText),
        timestamp: today.getTime()
    }));
}

// 监听不蒜子数据变化 - 添加存在性检查
const pvElement = document.getElementById('busuanzi_value_site_pv');
if (pvElement) {
    new MutationObserver(() => {
        const pvElement = document.getElementById('busuanzi_value_site_pv');
        const uvElement = document.getElementById('busuanzi_value_site_uv');
        if (pvElement && uvElement &&
            pvElement.innerText && uvElement.innerText) {
            storeStatistics();
        }
    }).observe(pvElement, {
        childList: true,
        subtree: true
    });
}

document.addEventListener('DOMContentLoaded', function () {
    const typewriterElement = document.getElementById('typewriter');
    if (!typewriterElement) return;

    initTypewriter();

    function initTypewriter() {
        const phrases = interactiveHome.phrases?.length ? interactiveHome.phrases : ['欢迎访问奇夸克 ~'];
        const safeTypewriterElement = /** @type {HTMLElement} */ (typewriterElement);
        let phraseIndex = 0;
        let charIndex = 0;
        let isDeleting = false;
        let isWaiting = false;

        function typeWriter() {
            const currentPhrase = phrases[phraseIndex];
            const nextCharIndex = isDeleting
                ? Math.max(charIndex - 1, 0)
                : Math.min(charIndex, currentPhrase.length);
            const displayText = currentPhrase.substring(0, nextCharIndex);

            safeTypewriterElement.textContent = displayText || '\u00a0';

            if (isDeleting) {
                charIndex = nextCharIndex;
                if (charIndex <= 0) {
                    isDeleting = false;
                    phraseIndex = (phraseIndex + 1) % phrases.length;
                    setTimeout(typeWriter, 500);
                } else {
                    setTimeout(typeWriter, 50);
                }
            } else if (isWaiting) {
                if (charIndex < currentPhrase.length) {
                    charIndex++;
                    setTimeout(typeWriter, 100);
                } else {
                    isWaiting = false;
                    isDeleting = true;
                    setTimeout(typeWriter, 1500);
                }
            } else {
                charIndex++;
                if (charIndex >= currentPhrase.length) {
                    isWaiting = true;
                    setTimeout(typeWriter, 100);
                } else {
                    setTimeout(typeWriter, 100 + Math.random() * 50);
                }
            }
        }

        // 初始化光标样式
        const style = document.createElement('style');
        style.innerHTML = `
            #typewriter::after {
                content: "|";
                animation: blink 0.7s infinite;
                position: relative;
                left: -0.1em;
            }
            @keyframes blink { 0%,100% {opacity:1;} 50% {opacity:0;} }
        `;
        document.head.appendChild(style);

        setTimeout(typeWriter, 1000);
    }
});

// 更新时间 - 添加存在性检查
function updateTime() {
    const now = new Date();

    const hoursElement = document.getElementById('hours');
    const minutesElement = document.getElementById('minutes');
    const secondsElement = document.getElementById('seconds');
    const dateElement = document.getElementById('date');

    if (hoursElement) hoursElement.textContent = now.getHours().toString().padStart(2, '0');
    if (minutesElement) minutesElement.textContent = now.getMinutes().toString().padStart(2, '0');
    if (secondsElement) secondsElement.textContent = now.getSeconds().toString().padStart(2, '0');
    if (dateElement) {
        dateElement.textContent = now.toLocaleDateString('zh-CN', {
            weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
        });
    }
}

// 更新问候语 - 添加存在性检查
function updateGreeting() {
    const greetingElement = document.getElementById('greeting');
    const tipElement = document.getElementById('tip');

    if (!greetingElement || !tipElement) return;

    const hour = new Date().getHours();
    let greeting = '';

    if (hour < 6) greeting = '凌晨好~';
    else if (hour < 9) greeting = '早上好~';
    else if (hour < 12) greeting = '上午好~';
    else if (hour < 14) greeting = '中午好~';
    else if (hour < 18) greeting = '下午好~';
    else greeting = '晚上好~';

    const displayName = getGreetingName();
    greetingElement.textContent = displayName ? greeting.replace('~', `，${displayName}~`) : greeting;
    tipElement.textContent = getRandomTip();
}

function getGreetingName() {
    if (window.CommentShared && typeof window.CommentShared.getLoginProfile === 'function') {
        const profile = window.CommentShared.getLoginProfile();
        if (profile && profile.nickname) return profile.nickname;
        if (profile && profile.login) return profile.login;
    }
    const nickname = localStorage.getItem('nickname');
    if (nickname && nickname.trim()) return nickname.trim();
    return '';
}

// 随机提示语 - 添加存在性检查
function getRandomTip() {
    const tips = interactiveHome.tips;
    if (!tips || tips.length === 0) return '欢迎访问奇夸克 ~';
    return tips[Math.floor(Math.random() * tips.length)];
}

function setTextSafe(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

function initFooterStats() {
    const start = new Date('2025-01-31T00:00:00+08:00');
    const now = new Date();
    const days = Math.max(0, Math.floor((now.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1);
    setTextSafe('footer-running-days', String(days));

    void loadFooterUserCount();
    void loadOpenSourceCount();
    void loadTodayCommitCount();
}

async function loadFooterUserCount() {
    const el = document.getElementById('footer-user-total');
    if (!el) return;
    try {
        const response = await fetch('__API_BASE__/api/db?path=user_activity&view=count');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { data: count } = await response.json();
        if (!Number.isSafeInteger(count)) throw new Error('Invalid user count');
        el.textContent = String(count);
    } catch (error) {
        console.warn('加载注册用户失败:', error);
        el.textContent = '--';
    }
}

async function loadOpenSourceCount() {
    const el = document.getElementById('footer-project-total');
    if (!el) return;
    const excluded = new Set(['lsqkk.github.io', 'lsqkk', 'image', 'quarkdoc', 'academic-homepage']);
    try {
        const resp = await fetch('https://api.github.com/users/lsqkk/repos?per_page=100', {
            headers: { Accept: 'application/vnd.github+json' }
        });
        if (!resp.ok) throw new Error(`GitHub API ${resp.status}`);
        const repos = await resp.json();
        if (!Array.isArray(repos)) {
            el.textContent = '0';
            return;
        }
        const count = repos.filter((repo) => repo && !excluded.has(repo.name)).length;
        el.textContent = String(count);
    } catch (error) {
        console.warn('加载开源项目失败:', error);
        el.textContent = '--';
    }
}

function formatCstDate(date) {
    const cst = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    const y = cst.getUTCFullYear();
    const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cst.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getCstDayRange() {
    const now = new Date();
    const localDateStr = formatCstDate(now);
    const [year, month, day] = localDateStr.split('-').map((part) => Number(part));
    const startUtc = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) - 8 * 60 * 60 * 1000);
    const endUtc = new Date(Date.UTC(year, month - 1, day, 23, 59, 59) - 8 * 60 * 60 * 1000);
    return { startUtc, endUtc, localDateStr };
}

async function loadTodayCommitCount() {
    const el = document.getElementById('footer-commit-total');
    if (!el) return;
    const { startUtc, endUtc, localDateStr } = getCstDayRange();
    const since = startUtc.toISOString();
    const until = endUtc.toISOString();

    try {
        const allCommits = [];
        for (let page = 1; page <= 5; page += 1) {
            const url = `https://api.github.com/repos/lsqkk/lsqkk.github.io/commits?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}&per_page=100&page=${page}`;
            const resp = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
            if (!resp.ok) throw new Error(`GitHub API ${resp.status}`);
            const commits = await resp.json();
            if (!Array.isArray(commits) || commits.length === 0) break;
            allCommits.push(...commits);
            if (commits.length < 100) break;
        }
        if (allCommits.length === 0) {
            el.textContent = '0';
            return;
        }
        const count = allCommits.filter((item) => {
            const dateText = item?.commit?.committer?.date || item?.commit?.author?.date;
            if (!dateText) return false;
            const dt = new Date(dateText);
            return formatCstDate(dt) === localDateStr;
        }).length;
        el.textContent = String(count);
    } catch (error) {
        console.warn('加载今日 commit 失败:', error);
        el.textContent = '--';
    }
}

// 计算距离
/**
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number}
 */
function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; // 地球半径(km)
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
}

// 修改省份俏皮话为市级优先，省级备用
/**
 * @param {string} province
 * @param {string} city
 * @returns {string}
 */
function getBanter(province, city) {

    // 首先尝试加载并匹配市级俏皮话
    if (window.cityBanterData) {

        // 先尝试匹配完整的城市名（如"徐州市"）
        if (city && window.cityBanterData[city]) {
            return window.cityBanterData[city];
        }

        // 如果城市名包含"市"字，尝试去除"市"字匹配（如"徐州"）
        if (city && city.endsWith('市')) {
            const cityWithoutSuffix = city.slice(0, -1);
            if (window.cityBanterData[cityWithoutSuffix]) {
                return window.cityBanterData[cityWithoutSuffix];
            }
        }

    }

    // 如果没有市级俏皮话，回退到省级俏皮话（使用现有逻辑）
    return getProvinceBanterFallback(province);
}

// 保留原有的省级俏皮话作为后备（当JSON未加载或加载失败时使用）
/**
 * @param {string} province
 * @returns {string}
 */
function getProvinceBanterFallback(province) {
    // 创建一个映射，将不包含后缀的省份名称映射到完整的省份名称
    /** @type {Record<string, string>} */
    const provinceMapping = {
        '北京': '北京市',
        '上海': '上海市',
        '广东': '广东省',
        '四川': '四川省',
        '重庆': '重庆市',
        '陕西': '陕西省',
        '山西': '山西省',
        '内蒙古': '内蒙古自治区',
        '新疆': '新疆维吾尔自治区',
        '西藏': '西藏自治区',
        '云南': '云南省',
        '贵州': '贵州省',
        '广西': '广西壮族自治区',
        '海南': '海南省',
        '福建': '福建省',
        '浙江': '浙江省',
        '江苏': '江苏省',
        '山东': '山东省',
        '河南': '河南省',
        '河北': '河北省',
        '天津': '天津市',
        '辽宁': '辽宁省',
        '吉林': '吉林省',
        '黑龙江': '黑龙江省',
        '江西': '江西省',
        '安徽': '安徽省',
        '湖北': '湖北省',
        '湖南': '湖南省',
        '甘肃': '甘肃省',
        '宁夏': '宁夏回族自治区',
        '青海': '青海省',
        '台湾': '台湾省',
        '香港': '香港',
        '澳门': '澳门'
    };

    /** @type {Record<string, string>} */
    const banterMap = {
        '北京市': '来碗豆汁儿配焦圈？',
        '上海市': '侬好呀！要尝尝小笼包伐？',
        '广东省': '饮茶先啦！',
        '四川省': '火锅整起？微辣还是中辣？',
        '重庆市': '重庆火锅，巴适得板！',
        '陕西省': '来碗羊肉泡馍？',
        '山西省': '老陈醋管够！',
        '内蒙古自治区': '草原骑马去不？',
        '新疆维吾尔自治区': '羊肉串来十串？',
        '西藏自治区': '布达拉宫约起？',
        '云南省': '过桥米线整一碗？',
        '贵州省': '茅台还是老干妈？',
        '广西壮族自治区': '桂林山水甲天下！',
        '海南省': '椰子管饱！',
        '福建省': '喝茶话仙啦！',
        '浙江省': '龙井茶来一杯？',
        '江苏省': '盐水鸭来一份？',
        '山东省': '煎饼卷大葱整起？',
        '河南省': '烩面来一碗？',
        '河北省': '驴肉火烧走起？',
        '天津市': '煎饼果子来一套？',
        '辽宁省': '整点锅包肉？',
        '吉林省': '东北酸菜管够！',
        '黑龙江省': '冰雪大世界走起？',
        '江西省': '瓦罐汤来一盅？',
        '安徽省': '黄山烧饼来几个？',
        '湖北省': '热干面过早？',
        '湖南省': '辣椒炒肉走起？',
        '甘肃省': '兰州拉面来一碗？',
        '宁夏回族自治区': '枸杞泡起来？',
        '青海省': '青海湖约起？',
        '台湾省': '珍珠奶茶来一杯？',
        '香港': '饮茶食点心啦！',
        '澳门': '葡式蛋挞来一打？'
    };

    // 将输入的省份名称转换为完整的省份名称
    const fullProvinceName = provinceMapping[province] || province;

    return banterMap[fullProvinceName] || '欢迎来玩！';
}

function loadCityBanterData() {
    return fetch('/json/city-banter.json')
        .then(response => response.json())
        .then(data => {
            /** @type {Record<string, string>} */
            const cityBanterData = data;
            window.cityBanterData = cityBanterData;

            // 数据加载成功后，重新显示欢迎信息（如果已经显示过）
            if (window.visitorInfoDisplayed) {
                showVisitorInfo(/** @type {VisitorInfo} */(window.cachedVisitorInfo));
            }
        })
        .catch(error => {
            window.cityBanterData = null;
        });
}

/**
 * @param {VisitorInfo} info
 */
function showVisitorInfo(info) {
    const welcomeInfoElement = document.getElementById('welcome-info');
    if (!welcomeInfoElement) return;

    const { ip, province, city, district, latitude, longitude, distance } = info;

    // 获取俏皮话（使用新函数，传入省份和城市）
    const banter = getBanter(province, city);

    // 显示位置信息
    let locationText = `${province} ${city}`;
    if (district) {
        locationText = `${province} ${city} ${district}`;
    }

    // 显示欢迎信息
    welcomeInfoElement.innerHTML = `
        欢迎来自 <span class="highlight">${locationText}</span> 的朋友<br>
        <span class="highlight">${banter}</span><br>
        ${distance !== "未知距离" ? `您当前距站主约 <span class="highlight">${distance}</span> 公里<br>` : ""}
        您的IP地址为: <span class="highlight">${ip}</span>
    `;

    // 标记已经显示过
    window.visitorInfoDisplayed = true;
}

// 修改getVisitorInfo函数
async function getVisitorInfo() {
    try {
        const ipResponse = await fetch('https://api.b52m.cn/api/IP/');
        const ipData = await ipResponse.json();

        if (ipData.code === 200) {
            const ip = ipData.data.ip;
            const ipPro = ipData.data.region_name || ipData.data.province_name_2;
            const ipCity = ipData.data.city_name || ipData.data.city_name_2;
            const district = ipData.data.district_name_3 || ipData.data.district_name || "";

            // 获取经纬度
            const latitude = ipData.data.latitude_2 || ipData.data.latitude_3 || 0;
            const longitude = ipData.data.longitude_2 || ipData.data.longitude_3 || 0;

            // 站主位置
            const bloggerLat = typeof interactiveHome.bloggerLat === 'number' ? interactiveHome.bloggerLat : 0;
            const bloggerLon = typeof interactiveHome.bloggerLon === 'number' ? interactiveHome.bloggerLon : 0;

            /** @type {number | string} */
            let distance = "未知距离";
            if (latitude && longitude) {
                distance = getDistance(
                    bloggerLat, bloggerLon,
                    latitude, longitude
                );
            }

            // 缓存访客信息
            window.cachedVisitorInfo = /** @type {VisitorInfo} */ ({
                ip,
                province: ipPro,
                city: ipCity,
                district,
                latitude,
                longitude,
                distance
            });

            // 如果市级数据已加载，立即显示
            if (window.cityBanterData) {
                showVisitorInfo(/** @type {VisitorInfo} */(window.cachedVisitorInfo));
            } else {
                // 否则先显示省级备用，等数据加载后再更新
                const fallbackBanter = getProvinceBanterFallback(ipPro);

                let locationText = `${ipPro} ${ipCity}`;
                if (district) {
                    locationText = `${ipPro} ${ipCity} ${district}`;
                }

                const welcomeInfoElement = document.getElementById('welcome-info');
                if (welcomeInfoElement) {
                    welcomeInfoElement.innerHTML = `
                        欢迎来自 <span class="highlight">${locationText}</span> 的朋友<br>
                        <span class="highlight">${fallbackBanter}</span><br>
                        ${distance !== "未知距离" ? `您当前距站主约 <span class="highlight">${distance}</span> 公里<br>` : ""}
                        您的IP地址为: <span class="highlight">${ip}</span>
                    `;

                    // 标记为已显示
                    window.visitorInfoDisplayed = true;

                    // 设置一个检查，等数据加载后重新显示
                    const checkInterval = setInterval(() => {
                        if (window.cityBanterData && window.visitorInfoDisplayed) {
                            clearInterval(checkInterval);
                            showVisitorInfo(/** @type {VisitorInfo} */(window.cachedVisitorInfo));
                        }
                    }, 100);
                }
            }
        } else {
            throw new Error(`IP数据API返回错误: ${ipData.message}`);
        }
    } catch (error) {
        console.error('获取IP信息失败:', error);
        const welcomeInfoElement = document.getElementById('welcome-info');
        if (welcomeInfoElement) {
            welcomeInfoElement.textContent = '';
        }
    }
}

/** @param {ParentNode} root */
function enhanceDynamicMarkdown(root) {
    if (!window.marked || typeof window.marked.parse !== 'function') return;
    root.querySelectorAll('.dynamic-content[data-raw-md]').forEach((node) => {
        if (!(node instanceof HTMLElement)) return;
        if (node.dataset.mdEnhanced === 'true') return;
        const raw = node.dataset.rawMd || '';
        if (!raw.trim()) return;
        try {
            let parsed = raw;
            // 解析 QQ @提及: @{uin:12345,nick:某人,who:1} → Markdown 链接语法
            parsed = parsed.replace(/@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g, (_m, uin, nick) => {
                const safeNick = nick.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
                return `[@${safeNick}](https://user.qzone.qq.com/${uin})`;
            });
            if (window.QQEmotionParser) {
                const parser = new window.QQEmotionParser();
                parsed = parser.parse(parsed);
            }
            node.innerHTML = window.marked.parse(parsed, { breaks: true, gfm: true });
            node.dataset.mdEnhanced = 'true';
        } catch (error) {
            console.warn('动态 Markdown 增强失败:', error);
        }
    });
}

/** @param {ParentNode} container */
function applyDynamicClamp(container) {
    const nodes = container.querySelectorAll('.dynamic-content');
    nodes.forEach((node) => {
        if (!(node instanceof HTMLElement)) return;
        node.classList.remove('is-clamped');
        const lineHeight = parseFloat(getComputedStyle(node).lineHeight || '0');
        if (!lineHeight) return;
        const maxHeight = lineHeight * 6 + 1;
        if (node.scrollHeight > maxHeight) {
            node.classList.add('is-clamped');
        }
    });
}

function formatCompactNumber(value) {
    const count = Number(value) || 0;
    if (count >= 1000000) return `${(count / 1000000).toFixed(1)}M`;
    if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
    return String(count);
}

function formatDateText(dateText) {
    if (!dateText) return '--';
    const date = new Date(dateText);
    if (Number.isNaN(date.getTime())) return '--';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const ONLINE_WINDOW = 15 * 60 * 1000;
const ONLINE_PREVIEW_MAX = 4;

function getOnlineInitial(name) {
    const value = (name || '').trim();
    if (!value) return 'Q';
    return value.slice(0, 1).toUpperCase();
}

function getGuestName(uid) {
    const suffix = uid ? String(uid).slice(-4) : '0000';
    return `访客${suffix}`;
}

function getDisplayName(nickname, login, uid) {
    const nick = nickname && String(nickname).trim();
    if (nick && nick !== '访客') return nick;
    const lg = login && String(login).trim();
    if (lg) return lg;
    return getGuestName(uid);
}

function setOnlineCount(value) {
    const countEl = document.getElementById('online-preview-count');
    if (countEl) {
        countEl.textContent = String(value);
    }
}

async function loadOnlinePreview() {
    const container = document.getElementById('online-preview');
    if (!container) return;
    try {
        const response = await fetch('__API_BASE__/api/db?path=presence&view=online', { credentials: 'omit' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { data } = await response.json();
        const raw = data || {};
        const now = Date.now();
        const allItems = Object.values(raw)
            .filter((item) => item && item.lastSeen && now - item.lastSeen <= ONLINE_WINDOW)
            .map((item) => ({
                uid: item.uid || '',
                nickname: item.nickname || '',
                login: item.login || '',
                loginType: item.loginType || '',
                avatarUrl: item.avatarUrl || '',
                province: item.province || '',
                city: item.city || '',
                lastSeen: item.lastSeen || 0
            }))
            .sort((a, b) => b.lastSeen - a.lastSeen);
        const items = allItems.slice(0, ONLINE_PREVIEW_MAX);

        setOnlineCount(allItems.length);
        if (items.length === 0) {
            container.innerHTML = '<div class="index-announcement"><p class="index-announcement-text">暂无在线用户</p></div>';
            return;
        }

        container.innerHTML = `
            <div class="online-preview-grid">
                ${items.map((item) => {
        const name = getDisplayName(item.nickname, item.login, item.uid);
        const location = [item.province, item.city].filter(Boolean).join(' ');
        const avatar = item.avatarUrl
            ? `<img src="${item.avatarUrl}" alt="${name}" data-skeleton-img>`
            : `<span>${getOnlineInitial(name)}</span>`;
        // Registered users link to their space, guests link to /a/online
        const href = item.login
            ? (window.CommentShared && typeof window.CommentShared.getUserSpaceUrl === 'function'
                ? window.CommentShared.getUserSpaceUrl(item.login, item.loginType || '')
                : `/space?user=${encodeURIComponent(item.loginType === 'local' ? 'qb_' + item.login : 'gh_' + item.login)}`)
            : '/a/online';
        return `
                        <a class="online-preview-card" href="${href}">
                            <div class="online-preview-avatar">${avatar}</div>
                            <div>
                                <div class="online-preview-name">${name}</div>
                                <div class="online-preview-meta">${location || '在线'}</div>
                            </div>
                        </a>
                    `;
        }).join('')}
            </div>
        `;
        initSkeletonImages(container);
    } catch (error) {
        console.error('在线预览加载失败:', error);
        container.style.display = 'none';
    }
}

async function loadGithubRepoCard() {
    const container = document.getElementById('github-promo-card');
    if (!container) return;
    try {
        const response = await fetch('https://api.github.com/repos/lsqkk/lsqkk.github.io', {
            headers: { Accept: 'application/vnd.github+json' }
        });
        if (!response.ok) return;
        const repo = await response.json();
        container.querySelectorAll('[data-repo-stat]').forEach((stat) => {
            if (!(stat instanceof HTMLElement)) return;
            const value = repo[stat.dataset.repoStat];
            if (Number.isFinite(value)) stat.textContent = formatCompactNumber(value);
        });
        if (repo.pushed_at) {
            container.querySelector('[data-repo-updated]').textContent = '更新于 ' + formatDateText(repo.pushed_at);
        }
    } catch {
        // The pre-rendered repository link remains available offline.
    }
}

document.addEventListener('DOMContentLoaded', function () {
    // 动态加载内容 - 添加存在性检查
    const dynamicEntriesElement = document.getElementById('dynamic-entries');
    if (dynamicEntriesElement) {
        window.DynamicGallery?.hydrateStaticGalleries(dynamicEntriesElement);
        enhanceDynamicMarkdown(dynamicEntriesElement);
        applyDynamicClamp(dynamicEntriesElement);
    }

    if (document.getElementById('github-promo-card')) {
        loadGithubRepoCard();
    }

    if (document.getElementById('online-preview')) {
        loadOnlinePreview();
    }

    window.addEventListener('resize', () => {
        applyDynamicClamp(document.getElementById('dynamic-entries') || document);
    });
});

function initContactChips() {
    const container = document.getElementById('contact-chips');
    if (!container) return;
    const isTouch = window.matchMedia('(hover: none)').matches;
    if (!isTouch) return;

    container.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const chip = target.closest('.contact-chip');
        if (!(chip instanceof HTMLElement)) return;

        if (!chip.classList.contains('is-open')) {
            event.preventDefault();
            container.querySelectorAll('.contact-chip.is-open').forEach((el) => {
                if (el !== chip) el.classList.remove('is-open');
            });
            chip.classList.add('is-open');
        }
    });
}

document.addEventListener('DOMContentLoaded', initContactChips);

// ── Live ECS hydration: recent updates, latest notice, and site_config ──
function initLiveHomeHydration() {
    const apiBase = '__API_BASE__';
    if (!apiBase || !/^https?:\/\//i.test(apiBase)) return;

    const escapeText = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    // 1. Live recent updates sidebar
    const logList = document.querySelector('.index-log-list');
    if (logList) {
        fetch(`${apiBase}/api/updates`, { signal: AbortSignal.timeout(6000) })
            .then((r) => (r.ok ? r.json() : null))
            .then((payload) => {
                const sections = payload?.sections;
                if (!Array.isArray(sections) || !sections.length) return;
                const flat = [];
                for (const section of sections) {
                    if (!section?.date || !Array.isArray(section.entries)) continue;
                    for (const entry of section.entries) {
                        flat.push({ date: section.date, type: entry.type || '更新', detail: entry.description || '' });
                        if (flat.length >= 3) break;
                    }
                    if (flat.length >= 3) break;
                }
                if (!flat.length) return;
                logList.innerHTML = flat.map((item) => {
                    const tagCls = item.type === '修复'
                        ? 'fix'
                        : item.type === '优化'
                            ? 'optimize'
                            : item.type === '新增'
                                ? 'add'
                                : item.type === '更新'
                                    ? 'update'
                                    : 'default';
                    return `<a class="index-log-item" href="/blog/log">` +
                        `<span class="index-log-tag ${tagCls}">${escapeText(item.type)}</span>` +
                        `<span class="index-log-detail">${escapeText(item.detail)}</span>` +
                        `<span class="index-log-date">${escapeText(item.date)}</span>` +
                        `</a>`;
                }).join('');
            })
            .catch(() => { /* keep static build fallback */ });
    }

    // 2. Live latest notice label is managed by site-notices.mjs (single source of truth).
    //    Only hydrate here if site-notices.mjs has not mounted yet.
    const noticeLabel = document.querySelector('[data-quark-notice-label]');
    if (noticeLabel && !window.QuarkNotices?.__mounted) {
        fetch(`${apiBase}/api/db?path=site_notices`, { signal: AbortSignal.timeout(6000) })
            .then((r) => (r.ok ? r.json() : null))
            .then((payload) => {
                if (window.QuarkNotices?.__mounted) return;
                const map = payload?.data;
                if (!map || typeof map !== 'object') return;
                const items = Object.values(map)
                    .filter((item) => item && item.content)
                    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
                if (!items.length) return;
                const latest = items[0];
                noticeLabel.textContent = String(latest.title || latest.content).slice(0, 32);
            })
            .catch(() => {});
    }

    // 3. Live site_config (banner, mood, tagline)
    fetch(`${apiBase}/api/db?path=site_config`, { signal: AbortSignal.timeout(6000) })
        .then((r) => (r.ok ? r.json() : null))
        .then((payload) => {
            const cfg = payload?.data;
            if (!cfg || typeof cfg !== 'object') return;
            const bannerText = String(cfg.banner || '').trim();
            if (bannerText) {
                let dismissed = '';
                try { dismissed = localStorage.getItem('quark_dismissed_banner') || ''; } catch {}
                if (dismissed !== bannerText && !document.getElementById('quark-live-banner')) {
                    const bar = document.createElement('div');
                    bar.id = 'quark-live-banner';
                    bar.className = 'home-live-banner';
                    bar.setAttribute('role', 'status');
                    const textEl = document.createElement('span');
                    textEl.className = 'home-live-banner-text';
                    textEl.textContent = bannerText;
                    const closeBtn = document.createElement('button');
                    closeBtn.type = 'button';
                    closeBtn.className = 'home-live-banner-close';
                    closeBtn.setAttribute('aria-label', '关闭横幅');
                    closeBtn.textContent = '×';
                    closeBtn.addEventListener('click', () => {
                        try { localStorage.setItem('quark_dismissed_banner', bannerText); } catch {}
                        bar.remove();
                    });
                    bar.append(textEl, closeBtn);
                    const anchor = document.querySelector('.main-content, main, .index-container, .container');
                    if (anchor) anchor.prepend(bar);
                }
            }
            if (cfg.tagline && String(cfg.tagline).trim()) {
                const sub = document.querySelector('#welcome-text, .index-welcome-sub, .author-bio, .home-bio, .sidebar-bio');
                if (sub) sub.textContent = String(cfg.tagline).trim();
            }
            const moodText = String(cfg.mood || '').trim();
            if (moodText && !document.getElementById('quark-live-mood')) {
                const host = document.querySelector('.intro-combo-panel .intro-copy, .intro-combo-panel, .author-card, .sidebar-author, .profile-card');
                if (host) {
                    const line = document.createElement('p');
                    line.id = 'quark-live-mood';
                    line.className = 'home-live-mood';
                    const dot = document.createElement('span');
                    dot.className = 'home-live-mood-dot';
                    dot.setAttribute('aria-hidden', 'true');
                    const label = document.createElement('span');
                    label.className = 'home-live-mood-label';
                    label.textContent = '近况';
                    const val = document.createElement('span');
                    val.className = 'home-live-mood-text';
                    val.textContent = moodText;
                    line.append(dot, label, val);
                    host.append(line);
                }
            }
        })
        .catch(() => {});

    // 4) Live CMS dynamics (prepend entries published via /a/console or ECS Qzone sync)
    fetch(`${apiBase}/api/db?path=cms_dynamics`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((payload) => {
            const container = document.getElementById('dynamic-entries');
            const raw = payload?.data;
            if (!container || !raw || typeof raw !== 'object') return;
            const existingTexts = new Set(
                Array.from(container.querySelectorAll('.dynamic-entry, .dynamic-card, article, .entry'))
                    .map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60))
            );
            const items = Object.values(raw)
                .filter((x) => x && typeof x === 'object' && (x.content || x.title || (Array.isArray(x.images) && x.images.length)))
                .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
                .slice(0, 3);
            const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            const formatHomeMention = (s, fallback) => {
                const map = new Map();
                String(fallback || '').replace(/@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g, (_m, u, n) => {
                    if (!map.has(u)) map.set(u, n.trim());
                    return '';
                });
                return esc(String(s || ''))
                    .replace(/@\{uin:(\d+),nick:([^,}]+)(?:,who:\d+)?\}/g, (_m, u, n) =>
                        `<a class="dynamic-mention" href="https://user.qzone.qq.com/${encodeURIComponent(u)}" target="_blank" rel="noopener noreferrer"><span class="dynamic-mention-at">@</span>${n.trim()}</a>`)
                    .replace(/@\{uin:(\d+),nick:([^}]*?)(?:\.\.\.|…)?$/g, (_m, u, partial) => {
                        const full = map.get(u);
                        const label = full || `${String(partial || '').replace(/(?:\.\.\.|…)+$/, '').trim()}…`;
                        return label ? `<a class="dynamic-mention" href="https://user.qzone.qq.com/${encodeURIComponent(u)}" target="_blank" rel="noopener noreferrer"><span class="dynamic-mention-at">@</span>${label}</a>` : '';
                    });
            };
            const fresh = [];
            for (const item of items) {
                const body = String(item.content || '').trim();
                const title = String(item.title || '').trim();
                const sig = `${title} ${body}`.replace(/\s+/g, ' ').trim().slice(0, 60);
                if (body && Array.from(existingTexts).some((t) => t.includes(body.slice(0, 20)))) continue;
                if (title && Array.from(existingTexts).some((t) => t.includes(title.slice(0, 16)))) continue;
                if (!sig) continue;
                const liveHref = `/blog/dt/?id=${encodeURIComponent(item.id)}`;
                const imgs = Array.isArray(item.images)
                    ? item.images.slice(0, 4).map((u) => `<img src="${esc(u)}" alt="" loading="lazy" style="width:100%;max-height:180px;object-fit:cover;border-radius:8px;" />`).join('')
                    : '';
                fresh.push(`<article class="dynamic-entry dynamic-card" data-live-dynamic="${esc(item.id)}" data-dynamic-id="${esc(item.id)}" data-dynamic-link="${liveHref}" style="margin-bottom:12px;padding:12px;border-radius:8px;background:var(--surface);border:1px solid var(--line);">
                    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12px;color:var(--text-subtle);margin-bottom:4px;">
                        <strong style="color:var(--text-main);font-size:14px;"><a href="${liveHref}" style="color:inherit;text-decoration:none;">${formatHomeMention(title || '最新动态', body)}</a></strong>
                        <span>${esc(item.date || '')}</span>
                    </div>
                    ${body ? `<div class="dynamic-content" style="font-size:14px;line-height:1.6;white-space:pre-wrap;">${formatHomeMention(body, body)}</div>` : ''}
                    ${imgs ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:6px;margin-top:8px;">${imgs}</div>` : ''}
                </article>`);
            }
            if (fresh.length) {
                container.insertAdjacentHTML('afterbegin', fresh.join(''));
            }
        })
        .catch(() => {});
}

document.addEventListener('DOMContentLoaded', initLiveHomeHydration);
