(() => {
    function formatReference(referenceType, fields) {
        const field = key => String(fields[key] ?? '').trim();
        let reference = '';
        switch (referenceType) {
            case 'monograph':
                reference = `${field('monograph-author')}.${field('monograph-title')}[M]. ${field('monograph-place')}：${field('monograph-publisher')}，${field('monograph-year')}${field('monograph-pages') ? `：${field('monograph-pages')}` : ''}.`;
                break;
            case 'anthology':
                reference = `${field('anthology-author')}.${field('anthology-title')}[C]. ${field('anthology-place')}：${field('anthology-publisher')}，${field('anthology-year')}${field('anthology-pages') ? `：${field('anthology-pages')}` : ''}.`;
                break;
            case 'newspaper':
                reference = `${field('newspaper-author')}.${field('newspaper-title')}[N]. ${field('newspaper-name')}，${field('newspaper-date')}(${field('newspaper-edition')}).`;
                break;
            case 'journal':
                reference = `${field('journal-author')}.${field('journal-title')}[J]. ${field('journal-name')}，${field('journal-year')}，${field('journal-volume')}(${field('journal-issue')})${field('journal-pages') ? `：${field('journal-pages')}` : ''}.`;
                break;
            case 'thesis':
                reference = `${field('thesis-author')}.${field('thesis-title')}[D]. ${field('thesis-place')}：${field('thesis-publisher')}，${field('thesis-year')}${field('thesis-pages') ? `：${field('thesis-pages')}` : ''}.`;
                break;
            case 'report':
                reference = `${field('report-author')}.${field('report-title')}[R]. ${field('report-place')}：${field('report-publisher')}，${field('report-year')}${field('report-pages') ? `：${field('report-pages')}` : ''}.`;
                break;
            case 'standard':
                reference = `${field('standard-number')},${field('standard-name')}[S].`;
                break;
            case 'patent':
                reference = `${field('patent-owner')}.${field('patent-title')}[P]. ${field('patent-country')}专利:${field('patent-number')},${field('patent-date').replace(/-/g, '.')}.`;
                break;
            case 'regulation':
                reference = `${field('regulation-issuer')}.${field('regulation-name')}[Z].${field('regulation-date')}`;
                break;
            case 'translation':
                reference = `${field('translation-author')}.${field('translation-title')}[M].${field('translation-translator')}，译.${field('translation-place')}：${field('translation-publisher')}，${field('translation-year')}${field('translation-pages') ? `：${field('translation-pages')}` : ''}.`;
                break;
            case 'electronic':
                reference = `${field('electronic-author')}.${field('electronic-title')}[EB/OL].${field('electronic-url')},${field('electronic-date')}.`;
                break;
        }
        return reference;
    }

    const get = id => document.getElementById(id);
    const storageKey = 'quark:references:v1';
    const type = get('ref-type');
    const forms = [...document.querySelectorAll('[data-ref-kind]')];
    const numbering = get('unordered-mode');
    const status = get('ref-library-status');
    const confirmAction = window.QuarkDialog.bindConfirmation(get('ref-confirm'));
    let references = [];
    let editing = null;
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        if (Array.isArray(saved?.references)) {
            references = saved.references.filter(row => typeof row?.id === 'string' && typeof row.fields === 'object' &&
                row.fields && [...type.options].some(option => option.value === row.type));
        }
        numbering.checked = saved?.unordered === true;
    } catch {}

    function persist() {
        try { localStorage.setItem(storageKey, JSON.stringify({ references, unordered: numbering.checked })); }
        catch { status.textContent = '本机存储不可用，建议下载本次清单。'; }
    }

    function selectType() {
        const active = get(type.value + '-form');
        forms.forEach(form => { form.hidden = form !== active; });
        return active;
    }

    function endEdit() {
        editing = null;
        get('ref-editor-title').textContent = '添加文献';
        get('ref-cancel').hidden = true;
        type.disabled = false;
        forms.forEach(form => { form.querySelector('.generate-btn').textContent = '加入文献清单'; });
    }

    async function editRow(row, opener) {
        if (editing === row.id) { selectType().querySelector('input').focus(); return; }
        if (editing) {
            const accepted = await confirmAction({
                title: '放弃未保存的修改？',
                message: '切换到另一条文献会丢弃当前表单中的修改。',
                confirmLabel: '切换文献',
                cancelLabel: '继续编辑',
                danger: true,
            }, opener);
            if (!accepted) return;
            selectType().reset();
        }
        editing = row.id;
        type.value = row.type;
        const form = selectType();
        form.querySelectorAll('input').forEach(input => { input.value = row.fields[input.id] || ''; });
        type.disabled = true;
        get('ref-editor-title').textContent = '编辑文献';
        get('ref-cancel').hidden = false;
        get('ref-editor-status').textContent = '';
        form.querySelector('.generate-btn').textContent = '保存修改';
        form.querySelector('input').focus();
    }

    function button(label, accessible, activate) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'studio-quiet';
        element.textContent = label;
        element.setAttribute('aria-label', accessible);
        element.addEventListener('click', activate);
        return element;
    }

    function move(index, offset) {
        const [row] = references.splice(index, 1);
        references.splice(index + offset, 0, row);
        status.textContent = '条目已移至第 ' + (index + offset + 1) + ' 项';
        persist();
        render(row.id, offset < 0 ? 1 : 2);
    }

    function render(focusId, focusButton) {
        const output = get('reference-output');
        output.replaceChildren();
        references.forEach((row, index) => {
            const line = document.createElement('li');
            const text = document.createElement('p');
            text.textContent = (numbering.checked ? '' : '[' + (index + 1) + '] ') + formatReference(row.type, row.fields);
            const actions = document.createElement('div');
            actions.className = 'studio-actions';
            const entry = '第 ' + (index + 1) + ' 条文献';
            const edit = button('编辑', '编辑' + entry, event => void editRow(row, event.currentTarget));
            const up = button('↑', '上移' + entry, () => move(index, -1));
            const down = button('↓', '下移' + entry, () => move(index, 1));
            up.disabled = index === 0;
            down.disabled = index === references.length - 1;
            const remove = button('删除', '删除' + entry, () => {
                if (editing === row.id) { selectType().reset(); endEdit(); }
                references.splice(index, 1);
                status.textContent = '已删除' + entry;
                persist();
                render(references[Math.min(index, references.length - 1)]?.id, 3);
                if (!references.length) type.focus();
            });
            actions.append(edit, up, down, remove);
            line.append(text, actions);
            output.append(line);
            if (row.id === focusId) {
                const target = actions.children[focusButton];
                (target.disabled ? edit : target).focus();
            }
        });
        get('ref-count').textContent = references.length + ' 条';
        get('ref-empty').hidden = references.length > 0;
        ['ref-copy', 'ref-export', 'clear-all'].forEach(id => { get(id).disabled = !references.length; });
    }

    const formatList = (markdown = false) => references.map((row, i) => {
        const text = formatReference(row.type, row.fields);
        if (markdown) {
            const escaped = text.replace(/[\\&<>*_~\[\]\x60]/g, character =>
                ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] || '\\' + character);
            return (numbering.checked ? '- ' : (i + 1) + '. ') + escaped;
        }
        return (numbering.checked ? '' : '[' + (i + 1) + '] ') + text;
    }).join(markdown ? '\n' : '\n\n');

    forms.forEach(form => form.addEventListener('submit', event => {
        event.preventDefault();
        const fields = Object.fromEntries([...form.querySelectorAll('input')].map(input => [input.id, input.value.trim()]));
        const missing = [...form.querySelectorAll('[required]')].find(input => !fields[input.id]);
        if (missing) {
            get('ref-editor-status').textContent = '请填写' + missing.labels[0].textContent.replace(/\s*\*$/, '') + '。';
            missing.focus();
            return;
        }
        const row = { id: editing ?? crypto.randomUUID(), type: form.dataset.refKind, fields };
        const index = references.findIndex(reference => reference.id === row.id);
        if (index === -1) references.push(row);
        else references[index] = row;
        get('ref-editor-status').textContent = index === -1 ? '已加入清单' : '修改已保存';
        status.textContent = '';
        form.reset();
        endEdit();
        persist();
        render();
        form.querySelector('input').focus();
    }));
    type.addEventListener('change', () => { selectType(); get('ref-editor-status').textContent = ''; });
    numbering.addEventListener('change', () => { persist(); render(); });
    get('ref-cancel').addEventListener('click', () => {
        selectType().reset();
        endEdit();
        type.focus();
    });
    get('ref-sample').addEventListener('click', async event => {
        const fields = [...get('monograph-form').querySelectorAll('input')];
        if (fields.some(input => input.value.trim()) && !await confirmAction({
            title: '用示例替换表单？',
            message: '当前表单中的内容将被示例文献覆盖。',
            confirmLabel: '填入示例',
            cancelLabel: '保留表单',
        }, event.currentTarget)) return;
        const example = ['张三', '示例书名', '北京', '示例出版社', '2024', '12–15'];
        fields.forEach((input, index) => { input.value = example[index]; });
        fields[0].focus();
    });
    get('ref-copy').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(formatList());
            status.textContent = '已复制 ' + references.length + ' 条文献';
        } catch { status.textContent = '无法访问剪贴板，可使用下载。'; }
    });
    get('ref-export').addEventListener('click', () => {
        const format = get('ref-format').value;
        const url = URL.createObjectURL(new Blob([formatList(format === 'md') + '\n'], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = '参考文献.' + format;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    get('clear-all').addEventListener('click', async event => {
        if (!await confirmAction({
            title: '清空文献清单？',
            message: `此浏览器中保存的 ${references.length} 条文献将被删除。`,
            confirmLabel: '清空清单',
            cancelLabel: '保留清单',
            danger: true,
        }, event.currentTarget)) return;
        references = [];
        selectType().reset();
        endEdit();
        status.textContent = '清单已清空';
        persist();
        render();
        type.focus();
    });
    selectType();
    render();
})();
