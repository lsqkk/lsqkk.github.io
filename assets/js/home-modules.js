(() => {
    const preferences = window.QuarkUserPreferences;
    const toast = document.querySelector('[data-home-module-toast]');
    const status = toast.querySelector('[data-home-module-status]');
    const undo = toast.querySelector('[data-home-module-undo]');
    const dismiss = toast.querySelector('[data-home-module-dismiss]');
    const settingsLink = toast.querySelector('a');
    const fallbackFocus = document.querySelector('.home-launchers a');
    const sidebar = document.querySelector('.sidebar-index');
    const sidebarModules = [...sidebar.querySelectorAll('[data-home-module]')];
    let hiddenModule = null;
    let timer;

    function updateSidebar(values) {
        sidebar.hidden = sidebarModules.every(module => values[module.dataset.homeModule] === false);
    }

    function closeToast(focusTarget = fallbackFocus) {
        clearTimeout(timer);
        if (toast.contains(document.activeElement)) focusTarget?.focus({ preventScroll: true });
        toast.inert = true;
        toast.classList.remove('is-visible');
        hiddenModule = null;
    }

    function scheduleDismiss() {
        clearTimeout(timer);
        if (hiddenModule && !toast.matches(':hover, :focus-within')) timer = setTimeout(closeToast, 5600);
    }

    for (const button of document.querySelectorAll('[data-home-module-close]')) {
        button.addEventListener('click', event => {
            const key = button.closest('[data-home-module]').dataset.homeModule;
            void preferences.update({ [key]: false });
            hiddenModule = { key, button };
            toast.inert = false;
            toast.classList.add('is-visible');
            status.textContent = `已隐藏${button.dataset.homeModuleClose}`;
            settingsLink.href = `/settings/#module-${key}`;
            if (event.detail === 0) undo.focus({ preventScroll: true });
            scheduleDismiss();
        });
    }

    undo.addEventListener('click', () => {
        if (!hiddenModule) return;
        const { key, button } = hiddenModule;
        hiddenModule = null;
        void preferences.update({ [key]: true });
        closeToast(button);
    });
    dismiss.addEventListener('click', () => closeToast());
    toast.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeToast();
        }
    });
    toast.addEventListener('pointerenter', () => clearTimeout(timer));
    toast.addEventListener('pointerleave', scheduleDismiss);
    toast.addEventListener('focusin', () => clearTimeout(timer));
    toast.addEventListener('focusout', () => setTimeout(scheduleDismiss));
    window.addEventListener(preferences.eventName, event => {
        updateSidebar(event.detail);
        if (hiddenModule && event.detail[hiddenModule.key]) closeToast(hiddenModule.button);
    });
    updateSidebar(preferences.get());
})();
