// 随机转盘抽取器 - 主逻辑

// 默认转盘数据（将从JSON文件加载）
const DEFAULT_WHEELS = [
    {
        id: 'lunch',
        name: '午饭吃什么',
        description: '每天最纠结的问题',
        options: [
            { text: '米饭+炒菜', weight: 1.0, color: '#3498db' },
            { text: '面条', weight: 0.9, color: '#2ecc71' },
            { text: '饺子', weight: 0.8, color: '#e74c3c' },
            { text: '汉堡/快餐', weight: 0.7, color: '#f39c12' },
            { text: '沙拉轻食', weight: 0.6, color: '#9b59b6' },
            { text: '麻辣烫/火锅', weight: 0.9, color: '#1abc9c' },
            { text: '日料/韩餐', weight: 0.5, color: '#34495e' },
            { text: '随便', weight: 0.3, color: '#95a5a6' }
        ],
        drawCount: 1,
        drawMode: 'without-replacement',
        createdAt: new Date().toISOString()
    },
    {
        id: 'dinner',
        name: '晚饭吃什么',
        description: '晚餐选择',
        options: [
            { text: '家常菜', weight: 1.0, color: '#3498db' },
            { text: '外卖', weight: 0.8, color: '#2ecc71' },
            { text: '出去吃', weight: 0.7, color: '#e74c3c' },
            { text: '简单吃点', weight: 0.9, color: '#f39c12' },
            { text: '不吃', weight: 0.2, color: '#9b59b6' }
        ],
        drawCount: 1,
        drawMode: 'without-replacement',
        createdAt: new Date().toISOString()
    },
    {
        id: 'weekend',
        name: '周末做什么',
        description: '周末活动选择',
        options: [
            { text: '宅在家里', weight: 1.0, color: '#3498db' },
            { text: '看电影', weight: 0.9, color: '#2ecc71' },
            { text: '运动健身', weight: 0.7, color: '#e74c3c' },
            { text: '逛街购物', weight: 0.6, color: '#f39c12' },
            { text: '学习充电', weight: 0.8, color: '#9b59b6' },
            { text: '朋友聚会', weight: 0.9, color: '#1abc9c' }
        ],
        drawCount: 1,
        drawMode: 'without-replacement',
        createdAt: new Date().toISOString()
    }
];

// 应用状态
const state = {
    wheels: [],
    currentWheel: null,
    editingOption: null,
    results: [],
    lastSaved: null,
    isSpinning: false,
    displayOptions: null
};

// DOM元素
const elements = {
    // 转盘相关
    wheelCanvas: document.getElementById('wheel-canvas'),
    currentWheelTitle: document.getElementById('current-wheel-title'),
    spinBtn: document.getElementById('spin-btn'),
    resetBtn: document.getElementById('reset-btn'),
    optionCount: document.getElementById('option-count'),
    drawMode: document.getElementById('draw-mode'),

    // 结果相关
    resultsList: document.getElementById('results-list'),
    clearResults: document.getElementById('clear-results'),
    exportResults: document.getElementById('export-results'),

    // 转盘管理
    wheelList: document.getElementById('wheel-list'),
    createWheel: document.getElementById('create-wheel'),
    wheelName: document.getElementById('wheel-name'),
    drawCount: document.getElementById('draw-count'),
    reserveCount: document.getElementById('reserve-count'),
    drawModeSelect: document.getElementById('draw-mode-select'),

    // 选项管理
    optionsList: document.getElementById('options-list'),
    addOption: document.getElementById('add-option'),
    normalizeWeights: document.getElementById('normalize-weights'),
    equalWeights: document.getElementById('equal-weights'),
    clearOptions: document.getElementById('clear-options'),

    // 数据管理
    saveWheel: document.getElementById('save-wheel'),
    deleteWheel: document.getElementById('delete-wheel'),
    importJson: document.getElementById('import-json'),
    exportJson: document.getElementById('export-json'),
    lastSaved: document.getElementById('last-saved'),

    // 模态框
    optionModal: document.getElementById('option-modal'),
    wheelModal: document.getElementById('wheel-modal'),
    optionText: document.getElementById('option-text'),
    optionWeight: document.getElementById('option-weight'),
    optionColor: document.getElementById('option-color'),
    saveOption: document.getElementById('save-option'),
    cancelOption: document.getElementById('cancel-option'),
    newWheelName: document.getElementById('new-wheel-name'),
    newWheelDescription: document.getElementById('new-wheel-description'),
    presetOptions: document.getElementById('preset-options'),
    saveWheelModal: document.getElementById('save-wheel-modal'),
    cancelWheel: document.getElementById('cancel-wheel'),
    modalWheelTitle: document.getElementById('modal-wheel-title')
};

const openOptionDialog = window.QuarkDialog.bind(elements.optionModal);
const openWheelDialog = window.QuarkDialog.bind(elements.wheelModal);
const confirmAction = window.QuarkDialog.bindConfirmation(document.getElementById('wheel-confirm'));
const drawAnnouncement = document.getElementById('draw-announcement');

