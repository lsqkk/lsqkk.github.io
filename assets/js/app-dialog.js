(() => {
    function bind(dialog) {
        let trigger;
        let startedOutside = false;
        const outside = event => {
            const { left, right, top, bottom } = dialog.getBoundingClientRect();
            return event.target === dialog && (event.clientX < left || event.clientX > right ||
                event.clientY < top || event.clientY > bottom);
        };
        dialog.addEventListener('pointerdown', event => { startedOutside = outside(event); });
        dialog.addEventListener('click', event => {
            if (startedOutside && outside(event)) dialog.close();
            startedOutside = false;
        });
        dialog.addEventListener('close', () => {
            if (!dialog.open && trigger?.isConnected) trigger.focus({ preventScroll: true });
        });
        return (opener = document.activeElement) => {
            if (dialog.open) return;
            trigger = opener instanceof HTMLElement ? opener : null;
            dialog.style.removeProperty('--dialog-origin');
            if (trigger && trigger !== document.body && trigger !== document.documentElement) {
                const source = trigger.getBoundingClientRect();
                dialog.showModal();
                const frame = dialog.getBoundingClientRect();
                if (frame.width > 0 && frame.height > 0) {
                    const x = Math.min(100, Math.max(0, (source.left + source.width / 2 - frame.left) / frame.width * 100));
                    const y = Math.min(100, Math.max(0, (source.top + source.height / 2 - frame.top) / frame.height * 100));
                    dialog.style.setProperty('--dialog-origin', `${x}% ${y}%`);
                }
            } else {
                dialog.showModal();
            }
        };
    }

    function bindConfirmation(dialog) {
        const open = bind(dialog);
        const title = dialog.querySelector('[data-confirm-title]');
        const message = dialog.querySelector('[data-confirm-message]');
        const cancelButton = dialog.querySelector('button[value="cancel"]');
        const confirmButton = dialog.querySelector('button[value="confirm"]');
        let settle;

        dialog.addEventListener('close', () => {
            const resolve = settle;
            settle = null;
            resolve?.(dialog.returnValue === 'confirm');
        });

        return ({ title: heading, message: description, confirmLabel, cancelLabel = '取消', danger = false }, opener) => {
            if (settle || dialog.open || !dialog.isConnected) return Promise.resolve(false);
            title.textContent = heading;
            message.textContent = description;
            cancelButton.textContent = cancelLabel;
            confirmButton.textContent = confirmLabel;
            dialog.toggleAttribute('data-danger', danger);
            dialog.returnValue = '';

            return new Promise(resolve => {
                settle = resolve;
                open(opener);
            });
        };
    }

    function ensureSystemDialog() {
        const existing = document.getElementById('quark-system-dialog');
        if (existing) return existing;

        const dialog = document.createElement('dialog');
        dialog.id = 'quark-system-dialog';
        dialog.className = 'app-dialog quark-system-dialog glass-surface glass-popover';
        dialog.setAttribute('data-dialog-motion', '');
        dialog.setAttribute('aria-labelledby', 'quark-system-dialog-title');
        dialog.setAttribute('aria-describedby', 'quark-system-dialog-message');
        dialog.innerHTML = `
            <form method="dialog" novalidate>
                <div class="quark-dialog-head">
                    <h2 id="quark-system-dialog-title" data-qd-title></h2>
                    <button type="button" class="quark-dialog-close" data-qd-close aria-label="关闭弹窗">×</button>
                </div>
                <p id="quark-system-dialog-message" class="quark-dialog-message" data-qd-message></p>
                <div class="quark-dialog-field" data-qd-field hidden>
                    <input class="quark-dialog-input" data-qd-input autocomplete="off" />
                    <p class="quark-dialog-error" data-qd-error role="alert" hidden></p>
                </div>
                <div class="quark-dialog-actions">
                    <button type="button" class="quark-dialog-btn quark-dialog-cancel" data-qd-cancel>取消</button>
                    <button type="submit" class="quark-dialog-btn quark-dialog-confirm" value="confirm" data-qd-confirm>确定</button>
                </div>
            </form>
        `;
        document.body.appendChild(dialog);
        return dialog;
    }

    function runModal(kind, rawOptions, extraDefault, rawOpener) {
        if (!document.body) {
            return Promise.resolve(kind === 'confirm' ? false : kind === 'prompt' ? null : undefined);
        }
        const opts = (rawOptions && typeof rawOptions === 'object')
            ? rawOptions
            : { message: String(rawOptions ?? '') };

        const opener = (rawOptions && typeof rawOptions === 'object')
            ? (rawOptions.opener || extraDefault || document.activeElement)
            : (kind === 'prompt' ? (rawOpener || document.activeElement) : (extraDefault || document.activeElement));

        const defaultValue = kind === 'prompt'
            ? (typeof opts.defaultValue === 'string'
                ? opts.defaultValue
                : (typeof extraDefault === 'string' ? extraDefault : ''))
            : '';

        const dialog = ensureSystemDialog();
        const form = dialog.querySelector('form');
        const titleEl = dialog.querySelector('[data-qd-title]');
        const msgEl = dialog.querySelector('[data-qd-message]');
        const fieldEl = dialog.querySelector('[data-qd-field]');
        const inputEl = dialog.querySelector('[data-qd-input]');
        const errorEl = dialog.querySelector('[data-qd-error]');
        const cancelBtn = dialog.querySelector('[data-qd-cancel]');
        const confirmBtn = dialog.querySelector('[data-qd-confirm]');
        const closeBtn = dialog.querySelector('[data-qd-close]');

        const defaultTitle = kind === 'alert' ? '提示' : kind === 'confirm' ? '确认操作' : '请输入';
        titleEl.textContent = opts.title || defaultTitle;
        const messageText = String(opts.message ?? '');
        msgEl.textContent = messageText;
        msgEl.hidden = !messageText;

        const isPrompt = kind === 'prompt';
        fieldEl.hidden = !isPrompt;
        errorEl.hidden = true;
        errorEl.textContent = '';

        if (isPrompt) {
            inputEl.type = opts.inputType || 'text';
            inputEl.placeholder = opts.placeholder || '';
            inputEl.value = defaultValue;
            inputEl.required = Boolean(opts.required);
            inputEl.setAttribute('aria-label', opts.inputLabel || opts.title || messageText || '输入内容');
        } else {
            inputEl.value = '';
            inputEl.required = false;
        }

        cancelBtn.hidden = kind === 'alert';
        cancelBtn.textContent = opts.cancelLabel || '取消';
        confirmBtn.textContent = opts.confirmLabel || (kind === 'alert' ? '知道了' : '确定');
        dialog.dataset.kind = kind;
        dialog.toggleAttribute('data-danger', Boolean(opts.danger));

        return new Promise(resolve => {
            const trigger = opener instanceof HTMLElement && opener !== document.body && opener !== document.documentElement
                ? opener
                : null;
            let finished = false;
            let startedOutside = false;

            const isOutside = event => {
                const { left, right, top, bottom } = dialog.getBoundingClientRect();
                return event.target === dialog && (event.clientX < left || event.clientX > right ||
                    event.clientY < top || event.clientY > bottom);
            };

            const cleanup = () => {
                dialog.removeEventListener('close', onClose);
                dialog.removeEventListener('cancel', onCancel);
                dialog.removeEventListener('pointerdown', onPointerDown);
                dialog.removeEventListener('click', onBackdropClick);
                form.removeEventListener('submit', onSubmit);
                cancelBtn.removeEventListener('click', onDismiss);
                closeBtn.removeEventListener('click', onDismiss);
                inputEl.removeEventListener('input', onInput);
            };

            const finish = (confirmed) => {
                if (finished) return;
                finished = true;
                cleanup();
                if (trigger?.isConnected) {
                    requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
                }
                if (kind === 'alert') resolve(undefined);
                else if (kind === 'confirm') resolve(Boolean(confirmed));
                else resolve(confirmed ? inputEl.value : null);
            };

            const onClose = () => finish(dialog.returnValue === 'confirm');
            const onCancel = event => {
                event.preventDefault();
                dialog.returnValue = 'cancel';
                dialog.close('cancel');
            };
            const onDismiss = () => {
                dialog.returnValue = 'cancel';
                dialog.close('cancel');
            };
            const onPointerDown = event => { startedOutside = isOutside(event); };
            const onBackdropClick = event => {
                if (startedOutside && isOutside(event)) onDismiss();
                startedOutside = false;
            };
            const onInput = () => {
                if (!errorEl.hidden) {
                    errorEl.hidden = true;
                    errorEl.textContent = '';
                    inputEl.removeAttribute('aria-invalid');
                }
            };
            const onSubmit = event => {
                if (isPrompt) {
                    const val = inputEl.value;
                    if (opts.required && !val.trim()) {
                        event.preventDefault();
                        errorEl.textContent = opts.requiredMessage || '此项不能为空';
                        errorEl.hidden = false;
                        inputEl.setAttribute('aria-invalid', 'true');
                        inputEl.focus();
                        return;
                    }
                    if (typeof opts.validate === 'function') {
                        const err = opts.validate(val);
                        if (err) {
                            event.preventDefault();
                            errorEl.textContent = String(err);
                            errorEl.hidden = false;
                            inputEl.setAttribute('aria-invalid', 'true');
                            inputEl.focus();
                            return;
                        }
                    }
                }
                dialog.returnValue = 'confirm';
            };

            if (dialog.open) {
                dialog.close('cancel');
            }
            dialog.returnValue = '';

            dialog.addEventListener('close', onClose);
            dialog.addEventListener('cancel', onCancel);
            dialog.addEventListener('pointerdown', onPointerDown);
            dialog.addEventListener('click', onBackdropClick);
            form.addEventListener('submit', onSubmit);
            cancelBtn.addEventListener('click', onDismiss);
            closeBtn.addEventListener('click', onDismiss);
            inputEl.addEventListener('input', onInput);

            dialog.style.removeProperty('--dialog-origin');
            dialog.showModal();
            if (trigger) {
                const source = trigger.getBoundingClientRect();
                const frame = dialog.getBoundingClientRect();
                if (frame.width > 0 && frame.height > 0) {
                    const x = Math.min(100, Math.max(0, (source.left + source.width / 2 - frame.left) / frame.width * 100));
                    const y = Math.min(100, Math.max(0, (source.top + source.height / 2 - frame.top) / frame.height * 100));
                    dialog.style.setProperty('--dialog-origin', `${x}% ${y}%`);
                }
            }

            if (isPrompt) {
                inputEl.focus({ preventScroll: true });
                if (opts.selectAll !== false && inputEl.value) {
                    try { inputEl.select(); } catch {}
                }
            } else if (kind === 'confirm' && opts.danger) {
                cancelBtn.focus({ preventScroll: true });
            } else {
                confirmBtn.focus({ preventScroll: true });
            }
        });
    }

    function alert(optionsOrMessage, opener) {
        return runModal('alert', optionsOrMessage, opener);
    }

    function confirm(optionsOrMessage, opener) {
        return runModal('confirm', optionsOrMessage, opener);
    }

    function prompt(optionsOrMessage, defaultValueOrOpener, opener) {
        return runModal('prompt', optionsOrMessage, defaultValueOrOpener, opener);
    }

    window.QuarkDialog = { bind, bindConfirmation, alert, confirm, prompt };
})();
