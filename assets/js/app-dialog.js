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
            if (trigger) {
                const source = trigger.getBoundingClientRect();
                dialog.showModal();
                const frame = dialog.getBoundingClientRect();
                const x = Math.min(100, Math.max(0, (source.left + source.width / 2 - frame.left) / frame.width * 100));
                const y = Math.min(100, Math.max(0, (source.top + source.height / 2 - frame.top) / frame.height * 100));
                dialog.style.setProperty('--dialog-origin', `${x}% ${y}%`);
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

    window.QuarkDialog = { bind, bindConfirmation };
})();