// 工具函数
const utils = {
    // 生成唯一ID
    generateId: () => {
        return Date.now().toString(36) + Math.random().toString(36).substr(2);
    },

    prepareWheel: (wheel) => {
        wheel.options.forEach(option => { option.id ??= utils.generateId(); });
        wheel.usedIds ??= [];
        if (!Number.isInteger(wheel.reserveCount) || wheel.reserveCount < 0 || wheel.reserveCount > 20) wheel.reserveCount = 0;
        return wheel;
    },

    pool: (wheel) => wheel.drawMode === 'with-replacement'
        ? [...wheel.options]
        : wheel.options.filter(option => !wheel.usedIds.includes(option.id)),

    // 格式化日期
    formatDate: (date) => {
        return new Date(date).toLocaleString('zh-CN', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    },

    // 计算权重总和
    calculateTotalWeight: (options) => {
        return options.reduce((sum, option) => sum + option.weight, 0);
    },

    // 根据权重随机选择
    weightedRandom: (options) => {
        const totalWeight = utils.calculateTotalWeight(options);
        let random = Math.random() * totalWeight;

        for (const option of options) {
            random -= option.weight;
            if (random <= 0) {
                return option;
            }
        }

        return options[options.length - 1];
    },

    // 归一化权重（使总和为1）
    normalizeWeights: (options) => {
        const totalWeight = utils.calculateTotalWeight(options);
        if (totalWeight === 0) return options;

        return options.map(option => ({
            ...option,
            weight: option.weight / totalWeight
        }));
    },

    // 设置平均权重
    setEqualWeights: (options) => {
        const weight = 1 / options.length;
        return options.map(option => ({
            ...option,
            weight: weight
        }));
    },

    // 导出为JSON文件
    exportToJson: (data, filename) => {
        const jsonStr = JSON.stringify(data, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = filename || '/assets/pages/tool/random-wheel/wheel-data.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    },

    // 从文件导入JSON
    importFromJson: (file) => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = JSON.parse(e.target.result);
                    resolve(data);
                } catch (error) {
                    reject(new Error('无效的JSON文件'));
                }
            };
            reader.onerror = () => reject(new Error('读取文件失败'));
            reader.readAsText(file);
        });
    }
};

// 转盘绘制函数
const wheelRenderer = {
    ctx: null,
    rotation: 0,

    init: function () {
        this.ctx = elements.wheelCanvas.getContext('2d');
        this.resizeCanvas();
        new ResizeObserver(() => this.resizeCanvas()).observe(elements.wheelCanvas.parentElement);
        window.addEventListener('quark-preferences-updated', () => this.resizeCanvas());
        matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.resizeCanvas());
    },

    resizeCanvas: function () {
        const container = elements.wheelCanvas.parentElement;
        const size = Math.max(24, Math.round(container.clientWidth * window.devicePixelRatio));

        elements.wheelCanvas.width = size;
        elements.wheelCanvas.height = size;

        if (state.currentWheel) {
            this.drawWheel(state.displayOptions ?? utils.pool(state.currentWheel));
        }
    },

    drawWheel: function (options) {
        if (!options || options.length === 0) {
            this.drawEmptyWheel();
            return;
        }

        const ctx = this.ctx;
        const width = elements.wheelCanvas.width;
        const height = elements.wheelCanvas.height;
        const centerX = width / 2;
        const centerY = height / 2;
        const radius = Math.min(width, height) * 0.48;

        // 清空画布
        ctx.clearRect(0, 0, width, height);

        // 绘制转盘背景
        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(this.rotation);

        const style = getComputedStyle(document.body);
        const surface = style.getPropertyValue('--surface').trim();
        const ink = style.getPropertyValue('--text-main').trim();
        const ring = style.getPropertyValue('--surface-soft').trim();
        const line = style.getPropertyValue('--line-strong').trim();
        const totalWeight = utils.calculateTotalWeight(options);
        let startAngle = 0;

        // 绘制每个扇形
        options.forEach(option => {
            const angle = (option.weight / totalWeight) * 2 * Math.PI;

            // 绘制扇形
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, radius, startAngle, startAngle + angle);
            ctx.closePath();

            // 填充颜色
            const color = /^#[0-9a-f]{6}$/i.test(option.color) ? option.color : '#829bc3';
            ctx.fillStyle = surface;
            ctx.fill();
            ctx.globalAlpha = .34;
            ctx.fillStyle = color;
            ctx.fill();

            // 绘制边框
            ctx.globalAlpha = 1;
            ctx.strokeStyle = surface;
            ctx.lineWidth = Math.max(1, width * .004);
            ctx.stroke();

            if (angle > .115) {
                const midpoint = startAngle + angle / 2;
                const direction = Math.cos(midpoint + this.rotation) < 0 ? -1 : 1;
                ctx.save();
                ctx.rotate(midpoint);
                ctx.translate(radius * .89, 0);
                if (direction < 0) ctx.rotate(Math.PI);
                ctx.textAlign = direction < 0 ? 'left' : 'right';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = ink;
                ctx.font = '650 ' + Math.max(10, width * .033) + 'px system-ui,sans-serif';
                const letters = Array.from(option.text);
                const text = letters.length > 10 ? letters.slice(0, 9).join('') + '…' : option.text;
                ctx.fillText(text, 0, 0, radius * .64);
                ctx.restore();
            }

            startAngle += angle;
        });

        // 绘制中心圆
        ctx.beginPath();
        ctx.arc(0, 0, radius * 0.105, 0, 2 * Math.PI);
        ctx.fillStyle = ring;
        ctx.fill();
        ctx.strokeStyle = line;
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.restore();
    },

    drawEmptyWheel: function () {
        const ctx = this.ctx;
        const width = elements.wheelCanvas.width;
        const height = elements.wheelCanvas.height;
        const centerX = width / 2;
        const centerY = height / 2;
        const radius = Math.min(width, height) * 0.48;

        // 清空画布
        ctx.clearRect(0, 0, width, height);

        // 绘制空转盘
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
        const style = getComputedStyle(document.body);
        ctx.fillStyle = style.getPropertyValue('--surface-soft').trim();
        ctx.fill();
        ctx.strokeStyle = style.getPropertyValue('--line').trim();
        ctx.lineWidth = 2;
        ctx.stroke();

        // 绘制提示文字
        ctx.fillStyle = style.getPropertyValue('--text-subtle').trim();
        ctx.font = Math.max(14, width * .04) + 'px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText('请添加选项', centerX, centerY - 10);

    },

    spin(options, winner, duration) {
        const turn = 2 * Math.PI;
        const before = utils.calculateTotalWeight(options.slice(0, options.indexOf(winner)));
        const midpoint = turn * (before + winner.weight / 2) / utils.calculateTotalWeight(options);
        const start = this.rotation;
        const offset = ((-Math.PI / 2 - midpoint - start) % turn + turn) % turn;
        const distance = 4 * turn + offset;
        const startTime = performance.now();
        state.displayOptions = options;

        return new Promise(resolve => {
            const animate = now => {
                const progress = duration ? Math.min((now - startTime) / duration, 1) : 1;
                this.rotation = (start + distance * (1 - (1 - progress) ** 3)) % turn;
                this.drawWheel(options);
                if (progress < 1) requestAnimationFrame(animate);
                else resolve();
            };
            requestAnimationFrame(animate);
        });
    }

};

