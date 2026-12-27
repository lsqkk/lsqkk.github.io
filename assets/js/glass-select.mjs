/**
 * glass-select.mjs
 * 轻量无依赖、全站渐进增强的浮层玻璃下拉菜单。
 * - 将普通 <select> 增强为触发按钮 + top-layer [popover] Listbox 菜单
 * - 同步底层 <select> value 并派发 input/change 事件，兼容既有表单与脚本
 * - 支持 data-native-select 显式豁免
 * - 完整键盘导航、视口边界自动翻转、点击外部关闭、MutationObserver 动态同步
 */

const ENHANCED_ATTR = 'data-glass-select-enhanced';
const SKIP_SELECTOR = '[data-native-select], .no-glass-select, [multiple], [data-glass-select-enhanced], [aria-hidden="true"]';
const SEARCH_THRESHOLD = 8;

let uid = 0;
let activeInstance = null;
const instances = new Map();

function canEnhance(select) {
    if (!(select instanceof HTMLSelectElement)) return false;
    if (select.matches(SKIP_SELECTOR)) return false;
    if (select.closest('[data-native-select]')) return false;
    if (select.size > 1) return false;
    // Skip selects already overlaid behind a custom trigger (e.g. nav language picker)
    if (select.closest('[data-language-picker]')?.querySelector('.language-trigger')) return false;
    const cs = getComputedStyle(select);
    if (cs.opacity === '0' || cs.pointerEvents === 'none' || cs.visibility === 'hidden') return false;
    return true;
}

function getSelectedLabel(select) {
    const opt = select.selectedOptions?.[0] || select.options[select.selectedIndex];
    return opt ? opt.textContent.trim() : '';
}

function positionMenu(trigger, menu) {
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const margin = 8;

    menu.style.minWidth = `${Math.max(120, Math.round(rect.width))}px`;
    menu.style.maxWidth = `${Math.max(160, vw - margin * 2)}px`;
    menu.style.left = `${margin}px`;
    menu.style.top = '0px';
    menu.style.maxHeight = `${Math.max(140, Math.min(320, vh - margin * 2))}px`;

    const menuRect = menu.getBoundingClientRect();
    const spaceBelow = vh - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const openUp = spaceBelow < Math.min(menuRect.height, 220) && spaceAbove > spaceBelow;
    const availableHeight = Math.max(120, Math.min(320, openUp ? spaceAbove : spaceBelow));
    menu.style.maxHeight = `${Math.round(availableHeight)}px`;

    const finalHeight = Math.min(menuRect.height || availableHeight, availableHeight);
    const top = openUp
        ? Math.max(margin, rect.top - gap - finalHeight)
        : Math.min(vh - margin - finalHeight, rect.bottom + gap);

    let left = rect.left;
    const finalWidth = Math.min(menu.getBoundingClientRect().width, vw - margin * 2);
    if (left + finalWidth > vw - margin) {
        left = vw - margin - finalWidth;
    }
    if (left < margin) left = margin;

    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
    menu.dataset.placement = openUp ? 'top' : 'bottom';
}

