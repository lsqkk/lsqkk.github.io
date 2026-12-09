/**
 * Wire up a FilePicker. The caller handles validation and processing.
 * @param {HTMLElement} root
 * @param {(files: File[]) => void} onFiles
 */
export function bindFilePicker(root, onFiles) {
    const button = root.querySelector('button[data-file-picker-button]');
    const input = root.querySelector('input[type="file"]');
    if (!(button instanceof HTMLButtonElement) || !(input instanceof HTMLInputElement)) return;

    let dragDepth = 0;
    const isFileDrag = event => event.dataTransfer?.types.includes('Files');
    const resetDrag = () => {
        dragDepth = 0;
        delete root.dataset.dragging;
    };
    const receive = files => {
        if (button.disabled || !files.length) return;
        onFiles(input.multiple ? files : files.slice(0, 1));
    };

    button.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
        const files = Array.from(input.files ?? []);
        input.value = '';
        receive(files);
    });
    root.addEventListener('dragenter', event => {
        if (!isFileDrag(event)) return;
        dragDepth++;
        if (!button.disabled) root.dataset.dragging = '';
    });
    root.addEventListener('dragover', event => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = button.disabled ? 'none' : 'copy';
        if (button.disabled) delete root.dataset.dragging;
    });
    root.addEventListener('dragleave', () => {
        if (dragDepth > 0 && --dragDepth === 0) resetDrag();
    });
    root.addEventListener('drop', event => {
        resetDrag();
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        receive(files);
    });
}