// 数据管理
const dataManager = {
    // 从本地存储加载数据
    loadFromStorage: function () {
        try {
            const savedWheels = localStorage.getItem('randomWheelData');
            if (savedWheels) {
                const parsed = JSON.parse(savedWheels);
                state.wheels = parsed.wheels || [];
                state.currentWheel = state.wheels.find(w => w.id === parsed.currentWheel?.id) ?? state.wheels[0];
                state.results = parsed.results || [];
                state.lastSaved = parsed.lastSaved;

                // 更新最后保存时间显示
                if (state.lastSaved) {
                    elements.lastSaved.textContent = `上次保存: ${utils.formatDate(state.lastSaved)}`;
                }

                return true;
            }
        } catch (error) {
            console.error('加载本地存储数据失败:', error);
        }

        return false;
    },

    // 保存到本地存储
    saveToStorage: function () {
        try {
            const data = {
                wheels: state.wheels,
                currentWheel: state.currentWheel,
                results: state.results,
                lastSaved: new Date().toISOString()
            };

            localStorage.setItem('randomWheelData', JSON.stringify(data));
            state.lastSaved = data.lastSaved;
            elements.lastSaved.textContent = `上次保存: ${utils.formatDate(state.lastSaved)}`;

            return true;
        } catch (error) {
            console.error('保存到本地存储失败:', error);
            return false;
        }
    },

    // 加载默认转盘
    loadDefaultWheels: async function () {
        try {
            // 尝试从JSON文件加载
            const response = await fetch('/assets/pages/tool/random-wheel/data/default-wheels.json');
            if (response.ok) {
                const defaultWheels = await response.json();
                return defaultWheels;
            }
        } catch (error) {
            console.log('使用内置默认转盘数据');
        }

        return DEFAULT_WHEELS;
    },

    // 初始化数据
    initializeData: async function () {
        // 首先尝试加载本地存储数据
        const hasSavedData = this.loadFromStorage();

        // 如果没有保存的数据，加载默认转盘
        if (!hasSavedData || state.wheels.length === 0) {
            const defaultWheels = await this.loadDefaultWheels();
            state.wheels = defaultWheels.map(wheel => ({
                ...wheel,
                id: wheel.id || utils.generateId()
            }));

            // 设置第一个转盘为当前转盘
            if (state.wheels.length > 0) {
                state.currentWheel = state.wheels[0];
            }

            // 保存默认数据
            this.saveToStorage();
        }

        // 更新UI
        uiManager.updateWheelList();
        if (state.currentWheel) {
            uiManager.setCurrentWheel(state.currentWheel);
        }
    }
};