function enhanceSelect(select) {
    if (!canEnhance(select)) return;
    if (instances.has(select)) return;

    const id = ++uid;
    const menuId = `glass-select-menu-${id}`;
    select.setAttribute(ENHANCED_ATTR, 'true');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    // Sync computed look from original select before hiding.
    // Note: flex/grid items always compute display: block per CSS spec, so only treat
    // the wrapper as full-width block when inside a normal block parent or explicitly 100%.
    const selectStyle = getComputedStyle(select);
    const parent = select.parentElement;
    const parentStyle = parent ? getComputedStyle(parent) : null;
    const inFlexOrGrid = parentStyle && /^(inline-)?(flex|grid)$/.test(parentStyle.display);
    const isBlock = select.style.width === '100%'
        || select.classList.contains('w-full')
        || (!inFlexOrGrid && selectStyle.display === 'block' && parent && select.getBoundingClientRect().width >= parent.getBoundingClientRect().width - 16);

    const wrap = document.createElement('span');
    wrap.className = 'glass-select-wrap';
    if (isBlock) wrap.classList.add('is-block');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'glass-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', menuId);
    trigger.disabled = select.disabled;

    // Copy accessible label from original select / associated <label>
    const ariaLabel = select.getAttribute('aria-label');
    if (ariaLabel) {
        trigger.setAttribute('aria-label', ariaLabel);
    } else if (select.id) {
        const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
        if (label) {
            if (!label.id) label.id = `glass-select-label-${id}`;
            trigger.setAttribute('aria-labelledby', `${label.id} ${menuId}-val`);
        }
    }
    const valSpan = document.createElement('span');
    valSpan.id = `${menuId}-val`;
    valSpan.className = 'glass-select-value';

    const chevron = document.createElement('span');
    chevron.className = 'glass-select-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>';

    trigger.append(valSpan, chevron);

    const menu = document.createElement('div');
    menu.id = menuId;
    menu.className = 'glass-select-menu glass-surface glass-popover';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('popover', 'auto');
    menu.tabIndex = -1;

    // Insert wrapper right after select, keeping select inside wrapper for clean form/layout flow
    select.parentNode.insertBefore(wrap, select);
    wrap.append(select, trigger, menu);
    select.classList.add('glass-select-native');

    // Sync inline width if original select explicitly specified one
    if (select.style.width) {
        wrap.style.width = select.style.width;
        trigger.style.width = '100%';
    }
    if (select.className) {
        const copied = select.className
            .split(/\s+/)
            .filter(c => c && c !== 'glass-select-native' && !c.startsWith('astro-'));
        if (copied.length) trigger.dataset.sourceClasses = copied.join(' ');
    }

    let isOpen = false;
    let activeIndex = -1;
    let typeBuffer = '';
    let typeTimer = null;
    let filterQuery = '';
    let searchInput = null;
    let optionsContainer = null;

    const getOptionButtons = () => [...menu.querySelectorAll('.glass-select-option:not([aria-disabled="true"]):not([hidden])')];

    const syncTrigger = () => {
        valSpan.textContent = getSelectedLabel(select) || '请选择';
        trigger.disabled = select.disabled;
        const tooltip = select.getAttribute('data-quark-tooltip') || select.getAttribute('title');
        if (tooltip && !trigger.hasAttribute('aria-label') && !trigger.hasAttribute('aria-labelledby')) {
            trigger.setAttribute('aria-label', tooltip);
        }
    };

    const setActiveOption = (index, scroll = true) => {
        const buttons = getOptionButtons();
        if (!buttons.length) {
            activeIndex = -1;
            return;
        }
        const clamped = Math.max(0, Math.min(buttons.length - 1, index));
        activeIndex = clamped;
        buttons.forEach((btn, i) => {
            const active = i === clamped;
            btn.classList.toggle('is-active', active);
            if (active) {
                trigger.setAttribute('aria-activedescendant', btn.id);
                if (scroll) btn.scrollIntoView({ block: 'nearest' });
            }
        });
    };

    const renderOptions = () => {
        menu.replaceChildren();
        const totalOptions = select.options.length;
        const enableSearch = totalOptions >= SEARCH_THRESHOLD;

        if (enableSearch) {
            const searchWrap = document.createElement('div');
            searchWrap.className = 'glass-select-search-wrap';
            searchInput = document.createElement('input');
            searchInput.type = 'search';
            searchInput.className = 'glass-select-search';
            searchInput.placeholder = '搜索选项…';
            searchInput.value = filterQuery;
            searchInput.setAttribute('aria-label', '搜索选项');
            searchInput.addEventListener('input', () => {
                filterQuery = searchInput.value.trim().toLowerCase();
                applyFilter();
            });
            searchInput.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    closeMenu(true);
                } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setActiveOption(0);
                } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActiveOption(getOptionButtons().length - 1);
                } else if (event.key === 'Enter') {
                    event.preventDefault();
                    const first = getOptionButtons()[activeIndex >= 0 ? activeIndex : 0];
                    if (first) commitValue(Number(first.dataset.index));
                }
            });
            searchWrap.appendChild(searchInput);
            menu.appendChild(searchWrap);
        } else {
            searchInput = null;
        }

        optionsContainer = document.createElement('div');
        optionsContainer.className = 'glass-select-options';
        menu.appendChild(optionsContainer);

        const emptyEl = document.createElement('div');
        emptyEl.className = 'glass-select-empty';
        emptyEl.textContent = '无匹配选项';
        emptyEl.hidden = true;

        let optIdx = 0;

        const appendOption = (option, container) => {
            const item = document.createElement('div');
            item.id = `${menuId}-opt-${optIdx++}`;
            item.className = 'glass-select-option';
            item.setAttribute('role', 'option');
            item.dataset.value = option.value;
            item.dataset.index = String(option.index);
            const text = option.textContent.trim();
            item.dataset.label = text.toLowerCase();
            const selected = option.selected;
            item.setAttribute('aria-selected', String(selected));
            if (option.disabled) item.setAttribute('aria-disabled', 'true');
            item.classList.toggle('is-selected', selected);

            const label = document.createElement('span');
            label.className = 'glass-select-option-label';
            label.textContent = text;

            const check = document.createElement('span');
            check.className = 'glass-select-check';
            check.setAttribute('aria-hidden', 'true');
            check.textContent = selected ? '✓' : '';

            item.append(label, check);
            item.addEventListener('pointerenter', () => {
                if (option.disabled) return;
                const enabled = getOptionButtons();
                const i = enabled.indexOf(item);
                if (i >= 0) setActiveOption(i, false);
            });
            item.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                if (option.disabled) return;
                commitValue(option.index);
            });
            container.appendChild(item);
        };

        for (const child of select.children) {
            if (child.tagName === 'OPTGROUP') {
                const group = document.createElement('div');
                group.className = 'glass-select-group';
                group.setAttribute('role', 'group');
                if (child.label) {
                    const heading = document.createElement('div');
                    heading.className = 'glass-select-group-label';
                    heading.textContent = child.label;
                    group.appendChild(heading);
                }
                for (const opt of child.children) {
                    if (opt.tagName === 'OPTION') appendOption(opt, group);
                }
                optionsContainer.appendChild(group);
            } else if (child.tagName === 'OPTION') {
                appendOption(child, optionsContainer);
            }
        }
        optionsContainer.appendChild(emptyEl);

        if (filterQuery) applyFilter();
    };

    const applyFilter = () => {
        if (!optionsContainer) return;
        let visibleCount = 0;
        for (const item of optionsContainer.querySelectorAll('.glass-select-option')) {
            const match = !filterQuery || item.dataset.label.includes(filterQuery);
            item.hidden = !match;
            if (match) visibleCount++;
        }
        for (const group of optionsContainer.querySelectorAll('.glass-select-group')) {
            const hasVisible = [...group.querySelectorAll('.glass-select-option')].some(i => !i.hidden);
            group.hidden = !hasVisible;
        }
        const emptyEl = optionsContainer.querySelector('.glass-select-empty');
        if (emptyEl) emptyEl.hidden = visibleCount > 0;
        setActiveOption(visibleCount > 0 ? 0 : -1, false);
    };

    const commitValue = (optionIndex) => {
        const changed = select.selectedIndex !== optionIndex;
        select.selectedIndex = optionIndex;
        syncTrigger();
        closeMenu(true);
        if (changed) {
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }
    };

    const onWindowReposition = () => {
        if (!isOpen) return;
        if (!trigger.isConnected) {
            closeMenu(false);
            return;
        }
        positionMenu(trigger, menu);
    };

    const openMenu = () => {
        if (select.disabled || isOpen) return;
        if (activeInstance && activeInstance !== api) activeInstance.close(false);

        filterQuery = '';
        renderOptions();
        isOpen = true;
        activeInstance = api;
        trigger.setAttribute('aria-expanded', 'true');
        wrap.classList.add('is-open');

        try {
            menu.showPopover();
        } catch {
            menu.classList.add('is-fallback-open');
        }
        positionMenu(trigger, menu);

        const buttons = getOptionButtons();
        const selectedIdx = buttons.findIndex(b => b.getAttribute('aria-selected') === 'true');
        setActiveOption(selectedIdx >= 0 ? selectedIdx : 0, true);
        if (searchInput && matchMedia('(hover: hover) and (pointer: fine)').matches) {
            requestAnimationFrame(() => searchInput?.focus({ preventScroll: true }));
        }

        window.addEventListener('resize', onWindowReposition, { passive: true });
        window.addEventListener('scroll', onWindowReposition, { passive: true, capture: true });
    };

    const closeMenu = (restoreFocus = false) => {
        if (!isOpen) return;
        isOpen = false;
        if (activeInstance === api) activeInstance = null;
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
        wrap.classList.remove('is-open');
        menu.classList.remove('is-fallback-open');
        try {
            if (menu.matches(':popover-open')) menu.hidePopover();
        } catch {}
        window.removeEventListener('resize', onWindowReposition);
        window.removeEventListener('scroll', onWindowReposition, { capture: true });
        if (restoreFocus && trigger.isConnected) {
            trigger.focus({ preventScroll: true });
        }
    };

    menu.addEventListener('toggle', event => {
        if (event.newState === 'closed' && isOpen) {
            isOpen = false;
            if (activeInstance === api) activeInstance = null;
            trigger.setAttribute('aria-expanded', 'false');
            trigger.removeAttribute('aria-activedescendant');
            wrap.classList.remove('is-open');
            window.removeEventListener('resize', onWindowReposition);
            window.removeEventListener('scroll', onWindowReposition, { capture: true });
        }
    });

    trigger.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (isOpen) closeMenu(false);
        else openMenu();
    });

    trigger.addEventListener('keydown', event => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Escape') {
            if (isOpen) {
                event.preventDefault();
                event.stopPropagation();
                closeMenu(true);
            }
            return;
        }
        if (event.key === 'Tab') {
            if (isOpen) closeMenu(false);
            return;
        }
        if (!isOpen) {
            if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
                event.preventDefault();
                openMenu();
            }
            return;
        }
        const buttons = getOptionButtons();
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveOption(activeIndex + 1);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveOption(activeIndex - 1);
        } else if (event.key === 'Home') {
            event.preventDefault();
            setActiveOption(0);
        } else if (event.key === 'End') {
            event.preventDefault();
            setActiveOption(buttons.length - 1);
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            const target = buttons[activeIndex];
            if (target) commitValue(Number(target.dataset.index));
        } else if (event.key.length === 1) {
            clearTimeout(typeTimer);
            typeBuffer += event.key.toLowerCase();
            const matchIdx = buttons.findIndex(b => b.textContent.trim().toLowerCase().startsWith(typeBuffer));
            if (matchIdx >= 0) setActiveOption(matchIdx);
            typeTimer = setTimeout(() => { typeBuffer = ''; }, 500);
        }
    });

    select.addEventListener('change', syncTrigger);
    select.form?.addEventListener('reset', () => requestAnimationFrame(syncTrigger));

    // Watch option list / disabled attribute changes
    const selectObserver = new MutationObserver(() => {
        syncTrigger();
        if (isOpen) {
            renderOptions();
            positionMenu(trigger, menu);
        }
    });
    selectObserver.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'selected', 'label'] });

    // Intercept programmatic select.value / select.selectedIndex changes so trigger always stays in sync
    const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    const idxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
    if (valueDesc?.set && valueDesc?.get) {
        Object.defineProperty(select, 'value', {
            configurable: true,
            get() { return valueDesc.get.call(this); },
            set(v) {
                valueDesc.set.call(this, v);
                syncTrigger();
            },
        });
    }
    if (idxDesc?.set && idxDesc?.get) {
        Object.defineProperty(select, 'selectedIndex', {
            configurable: true,
            get() { return idxDesc.get.call(this); },
            set(v) {
                idxDesc.set.call(this, v);
                syncTrigger();
            },
        });
    }

    syncTrigger();

    const api = {
        close: closeMenu,
        sync: syncTrigger,
        destroy() {
            closeMenu(false);
            selectObserver.disconnect();
            instances.delete(select);
        },
    };
    instances.set(select, api);
}

function scanAndEnhance(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root instanceof HTMLSelectElement) {
        enhanceSelect(root);
        return;
    }
    for (const select of root.querySelectorAll('select')) {
        enhanceSelect(select);
    }
}

document.addEventListener('click', event => {
    if (!activeInstance) return;
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest('.glass-select-wrap, .glass-select-menu')) {
        activeInstance.close(false);
    }
});

let mo;
function init() {
    if (window.__quarkGlassSelectInited) return;
    window.__quarkGlassSelectInited = true;

    scanAndEnhance(document);

    mo = new MutationObserver(records => {
        for (const rec of records) {
            for (const node of rec.addedNodes) {
                if (node instanceof Element) scanAndEnhance(node);
            }
        }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    window.QuarkGlassSelect = {
        enhance: enhanceSelect,
        scan: scanAndEnhance,
        syncAll() {
            for (const inst of instances.values()) inst.sync();
        },
    };
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
    init();
}
