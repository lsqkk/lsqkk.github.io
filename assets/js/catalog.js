(() => {
  const root = document.querySelector('.catalog-page');
  if (!root) return;
  const toolbar = root.querySelector('[data-catalog-toolbar]');
  const input = root.querySelector('[data-catalog-search]');
  const result = root.querySelector('[data-catalog-result]');
  const empty = root.querySelector('[data-catalog-empty]');
  const sections = [...root.querySelectorAll('[data-catalog-section]')];
  const categoryRail = root.querySelector('.catalog-categories');
  const categories = new Map([...categoryRail.querySelectorAll('[data-category]')].map(link => [link.dataset.category, link]));
  const groups = sections.map(section => ({
    section,
    items: [...section.querySelectorAll('[data-catalog-item]')].map(item => ({ item, card: item.querySelector('[data-catalog-card]') })),
  }));
  const total = groups.reduce((count, { items }) => count + items.length, 0);
  const clear = root.querySelector('[data-catalog-clear]');
  let selected = 'all';
  toolbar.hidden = false;
  function filter(syncUrl = true) {
    const terms = input.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    let visibleCount = 0;
    let queryCount = 0;
    for (const { section, items } of groups) {
      const categoryVisible = selected === 'all' || selected === section.id;
      let matches = 0;
      for (const { item, card } of items) {
        const match = terms.every(term => card.dataset.search.includes(term));
        if (match) matches++;
        card.hidden = item.hidden = !(match && categoryVisible);
      }
      section.hidden = !categoryVisible || matches === 0;
      categories.get(section.id).querySelector('span').textContent = String(matches);
      queryCount += matches;
      if (categoryVisible) visibleCount += matches;
    }
    categories.get('all').querySelector('span').textContent = String(queryCount);
    for (const [id, link] of categories) {
      if (id === selected) link.setAttribute('aria-current','true');
      else link.removeAttribute('aria-current');
    }
    const summary = visibleCount === total ? `共 ${total} 项` : `找到 ${visibleCount} / ${total} 项`;
    if (result.textContent !== summary) result.textContent = summary;
    empty.hidden = visibleCount > 0;
    clear.hidden = !input.value;
    if (syncUrl) {
      const url = new URL(location.href);
      input.value.trim() ? url.searchParams.set('q', input.value.trim()) : url.searchParams.delete('q');
      selected !== 'all' ? url.searchParams.set('category', selected) : url.searchParams.delete('category');
      history.replaceState(history.state,'',url);
    }
  }
  function restore() {
    const params = new URLSearchParams(location.search);
    input.value = params.get('q') || '';
    const category = params.get('category');
    selected = categories.has(category) ? category : 'all';
    filter(false);
  }
  input.addEventListener('input', () => filter());
  clear.addEventListener('click', () => { input.value = ''; filter(); input.focus(); });
  for (const [id, link] of categories) link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (selected === id) return;
    selected = id;
    filter();
  });
  root.querySelector('[data-catalog-reset]').addEventListener('click', () => {
    input.value = ''; selected = 'all'; filter(); input.focus();
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !(target instanceof HTMLElement && (target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(target.tagName)))) {
      event.preventDefault(); input.focus();
    }
    if (event.key === 'Escape' && document.activeElement === input) { input.value = ''; filter(); }
  });
  window.addEventListener('popstate',restore);
  restore();
})();