// UI管理
const uiManager = {
    // 更新转盘列表
    updateWheelList: function () {
        elements.wheelList.innerHTML = '';

        state.wheels.forEach(wheel => {
            const isActive = state.currentWheel && state.currentWheel.id === wheel.id;

            const wheelItem = document.createElement('div');
            wheelItem.className = `wheel-item ${isActive ? 'active' : ''}`;
            wheelItem.dataset.id = wheel.id;

            wheelItem.innerHTML = `
                <button type="button" class="wheel-info">
                    <span class="wheel-name"></span>
                    <span class="wheel-description"></span>
                </button>
                <div class="wheel-meta">
                    <span class="wheel-options-count">${wheel.options.length}项</span>
                    <div class="item-actions">
                        <button class="item-action-btn edit-wheel" title="编辑">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button class="item-action-btn delete-wheel" title="删除">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </div>
            `;

            wheelItem.querySelector('.wheel-name').textContent = wheel.name;
            wheelItem.querySelector('.wheel-description').textContent = wheel.description || '';

            const select = wheelItem.querySelector('.wheel-info');
            select.setAttribute('aria-pressed', String(Boolean(isActive)));
            select.addEventListener('click', () => {
                this.setCurrentWheel(wheel);
                elements.wheelList.querySelector('.wheel-item.active .wheel-info')?.focus({ preventScroll: true });
            });

            // 编辑转盘
            wheelItem.querySelector('.edit-wheel').addEventListener('click', (e) => {
                e.stopPropagation();
                this.showCreateWheelModal(wheel);
            });

            // 删除转盘
            wheelItem.querySelector('.delete-wheel').addEventListener('click', (e) => {
                e.stopPropagation();
                void this.deleteWheel(wheel.id, e.currentTarget);
            });

            elements.wheelList.appendChild(wheelItem);
        });
    },

    // 设置当前转盘
    setCurrentWheel: function (wheel) {
        if (state.isSpinning) return;
        state.currentWheel = utils.prepareWheel(wheel);
        delete drawAnnouncement.parentElement.dataset.state;
        drawAnnouncement.textContent = wheel.roster
            ? wheel.roster.seats.map(seat => seat.original.text).join('、') : '等待抽取';

        // 更新标题
        elements.currentWheelTitle.textContent = wheel.name;
        elements.wheelName.value = wheel.name;
        elements.drawCount.value = wheel.drawCount;
        elements.drawModeSelect.value = wheel.drawMode;
        elements.drawMode.textContent = wheel.drawMode === 'with-replacement' ? '放回' : '不放回';
        this.refreshPool();
        this.renderRoster();

        // 更新转盘列表的高亮
        document.querySelectorAll('.wheel-item').forEach(item => {
            item.classList.remove('active');
            if (item.dataset.id === wheel.id) {
                item.classList.add('active');
            }
        });

        // 保存状态
        dataManager.saveToStorage();
    },

    // 更新选项列表
    updateOptionsList: function () {
        if (!state.currentWheel) {
            elements.optionsList.innerHTML = '<p class="empty-message">请先选择或创建转盘</p>';
            return;
        }

        elements.optionsList.innerHTML = '';
        const wheel = state.currentWheel;
        const available = utils.pool(wheel);
        const active = new Set(available.map(option => option.id));
        const total = utils.calculateTotalWeight(available);
        const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });

        state.currentWheel.options.forEach((option, index) => {
            const optionItem = document.createElement('div');
            optionItem.className = 'option-item';
            optionItem.dataset.index = index;

            optionItem.innerHTML = `
                <span class="option-color"></span>
                <div class="option-name"></div>
                <div class="option-weight"></div>
                <div class="item-actions">
                    <button class="item-action-btn edit-option" title="编辑">
                        <i class="fas fa-edit"></i>
                    </button>
                    <button class="item-action-btn delete-option" title="删除">
                        <i class="fas fa-trash"></i>
                    </button>
                </div>
            `;

            const used = !active.has(option.id);
            optionItem.classList.toggle('drawn-option', used);
            optionItem.querySelector('.option-color').style.backgroundColor = option.color;
            optionItem.querySelector('.option-name').textContent = option.text;
            const odds = optionItem.querySelector('.option-weight');
            const ratio = total ? option.weight / total : 0;
            odds.textContent = used ? '已抽出' : wheel.roster ? '—' : ratio < .0001 ? '<0.01%' : percent.format(ratio);
            odds.title = '权重 ' + Number(option.weight.toPrecision(3));

            // 编辑选项
            optionItem.querySelector('.edit-option').addEventListener('click', () => {
                this.showEditOptionModal(index);
            });

            // 删除选项
            optionItem.querySelector('.delete-option').addEventListener('click', event => {
                void this.deleteOption(index, event.currentTarget);
            });

            elements.optionsList.appendChild(optionItem);
        });

        // 如果没有选项，显示提示
        if (state.currentWheel.options.length === 0) {
            elements.optionsList.innerHTML = '<p class="empty-message">暂无选项，点击"添加选项"按钮添加</p>';
        }
    },

    // 更新结果列表
    updateResultsList: function () {
        elements.resultsList.innerHTML = '';

        if (state.results.length === 0) {
            elements.resultsList.innerHTML = '<p class="empty-results">暂无抽取结果</p>';
            return;
        }

        // 显示最近20条结果
        const recentResults = state.results.slice(-20).reverse();

        recentResults.forEach((result, index) => {
            const resultItem = document.createElement('div');
            resultItem.className = 'result-item';

            resultItem.innerHTML = `
                <div class="result-content">
                    <span class="result-index">${state.results.length - index}.</span>
                    <span class="result-text"></span>
                    <small class="result-time">${utils.formatDate(result.timestamp)}</small>
                </div>
                <div class="result-actions">
                    <button class="item-action-btn delete-result" title="删除此结果" data-index="${state.results.length - 1 - index}">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            `;

            resultItem.querySelector('.result-text').textContent = result.option.text;
            resultItem.querySelector('.result-text').title = result.wheelName;
            // 删除单条结果
            resultItem.querySelector('.delete-result').addEventListener('click', (e) => {
                const resultIndex = parseInt(e.target.closest('.delete-result').dataset.index);
                this.deleteResult(resultIndex);
            });

            elements.resultsList.appendChild(resultItem);
        });
    },


    // 删除单条结果
    deleteResult: function (index) {
        if (index >= 0 && index < state.results.length) {
            state.results.splice(index, 1);
            this.updateResultsList();
            dataManager.saveToStorage();
        }
    },

    // 清空结果
    async clearResults(opener) {
        if (!state.results.length || state.isSpinning) return;
        if (!await confirmAction({
            title: '清空抽取记录？',
            message: `此浏览器中的 ${state.results.length} 条抽取记录将被删除。`,
            confirmLabel: '清空记录',
            danger: true,
        }, opener)) return;
        state.results = [];
        this.updateResultsList();
        dataManager.saveToStorage();
    },

    // 显示编辑选项模态框
    showEditOptionModal: function (index = null) {
        state.editingOption = index;

        if (index !== null && state.currentWheel) {
            // 编辑现有选项
            const option = state.currentWheel.options[index];
            elements.optionText.value = option.text;
            elements.optionWeight.value = option.weight;
            elements.optionColor.value = option.color;
        } else {
            // 添加新选项
            elements.optionText.value = '';
            elements.optionWeight.value = 1;

            // 随机颜色
            const colors = ['#3498db', '#2ecc71', '#e74c3c', '#f39c12', '#9b59b6', '#1abc9c', '#34495e', '#95a5a6'];
            elements.optionColor.value = colors[Math.floor(Math.random() * colors.length)];
        }

        document.getElementById('option-dialog-title').textContent = index === null ? '添加选项' : '编辑选项';
        openOptionDialog();
        elements.optionText.focus();
    },

    // 保存选项
    saveOption: function () {
        const text = elements.optionText.value.trim();
        const weight = parseFloat(elements.optionWeight.value);
        const color = elements.optionColor.value;

        if (!text) {
            void window.QuarkDialog.alert('请输入选项名称');
            return;
        }

        if (!Number.isFinite(weight) || weight <= 0 || weight > 1e9) {
            void window.QuarkDialog.alert('请输入有效的权重值（大于0）');
            return;
        }

        const option = { id: state.currentWheel.options[state.editingOption]?.id ?? utils.generateId(), text, weight, color };

        if (state.editingOption !== null) {
            // 更新现有选项
            state.currentWheel.options[state.editingOption] = option;
        } else {
            // 添加新选项
            state.currentWheel.options.push(option);
        }

        // 更新UI
        this.refreshPool();

        // 保存数据
        dataManager.saveToStorage();

        // 关闭模态框
        this.hideOptionModal();
    },

    // 隐藏选项模态框
    hideOptionModal: function () {
        elements.optionModal.close();
    },

    // 删除选项
    async deleteOption(index, opener) {
        const wheel = state.currentWheel;
        const option = wheel?.options[index];
        if (!option || state.isSpinning) return;
        const accepted = await confirmAction({
            title: '删除选项？',
            message: `“${option.text}”将从当前签池移除。`,
            confirmLabel: '删除选项',
            danger: true,
        }, opener);
        if (!accepted || state.currentWheel !== wheel || wheel.options[index] !== option) return;
        wheel.options.splice(index, 1);
        wheel.usedIds = wheel.usedIds.filter(id => id !== option.id);
        this.refreshPool();
        dataManager.saveToStorage();
        const remaining = elements.optionsList.querySelectorAll('.delete-option');
        (remaining[Math.min(index, remaining.length - 1)] ?? elements.addOption).focus();
    },

    // 显示创建/编辑转盘模态框
    showCreateWheelModal: function (wheel = null) {
        if (wheel) {
            // 编辑现有转盘
            elements.modalWheelTitle.textContent = '编辑转盘';
            elements.newWheelName.value = wheel.name;
            elements.newWheelDescription.value = wheel.description || '';
            elements.saveWheelModal.textContent = '保存';
            elements.modalWheelTitle.dataset.id = wheel.id;
        } else {
            // 创建新转盘
            elements.modalWheelTitle.textContent = '新建转盘';
            elements.newWheelName.value = '';
            elements.newWheelDescription.value = '';
            elements.presetOptions.value = '';
            elements.saveWheelModal.textContent = '创建';
            delete elements.modalWheelTitle.dataset.id;
        }

        elements.presetOptions.hidden = Boolean(wheel);
        elements.presetOptions.labels[0].hidden = Boolean(wheel);
        openWheelDialog();
        elements.newWheelName.focus();
    },

    // 保存转盘
    saveWheelModal: function () {
        const name = elements.newWheelName.value.trim();
        const description = elements.newWheelDescription.value.trim();
        const preset = elements.presetOptions.value;

        if (!name) {
            void window.QuarkDialog.alert('请输入转盘名称');
            return;
        }

        let newWheel;
        const existingId = elements.modalWheelTitle.dataset.id;

        if (existingId) {
            // 更新现有转盘
            const existingWheel = state.wheels.find(w => w.id === existingId);
            if (existingWheel) {
                existingWheel.name = name;
                existingWheel.description = description;
                newWheel = existingWheel;
            }
        } else {
            // 创建新转盘
            newWheel = {
                id: utils.generateId(),
                name,
                description,
                options: [],
                drawCount: 1,
                drawMode: 'without-replacement',
                createdAt: new Date().toISOString()
            };

            // 如果选择了预设，添加预设选项
            if (preset) {
                this.addPresetOptions(newWheel, preset);
            }

            state.wheels.push(newWheel);
        }

        // 更新UI
        this.updateWheelList();

        // 如果是新转盘或当前没有转盘，设置为当前转盘
        if (!existingId || !state.currentWheel) {
            this.setCurrentWheel(newWheel);
        } else if (existingId === state.currentWheel.id) {
            // 如果编辑的是当前转盘，更新显示
            this.setCurrentWheel(newWheel);
        }

        // 保存数据
        dataManager.saveToStorage();

        // 关闭模态框
        this.hideWheelModal();
    },

    // 添加预设选项
    addPresetOptions: function (wheel, preset) {
        const presets = {
            lunch: [
                { text: '米饭+炒菜', weight: 1.0, color: '#3498db' },
                { text: '面条', weight: 0.9, color: '#2ecc71' },
                { text: '饺子', weight: 0.8, color: '#e74c3c' },
                { text: '汉堡/快餐', weight: 0.7, color: '#f39c12' }
            ],
            dinner: [
                { text: '家常菜', weight: 1.0, color: '#3498db' },
                { text: '外卖', weight: 0.8, color: '#2ecc71' },
                { text: '出去吃', weight: 0.7, color: '#e74c3c' },
                { text: '简单吃点', weight: 0.9, color: '#f39c12' }
            ],
            games: [
                { text: '动作游戏', weight: 1.0, color: '#3498db' },
                { text: '角色扮演', weight: 0.9, color: '#2ecc71' },
                { text: '策略游戏', weight: 0.8, color: '#e74c3c' },
                { text: '体育游戏', weight: 0.7, color: '#f39c12' },
                { text: '休闲游戏', weight: 0.9, color: '#9b59b6' }
            ],
            movies: [
                { text: '科幻片', weight: 1.0, color: '#3498db' },
                { text: '喜剧片', weight: 0.9, color: '#2ecc71' },
                { text: '动作片', weight: 0.8, color: '#e74c3c' },
                { text: '爱情片', weight: 0.7, color: '#f39c12' },
                { text: '恐怖片', weight: 0.5, color: '#9b59b6' }
            ]
        };

        if (presets[preset]) {
            wheel.options = [...presets[preset]];
        }
    },

    // 隐藏转盘模态框
    hideWheelModal: function () {
        elements.wheelModal.close();
    },

    // 删除转盘
    async deleteWheel(wheelId, opener) {
        const wheel = state.wheels.find(item => item.id === wheelId);
        if (!wheel || state.isSpinning) return;
        if (state.wheels.length <= 1) {
            await window.QuarkDialog.alert('至少需要保留一个转盘', opener);
            return;
        }

        const accepted = await confirmAction({
            title: '删除转盘？',
            message: `“${wheel.name}”及其签池将永久删除。`,
            confirmLabel: '删除转盘',
            danger: true,
        }, opener);
        const index = state.wheels.indexOf(wheel);
        if (!accepted || index < 0 || state.wheels.length <= 1) return;
        state.wheels.splice(index, 1);
        if (state.currentWheel === wheel) this.setCurrentWheel(state.wheels[Math.max(0, index - 1)]);
        else this.updateWheelList();
        dataManager.saveToStorage();
        if (!opener.isConnected) elements.wheelList.querySelector('.wheel-item.active .wheel-info')?.focus();
    },

    // 执行抽取
    refreshPool() {
        const wheel = state.currentWheel;
        state.displayOptions = null;
        wheelRenderer.rotation = 0;
        const available = utils.pool(wheel);
        wheelRenderer.drawWheel(available);
        elements.optionCount.textContent = available.length + ' / ' + wheel.options.length;
        elements.spinBtn.disabled = !available.length || Boolean(wheel.roster);
        this.updateOptionsList();
        this.updateWheelList();
    },

    async performDraw() {
        const wheel = state.currentWheel;
        if (!wheel || state.isSpinning || wheel.roster) return;
        const reserveInput = elements.reserveCount;
        if (!elements.drawCount.reportValidity() || !reserveInput.reportValidity()) return;
        const drawCount = Number(elements.drawCount.value);
        const withoutReplacement = elements.drawModeSelect.value === 'without-replacement';
        const reserveCount = withoutReplacement ? Number(reserveInput.value) : 0;
        const available = utils.pool(wheel);
        const message = drawAnnouncement;

        if (!available.length || (withoutReplacement && drawCount + reserveCount > available.length)) {
            message.textContent = '仅余 ' + available.length + ' 签，请减少正选或候补人数。';
            return;
        }

        state.isSpinning = true;
        drawAnnouncement.parentElement.dataset.state = 'drawing';
        elements.spinBtn.disabled = true;
        const editor = document.querySelector('.right-panel');
        editor.inert = true;
        elements.resetBtn.disabled = true;
        const reducedMotion = document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches;
        const primary = [];
        for (let i = 0; i < drawCount; i++) {
            message.textContent = '正在抽取第 ' + (i + 1) + ' / ' + drawCount + ' 签';
            const winner = utils.weightedRandom(available);
            await wheelRenderer.spin([...available], winner, reducedMotion ? 0 : i === 0 ? 2100 : 850);
            primary.push({ ...winner });
            if (withoutReplacement) available.splice(available.indexOf(winner), 1);
        }

        const reserve = [];
        for (let i = 0; i < reserveCount; i++) {
            const winner = utils.weightedRandom(available);
            reserve.push({ ...winner });
            available.splice(available.indexOf(winner), 1);
        }
        if (withoutReplacement) wheel.usedIds.push(...primary.concat(reserve).map(option => option.id));
        if (reserve.length) {
            wheel.roster = { seats: primary.map(option => ({ original: option, current: option })), reserve, withdrawals: [] };
        }
        const timestamp = new Date().toISOString();
        state.results.push(...primary.map(option => ({ option, wheelId: wheel.id, wheelName: wheel.name, timestamp })));
        state.isSpinning = false;
        editor.inert = false;
        elements.resetBtn.disabled = false;
        elements.spinBtn.disabled = !available.length || Boolean(wheel.roster);
        elements.optionCount.textContent = available.length + ' / ' + wheel.options.length;
        message.textContent = primary.map(option => option.text).join('、');
        drawAnnouncement.parentElement.dataset.state = 'revealed';
        this.updateOptionsList();
        this.updateResultsList();
        this.renderRoster();
        dataManager.saveToStorage();
    },

    renderRoster() {
        const roster = state.currentWheel.roster;
        document.getElementById('copy-roster').textContent = '复制名册';
        const panel = document.getElementById('roster-panel');
        const reserveInput = elements.reserveCount;
        reserveInput.disabled = Boolean(roster) || elements.drawModeSelect.value === 'with-replacement';
        reserveInput.value = reserveInput.disabled ? 0 : state.currentWheel.reserveCount;
        panel.hidden = !roster;
        if (!roster) return;
        const list = document.getElementById('roster-seats');
        list.replaceChildren();
        roster.seats.forEach((seat, index) => {
            const row = document.createElement('li');
            const label = document.createElement('span');
            label.textContent = seat.current.text;
            const button = document.createElement('button');
            button.className = 'btn-secondary btn-small';
            button.textContent = '缺席 · 递补';
            button.disabled = !roster.reserve.length;
            button.addEventListener('click', async () => {
                const next = roster.reserve[0];
                if (!next) return;
                const accepted = await confirmAction({
                    title: '确认递补？',
                    message: `第 ${index + 1} 席由“${next.text}”递补“${seat.current.text}”。`,
                    confirmLabel: '确认递补',
                }, button);
                if (!accepted || state.currentWheel.roster !== roster || roster.reserve[0] !== next) return;
                roster.reserve.shift();
                roster.withdrawals.push({ seat: index + 1, from: seat.current.text, to: next.text, timestamp: new Date().toISOString() });
                seat.current = next;
                dataManager.saveToStorage();
                this.renderRoster();
                const replacement = list.children[index]?.querySelector('button:not(:disabled)');
                (replacement ?? document.getElementById('copy-roster')).focus();
            });
            row.append(label, button);
            list.append(row);
        });
        document.getElementById('roster-reserve').textContent = roster.reserve.length
            ? '候补顺序 · ' + roster.reserve.map(option => option.text).join(' → ') : '候补已用完';
        document.getElementById('roster-log').textContent = roster.withdrawals
            .map(entry => '第 ' + entry.seat + ' 席 · ' + entry.from + ' → ' + entry.to).join('\n');
    },

    async resetWheel() {
        const wheel = state.currentWheel;
        if (!wheel || state.isSpinning) return;
        if (wheel.roster) {
            const accepted = await confirmAction({
                title: '结束本轮抽取？',
                message: '递补名册将被清除。你可以先导出结果留档。',
                confirmLabel: '结束本轮',
                cancelLabel: '保留名册',
                danger: true,
            }, elements.resetBtn);
            if (!accepted || state.currentWheel !== wheel) return;
        }
        wheel.usedIds = [];
        delete wheel.roster;
        drawAnnouncement.textContent = '等待抽取';
        delete drawAnnouncement.parentElement.dataset.state;
        this.refreshPool();
        this.renderRoster();
        dataManager.saveToStorage();
    },


    // 归一化权重
    normalizeWeights: function () {
        if (!state.currentWheel || state.currentWheel.options.length === 0) {
            return;
        }

        state.currentWheel.options = utils.normalizeWeights(state.currentWheel.options);
        this.refreshPool();
        dataManager.saveToStorage();
    },

    // 设置平均权重
    setEqualWeights: function () {
        if (!state.currentWheel || state.currentWheel.options.length === 0) {
            return;
        }

        state.currentWheel.options = utils.setEqualWeights(state.currentWheel.options);
        this.refreshPool();
        dataManager.saveToStorage();
    },

    // 清空选项
    async clearOptions() {
        const wheel = state.currentWheel;
        if (!wheel?.options.length || state.isSpinning) return;
        const accepted = await confirmAction({
            title: '清空签池？',
            message: `“${wheel.name}”中的 ${wheel.options.length} 个选项将被删除。`,
            confirmLabel: '清空签池',
            danger: true,
        }, elements.clearOptions);
        if (!accepted || state.currentWheel !== wheel) return;
        wheel.options = [];
        wheel.usedIds = [];
        this.refreshPool();
        dataManager.saveToStorage();
    },

    // 导出结果
    exportResults: function () {
        if (!state.results.length && !state.wheels.some(wheel => wheel.roster)) {
            void window.QuarkDialog.alert('没有可导出的结果');
            return;
        }

        const data = {
            exportDate: new Date().toISOString(),
            wheel: state.currentWheel ? {
                name: state.currentWheel.name,
                id: state.currentWheel.id
            } : null,
            results: state.results,
            rosters: state.wheels.filter(wheel => wheel.roster).map(({ id, name, roster }) => ({ id, name, ...roster }))
        };

        const filename = `随机转盘结果_${new Date().toISOString().slice(0, 10)}.json`;
        utils.exportToJson(data, filename);
    },

    // 导出JSON
    exportWheelsJson: function () {
        if (state.wheels.length === 0) {
            void window.QuarkDialog.alert('没有可导出的转盘数据');
            return;
        }

        const data = {
            exportDate: new Date().toISOString(),
            wheels: state.wheels.map(({ id, name, description, drawCount, drawMode, options }) => ({ id, name, description, drawCount, drawMode, options }))
        };

        const filename = `转盘数据_${new Date().toISOString().slice(0, 10)}.json`;
        utils.exportToJson(data, filename);
    },

    // 导入JSON
    importWheelsJson: function () {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';

        input.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            try {
                const importedData = await utils.importFromJson(file);

                if (state.isSpinning) return;
                if (!Array.isArray(importedData.wheels) || !importedData.wheels.length ||
                    importedData.wheels.some(wheel => typeof wheel?.name !== 'string' || !Array.isArray(wheel.options) ||
                        wheel.options.some(option => typeof option?.text !== 'string' ||
                            !Number.isFinite(option.weight) || option.weight <= 0 || option.weight > 1e9))) {
                    throw new Error('无效的转盘数据格式');
                }

                const accepted = await confirmAction({
                    title: '导入并替换转盘？',
                    message: `将导入 ${importedData.wheels.length} 个转盘，并覆盖本机的转盘和抽取记录。`,
                    confirmLabel: '导入并替换',
                    danger: true,
                }, elements.importJson);
                if (!accepted || state.isSpinning) return;
                state.wheels = importedData.wheels.map(wheel => ({
                    ...wheel,
                    options: wheel.options.map(option => ({ ...option, id: utils.generateId() })),
                    id: utils.generateId(),
                    drawCount: Math.min(10, Math.max(1, Math.trunc(Number(wheel.drawCount)) || 1)),
                    drawMode: wheel.drawMode === 'with-replacement' ? 'with-replacement' : 'without-replacement',
                    usedIds: [],
                    roster: undefined
                }));
                state.results = [];
                this.setCurrentWheel(state.wheels[0]);
                this.updateResultsList();
                dataManager.saveToStorage();
                elements.lastSaved.textContent = `已导入 ${state.wheels.length} 个转盘`;
            } catch (error) {
                elements.lastSaved.textContent = `导入失败：${error.message}`;
            }
        };

        input.click();
    },

    // 保存转盘更改
    saveWheelChanges: function () {
        if (!state.currentWheel) return;

        // 更新当前转盘属性
        state.currentWheel.name = elements.wheelName.value;
        state.currentWheel.drawCount = parseInt(elements.drawCount.value) || 1;
        state.currentWheel.drawMode = elements.drawModeSelect.value;

        // 更新显示
        elements.currentWheelTitle.textContent = state.currentWheel.name;
        elements.drawMode.textContent = state.currentWheel.drawMode === 'with-replacement' ? '放回' : '不放回';

        // 更新转盘列表
        this.updateWheelList();

        // 保存数据
        dataManager.saveToStorage();

        document.getElementById('last-saved').textContent = '转盘设置已保存';
    }
};

// 事件绑定
function setupEventListeners() {
    // 开始抽取
    elements.spinBtn.addEventListener('click', () => uiManager.performDraw());

    // 重置转盘
    elements.resetBtn.addEventListener('click', () => uiManager.resetWheel());

    document.getElementById('append-options').addEventListener('click', () => {
        const input = document.getElementById('bulk-options');
        const names = input.value.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
        const colors = ['#137e71', '#8746af', '#c24c62', '#2b68b0', '#a85d24', '#476b3e'];
        state.currentWheel.options.push(...names.slice(0, 1000).map((text, index) => ({
            id: utils.generateId(), text, weight: 1, color: colors[index % colors.length]
        })));
        input.value = names.slice(1000).join('\n');
        uiManager.refreshPool();
        dataManager.saveToStorage();
    });

    document.getElementById('copy-roster').addEventListener('click', async event => {
        const button = event.currentTarget;
        const { seats, reserve } = state.currentWheel.roster;
        try {
            await navigator.clipboard.writeText([
                state.currentWheel.name,
                ...seats.map((seat, index) => (index + 1) + '. ' + seat.current.text),
                '候补 · ' + (reserve.map(option => option.text).join(' → ') || '无')
            ].join('\n'));
            button.textContent = '已复制';
        } catch {
            button.textContent = '复制失败，可导出结果';
        }
    });

    // 清空结果
    elements.clearResults.addEventListener('click', () => void uiManager.clearResults(elements.clearResults));

    // 导出结果
    elements.exportResults.addEventListener('click', () => uiManager.exportResults());

    // 创建新转盘
    elements.createWheel.addEventListener('click', () => uiManager.showCreateWheelModal());

    // 添加选项
    elements.addOption.addEventListener('click', () => uiManager.showEditOptionModal());

    // 归一化权重
    elements.normalizeWeights.addEventListener('click', () => uiManager.normalizeWeights());

    // 设置平均权重
    elements.equalWeights.addEventListener('click', () => uiManager.setEqualWeights());

    // 清空选项
    elements.clearOptions.addEventListener('click', () => uiManager.clearOptions());

    // 保存转盘更改
    elements.saveWheel.addEventListener('click', () => uiManager.saveWheelChanges());

    // 删除当前转盘
    elements.deleteWheel.addEventListener('click', () => {
        if (state.currentWheel) {
            void uiManager.deleteWheel(state.currentWheel.id, elements.deleteWheel);
        }
    });

    // 导入JSON
    elements.importJson.addEventListener('click', () => uiManager.importWheelsJson());

    // 导出JSON
    elements.exportJson.addEventListener('click', () => uiManager.exportWheelsJson());

    document.getElementById('option-form').addEventListener('submit', event => {
        event.preventDefault();
        uiManager.saveOption();
    });
    document.getElementById('wheel-form').addEventListener('submit', event => {
        event.preventDefault();
        uiManager.saveWheelModal();
    });
    elements.cancelOption.addEventListener('click', () => uiManager.hideOptionModal());
    elements.cancelWheel.addEventListener('click', () => uiManager.hideWheelModal());

    const present = document.getElementById('present-draw');
    function setPresentation(active) {
        document.body.toggleAttribute('data-draw-present', active);
        present.setAttribute('aria-pressed', String(active));
        present.textContent = active ? '退出现场模式' : '现场抽取模式';
        if (active) window.scrollTo(0, 0);
    }
    present.addEventListener('click', () => setPresentation(!document.body.hasAttribute('data-draw-present')));
    document.addEventListener('keydown', event => {
        if (!document.body.hasAttribute('data-draw-present') || event.defaultPrevented || event.repeat ||
            document.querySelector('dialog:modal')) return;
        if (event.key === 'Escape') {
            setPresentation(false);
            present.focus();
        }
        if (event.code === 'Space' && !event.target.closest?.('button, a, input, select, textarea, summary')) {
            event.preventDefault();
            elements.spinBtn.click();
        }
    });

    // 表单输入实时更新
    elements.wheelName.addEventListener('change', () => {
        if (state.currentWheel) {
            state.currentWheel.name = elements.wheelName.value;
            elements.currentWheelTitle.textContent = state.currentWheel.name;
            uiManager.updateWheelList();
            dataManager.saveToStorage();
        }
    });

    elements.drawCount.addEventListener('change', () => {
        if (state.currentWheel) {
            state.currentWheel.drawCount = parseInt(elements.drawCount.value) || 1;
            dataManager.saveToStorage();
        }
    });

    elements.reserveCount.addEventListener('change', () => {
        if (!state.currentWheel || !elements.reserveCount.checkValidity()) return;
        state.currentWheel.reserveCount = Number(elements.reserveCount.value);
        dataManager.saveToStorage();
    });

    elements.drawModeSelect.addEventListener('change', () => {
        if (state.currentWheel) {
            state.currentWheel.drawMode = elements.drawModeSelect.value;
            uiManager.refreshPool();
            uiManager.renderRoster();
            elements.drawMode.textContent = state.currentWheel.drawMode === 'with-replacement' ? '放回' : '不放回';
            dataManager.saveToStorage();
        }
    });


}

// 初始化应用
async function init() {
    // 初始化转盘渲染器
    wheelRenderer.init();

    // 初始化数据
    await dataManager.initializeData();

    // 设置事件监听器
    setupEventListeners();

    // 初始更新UI
    uiManager.updateResultsList();

    console.log('随机转盘抽取器已初始化');
}

// 页面加载完成后初始化
document.addEventListener('DOMContentLoaded', init);
